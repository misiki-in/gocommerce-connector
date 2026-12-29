import type { Cart, CheckoutOptions, CheckoutQuote, CheckoutResult, DeliverySlotOffer } from '../engine'
import { GoCommerceError, NotSupportedError } from '../errors'
import { pinQuery, toCheckoutQuote, toCheckoutResult, toEngineAddress, withSlotLabel } from '../map'
import { minorToMajor, toMinor } from '../money'
import {
	cartExtras,
	landingAttribution,
	metaBrowser,
	notePayment,
	shopperConsent,
	placedOrderByReference,
	rememberOrder,
	saveCartExtras,
	sessionHeaders,
	signedIn,
	storedCartId,
} from '../browser'
import { BaseService } from './base.service'

/**
 * Placing an order.
 *
 * The engine turns a cart into an order in one call, `POST /api/checkout/{code}`,
 * and that call is the only thing that moves stock and asks for money. It takes
 * the address, phone and delivery choice in its body — the cart keeps none of
 * them — so they are read back from what the address step stored (browser.ts).
 *
 * Payment is confirmed by the gateway's webhook to the engine, never by the
 * storefront. So the "capture" calls the storefront makes after a gateway's
 * modal closes do not capture anything: they hand back the order number, and
 * the order page shows `payment_status` once the webhook has landed.
 */
export class CheckoutService extends BaseService {
	private expected = new Map<string, Expected>()

