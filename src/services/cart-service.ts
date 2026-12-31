import type { AppliedDiscount, Cart, GiftCardBalance, CartLine, CartOffer, FreeShipping, Order, Product } from '../engine'
import { GoCommerceError, NotSupportedError } from '../errors'
import { emptyCart, pinQuery, toCart, toCartOffer, toFreeShipping, toProduct } from '../map'
import { remember } from '../cache'
import {
	cartExtras,
	forgetCartExtras,
	placedOrder,
	rememberCartId,
	saveCartExtras,
	signedIn,
	storedCartId,
	type StorefrontAddress,
} from '../browser'
import { BaseService } from './base.service'
import { StoreFacts } from './facts'
import { ProductService } from './product-service'

/** The storefront's "take this line out" sentinel, sent when − is pressed on a quantity of one. */
const REMOVE = -9999999

/**
 * The bag.
 *
 * The engine's cart is addressed by an opaque token it mints, held by the
 * storefront in `localStorage.cart_id`. It keeps lines and an email; the
 * coupon, the address and the delivery choice the storefront collects before
 * checkout are kept beside it in the browser (browser.ts) and sent with the
 * checkout request, which is the only place the engine takes them.
 *
 * Every method answers the whole cart, as the storefront assigns it whole.
 */
export class CartService extends BaseService {
	private readonly facts = new StoreFacts(this._fetch)

