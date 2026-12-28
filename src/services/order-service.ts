import type { CheckoutResult, CodeSent, DigitalDownload, Order, OrderFileRecord, OrderMessage, OrderMessages, Product, ReplacementRequest } from '../engine'
import { GoCommerceError, NotSupportedError } from '../errors'
import { toCheckoutResult, toOrder, toOrderMessage, toReplacementRequest } from '../map'
import { toMajor } from '../money'
import { inBrowser, placedOrder, placedOrderForCart, rememberOrder, signedIn } from '../browser'
import { BaseService, emptyPage, mediaUrl, toPage } from './base.service'
import { StoreFacts } from './facts'
import { toOrderFile } from './order-file-service'

/**
 * The gateways whose webhook a store sets up by hand, so it can be missing. An order still pending
 * is later cancelled with no word to the gateway, and a paid one would go with it, so reading an
 * order this browser placed asks the gateway too. The engine limits how often it passes that on.
 * PayPal's route also captures a payment the shopper approved, which is the webhook's job otherwise,
 * and so do the pay-later gateways' `complete` routes (Klarna, Afterpay, Affirm, Zip).
 *
 * Each takes the checkout's own `reference`, kept with the order: every one of these packages
 * answers its checkout with the id its route asks for. An engine that names the route in the
 * checkout's answer (`client_data.verify_url`) is followed instead, so a gateway added there later
 * needs no entry here. Easebuzz and PayTabs post the shopper back to the engine itself, which checks
 * the payment before sending them on, so there is nothing for the page to ask.
 */
const VERIFY: Record<string, (reference: string, back: URLSearchParams | null) => string> = {
	paystack: (r) => `/x/payments-paystack/transactions/${r}/verify`,
	flutterwave: (r) => `/x/payments-flutterwave/transactions/${r}/verify`,
	cashfree: (r) => `/x/payments-cashfree/orders/${r}/verify`,
	phonepe: (r) => `/x/payments-phonepe/orders/${r}/verify`,
	paypal: (r) => `/x/payments-paypal/orders/${r}/capture`,
	mollie: (r) => `/x/payments-mollie/payments/${r}/verify`,
	square: (r) => `/x/payments-square/orders/${r}/verify`,
	authorizenet: (r) => `/x/payments-authorizenet/payments/${r}/verify`,
	checkoutcom: (r) => `/x/payments-checkoutcom/sessions/${r}/verify`,
	mercadopago: (r) => `/x/payments-mercadopago/preferences/${r}/verify`,
	xendit: (r) => `/x/payments-xendit/invoices/${r}/verify`,
	tap: (r) => `/x/payments-tap/charges/${r}/verify`,
	tabby: (r) => `/x/payments-tabby/payments/${r}/verify`,
	tamara: (r) => `/x/payments-tamara/orders/${r}/verify`,
	simpl: (r) => `/x/payments-simpl/transactions/${r}/verify`,
	klarna: (r) => `/x/payments-klarna/sessions/${r}/complete`,
	// A shopper who backed out comes back with status=CANCELLED, which tells the engine not to capture.
	afterpay: (r, back) => {
		const status = back && back.get('orderToken') === decodeURIComponent(r) ? back.get('status') : null
		return `/x/payments-afterpay/checkouts/${r}/complete${status ? `?status=${encodeURIComponent(status)}` : ''}`
	},
	affirm: (r) => `/x/payments-affirm/checkouts/${r}/complete`,
	zip: (r) => `/x/payments-zip/checkouts/${r}/complete`,
}

/** The page's own query, which some gateways add to on the way back; none on the server. */
const returnQuery = (): URLSearchParams | null => {
	const search = (globalThis as { window?: { location?: { search?: string } } }).window?.location?.search
	return typeof search === 'string' ? new URLSearchParams(search) : null
}

/**
 * Orders, read back two ways.
 *
 * A guest's order is read with the access token checkout returned, which this
 * connector kept in the browser that placed it (`GET /api/orders/{n}?token=`).
 * A signed-in shopper's orders are the ones joined to their account
 * (ext/identity's `/me/orders`). There is no third way: an order list that
 * answered without either would be every order in the shop.
 */
export class OrderService extends BaseService {
	private readonly facts = new StoreFacts(this._fetch)