	/**
	 * The shopper's note for the order (D345): a gift message, a GSTIN, a landmark or delivery
	 * instructions. Kept on the engine's cart, which copies it onto the order at checkout, so it
	 * survives the payment step and a reload. At most 500 characters; `''` clears it. Answers the
	 * note as the engine kept it, trimmed.
	 */
	async setNote({ cartId, note }: { cartId?: string; note: string }) {
		const id = cartId || storedCartId()
		if (!id) throw new GoCommerceError('Your bag is empty.', 400)
		const cart = await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}/note`, {
			method: 'PUT',
			body: { note: String(note ?? '').trim() },
		})
		return { note: cart.note ?? '' }
	}

	/** Delivery options for the address on the cart: `{ data: [{ id, name, base_rate }] }`. */
	async getShippingRates({ cartId }: { cartId?: string } = {}) {
		const id = cartId || storedCartId()
		const kept = id ? cartExtras(id) : {}
		const ship = kept.shippingAddress
		const country = String(ship?.countryCode || ship?.country || '').toUpperCase()
		// Collected from the shop (D271): there is no delivery to choose.
		if (!id || !country || kept.pickup) return { data: [] }
		const quote = await this.data<{
			rates: { rate_id: number; name: string; price: { amount_minor: number; currency: string } }[] | null
			currency: string
		}>('/api/checkout/rates', {
			query: {
				cart: id,
				country,
				state: ship?.state ? String(ship.state) : undefined,
				postcode: ship?.zip ? String(ship.zip).trim() : undefined,
				// A carrier's live rate is priced by city as well as PIN code; an engine without live rates ignores it.
				city: ship?.city ? String(ship.city).trim() : undefined,
				...pinQuery(ship),
			},
		})
		return {
			data: (quote.rates ?? []).map((r) => ({
				id: String(r.rate_id),
				name: r.name,
				description: null,
				base_rate: minorToMajor(r.price.amount_minor, r.price.currency),
				price: minorToMajor(r.price.amount_minor, r.price.currency),
				currencyCode: r.price.currency,
				// The engine's rates carry no delivery estimate; none is made up.
				estimated_min_days: null,
				estimated_max_days: null,
			})),
		}
	}

	/**
	 * The delivery days and windows still open to the PIN code on the cart's address (D435), each with
	 * its label. `required` says checkout needs one: the store offers slots there. Required with no
	 * slots is every window full or closed. A pickup, or no address yet, has none to choose.
	 */
	async getDeliverySlots({ cartId }: { cartId?: string } = {}) {
		const id = cartId || storedCartId()
		const kept = id ? cartExtras(id) : {}
		const postcode = kept.shippingAddress?.zip ? String(kept.shippingAddress.zip).trim() : ''
		if (!id || !postcode || kept.pickup) return { required: false, slots: [] }
		const offer = await this.data<DeliverySlotOffer>('/api/checkout/delivery-slots', { query: { postcode } })
		return { required: offer.required, slots: (offer.slots ?? []).map(withSlotLabel) }
	}

	/** Cash on delivery: the order is confirmed at once and paid on the doorstep. */
	async checkoutCOD({ cartId }: { cartId?: string; origin?: string } = {}) {
		const result = await this.place('cod', cartId)
		return {
			order_no: result.order.number,
			orderNo: result.order.number,
			id: String(result.order.id),
			status: result.order.status,
		}
	}

	/**
	 * Razorpay's modal. The engine has already created the Razorpay order; this
	 * hands the storefront what the modal needs. With Hosted Checkout on, the
	 * engine answers `redirect` with the same Razorpay order and no page address;
	 * the modal pays that order too, and Razorpay's webhook settles it either way.
	 */
	async checkoutRazorpay({ cartId }: { cartId?: string; origin?: string } = {}) {
		const result = await this.place('razorpay', cartId)
		const data = result.payment.client_data ?? {}
		if (!inModal(result.payment) || !data.razorpay_order_id) {
			throw new GoCommerceError(
				'This store takes Razorpay payments on Razorpay’s own page, which this storefront does not support yet.',
				0,
			)
		}
		return {
			order_no: result.order.number,
			id: data.razorpay_order_id,
			key_id: data.key_id,
			amount: Number(data.amount),
			currency: data.currency,
		}
	}

	/** The modal closed with a payment. The engine learns of it from Razorpay itself. */
	async captureRazorpayPayment({ razorpay_order_id }: { razorpay_order_id: string; razorpay_payment_id?: string }) {
		const order = placedOrderByReference(razorpay_order_id)
		if (!order) throw new GoCommerceError('That payment does not belong to an order placed from this browser.', 404)
		return { order_no: order.number, status: 'processing' }
	}

	// The family's other gateway flows. GoCommerce's Stripe is a Payment
	// Element (a client secret, not a hosted page) — `checkout('stripe')` returns
	// that secret for a storefront that mounts the element. Affirm is not an
	// engine gateway at all. paymentMethodService never offers these codes,
	// so they are reached only by a storefront that hard-codes one.
	async checkoutStripe(): Promise<never> {
		throw unsupported(
			'checkoutStripe',
			'GoCommerce’s Stripe gateway uses the Payment Element, not a hosted checkout page',
		)
	}
	async checkoutStripeCapture(): Promise<never> {
		throw unsupported('checkoutStripeCapture', 'Stripe confirms payments to the engine by webhook')
	}
	/**
	 * The storefront's generic redirect flow, which it reaches through the code
	 * `PAYPAL`. paymentMethodService puts the store's first hosted-page gateway
	 * — any in REDIRECT_GATEWAYS: PayPal, PayU, Adyen, Paddle and the rest —
	 * under that code, with its own name and a neutral icon, because this is the
	 * one storefront flow that sends a shopper to a URL and back. The shopper
	 * returns to the success page; the gateway's webhook tells the engine the
	 * order is paid. PayPal's webhook is also what captures the approved payment.
	 */
	async checkoutPaypal({ cartId, origin }: { cartId?: string; origin?: string; return_url?: string } = {}) {
		const gateway = await this.redirectGateway()
		if (!gateway) throw unsupported('checkoutPaypal', 'this store has no hosted-page payment gateway switched on')
		const id = cartId || storedCartId() || ''
		const back = origin ? successUrl(origin, id) : undefined
		const result = await this.place(gateway, id, back ? { return_url: back } : {})
		const url = result.payment.client_data?.url
		if (!url) throw new GoCommerceError('The payment page did not open. Please try again.', 502)
		return { redirect_url: url, order_no: result.order.number }
	}

	/**
	 * Nothing to capture: a hosted-page gateway confirms the payment to the
	 * engine by webhook. Answering, rather than throwing, sends the storefront's
	 * process page on to the success page instead of the failure page.
	 */
	async capturePaypalPayment({
		order_no,
	}: { order_no?: string; token?: string; PayerID?: string; storeId?: string } = {}) {
		return { order_no: order_no ?? null, status: 'processing' }
	}

	/**
	 * Cashfree's JavaScript checkout. The engine has already created the Cashfree
	 * order; this hands the storefront the session its modal opens. `order_no` is
	 * the store's number, which the storefront prefers over `order_id`, Cashfree's.
	 *
	 * The return URL is for the one case the modal cannot open, an in-app browser,
	 * when Cashfree sends the shopper back to it instead. Only https is sent: every
	 * Cashfree example is, and a plain-http dev origin should not risk the order.
	 */
	async checkoutCashfree({ cartId, origin }: { cartId?: string; email?: string; origin?: string } = {}) {
		const { id, extras, phone } = await this.storedCheckout(cartId)
		// The engine would create the order, reserving its stock, and only then
		// find that Cashfree cannot be asked without a phone number.
		if (!extras.phone && !phone) throw new GoCommerceError('Add a phone number to pay with Cashfree.', 400)
		const result = await this.place('cashfree', id, origin?.startsWith('https:') ? { return_url: successUrl(origin, id) } : {})
		const data = result.payment.client_data ?? {}
		if (result.payment.kind !== 'client_action' || !data.payment_session_id) {
			throw new GoCommerceError('The payment page did not open. Please try again.', 502)
		}
		cashfreeEnvironment = data.environment
		return {
			order_no: result.order.number,
			payment_session_id: data.payment_session_id,
			order_id: data.order_id,
			environment: data.environment,
		}
	}

	/**
	 * Nothing to capture: the signed webhook tells the engine the order is paid.
	 * The storefront calls this on the server, after Cashfree's modal resolves
	 * with any outcome, so it can neither claim the payment nor, without the
	 * browser's order token, check it. Answering sends the shopper to the success
	 * page; throwing would call a payment that may have gone through failed.
	 */
	async captureCashfreePayment({ order_no }: { order_no?: string } = {}) {
		return { order_no: order_no ?? null, status: 'processing' }
	}
	/**
	 * Part-paid cash on delivery (D297): the order is placed pending and the store's gateway takes
	 * the advance alone. `gateway` says which modal to open, and the rest is what
	 * `checkoutRazorpay` or `checkoutCashfree` answers for its own method, for the advance. The
	 * gateway's webhook confirms the order; its `paymentStatus` stays pending while the cash is due,
	 * and `partialCod.advancePaid` says the advance arrived.
	 */
	async checkoutCodPartial({ cartId, origin }: { cartId?: string; origin?: string } = {}) {
		const { id, extras, phone } = await this.storedCheckout(cartId)
		// The engine picks the gateway, and Cashfree, the first by code, cannot be asked without a
		// phone number; it would find that out after reserving the stock.
		if (!extras.phone && !phone && (await this.listMethods()).methods.some((m) => m.code === 'cashfree')) {
			throw new GoCommerceError('Add a phone number to pay the advance.', 400)
		}
		const result = await this.place('cod_partial', id, origin?.startsWith('https:') ? { return_url: successUrl(origin, id) } : {})
		const data = result.payment.client_data ?? {}
		const order_no = result.order.number
		if (inModal(result.payment) && data.gateway === 'razorpay') {
			return { gateway: 'razorpay' as const, order_no, id: data.razorpay_order_id, key_id: data.key_id, amount: Number(data.amount), currency: data.currency }
		}
		if (result.payment.kind === 'client_action' && data.gateway === 'cashfree' && data.payment_session_id) {
			cashfreeEnvironment = data.environment
			return { gateway: 'cashfree' as const, order_no, payment_session_id: data.payment_session_id, order_id: data.order_id, environment: data.environment }
		}
		throw new GoCommerceError('The payment for the advance did not open. Please try again.', 502)
	}

	/**
	 * PhonePe's PayPage, a hosted-page gateway like PayPal's. kitcommerce-core sends
	 * the code `PHONEPE` here rather than through `checkout(engineCode)`, and reads
	 * `redirectUrl`. The engine needs a page to send the shopper back to, and adds
	 * `merchant_order_id` to it; the webhook tells the engine the order is paid,
	 * and reading the order back from this browser asks PhonePe too.
	 */
	async checkoutPhonepe({ cartId, origin }: { cartId?: string; email?: string; phone?: string; origin?: string } = {}) {
		// The engine would create the order, reserving its stock, and only then refuse it.
		if (!origin) throw new GoCommerceError('The PhonePe page did not open. Please try again.', 400)
		const id = cartId || storedCartId() || ''
		const result = await this.place('phonepe', id, { return_url: successUrl(origin, id) })
		const url = result.payment.client_data?.url
		if (!url) throw new GoCommerceError('The payment page did not open. Please try again.', 502)
		return { redirectUrl: url, redirect_url: url, order_no: result.order.number }
	}
	async createAffirmPayOrder(): Promise<never> {
		throw unsupported('createAffirmPayOrder', 'the engine has no Affirm gateway')
	}
	async confirmAffirmOrder(): Promise<never> {
		throw unsupported('confirmAffirmOrder', 'the engine has no Affirm gateway')
	}
	async cancelAffirmOrder(): Promise<never> {
		throw unsupported('cancelAffirmOrder', 'the engine has no Affirm gateway')
	}
	async checkoutPOS(): Promise<never> {
		throw unsupported('checkoutPOS', 'point-of-sale orders are placed from the admin panel')
	}

	/**
	 * Any payment method the engine has switched on, by its engine code —
	 * `cod`, `stripe`, `razorpay`, `adyen`, `paddle`, `helcim`… For a storefront
	 * that drives the payment itself: the answer says what to do next.
	 *
	 * - `kind: 'none'` — nothing to pay now (cash on delivery).
	 * - `kind: 'client_action'` — mount the gateway's own widget with
	 *   `clientData`: Stripe's Payment Element takes `clientSecret`, Razorpay's
	 *   modal `razorpay_order_id` and `key_id`, Helcim's `checkout_token`.
	 * - `kind: 'redirect'` — send the shopper to `redirectUrl`; `returnUrl` is
	 *   where the gateway brings them back.
	 *
	 * Either way the gateway's webhook tells the engine when the money arrives;
	 * read `orderService.getOrder(orderNo).paymentStatus` to see it.
	 */
	async checkout(
		code: string,
		{
			cartId,
			returnUrl,
			paymentData,
			metadata,
		}: {
			cartId?: string
			returnUrl?: string
			paymentData?: Record<string, string>
			metadata?: Record<string, unknown>
		} = {},
	) {
		const result = await this.place(String(code).toLowerCase(), cartId, {
			...(returnUrl ? { return_url: returnUrl } : {}),
			...(paymentData ? { payment_data: paymentData } : {}),
			...(metadata ? { metadata } : {}),
		})
		return toCheckoutResult(result)
	}

	/**
	 * Every payment method the engine has switched on, by engine code and name — drivable here or not.
	 * With a cart (the browser's own by default) the engine is told the basket and the delivery
	 * address, so it leaves out a method whose gateway would refuse them, such as a pay-later plan
	 * outside its order limits. Asked fresh each time: the answer belongs to that cart, now.
	 */
	async listMethods({ cartId }: { cartId?: string } = {}) {
		const options = await methodsFor((path, req) => this.data(path, req), cartId || storedCartId())
		return { methods: options.methods ?? [], currency: options.currency }
	}

	/**
	 * Braintree's Drop-in (it has no hosted page): the engine places the order and answers the
	 * Drop-in's client token and the reference its charge route takes. The storefront mounts the
	 * Drop-in with `clientToken`, then hands the nonce it gets to `chargeBraintree`.
	 */
	async checkoutBraintree({ cartId }: { cartId?: string } = {}) {
		const result = await this.place('braintree', cartId)
		const data = result.payment.client_data ?? {}
		if (result.payment.kind !== 'client_action' || !data.client_token || !result.payment.reference) {
			throw new GoCommerceError('The card form did not open. Please try again.', 502)
		}
		return {
			order_no: result.order.number,
			orderNo: result.order.number,
			clientToken: data.client_token,
			reference: result.payment.reference,
			mode: data.mode ?? null,
		}
	}

	/**
	 * Charges the card the shopper entered in Braintree's Drop-in. The engine charges the order's
	 * total and records it from Braintree's own answer; a declined card is a 402 whose message says
	 * why. Sent to the route by its path, not the absolute `charge_url` in the intent, so the call
	 * goes through this connector's engine address with the store's header, as every other does.
	 */
	async chargeBraintree({ reference, nonce }: { reference: string; nonce: string }) {
		if (!reference || !nonce) throw new GoCommerceError('Enter your card details to pay.', 400)
		const out = await this.data<{ order: string; payment_status: string }>(
			`/x/payments-braintree/charges/${encodeURIComponent(reference)}`,
			{ method: 'POST', body: { payment_method_nonce: nonce } },
		)
		return { orderNo: out.order, order_no: out.order, paymentStatus: out.payment_status }
	}

	/**
	 * What checkout would charge for the cart now, by the storefront's method
	 * code (`COD`, `COD_PARTIAL`, `RAZORPAY`, `CASHFREE`, `PAYPAL`) or none yet (D185). Null until the
	 * address step has stored an address, and null from an engine before D185.
	 *
	 * A refusal is checkout's own: the same GoCommerceError, with the same
	 * message, that placing the order would raise now. For `COD_PARTIAL` that
	 * includes 422 `partial_cod_unavailable`, for a basket it cannot take (D297).
	 */
	async getQuote({ cartId, method = '' }: { cartId?: string; method?: string } = {}) {
		const id = cartId || storedCartId()
		// Its order is placed, so the engine would refuse to quote the cart; the total stands.
		const kept = id ? cartExtras(id) : {}
		if (!id || !(kept.shippingAddress || kept.pickup) || kept.attempt?.placed) return null
		const { extras, email, address, currency } = await this.storedCheckout(id)
		const code = method.toLowerCase() === 'paypal' ? await this.redirectGateway() : engineCodeOf(method)
		try {
			const fields = {
				cart: id,
				country: address?.country || undefined,
				state: address?.state || undefined,
				postcode: address?.postal_code || undefined,
				pickup: extras.pickup ? true : undefined,
				gift_wrap: extras.giftWrap ? true : undefined,
				store_credit_minor: extras.storeCredit ? toMinor(extras.storeCredit, currency) : undefined,
				points: extras.points || undefined,
				shipping_rate_id: !extras.pickup && extras.shippingRateId ? Number(extras.shippingRateId) : undefined,
				method: code || undefined,
				email: email || undefined,
			}
			// In the body, so the shopper's email and PIN code are not written into
			// every proxy's access log on the way. An engine from before the POST
			// form is asked the old way: it reads the POST as a payment method
			// named "quote" (404), or an API-only one refuses the method (405).
			let quote: CheckoutQuote
			try {
				quote = await this.data<CheckoutQuote>('/api/checkout/quote', { method: 'POST', body: fields })
			} catch (err) {
				const older =
					err instanceof GoCommerceError &&
					(err.status === 405 || (err.status === 404 && (err.message.includes('payment method named "quote"') || err.message.startsWith('no route for '))))
				if (!older) throw err
				const { pickup, gift_wrap, ...rest } = fields
				quote = await this.data<CheckoutQuote>('/api/checkout/quote', {
					query: { ...rest, ...(pickup ? { pickup: '1' } : {}), ...(gift_wrap ? { gift_wrap: '1' } : {}) },
				})
			}
			return toCheckoutQuote(quote)
		} catch (err) {
			if (err instanceof GoCommerceError && (err.status === 405 || (err.status === 404 && err.message.startsWith('no route for ')))) {
				return null
			}
			throw err
		}
	}

	/**
	 * The total on screen as the shopper confirms, from getQuote, or null when nothing was quoted
	 * (D185). Every order placed for the cart then carries it, and checkout refuses one whose own
	 * total differs instead of charging it: `onChange` gets checkout's figures now and the sentence
	 * the placing call fails with.
	 */
	expectTotal({
		cartId,
		total,
		onChange,
	}: {
		cartId?: string
		total?: number | null
		onChange?: Expected['onChange']
	}) {
		const id = cartId || storedCartId()
		if (!id) return
		if (typeof total === 'number') this.expected.set(id, { total, onChange })
		else this.expected.delete(id)
	}

	private async storedCheckout(cartId?: string) {
		const id = cartId || storedCartId()
		if (!id) throw new GoCommerceError('Your bag is empty.', 400)
		const extras = cartExtras(id)
		const ship = extras.shippingAddress
		// Collecting from the shop needs only a name, phone and email, which the address step
		// keeps on the same record without a street (D271).
		if (!ship && !extras.pickup) throw new GoCommerceError('Add a delivery address first.', 400)
		const cart = await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}`)
		const email = cart.email || (ship?.email ? String(ship.email) : '')
		const full = toEngineAddress(ship ?? {})
		// A pickup sends no address: with none the engine taxes at the shop's own country.
		const address = extras.pickup ? undefined : full
		return { id, extras, email, address, name: full.name, phone: full.phone, currency: cart.currency }
	}

	/** What checkout and its quote are told about collecting from the shop and the store's questions (D271). */
	private static choices(extras: ReturnType<typeof cartExtras>, currency: string) {
		const answers = Object.fromEntries(
			Object.entries(extras.answers ?? {})
				.map(([q, a]) => [q, String(a ?? '').trim()])
				.filter(([, a]) => a),
		)
		return {
			...(extras.pickup ? { pickup: true } : {}),
			...(extras.giftWrap ? { gift_wrap: true } : {}),
			...(extras.storeCredit ? { store_credit_minor: toMinor(extras.storeCredit, currency) } : {}),
			...(extras.points ? { points: extras.points } : {}),
			...(extras.deliverySlot && !extras.pickup
				? { delivery_slot: { date: extras.deliverySlot.date, window: extras.deliverySlot.window } }
				: {}),
			...(Object.keys(answers).length ? { answers } : {}),
		}
	}

	private async redirectGateway(): Promise<string | undefined> {
		const { methods } = await this.listMethods()
		return methods.find(redirects)?.code
	}

	/**
	 * One checkout attempt.
	 *
	 * The Idempotency-Key is kept with the cart and reused while the request is
	 * the same, because a payment gateway that fails after the engine has
	 * created the order leaves the cart converted: only a retry under the same
	 * key resumes that order, and without one the shopper is stuck. A changed
	 * request — a different address, a different method — gets a new key, since
	 * the engine refuses a key replayed with a different body.
	 *
	 * A gateway's modal keeps the key after the order is placed, along with exactly
	 * what placed it. The cart is converted by then, so a shopper who closes the
	 * window can pay again only under this key, and the engine then reopens the same
	 * gateway order rather than risk a second charge on a new one (D232).
	 */
	private async place(
		code: string,
		cartId?: string,
		extra: { return_url?: string; payment_data?: Record<string, string>; metadata?: Record<string, unknown> } = {},
	): Promise<CheckoutResult> {
		const { id, extras, email, address, name, phone, currency } = await this.storedCheckout(cartId)
		if (!email) throw new GoCommerceError('Add an email address so we can send your receipt.', 400)
		const body = {
			cart_id: id,
			email,
			...(extras.phone || phone ? { phone: String(extras.phone || phone) } : {}),
			...(name ? { name } : {}),
			...(address ? { address } : {}),
			...(!extras.pickup && extras.shippingRateId ? { shipping_rate_id: Number(extras.shippingRateId) } : {}),
			...CheckoutService.choices(extras, currency),
			...extra,
		}
		const serialised = JSON.stringify(body)
		const retry = extras.attempt?.body === `${code}:${serialised}`
		const key = retry ? extras.attempt!.key : newKey()
		const placed = retry ? extras.attempt?.placed : undefined
		// Where Meta's pixel ran (metaBrowser) is not part of what makes a retry the same
		// request: the shopper can accept the cookie banner, or Meta set _fbc, between a failed
		// attempt and the next. A retry sends the first attempt's, since the engine refuses a key
		// replayed with a different body.
		const meta = retry ? extras.attempt?.meta : metaBrowser()
		// Where the shopper came from (D168), held the same way: a retry sends what the first attempt did.
		const attribution = retry ? extras.attempt?.attribution : landingAttribution()
		// The shopper's cookie choice, held with the browser block it decides about: a retry sends the
		// first attempt's pair, so the engine never sees a pixel's cookies under a later answer.
		const consent = retry ? extras.attempt?.consent : shopperConsent()
		if (!placed) {
			saveCartExtras(id, {
				attempt: {
					key,
					body: `${code}:${serialised}`,
					...(meta ? { meta } : {}),
					...(attribution ? { attribution } : {}),
					...(consent ? { consent } : {}),
				},
			})
		}
		// The table rides on every method here, gateways included, which core calls with a cart alone (D573).
		const metadata = {
			...(extras.table ? { table: extras.table } : {}),
			...extra.metadata,
			...(meta ? { meta_capi: meta } : {}),
			...(attribution ? { attribution } : {}),
			// Every method, as the table: the engine keeps meta_capi, and sends a server-side
			// purchase, only under consent.ad_storage "granted".
			...(consent ? { consent } : {}),
		}

		const expected = this.expected.get(id)

		const sent = placed ?? {
			...(Object.keys(metadata).length ? { ...body, metadata } : body),
			...(expected ? { quoted_total_minor: toMinor(expected.total, currency) } : {}),
		}
		// A signed-in shopper's session goes along, so a store with guest checkout off
		// (D340) takes their order; a guest sends none and that store answers
		// 401 sign_in_required, thrown like any other refusal.
		const result = await this.data<CheckoutResult>(`/api/checkout/${encodeURIComponent(code)}`, {
			method: 'POST',
			body: sent,
			headers: { 'Idempotency-Key': key, ...sessionHeaders() },
		}).catch((err: unknown) => {
			if (keyAlreadyUsed(err)) {
				throw new GoCommerceError('This order was already placed in another tab. Check that tab for its confirmation.', 400, err.code)
			}
			const now = movedTotal(err)
			if (!expected || !now) throw err
			const message = `Your total changed to ${shopperAmount(now.total, currency)}. Check the new total and confirm again.`
			expected.onChange?.(now, message)
			throw new GoCommerceError(message, 409, 'total_changed', now)
		})

		// The access token is returned once; a replayed response leaves it out,
		// so a replay must not overwrite the one already kept.
		if (result.order.access_token) {
			rememberOrder({
				number: result.order.number,
				token: result.order.access_token,
				cartId: id,
				reference: result.payment.client_data?.razorpay_order_id ?? result.payment.reference,
				provider: result.payment.provider || code,
				...verifyPath(result.payment.client_data?.verify_url),
			})
			// A signed-in shopper's order joins their account. The engine never
			// links an order by email, so this call is the only way it appears
			// under "My orders".
			if (signedIn()) {
				await this.engine('/x/identity/me/orders', {
					method: 'POST',
					body: { number: result.order.number, token: result.order.access_token },
					auth: true,
				}).catch(() => undefined)
			}
		} else if (result.payment.reference) {
			// A replay answers no token, and a gateway that reopens a payment may answer a new one: the
			// return page must ask about the payment the shopper was just sent to.
			notePayment(result.order.number, {
				reference: result.payment.client_data?.razorpay_order_id ?? result.payment.reference,
				provider: result.payment.provider || code,
				...verifyPath(result.payment.client_data?.verify_url),
			})
		}
		const reopenable = inModal(result.payment)
		saveCartExtras(id, { attempt: reopenable ? { key, body: `${code}:${serialised}`, placed: sent } : null })
		if (reopenable && result.order.payment_status === 'paid') {
			throw new GoCommerceError(`Order ${result.order.number} is already paid, so there is nothing more to pay.`, 409, 'already_paid')
		}
		return result
	}
}