	async getCartByCartId(cartId?: string | null) {
		let id = clean(cartId)
		// The storefront's cart store loads the bag by its stored id, so this is where a
		// signed-in shopper's bag becomes the account's (D403), once a page.
		if (signedIn() && !BaseService.accountCartSynced && (!id || id === storedCartId())) id = clean(await this.syncAccountCart())
		if (!id) return emptyCart(await this.currency())
		try {
			return await this.present(await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}`))
		} catch (err) {
			// A cart expires after a month untouched. A shopper coming back to a
			// dead token sees an empty bag, not an error.
			if (err instanceof GoCommerceError && err.status === 404) return emptyCart(await this.currency())
			throw err
		}
	}

	async fetchCartData(cartId?: string | null) {
		return this.getCartByCartId(cartId ?? storedCartId())
	}

	/**
	 * The cart after an order: the engine marks it `converted` and keeps its
	 * lines, and this answers it with none — which is how the storefront knows
	 * to clear the bag on the success page.
	 */
	async refereshCart() {
		const id = storedCartId()
		const cart = await this.getCartByCartId(id)
		if (id && (cart as { status?: string }).status === 'converted') forgetCartExtras(id)
		return cart
	}

	/**
	 * `qty` is a change, not a total: +1 from a product page, −1 from a card's
	 * minus button. With no cart yet, one is opened and remembered. A
	 * `designId` from `customizerService.saveDesign` makes the variant to the
	 * shopper's design, on a line of its own. With `addOnId` too, it is one of
	 * the product's add-ons made to that design (D630): a grip printed to match
	 * the case, saved as a design of the grip's own. A `packId` (D485) buys the
	 * variant's box or carton, on a line of its own, and `qty` counts packs.
	 */
	async addToCart({
		cartId,
		lineId,
		qty = 1,
		variantId,
		designId,
		addOnId,
		packId,
	}: {
		cartId?: string | null
		lineId?: string | null
		qty?: number
		productId?: string
		variantId?: string
		designId?: string
		addOnId?: string | number | null
		packId?: string | null
	}) {
		if (addOnId && designId) return this.addAddOn({ cartId, addOnId, qty, designId })
		let id = clean(cartId) ?? storedCartId()
		if (lineId && id) {
			const cart = await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}`)
			const line = (cart.line_items ?? []).find((l) => String(l.id) === String(lineId))
			if (line) {
				const next = qty === REMOVE ? 0 : line.quantity + Number(qty)
				return this.setQuantity(id, line.id, next)
			}
		}
		if (qty === REMOVE || Number(qty) <= 0) return this.getCartByCartId(id)
		if (!variantId) throw new GoCommerceError('Please choose an option before adding this to your bag.', 400)
		if (!id) id = await this.open()
		const body = {
			variant_id: Number(variantId),
			quantity: Number(qty),
			...(designId ? { design_id: designId } : {}),
			...(packId ? { pack_id: Number(packId) } : {}),
		}
		try {
			return await this.present(
				await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}/line-items`, { method: 'POST', body }),
			)
		} catch (err) {
			// The remembered cart was checked out in another tab, or expired, so a
			// new one is started rather than refusing the shopper's click. A missing
			// variant or design is a 404 too, and must not leave the bag behind.
			if (cartGone(err)) {
				const fresh = await this.open()
				return this.present(
					await this.data<Cart>(`/api/carts/${encodeURIComponent(fresh)}/line-items`, { method: 'POST', body }),
				)
			}
			throw err
		}
	}

	/**
	 * Adds several variants with one press, all or none (D554): the mix a product page builds for a
	 * product whose minimum counts its variants together. Nothing is topped up line by line; a mix
	 * short of the minimum is refused with `below_minimum_quantity` and leaves the bag as it was.
	 * Lines with a quantity of 0 or less are left out.
	 */
	async addMix({ cartId, lines }: { cartId?: string | null; lines: { variantId: string | number; qty: number }[] }) {
		const body = {
			lines: (lines ?? [])
				.filter((l) => Number(l.qty) > 0)
				.map((l) => ({ variant_id: Number(l.variantId), quantity: Number(l.qty) })),
		}
		if (!body.lines.length) throw new GoCommerceError('Choose how many you want before adding this to your bag.', 400)
		let id = clean(cartId) ?? storedCartId()
		if (!id) id = await this.open()
		const post = (cart: string) =>
			this.data<Cart>(`/api/carts/${encodeURIComponent(cart)}/line-items`, { method: 'POST', body })
		try {
			return await this.present(await post(id))
		} catch (err) {
			// The remembered bag was checked out or expired: start a new one, as addToCart does.
			if (!cartGone(err)) throw err
			return this.present(await post(await this.open()))
		}
	}

	/**
	 * Adds an add-on from a product's "Complete the set" (D133) at its offer
	 * price. The product it is offered with has to be in the bag already, so
	 * this is called after adding it; the engine refuses one too many with the
	 * sentence the shopper is shown. With `designId`, the add-on is made to the
	 * shopper's design (D630): a design saved for the add-on's own product and
	 * variant, at the offer price plus the design's charge.
	 */
	async addAddOn({
		cartId,
		addOnId,
		qty = 1,
		designId,
	}: {
		cartId?: string | null
		addOnId: string | number
		qty?: number
		designId?: string | null
	}) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) throw new GoCommerceError('Add the product to your bag first.', 409)
		return this.present(
			await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}/line-items`, {
				method: 'POST',
				body: { add_on_id: Number(addOnId), quantity: Number(qty), ...(designId ? { design_id: designId } : {}) },
			}),
		)
	}

	/**
	 * The codes the shop chose to show (D133), each with what it takes off this
	 * bag or how much more the bag needs. Without a bag, the shop's order-wide
	 * codes as a product page shows them, none judged; an engine older than
	 * that list answers 404, which is none.
	 */
	async getOffers({ cartId }: { cartId?: string | null } = {}) {
		const id = clean(cartId) ?? storedCartId()
		const path = id ? `/api/carts/${encodeURIComponent(id)}/offers` : '/api/offers'
		try {
			const rows = (await this.data<CartOffer[] | null>(path)) ?? []
			const currency = await this.currency()
			return rows.map((o) => toCartOffer(o, o.amount?.currency ?? o.remaining?.currency ?? currency))
		} catch (err) {
			if (err instanceof GoCommerceError && err.status === 404) return []
			throw err
		}
	}

	/**
	 * How far the bag is from free delivery (D133), read from the store's own
	 * rates for the country (the store's own when none is given). Null when
	 * the engine cannot say: a bar with a made-up figure is worse than none.
	 */
	async getFreeShipping({ cartId, country, state }: { cartId?: string | null; country?: string; state?: string } = {}) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return null
		const where = country ?? cartExtras(id).shippingAddress?.country ?? undefined
		try {
			return toFreeShipping(
				await this.data<FreeShipping>(`/api/carts/${encodeURIComponent(id)}/free-shipping`, {
					query: { country: where || undefined, state: state || undefined },
				}),
			)
		} catch (err) {
			if (err instanceof GoCommerceError && err.status === 404) return null
			throw err
		}
	}

	/**
	 * "You may be interested in" (D133): what the bag's products suggest, less
	 * what it holds; with nothing curated, the first product's related
	 * products, still less what it holds.
	 */
	async listCrossSells({ cartId, limit = 12 }: { cartId?: string | null; limit?: number } = {}) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return []
		let curated: Product[] = []
		try {
			curated = (await this.data<Product[] | null>(`/api/carts/${encodeURIComponent(id)}/cross-sells`, { query: { limit } })) ?? []
		} catch (err) {
			if (!(err instanceof GoCommerceError) || err.status !== 404) throw err
		}
		if (curated.length) return curated.map((p) => toProduct(p))
		let cart: Cart
		try {
			cart = await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}`)
		} catch {
			return []
		}
		const held = new Set((cart.line_items ?? []).map((l) => String(l.product_id)))
		const first = cart.line_items?.[0]
		if (!first) return []
		const related = await new ProductService(this._fetch).listRelatedProducts({
			productId: String(first.product_id),
			limit: limit + held.size,
		})
		return (related.data as { id: string }[]).filter((p) => !held.has(String(p.id))).slice(0, limit)
	}

	/** `qty` is the new total; 0 takes the line out. */
	async updateCart({
		cartId,
		lineId,
		qty,
	}: {
		cartId?: string
		lineId: string
		qty: number
		isSelectedForCheckout?: boolean
	}) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		return this.setQuantity(id, lineId, Number(qty))
	}

	/**
	 * How many of a line to gift-wrap (D433), while the store wraps by item: 0 for none, the line's
	 * quantity (or more) for all of it. The basket keeps it; checkout charges the store's price for
	 * each, so no price goes from here.
	 */
	async setLineGiftWrap({ cartId, lineId, qty }: { cartId?: string; lineId: string; qty: number }) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		return this.present(
			await this.data<Cart>(
				`/api/carts/${encodeURIComponent(id)}/line-items/${encodeURIComponent(String(lineId))}/gift-wrap`,
				{ method: 'PUT', body: { quantity: Math.max(0, Math.floor(Number(qty) || 0)) } },
			),
		)
	}

	/**
	 * The time slots a bookable product can be booked for (GoCommerce D463):
	 * `bookable` is false, and the list empty, while the store has Bookings off
	 * or the product is not booked by time. Each slot is a date, a start on the
	 * store's clock and the places it has left.
	 */
	async bookingSlots(productId: string | number) {
		return this.data<{ bookable: boolean; minutes: number; slots: { date: string; time: string; left: number }[] }>(
			`/x/bookings/products/${encodeURIComponent(String(productId))}/slots`,
		)
	}

	/**
	 * Holds a slot for a variant in the bag, after it is added; choosing again
	 * replaces it. Checkout books it and refuses a slot that filled up meanwhile,
	 * so nothing about the place is promised here.
	 */
	async setLineBooking({ cartId, variantId, date, time }: { cartId?: string | null; variantId: string | number; date: string; time: string }) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) throw new GoCommerceError('Add this to your bag before choosing a time.', 400)
		return this.data<{ variant_id: number; date: string; time: string; minutes: number; when: string }>(
			`/x/bookings/carts/${encodeURIComponent(id)}/bookings`,
			{ method: 'PUT', body: { variant_id: Number(variantId), date, time } },
		)
	}

	async removeCart({ cartId, lineId }: { cartId?: string; lineId: string }) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		return this.present(
			await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}/line-items/${encodeURIComponent(String(lineId))}`, {
				method: 'DELETE',
			}),
		)
	}

	/**
	 * Contact details and addresses, from the checkout's address step. The
	 * email goes to the engine — it is how an abandoned cart is followed up —
	 * and the rest is kept for the checkout request.
	 */
	async updateCart2(args: {
		cartId?: string
		email?: string
		phone?: string
		shippingAddress?: StorefrontAddress | null
		billingAddress?: StorefrontAddress | null
		isBillingAddressSameAsShipping?: boolean
		/** Collect from the shop (D271), which drops any delivery option chosen. */
		pickup?: boolean
		/** Gift-wrap the order (D429), while the store offers it; the engine prices it. */
		giftWrap?: boolean
		/**
		 * Store credit to use (D488), in major units, for a signed-in shopper with a confirmed email:
		 * up to `userService.storeCredit().balance`; checkout's quote says what it took. 0 or null stops using it.
		 */
		storeCredit?: number | null
		/**
		 * Reward points to spend (D454), for a signed-in shopper with a confirmed email: up to
		 * `userService.rewardPoints().balance`. The engine spends no more than the balance or the
		 * store's share of the order, and refuses fewer than the store's minimum; checkout's quote
		 * says how many it took and what they paid. 0 or null stops spending them.
		 */
		points?: number | null
		/** The delivery day and window chosen from checkout.getDeliverySlots (D435); null clears it. */
		deliverySlot?: { date: string; window: string } | null
		/** Answers to the store's checkout questions, by the question's words (D271). */
		answers?: Record<string, string> | null
		/**
		 * The shopper's note for the order (D345), at most 500 characters; `''` or null clears it.
		 * Unlike the address it is kept on the engine's cart, which copies it onto the order.
		 */
		note?: string | null
		/**
		 * A restaurant's table (D573), from the QR code the diner scanned; `''` or null clears it.
		 * Every checkout of this cart, whichever payment method, sends it as `metadata.table`.
		 */
		table?: string | null
	}) {
		const id = clean(args.cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		if (args.note !== undefined)
			await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}/note`, {
				method: 'PUT',
				body: { note: (args.note ?? '').trim() },
			})

		const patch: Parameters<typeof saveCartExtras>[1] = {}
		if (args.pickup !== undefined) {
			patch.pickup = args.pickup || undefined
			if (args.pickup) {
				patch.shippingRateId = null
				patch.shippingRate = null
			}
		}
		if (args.giftWrap !== undefined) patch.giftWrap = args.giftWrap || undefined
		if (args.table !== undefined) patch.table = args.table?.trim().slice(0, 40) || undefined
		if (args.storeCredit !== undefined) patch.storeCredit = args.storeCredit && args.storeCredit > 0 ? args.storeCredit : undefined
		if (args.points !== undefined) patch.points = args.points && args.points > 0 ? Math.floor(args.points) : undefined
		if (args.deliverySlot !== undefined) patch.deliverySlot = args.deliverySlot || undefined
		if (args.answers !== undefined) patch.answers = args.answers
		if (args.phone !== undefined) patch.phone = args.phone || undefined
		if (args.shippingAddress !== undefined) {
			patch.shippingAddress = args.shippingAddress
			if (args.shippingAddress?.phone && !patch.phone) patch.phone = String(args.shippingAddress.phone)
		}
		if (args.billingAddress !== undefined || args.isBillingAddressSameAsShipping) {
			patch.billingAddress = args.isBillingAddressSameAsShipping ? null : (args.billingAddress ?? null)
		}
		// A new destination may not be served by the rate chosen for the old one.
		const before = cartExtras(id)
		const country = (a?: StorefrontAddress | null) => String(a?.countryCode || a?.country || '').toUpperCase()
		if (args.shippingAddress !== undefined && country(args.shippingAddress) !== country(before.shippingAddress)) {
			patch.shippingRateId = null
			patch.shippingRate = null
		}
		saveCartExtras(id, patch)

		const email = args.email ?? (args.shippingAddress?.email ? String(args.shippingAddress.email) : undefined)
		if (email !== undefined) {
			return this.present(
				await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}/email`, { method: 'PUT', body: { email } }),
			)
		}
		return this.getCartByCartId(id)
	}

	/**
	 * A discount code. The engine prices it against the basket now and decides
	 * it again at checkout; what it answers is kept so the bag can show it,
	 * because the cart itself does not carry the code.
	 */
	async applyCoupon({ cartId, couponCode }: { cartId?: string; couponCode: string }) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) throw new GoCommerceError('Add something to your bag before applying a code.', 400)
		const cart = await this.data<Cart>(`/api/carts/${encodeURIComponent(id)}`)
		const discount = await this.data<AppliedDiscount>(`/api/carts/${encodeURIComponent(id)}/discount`, {
			method: 'PUT',
			body: { code: String(couponCode ?? '').trim(), ...(cart.email ? { email: cart.email } : {}) },
		})
		saveCartExtras(id, { discount: { ...discount, code: discount.code || String(couponCode).trim() } })
		return this.present(cart)
	}

	async removeCoupon(cartId?: string) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		await this.engine(`/api/carts/${encodeURIComponent(id)}/discount`, { method: 'DELETE' })
		saveCartExtras(id, { discount: null })
		return this.getCartByCartId(id)
	}

	/**
	 * A gift card (D250). The engine checks the code now and spends it at checkout,
	 * after tax and any discount; a refusal is its own sentence, unchanged.
	 */
	async applyGiftCard({ cartId, code }: { cartId?: string; code: string }) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) throw new GoCommerceError('Add something to your bag before adding a gift card.', 400)
		const card = await this.data<GiftCardBalance>(`/api/carts/${encodeURIComponent(id)}/gift-card`, {
			method: 'PUT',
			body: { code: String(code ?? '').trim() },
		})
		saveCartExtras(id, {
			giftCard: {
				last4: card.last4,
				balanceMinor: card.balance.amount_minor,
				currency: card.balance.currency,
				expiresAt: card.expires_at ?? null,
			},
		})
		return this.getCartByCartId(id)
	}

	async removeGiftCard(cartId?: string) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		await this.engine(`/api/carts/${encodeURIComponent(id)}/gift-card`, { method: 'DELETE' })
		saveCartExtras(id, { giftCard: null })
		return this.getCartByCartId(id)
	}

	/** The delivery option the shopper picked, priced from the engine's own quote. */
	async updateShippingRate({ cartId, shippingRateId }: { cartId?: string; shippingRateId: string }) {
		const id = clean(cartId) ?? storedCartId()
		if (!id) return emptyCart(await this.currency())
		if (!this.addressCountry(id)) throw new GoCommerceError('Add a delivery address first.', 400)
		const rate = (await this.rates(id)).find((r) => String(r.rate_id) === String(shippingRateId))
		if (!rate) throw new GoCommerceError('That delivery option is not available for this address any more.', 409)
		saveCartExtras(id, { shippingRateId: String(rate.rate_id), shippingRate: keptRate(rate) })
		return this.getCartByCartId(id)
	}

	private addressCountry(id: string): string {
		const ship = cartExtras(id).shippingAddress
		return String(ship?.countryCode || ship?.country || '').toUpperCase()
	}

	/** The engine's delivery options for the bag as it is now, to the address kept for it. */
	private async rates(id: string): Promise<EngineRate[]> {
		const ship = cartExtras(id).shippingAddress
		const quote = await this.data<{ rates: EngineRate[] | null }>('/api/checkout/rates', {
			query: { cart: id, country: this.addressCountry(id), state: ship?.state ? String(ship.state) : undefined, postcode: ship?.zip ? String(ship.zip).trim() : undefined, ...pinQuery(ship) },
		})
		return quote.rates ?? []
	}

	/**
	 * The chosen option priced again. Its price was kept when it was picked, but a rate can
	 * depend on the bag's value, and the store's currency can change: a bag past the
	 * free-delivery line showed "FREE delivery" above a stale ₹7 charge. A rate no longer
	 * offered is dropped, so the shopper picks again; if the engine cannot be asked, the kept
	 * price stands and checkout's own quote settles it.
	 */
	private async repriceRate(cart: Cart): Promise<void> {
		const kept = cartExtras(cart.id).shippingRate
		if (!kept || cart.status === 'converted' || !(cart.line_items ?? []).length || !this.addressCountry(cart.id)) return
		let rates: EngineRate[]
		try {
			rates = await this.rates(cart.id)
		} catch {
			return
		}
		const now = rates.find((r) => String(r.rate_id) === kept.id)
		if (!now) saveCartExtras(cart.id, { shippingRateId: null, shippingRate: null })
		else if (now.price.amount_minor !== kept.minor || now.price.currency !== kept.currency)
			saveCartExtras(cart.id, { shippingRate: keptRate(now) })
	}

	/**
	 * A typed buy-X-get-Y code (engine D466) is priced on the bag's units, so the
	 * saving kept when it was applied goes stale the moment a quantity moves.
	 * It is asked again on every read of the bag; a code the bag no longer
	 * qualifies for comes off, as checkout would refuse it. Other kinds keep
	 * their kept preview, as before.
	 */
	private async repriceBuyXGetY(cart: Cart): Promise<void> {
		const kept = cartExtras(cart.id).discount
		if (kept?.kind !== 'buy_x_get_y' || !kept.code || cart.status === 'converted') return
		try {
			const now = await this.data<AppliedDiscount>(`/api/carts/${encodeURIComponent(cart.id)}/discount`, {
				method: 'PUT',
				body: { code: kept.code, ...(cart.email ? { email: cart.email } : {}) },
			})
			saveCartExtras(cart.id, { discount: { ...now, code: now.code || kept.code } })
		} catch (err) {
			if (err instanceof GoCommerceError && err.status >= 400 && err.status < 500) {
				saveCartExtras(cart.id, { discount: null })
				await this.engine(`/api/carts/${encodeURIComponent(cart.id)}/discount`, { method: 'DELETE' }).catch(() => {})
			}
		}
	}

	/** The payment method is chosen at checkout, by which checkout route is called. */
	async updateCartPaymentMethod({ cartId }: { cartId?: string; paymentMethod?: string }) {
		return this.getCartByCartId(clean(cartId) ?? storedCartId())
	}

	async completeCart(): Promise<never> {
		throw new NotSupportedError('CartService', 'completeCart', 'an order is placed through checkoutService')
	}

	// ------------------------------------------------------------ many lines at once (D484)

	/**
	 * Order again: a past order's lines into the bag, at today's prices and stock. `token` is
	 * the order's access token; left out, it is the one this browser holds (placed here, or
	 * opened from its email) or the signed-in account's, as orderService.downloadLink finds it.
	 * Anything that could not go in comes back in `rejected`; the rest is in the bag. Needs the
	 * store's "Order again and quick order" plugin (`store.plugins.quickOrder`); off, a 404.
	 */
	async reorder({ cartId, orderNumber, token }: { cartId?: string | null; orderNumber: string; token?: string | null }) {
		const number = String(orderNumber).trim()
		let key = token?.trim() || placedOrder(number)?.token
		if (!key && signedIn()) {
			key = (await this.data<Order>(`/x/identity/me/orders/${encodeURIComponent(number)}`, { auth: true })).access_token
		}
		if (!key) throw new GoCommerceError('Open this order again to order it again.', 404, 'not_found')
		return this.fill(cartId, 'reorder', { order_number: number, token: key })
	}

	/**
	 * Quick order: up to 50 lines by SKU or variant id into the bag, each refused one reported
	 * in `rejected`. Same plugin as `reorder`.
	 */
	async addLines({
		cartId,
		lines,
	}: {
		cartId?: string | null
		lines: { sku?: string; variantId?: number | string; quantity: number }[]
	}) {
		return this.fill(cartId, 'line-items/bulk', {
			lines: (lines ?? []).map((l) => ({
				...(l.variantId ? { variant_id: Number(l.variantId) } : {}),
				...(l.sku ? { sku: String(l.sku).trim() } : {}),
				quantity: Number(l.quantity),
			})),
		})
	}

	// ------------------------------------------------------------ internals

	private async fill(cartId: string | null | undefined, route: string, body: unknown) {
		let id = clean(cartId) ?? storedCartId()
		if (!id) id = await this.open()
		const post = (cart: string) =>
			this.data<EngineCartFill>(`/api/carts/${encodeURIComponent(cart)}/${route}`, { method: 'POST', body })
		let res: EngineCartFill
		try {
			res = await post(id)
		} catch (err) {
			// The remembered bag was checked out or expired: start a new one, as addToCart does.
			if (!cartGone(err)) throw err
			res = await post(await this.open())
		}
		return { cart: await this.present(res.cart), rejected: (res.rejected ?? []).map(toRejectedLine) }
	}

	private async setQuantity(cartId: string, lineId: string | number, qty: number) {
		const path = `/api/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(String(lineId))}`
		// Zero is a removal: the engine accepts it on PATCH, and DELETE says it plainly.
		if (qty <= 0) return this.present(await this.data<Cart>(path, { method: 'DELETE' }))
		return this.present(await this.data<Cart>(path, { method: 'PATCH', body: { quantity: qty } }))
	}

	/** A new cart, remembered — and priced for the signed-in shopper's group when the engine allows it. */
	private async open(): Promise<string> {
		const channel = this.creds.channel
		const cart = await this.data<Cart>('/api/carts', { method: 'POST', ...(channel ? { body: { channel } } : {}) })
		rememberCartId(cart.id)
		// Signed in: the new bag joins the account's, which may already hold
		// what was added on another device; the line goes into that one.
		if (signedIn()) return (await this.syncAccountCart()) ?? cart.id
		return cart.id
	}

	private async currency(): Promise<string> {
		try {
			return (await this.facts.ready()).currency
		} catch {
			return 'USD'
		}
	}

	/** The engine's cart with the browser-held extras and each line's picture and link. */
	private async present(cart: Cart) {
		const ids = [...new Set((cart.line_items ?? []).map((l) => l.product_id))]
		const products = new Map<number, Product | null>()
		await Promise.all([
			this.repriceRate(cart),
			this.repriceBuyXGetY(cart),
			...ids.map(async (pid) => {
				products.set(pid, await this.productFor(pid))
			}),
		])
		return toCart(cart, cartExtras(cart.id), (l: CartLine) => {
			const p = products.get(l.product_id)
			if (!p) return {}
			const v = (p.variants ?? []).find((x) => x.id === l.variant_id)
			return { slug: p.slug, thumbnail: v?.image?.url ?? p.image_url ?? null }
		})
	}

	private productFor(id: number): Promise<Product | null> {
		return remember(`${this.engineBase()}|product|${id}`, () =>
			this.data<Product>(`/api/products/${id}`).catch(() => null),
		)
	}
}

