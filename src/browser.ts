/**
 * The state this connector keeps in the shopper's browser, and only there.
 *
 * The storefront renders some services from a server singleton shared by every
 * shopper, so nothing about one shopper may live in module scope: a token held
 * in a static field would be served to the next request. Everything here is
 * read from `localStorage` or `document.cookie` at the moment it is needed, and
 * on the server every reader answers "nothing".
 *
 * What lives here, and why the engine does not hold it:
 *
 * - the account session token — ext/identity is bearer-only and sets no cookie;
 * - the `me` and `connect.sid` cookies — the storefront's own idea of who is
 *   signed in, which every connector in the family writes itself;
 * - `cart_id` — the storefront reads it, the connector writes it;
 * - per-cart checkout details — the engine's cart holds lines and an email, and
 *   takes the address, phone and delivery choice only in the checkout request,
 *   so they are kept here until then;
 * - order access tokens — returned once, at checkout, and the only way a guest
 *   can read an order back;
 * - the wishlist token — ext/wishlist keys a list by its own token.
 */
import type { AppliedDiscount, AuthResponse, Customer } from './engine'

export const inBrowser = (): boolean => typeof window !== 'undefined' && typeof document !== 'undefined'

export function readLocal(key: string): string | null {
	if (!inBrowser()) return null
	try {
		return window.localStorage.getItem(key)
	} catch {
		return null
	}
}

export function writeLocal(key: string, value: string): void {
	if (!inBrowser()) return
	try {
		window.localStorage.setItem(key, value)
	} catch {
		// Private mode or a full quota. The call it belongs to still succeeds;
		// only the memory of it is lost.
	}
}

export function removeLocal(key: string): void {
	if (!inBrowser()) return
	try {
		window.localStorage.removeItem(key)
	} catch {
		// see writeLocal
	}
}

function readJSON<T>(key: string): T | null {
	const raw = readLocal(key)
	if (!raw) return null
	try {
		return JSON.parse(raw) as T
	} catch {
		return null
	}
}

const YEAR = 60 * 60 * 24 * 365

// `secure` marks the cookie Secure when the page is on https (on http the browser would drop it).
function setCookie(name: string, value: string, maxAge = YEAR, secure = false): void {
	if (!inBrowser()) return
	const https = secure && window.location?.protocol === 'https:' ? '; secure' : ''
	document.cookie = `${name}=${value}; path=/; max-age=${maxAge}; samesite=lax${https}`
}