/**
 * Whether the answer opens in the gateway's own window on this page. Razorpay with Hosted Checkout
 * on answers `redirect` with no page address, only its order: that order opens in Razorpay's window
 * just the same, so a store with the setting on can still take payments.
 */
function inModal(payment: { kind: string; client_data?: Record<string, any> | null }) {
	return payment.kind === 'client_action' || (payment.kind === 'redirect' && !!payment.client_data?.razorpay_order_id)
}

/**
 * The engine's gateways that take payment on their own hosted page: their checkout answers
 * `kind: 'redirect'` with the page's address (read from each ext/payments-* package's Initiate).
 * An engine that names a method's kind in GET /api/checkout is believed over this list (see
 * `redirects`), so a gateway added there later needs no change here.
 */
export const REDIRECT_GATEWAYS = new Set([
	'paypal',
	'adyen',
	'paddle',
	'lemonsqueezy',
	'creem',
	'hyperswitch',
	'revenuecat',
	'paystack',
	'flutterwave',
	'payu',
	'ccavenue',
	'instamojo',
	'paytm',
	'clover',
	// kitcommerce-core sends the code PHONEPE to checkoutPhonepe, which places it the same way.
	'phonepe',
	'mollie',
	'square',
	'authorizenet',
	'checkoutcom',
	'mercadopago',
	'xendit',
	'easebuzz',
	'tap',
	'paytabs',
	'klarna',
	'afterpay',
	'affirm',
	'zip',
	'tabby',
	'tamara',
	'simpl',
])