	/**
	 * The order-success page's lookup, by the number and cart in its URL.
	 *
	 * It runs on the server, where neither the token nor the session exists —
	 * they live in the shopper's browser — so there it answers nothing and the
	 * page says the details are not available yet. In the browser it answers
	 * the order. Inventing a server-side credential from the cart token in the
	 * URL would make that URL, which lands in history and referrers, a key to
	 * the shopper's address.
	 */
	async listOrdersByParent({ orderNo, cartId }: { orderNo?: string; cartId?: string } = {}) {
		const number = clean(orderNo) ?? (clean(cartId) ? placedOrderForCart(clean(cartId) as string)?.number : undefined)
		if (!number) return { data: [] }
		try {
			return { data: [await this.getOrder(number)] }
		} catch (err) {
			if (err instanceof GoCommerceError && (err.status === 404 || err.status === 401)) return { data: [] }
			throw err
		}
	}

	/** The signed-in shopper's orders, newest claim first. */
	async list({ page = 1, limit = 20 }: { page?: number; limit?: number; q?: string; sort?: string } = {}) {
		const env = await this.engine<Order[] | null>('/x/identity/me/orders', { query: { page, limit }, auth: true })
		return toPage(env, toOrder)
	}

	/** One order by number: the account's when signed in, otherwise one this browser placed. */
	async getOrder(number: string) {
		const kept = placedOrder(number)
		if (kept) {
			const read = () => this.data<Order>(`/api/orders/${encodeURIComponent(number)}`, { query: { token: kept.token } })
			const order = await read()
			// A part-paid order's advance is its gateway's to check, and once it is in there is nothing
			// left online (D297); its payment_status stays pending while the cash is due.
			const part = order.partial_cod
			const gateway = part?.gateway ?? order.payment_provider
			// The engine's own route for this payment, while the order is still the one it was named for.
			const named = kept.verify && !part && (!kept.provider || kept.provider === gateway) ? kept.verify : undefined
			const route = VERIFY[gateway]
			const verify = named ? () => named : route ? (r: string) => route(r, returnQuery()) : undefined
			if (!verify || !(kept.reference || named) || !['pending', 'failed'].includes(order.payment_status) || part?.advance_paid) {
				return this.withInvoice(await this.withReturnOffer(order), kept.token)
			}
			// A failed check leaves the order as it read; the webhook may still settle it.
			const checked = await this.data<{ payment_status: string; advance_paid?: string }>(verify(encodeURIComponent(kept.reference ?? '')), {
				method: 'POST',
			}).catch(() => null)
			const moved = checked && (checked.payment_status !== order.payment_status || (part && checked.advance_paid === 'true'))
			return this.withInvoice(await this.withReturnOffer(moved ? await read() : order), kept.token)
		}
		if (signedIn()) {
			const order = await this.data<Order>(`/x/identity/me/orders/${encodeURIComponent(number)}`, { auth: true })
			return this.withInvoice(order, order.access_token)
		}
		throw new GoCommerceError(
			inBrowser() ? 'Sign in to see this order, or open it from the browser that placed it.' : 'order not found',
			404,
			'not_found',
		)
	}

	/**
	 * A kept order with the account's return offer (D335). The engine's guest read never carries
	 * `replacement`, which only the account's read attaches, and asking needs the account anyway; so a
	 * signed-in shopper who opens an order this browser placed would never see "Request a return".
	 * Signed out, or an order this account does not hold, it is the token's copy as it was.
	 */
	private async withReturnOffer(order: Order): Promise<Order> {
		if (order.replacement || !signedIn()) return order
		const mine = await this.data<Order>(`/x/identity/me/orders/${encodeURIComponent(order.number)}`, { auth: true }).catch(() => null)
		return mine?.replacement ? { ...order, replacement: mine.replacement } : order
	}

	/**
	 * The order with a link to its invoice, once one has been issued. Issued on payment by a module a
	 * store may not have, so an unpaid order is not asked about and any answer but the invoice is none.
	 */
	private async withInvoice(order: Order, token?: string) {
		const mapped = toOrder(order)
		const unpaid = ['pending', 'failed'].includes(order.payment_status) && !order.partial_cod?.advance_paid
		const files = token ? this.files(order.number, token) : Promise.resolve(null)
		if (!token || unpaid) return { ...mapped, downloads: null, files: await files }
		const path = `/x/invoices/${encodeURIComponent(order.number)}`
		const [issued, downloads] = await Promise.all([
			this.data(path, { query: { token } }).then(
				() => true,
				() => false,
			),
			this.downloads(order.number, token),
		])
		const invoiceLink = issued ? this.engineURL(path, { token, ...(this.store ? { store: this.store } : {}) }) : null
		return { ...mapped, invoiceLink, downloads, files: await files }
	}