type EngineRate = { rate_id: number; name: string; price: { amount_minor: number; currency: string } }

const keptRate = (r: EngineRate) => ({
	id: String(r.rate_id),
	name: r.name,
	minor: r.price.amount_minor,
	currency: r.price.currency,
})

/**
 * A line order again or quick order could not put in the bag. `message` is the engine's reason in
 * words ("only 3 left in stock"); `reason` is for code to branch on.
 */
export type LineProblem = {
	sku: string
	variantId: string | null
	quantity: number
	reason: 'not_found' | 'inactive' | 'insufficient_stock' | 'invalid' | 'gift_card'
	message: string
}

type EngineCartFill = {
	cart: Cart
	rejected: { sku?: string; variant_id?: number | null; quantity: number; reason: LineProblem['reason']; message: string }[] | null
}

const toRejectedLine = (r: NonNullable<EngineCartFill['rejected']>[number]): LineProblem => ({
	sku: r.sku ?? '',
	variantId: r.variant_id == null ? null : String(r.variant_id),
	quantity: r.quantity,
	reason: r.reason,
	message: r.message,
})

const clean = (id?: string | null): string | null => (id && id !== 'undefined' && id !== 'null' ? id : null)

const cartGone = (err: unknown): boolean =>
	err instanceof GoCommerceError &&
	(err.code === 'cart_not_found' || err.code === 'cart_checked_out' || cartGoneOnOlderEngine(err))

const cartGoneOnOlderEngine = (err: GoCommerceError): boolean =>
	(err.code === 'not_found' && err.message === 'cart not found') ||
	(err.code === 'conflict' && err.message === 'this cart has already been checked out')

export const cartService = new CartService()