/**
 * Methods that never take the redirect flow, whatever the engine calls their answer: cash and the
 * shop's own methods, the gateways with a modal of their own here (Razorpay, Cashfree), and those a
 * storefront mounts on its own page (Stripe's Checkout, Braintree's Drop-in, Helcim's form).
 */
const OWN_FLOW = new Set(['cod', 'cod_partial', 'upi', 'pay_at_shop', 'razorpay', 'cashfree', 'stripe', 'braintree', 'helcim'])

/**
 * Whether a method from GET /api/checkout is a hosted-page gateway: the engine's own word when it
 * gives one (`kind`, as its checkout answers), else the list above.
 */
export function redirects(m: { code: string; kind?: string }): boolean {
	if (OWN_FLOW.has(m.code)) return false
	return m.kind ? m.kind === 'redirect' : REDIRECT_GATEWAYS.has(m.code)
}

/**
 * The codes kitcommerce-core's PaymentModule sends down a flow of its own before it looks at
 * `redirects` (its Stripe, Affirm and direct pay-later branches, and the modals). A hosted-page
 * gateway whose upper-cased code is one of them is listed as `<CODE>_CHECKOUT` instead, or core
 * would send the engine's Klarna to Stripe.
 */
const CORE_CODES = new Set([
	'KLARNA',
	'AFTERPAY',
	'AFTERPAY_CLEARPAY',
	'STRIPE',
	'APPLE_PAY',
	'APPLEPAY',
	'STRIPE_APPLE_PAY',
	'AFFIRMPAY',
	'AFFIRM_PAY',
	'KLARNA_PAY',
	'AFTERPAY_PAY',
	'SNAP_PAY',
	'SHOP_PAY',
	'PROGRESSIVE_PAY',
	'RAZORPAY',
	'CASHFREE',
	'COD',
	'PAYPAL',
])
const CLEAR = '_CHECKOUT'