	/**
	 * The files the shopper sent with the order (ext/order-files, D444), each with a link that opens
	 * it and one that saves it, or null from a store without the module. The links carry the order's
	 * key, as the invoice link does: they are for this shopper's own page, never for sharing.
	 */
	private async files(number: string, token: string) {
		const res = await this.data<{ files: OrderFileRecord[] | null }>(`/x/order-files/orders/${encodeURIComponent(number)}`, {
			query: { token },
		}).catch(() => null)
		if (!res) return null
		const store = this.store ? { store: this.store } : {}
		return (res.files ?? []).map((f) => {
			const path = `/x/order-files/orders/${encodeURIComponent(number)}/files/${f.id}`
			return {
				...toOrderFile(f),
				url: this.engineURL(path, { token, ...store }),
				downloadUrl: this.engineURL(path, { token, download: '1', ...store }),
			}
		})
	}

	/**
	 * The order's files to download once it is paid (ext/digital, D254), or null from a store
	 * without the module. Each says whether it can still be had; the link itself is made on click
	 * by `downloadLink`, because a link lasts minutes.
	 */
	private async downloads(number: string, token: string) {
		const res = await this.data<{ downloads: DigitalDownload[] | null }>(
			`/x/digital/orders/${encodeURIComponent(number)}`,
			{ query: { token } },
		).catch(() => null)
		if (!res) return null
		return (res.downloads ?? []).map((d) => ({
			id: String(d.id),
			title: d.title,
			filename: d.filename,
			size: d.size_bytes,
			lineId: String(d.order_line_id),
			downloads: d.downloads,
			/** The same count as `downloads`, under the name "X of N used" reads (D453). */
			used: d.downloads,
			limit: d.download_limit,
			expiresAt: d.expires_at,
			status: d.status,
		}))
	}

	/**
	 * A fresh link to one download of an order, valid for minutes: the URL to send the browser to.
	 * The order's key is the one this browser holds (placed here, or opened from its email) or the
	 * signed-in account's. A refusal is a GoCommerceError carrying the engine's sentence — the limit
	 * reached, the days run out, the order refunded — which is worth showing as it is.
	 */
	async downloadLink({ orderNo, id }: { orderNo: string; id: string }) {
		const number = orderNo.trim()
		const token = await this.orderToken(number)
		if (!token) throw new GoCommerceError('Open this order again to download its files.', 404, 'not_found')
		const res = await this.data<{ url: string; expires_at: string }>(
			`/x/digital/orders/${encodeURIComponent(number)}/downloads/${encodeURIComponent(id)}`,
			{ method: 'POST', query: { token } },
		)
		return { url: this.engineURL(res.url, this.store ? { store: this.store } : undefined), expiresAt: res.expires_at }
	}

	/**
	 * An order's message threads (D448): the store's first, then one per seller with lines on it,
	 * each oldest message first. Null when the store has messages switched off, the order's key is
	 * not in this browser, or the engine predates them, so the page shows no Messages section.
	 */
	async listMessages({ orderNo }: { orderNo: string }) {
		const number = orderNo.trim()
		if (!number || !(await this.facts.pluginOn('order-messages'))) return null
		const token = await this.orderToken(number).catch(() => undefined)
		if (!token) return null
		const res = await this.data<OrderMessages>(`/api/orders/${encodeURIComponent(number)}/messages`, {
			query: { token },
		}).catch(() => null)
		if (!res?.enabled) return null
		return (res.threads ?? []).map((t) => ({
			sellerId: t.vendor_id === null ? null : String(t.vendor_id),
			name: t.name,
			messages: (t.messages ?? []).map((m) => toOrderMessage(m, (key) => this.messageFileUrl(number, key, token))),
		}))
	}

	/**
	 * Writes a message on an order's thread: the store's when `sellerId` is empty, else that
	 * seller's. Up to three photos (JPEG, PNG, WebP) or PDFs of 5 MB each. A refusal is a
	 * GoCommerceError with the engine's status: 409 messages off, 413 a file too large, 415 a file
	 * of another kind, 429 too many messages.
	 */
	async postMessage({
		orderNo,
		body = '',
		sellerId,
		files = [],
	}: {
		orderNo: string
		body?: string
		sellerId?: string | null
		files?: Blob[]
	}) {
		const number = orderNo.trim()
		const token = await this.orderToken(number)
		if (!token) throw new GoCommerceError('Open this order again to send a message.', 404, 'not_found')
		const form = new FormData()
		form.set('token', token)
		form.set('body', body.trim())
		if (sellerId) form.set('vendor_id', sellerId)
		for (const f of files) form.append('files', f, (f as File).name || 'file')
		const m = await this.data<OrderMessage>(`/api/orders/${encodeURIComponent(number)}/messages`, {
			method: 'POST',
			body: form,
		})
		return toOrderMessage(m, (key) => this.messageFileUrl(number, key, token))
	}