function clearCookie(name: string): void {
	if (!inBrowser()) return
	document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`
}

export function readCookie(name: string): string | null {
	if (!inBrowser()) return null
	for (const pair of document.cookie.split(';')) {
		const at = pair.indexOf('=')
		if (at < 0) continue
		if (pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim()
	}
	return null
}

// ---------------------------------------------------------------- session

const TOKEN = 'gocommerce_token'

/** The ext/identity bearer token, when a shopper is signed in in this browser. */
export const sessionToken = (): string | null => readLocal(TOKEN)

/**
 * The user object the storefront keeps in its `me` cookie. `userId` is its
 * signed-in test and `role: 'USER'` its shopper test; the rest fills forms.
 */
export function toMe(c: Customer) {
	const [firstName, ...rest] = (c.name ?? '').trim().split(/\s+/)
	return {
		id: String(c.id),
		userId: String(c.id),
		email: c.email,
		phone: c.phone || null,
		firstName: firstName || '',
		lastName: rest.join(' '),
		name: c.name ?? '',
		fullName: c.name ?? '',
		avatar: null,
		role: 'USER',
		emailVerified: c.email_verified,
		phoneVerified: !!c.phone_verified,
		storeId: null,
	}
}

export type Me = ReturnType<typeof toMe>

/**
 * Signs this browser in: the token for the engine, the two cookies for the
 * storefront. `connect.sid` carries the session token itself: a store with
 * its sign-in wall on has the storefront's server check it with the engine
 * (`GET /x/identity/me`), and a storefront that only checks the cookie exists
 * is satisfied by any value. Secure on https, since it is a credential. The
 * token also stays in localStorage, which is what every engine call reads.
 *
 * Sessions started by 0.57.0 and earlier hold the marker `gocommerce` here;
 * the storefront swaps it for the localStorage token (its carrySessionToken).
 * That path is kept for compatibility and can go in a later release.
 */
export function startSession(auth: AuthResponse): Me & { welcomeCode?: string } {
	writeLocal(TOKEN, auth.token)
	const me = toMe(auth.record)
	const expires = Math.max(60, Math.floor((Date.parse(auth.expires_at) - Date.now()) / 1000)) || YEAR
	setCookie('me', encodeURIComponent(JSON.stringify(me)), expires)
	setCookie('connect.sid', encodeURIComponent(auth.token), expires, true)
	// The account's own sign-up coupon (engine D467), on the sign-up that opened it: handed to the
	// page that signed up, and kept out of the cookie so it is not said again on every visit.
	return auth.record.welcome_code ? { ...me, welcomeCode: auth.record.welcome_code } : me
}

/** Refreshes the `me` cookie after a profile change, keeping the session. */
export function updateMe(c: Customer): Me {
	const me = toMe(c)
	setCookie('me', encodeURIComponent(JSON.stringify(me)))
	return me
}

export function endSession(): void {
	removeLocal(TOKEN)
	clearCookie('me')
	clearCookie('connect.sid')
}

/** The `me` cookie, decoded — the name and email a review is signed with. */
export function currentMe(): Partial<Me> | null {
	const raw = readCookie('me')
	if (!raw) return null
	try {
		return JSON.parse(decodeURIComponent(raw))
	} catch {
		return null
	}
}

/**
 * The browser Meta's pixel ran in, which the engine's Conversions API module
 * reads off the order as `metadata.meta_capi` (D160): Meta's own first-party
 * cookies, the user agent and the page. Only where the pixel is running on this
 * page and its `_fbp` cookie is there: the storefront starts the pixel only
 * where the shopper allows ad cookies, and the cookie outlives a choice taken
 * back, so the server sends a purchase exactly when the browser was allowed
 * to. The page goes without its query, which can carry anything.
 */
export function metaBrowser(): Record<string, string> | undefined {
	const fbp = readCookie('_fbp')
	if (!fbp || typeof (window as { fbq?: unknown }).fbq !== 'function') return undefined
	const fbc = readCookie('_fbc')
	return {
		fbp,
		...(fbc ? { fbc } : {}),
		client_user_agent: window.navigator.userAgent,
		event_source_url: window.location.origin + window.location.pathname,
	}
}

// ------------------------------------------------------------- attribution

/**
 * Where the shopper came from, as the storefront recorded it on arrival: the first visit with a
 * source in the last 30 days and the latest, under `gc_attribution` in this browser's storage.
 * The storefront writes it only with the shopper's leave for analytics, and it goes nowhere but
 * the store's own checkout (GoCommerce D168).
 *
 * Only the names the engine reads are passed on, each a short string, and a visit older than 30
 * days is dropped here as well as there, so a tab left open for a month does not credit an old ad.
 */
export const ATTRIBUTION_KEY = 'gc_attribution'
const ATTRIBUTION_DAYS = 30
const TOUCH_FIELDS = [
	'utm_source',
	'utm_medium',
	'utm_campaign',
	'utm_content',
	'utm_term',
	'gclid',
	'gbraid',
	'wbraid',
	'fbclid',
	'ttclid',
	'msclkid',
	'referrer',
	'at',
] as const

type Touch = Partial<Record<(typeof TOUCH_FIELDS)[number], string>>

function cleanTouch(raw: unknown, now: number): Touch | undefined {
	if (!raw || typeof raw !== 'object') return undefined
	const at = Date.parse(String((raw as Touch).at ?? ''))
	// A date ahead of this clock by more than a day would never expire.
	if (!Number.isFinite(at) || now - at > ATTRIBUTION_DAYS * 86_400_000 || at - now > 86_400_000) return undefined
	const out: Touch = {}
	for (const k of TOUCH_FIELDS) {
		const v = (raw as Record<string, unknown>)[k]
		if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 200)
	}
	// A visit naming no source is none.
	return Object.keys(out).length > 1 ? out : undefined
}

export function landingAttribution(now = Date.now()): { first?: Touch; last?: Touch } | undefined {
	const saved = readJSON<{ first?: unknown; last?: unknown }>(ATTRIBUTION_KEY)
	const last = cleanTouch(saved?.last, now)
	// A stale first visit leaves the last one as the first in the window.
	const first = cleanTouch(saved?.first, now) ?? last
	if (!first && !last) return undefined
	return { ...(first ? { first } : {}), ...(last ? { last } : {}) }
}

// ---------------------------------------------------------------- cart

/** `localStorage.cart_id`, the storefront's own key, with its stale spellings refused. */
export function storedCartId(): string | null {
	const v = readLocal('cart_id')
	if (!v || v === 'undefined' || v === 'null') return null
	return v
}

export const rememberCartId = (id: string): void => writeLocal('cart_id', id)

/** Signing out leaves the account's cart with the account, not on a shared device. */
export const forgetCartId = (): void => removeLocal('cart_id')

/** The storefront's address shape, as its checkout form builds it. */
export type StorefrontAddress = {
	id?: string
	firstName?: string
	lastName?: string
	email?: string
	phone?: string
	address_1?: string
	address_2?: string
	locality?: string
	city?: string
	state?: string
	zip?: string
	country?: string
	countryCode?: string
	/** The shopper's shared location (D410): sent with the address when both are numbers. */
	lat?: number
	lng?: number
	[key: string]: unknown
}

export type CartExtras = {
	phone?: string
	shippingAddress?: StorefrontAddress | null
	billingAddress?: StorefrontAddress | null
	shippingRateId?: string | null
	shippingRate?: { id: string; name: string; minor: number; currency: string } | null
	/** Collect from the shop (D271): no street, no delivery charge. */
	pickup?: boolean
	/** Gift-wrap the order (D429): only the ask; the engine adds the store's price. */
	giftWrap?: boolean
	/** A restaurant's table (D573), sent with every checkout as `metadata.table`. */
	table?: string
	/** How much store credit the signed-in shopper asked to use (D488), in major units; the engine takes no more than they hold. */
	storeCredit?: number
	/** The delivery day and window chosen (D435), sent with checkout; the engine checks and counts it. */
	deliverySlot?: { date: string; window: string } | null
	/** The store's checkout questions, answered: question words to answer (D271). */
	answers?: Record<string, string> | null
	discount?: AppliedDiscount | null
	/** The gift card on the cart, as the engine answered when it was applied. The cart does not carry it, and the code is not kept. */
	giftCard?: { last4: string; balanceMinor: number; currency: string; expiresAt: string | null } | null
	/**
	 * The Idempotency-Key of the last checkout attempt, the body it was sent with, and where
	 * Meta's pixel ran then, which a retry sends again unchanged.
	 */
	attempt?: {
		key: string
		body: string
		meta?: Record<string, string>
		attribution?: Record<string, unknown>
		/** What placed the order, while its gateway's window can be opened again: see CheckoutService.place. */
		placed?: Record<string, unknown>
	} | null
}

const extrasKey = (cartId: string) => `gocommerce_cart_${cartId}`

export const cartExtras = (cartId: string): CartExtras => readJSON<CartExtras>(extrasKey(cartId)) ?? {}

export function saveCartExtras(cartId: string, patch: CartExtras): CartExtras {
	const next = { ...cartExtras(cartId), ...patch }
	writeLocal(extrasKey(cartId), JSON.stringify(next))
	return next
}

export const forgetCartExtras = (cartId: string): void => removeLocal(extrasKey(cartId))

// ---------------------------------------------------------------- orders

/**
 * `reference` is the gateway's payment the shopper was sent to, `provider` the engine's code for
 * its gateway, and `verify` the route the engine named for the return page to ask about it.
 */
type PlacedOrder = { number: string; token: string; cartId: string; reference?: string; provider?: string; verify?: string }

const ORDERS = 'gocommerce_orders'

export const placedOrders = (): PlacedOrder[] => readJSON<PlacedOrder[]>(ORDERS) ?? []

/**
 * Keeps an order's access token. The engine returns it exactly once — a
 * replayed checkout leaves it out — and without it a guest cannot read the
 * order back, so losing it here loses the order.
 */
export function rememberOrder(o: PlacedOrder): void {
	const kept = placedOrders().filter((p) => p.number !== o.number)
	// Bounded: a shared computer should not accumulate a history forever.
	writeLocal(ORDERS, JSON.stringify([o, ...kept].slice(0, 50)))
}

export const placedOrder = (number: string): PlacedOrder | undefined => placedOrders().find((p) => p.number === number)

/** Points a kept order at the payment its latest checkout answered, keeping its token. */
export function notePayment(number: string, payment: Pick<PlacedOrder, 'reference' | 'provider' | 'verify'>): void {
	const kept = placedOrder(number)
	if (!kept || (kept.reference === payment.reference && kept.provider === payment.provider && kept.verify === payment.verify)) return
	rememberOrder({ number: kept.number, token: kept.token, cartId: kept.cartId, ...payment })
}

export const placedOrderForCart = (cartId: string): PlacedOrder | undefined =>
	placedOrders().find((p) => p.cartId === cartId)

export const placedOrderByReference = (reference: string): PlacedOrder | undefined =>
	placedOrders().find((p) => p.reference === reference)

// ---------------------------------------------------------------- wishlist

const WISHLIST = 'gocommerce_wishlist'
export const wishlistToken = (): string | null => readLocal(WISHLIST)
export const rememberWishlistToken = (token: string): void => writeLocal(WISHLIST, token)
export const forgetWishlistToken = (): void => removeLocal(WISHLIST)