/** The storefront's code for a hosted-page gateway. */
export const storefrontCode = (engineCode: string): string => {
	const up = engineCode.toUpperCase()
	return CORE_CODES.has(up) ? up + CLEAR : up
}

/** The engine's code for a storefront code, which the quote asks by. */
export const engineCodeOf = (code: string): string => {
	const up = code.toUpperCase()
	const base = up.endsWith(CLEAR) ? up.slice(0, -CLEAR.length) : ''
	return (CORE_CODES.has(base) ? base : up).toLowerCase()
}

type Methods = Omit<CheckoutOptions, 'methods'> & { methods: CheckoutOptions['methods'] | null }
type Ask = (path: string, req?: { query?: Record<string, string | undefined> }) => Promise<unknown>

/**
 * What GET /api/checkout is told so the engine can leave out a method this basket or address
 * cannot use: the cart, and the delivery address's country, state and PIN code. An engine that
 * does not filter ignores them. No cart, nothing.
 */
export function methodsQuery(cartId: string | null | undefined) {
	if (!cartId) return undefined
	const ship = cartExtras(cartId).shippingAddress
	const country = String(ship?.countryCode || ship?.country || '').toUpperCase()
	return {
		cart: cartId,
		country: country || undefined,
		state: ship?.state ? String(ship.state) : undefined,
		postcode: ship?.zip ? String(ship.zip).trim() : undefined,
	}
}