	/** Where an attachment on an order's messages opens, through the order's key. */
	messageFileUrl(orderNo: string, key: string, token: string) {
		return this.engineURL(`/api/orders/${encodeURIComponent(orderNo)}/messages/files/${encodeURIComponent(key)}`, {
			token,
			...(this.store ? { store: this.store } : {}),
		})
	}

	/**
	 * Records the 12-digit UPI reference (UTR) a shopper paid a Pay by UPI order with (D277), so the
	 * store can find the payment in its bank app and mark the order paid. It can be sent again to
	 * correct it until then. Answers the order as `getOrder` does; a refusal is a GoCommerceError with
	 * the engine's sentence (not 12 digits, already paid), which is worth showing as it is.
	 */
	async submitUpiReference({ orderNo, reference }: { orderNo: string; reference: string }) {
		const number = orderNo.trim()
		const token = await this.orderToken(number)
		if (!token) throw new GoCommerceError('Open this order again to enter its UPI reference.', 404, 'not_found')
		const order = await this.data<Order>(`/api/orders/${encodeURIComponent(number)}/upi-reference`, {
			method: 'POST',
			body: { token, reference: String(reference).trim() },
		})
		return { ...toOrder(order), downloads: null }
	}

	/**
	 * Asks for items on a delivered order to be replaced (D335), as the signed-in shopper: the account
	 * is the proof the order is theirs, so a guest is refused. `lines` name order line ids from
	 * `lineItems[].id`. Answers the request as `order.replacement.requests` holds it; a refusal is a
	 * GoCommerceError with the engine's sentence (outside the window, a photo needed, already asked
	 * for), which is worth showing as it is. `kind: 'exchange'` asks for another size or colour instead:
	 * each line then carries `variantId`, one of `order.replacement.exchange[lineId]`.
	 */
	async requestReplacement({
		orderNo,
		lines,
		description = '',
		photos = [],
		kind = 'replacement',
		policyReason = '',
	}: {
		orderNo: string
		lines: { lineId: string; qty: number; variantId?: string }[]
		/** What is wrong. Optional on a return that names its `policyReason` (D594). */
		description?: string
		photos?: Blob[]
		kind?: 'replacement' | 'return' | 'exchange'
		/**
		 * One of `order.replacement.reasons`, required when the store lists any (D501). A return
		 * picks from `order.replacement.returnReasons` (D594).
		 */
		policyReason?: string
	}) {
		const body = new FormData()
		body.set('kind', kind)
		if (policyReason.trim()) body.set('policy_reason', policyReason.trim())
		body.set('description', description.trim())
		body.set(
			'lines',
			JSON.stringify(
				lines.map((l) => ({
					order_line_id: Number(l.lineId),
					quantity: l.qty,
					// An exchange names the variant chosen from `order.replacement.exchange` (D383).
					...(l.variantId ? { exchange_variant_id: Number(l.variantId) } : {}),
				})),
			),
		)
		for (const p of photos) body.append('photos', p, (p as File).name || 'photo.jpg')
		const req = await this.data<ReplacementRequest>(
			`/x/identity/me/orders/${encodeURIComponent(orderNo.trim())}/replacements`,
			{ method: 'POST', body, auth: true },
		)
		return toReplacementRequest(req)
	}

	/**
	 * Pays the difference on an approved exchange for a dearer item (D489), as the signed-in shopper,
	 * while its `differenceStatus` is `due` and before `differenceDueBy`. `requestId` is the request's
	 * `id` from `order.replacement.requests`; `paymentMethod` an online method's engine code (the
	 * store's first when left out). Answers as `checkoutService.checkout` does: open `payment` the
	 * same way. Nothing to pay, already paid or lapsed is a 409 GoCommerceError with the engine's sentence.
	 */
	async payExchangeDifference({
		orderNo,
		requestId,
		paymentMethod,
		returnUrl,
	}: {
		orderNo: string
		requestId: string
		paymentMethod?: string
		returnUrl?: string
	}) {
		const result = await this.data<CheckoutResult>(
			`/x/identity/me/orders/${encodeURIComponent(orderNo.trim())}/replacements/${encodeURIComponent(requestId)}/pay`,
			{
				method: 'POST',
				body: {
					...(paymentMethod ? { payment_method: paymentMethod.toLowerCase() } : {}),
					...(returnUrl ? { return_url: returnUrl } : {}),
				},
				auth: true,
			},
		)
		return toCheckoutResult(result)
	}

	/** Everything the signed-in shopper has bought, once each, most recent first. */
	async buyAgain() {
		const orders =
			(await this.data<Order[] | null>('/x/identity/me/orders', { query: { limit: 20 }, auth: true })) ?? []
		const seen = new Set<number>()
		const lines: {
			productId: number
			variantId: number
			title: string
			img: string | null
			price: number
			qty: number
			designId: string | null
		}[] = []
		for (const o of orders) {
			for (const l of o.line_items ?? []) {
				if (!l.product_id || !l.variant_id || seen.has(l.variant_id)) continue
				seen.add(l.variant_id)
				lines.push({
					productId: l.product_id,
					variantId: l.variant_id,
					title: l.title,
					img: mediaUrl(l.image_url),
					price: toMajor(l.unit_price),
					qty: l.quantity,
					designId: l.metadata?.design?.id ?? null,
				})
			}
		}
		// A product taken off sale is no longer something to buy again.
		const live = await Promise.all(
			lines.map((l) => this.data<Product>(`/api/products/${l.productId}`).catch(() => null)),
		)
		return lines.flatMap((l, i) => {
			const p = live[i]
			if (!p) return []
			const designable = typeof p.designable === 'boolean' ? p.designable : undefined
			return [{ ...l, productId: String(l.productId), variantId: String(l.variantId), slug: p.slug, designable }]
		})
	}

	/** The "someone just bought" popup would publish other shoppers' purchases; the engine offers none. */
	async listPublic(_args: Record<string, unknown> = {}) {
		return emptyPage()
	}

	/**
	 * Opens an order with its number and the email or phone on it, no code. The
	 * engine answers one 404 for an unknown number and a wrong contact. The
	 * token it answers is kept like an order placed in this browser, so the
	 * order page and `getOrder` read it again.
	 */
	async openOrder({ orderNo, contact }: { orderNo: string; contact: string }) {
		const res = await this.data<{ order: Order; access_token: string }>(
			`/api/orders/${encodeURIComponent(orderNo.trim())}/open`,
			{ method: 'POST', body: { contact: contact.trim() } },
		)
		rememberOrder({ number: res.order.number, token: res.access_token, cartId: '' })
		return { data: [await this.withInvoice(res.order, res.access_token)] }
	}

	/**
	 * Opens an order from the link in its emails, which carries the order's key
	 * (`/order-tracking?order=…&key=…`). The key is kept like an order placed in
	 * this browser, so the page can drop it from the address bar.
	 */
	async openOrderWithKey({ orderNo, key }: { orderNo: string; key: string }) {
		const number = orderNo.trim()
		const order = await this.data<Order>(`/api/orders/${encodeURIComponent(number)}`, { query: { token: key.trim() } })
		rememberOrder({ number: order.number, token: key.trim(), cartId: '' })
		return { data: [await this.withInvoice(order, key.trim())] }
	}

	/**
	 * Sends a code to the email or phone on the order, when `contact` is that
	 * email or phone; `codeLength` is its digits (six, or four from an older engine). The engine answers the same either way, so this
	 * resolves whether or not anything was sent.
	 */
	async requestOrderCode({ orderNo, contact }: { orderNo: string; contact: string }) {
		const res = await this.data<CodeSent>(
			`/api/orders/${encodeURIComponent(orderNo.trim())}/code`,
			{ method: 'POST', body: { contact: contact.trim() } },
		)
		return { expiresInMinutes: res?.expires_in_minutes ?? 10, codeLength: res?.code_length ?? 4 }
	}

	/**
	 * Opens an order with the code `requestOrderCode` sent. The token it answers
	 * is kept like an order placed in this browser, so the order page and
	 * `getOrder` read it again without another code.
	 */
	async getOrderByEmailAndOTP({ orderNo, otp }: { orderNo: string; otp: string; email?: string }) {
		const number = orderNo.trim()
		const res = await this.data<{ order: Order; access_token: string }>(
			`/api/orders/${encodeURIComponent(number)}/code/verify`,
			{ method: 'POST', body: { code: String(otp).trim() } },
		)
		rememberOrder({ number: res.order.number, token: res.access_token, cartId: '' })
		return { data: [await this.withInvoice(res.order, res.access_token)] }
	}
}

const clean = (v?: string | null) => (v && v !== 'undefined' && v !== 'null' ? v : undefined)

export const orderService = new OrderService()