/**
 * The payment methods for a cart, asked for that cart. A cart the engine cannot find (gone, or
 * another store's) is answered with the store's methods, as before it took a cart at all.
 */
export async function methodsFor(ask: Ask, cartId: string | null | undefined): Promise<Methods> {
	const query = methodsQuery(cartId)
	if (!query) return (await ask('/api/checkout')) as Methods
	try {
		return (await ask('/api/checkout', { query })) as Methods
	} catch (err) {
		if (err instanceof GoCommerceError && (err.status === 404 || err.status === 400)) return (await ask('/api/checkout')) as Methods
		throw err
	}
}

/**
 * The return page's check, when the engine names it in the checkout's answer (`verify_url`). Only
 * an engine module's own route is kept, as a path, so it is asked through this connector's address.
 */
function verifyPath(url: string | undefined): { verify?: string } {
	if (!url) return {}
	try {
		const u = new URL(url, 'http://engine.invalid')
		return u.pathname.startsWith('/x/') ? { verify: u.pathname + u.search } : {}
	} catch {
		return {}
	}
}

/**
 * Whether the Cashfree session last opened here is a sandbox one. The storefront
 * picks the SDK's mode from the listed method's `isTest`, not from what
 * checkoutCashfree returns, and the engine names the environment only there, so
 * paymentMethodService exposes this as a getter that the storefront reads after
 * the call. A session opened in the wrong mode fails. Production, the engine's
 * default, until told otherwise.
 *
 * ponytail: its limit is that it works only because Svelte's $state proxy leaves
 * accessors alone, and only for a storefront that reads `isTest` after the call.
 * Drop it when @misiki/kitcommerce-core's use-payment reads `cf.environment`.
 */
let cashfreeEnvironment: string | undefined
export const cashfreeIsTest = () => cashfreeEnvironment === 'sandbox'

const successUrl = (origin: string, cartId: string) =>
	`${origin.replace(/\/+$/, '')}/checkout/success?cart_id=${encodeURIComponent(cartId)}`

const unsupported = (method: string, why: string) => new NotSupportedError('CheckoutService', method, why)

type Expected = { total: number; onChange?: (quote: ReturnType<typeof toCheckoutQuote>, message: string) => void }

// The engine stores a key only with the order it placed, so a key it calls used was spent by a tab
// that showed another total.
function keyAlreadyUsed(err: unknown): err is GoCommerceError {
	return err instanceof GoCommerceError && err.status === 400 && err.message.includes('Idempotency-Key was already used')
}

function movedTotal(err: unknown) {
	if (!(err instanceof GoCommerceError) || err.code !== 'total_changed') return null
	const now = err.details as CheckoutQuote | null
	// A total of nothing is a real one: a gift card can cover the order (D250).
	return now?.total != null ? toCheckoutQuote(now) : null
}

function shopperAmount(amount: number, currency: string): string {
	return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', {
		style: 'currency',
		currency,
		...(Number.isInteger(amount) ? { minimumFractionDigits: 0 } : {}),
	}).format(amount)
}

function newKey(): string {
	const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
	if (c?.randomUUID) return c.randomUUID()
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}

export const checkoutService = new CheckoutService()
