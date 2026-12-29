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
 * - the `me` cookie — the storefront's own idea of who is signed in, which
 *   every connector in the family writes itself. It names the shopper and
 *   holds no credential;
 * - the account session token, only where the storefront cannot hold it.
 *   ext/identity is bearer-only and sets no cookie, so a storefront whose
 *   server proxies the engine keeps the token in an HttpOnly cookie of its own
 *   and attaches it on the way through (see `sessionHeaders`). Without such a
 *   proxy the token lives in localStorage, as it always did;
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
const MONTH = 60 * 60 * 24 * 30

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

/**
 * The header a session-keeping proxy reads. Every browser call through the
 * storefront's proxy carries it: `0` says this connector can do without the
 * token (so the proxy may keep it out of sign-in answers), `1` asks the proxy
 * to attach the session it holds. Same-origin, so it costs no preflight, and
 * the proxy removes it before the engine sees the request.
 */
export const SESSION_HEADER = 'X-Session-Cookie'

/**
 * The ext/identity bearer token, when this browser holds one: a storefront with
 * no session-keeping proxy, or a sign-in from before the proxy kept it, until
 * the storefront moves it into its cookie.
 */
export const sessionToken = (): string | null => readLocal(TOKEN)

/**
 * Whether a shopper is signed in in this browser: a token held here, or the
 * `me` cookie the sign-in wrote when the storefront's server kept the token.
 * Only steers which calls are tried; the engine decides whether the session is
 * good, and its 401 signs the browser out.
 */
export const signedIn = (): boolean => !!sessionToken() || !!currentMe()?.userId

/**
 * The headers that carry the signed-in shopper's session: the bearer token when
 * this browser holds it, else the ask for the storefront's proxy to attach the
 * one in its HttpOnly cookie. Nothing when signed out.
 */
export function sessionHeaders(): Record<string, string> {
	const token = sessionToken()
	if (token) return { Authorization: `Bearer ${token}` }
	return currentMe()?.userId ? { [SESSION_HEADER]: '1' } : {}
}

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
 * Signs this browser in. The engine answers every sign-in with the session
 * token; a storefront whose proxy keeps the session takes it out of the answer
 * on the way through, sets it as an HttpOnly cookie and leaves `token` empty.
 * Then the browser keeps only the `me` cookie, which holds no credential, and
 * every signed-in call asks the proxy to attach the session (`sessionHeaders`).
 *
 * An answer that still carries the token came straight from the engine, or
 * through a proxy that keeps nothing: the token goes into localStorage, which
 * is what every engine call then reads, and into `connect.sid`, the cookie a
 * store's sign-in wall has the storefront's server check with the engine.
 * Secure on https, since it is a credential.
 */
export function startSession(auth: AuthResponse): Me & { welcomeCode?: string } {
	const me = toMe(auth.record)
	const expires = Math.max(60, Math.floor((Date.parse(auth.expires_at) - Date.now()) / 1000)) || MONTH
	if (auth.token) {
		writeLocal(TOKEN, auth.token)
		setCookie('connect.sid', encodeURIComponent(auth.token), expires, true)
	} else {
		removeLocal(TOKEN)
	}
	setCookie('me', encodeURIComponent(JSON.stringify(me)), expires)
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

/**
 * Signs this browser out. An HttpOnly `connect.sid` is the storefront
 * server's to clear, which its proxy does on the engine's logout and on a 401;
 * the one cleared here is a cookie this script wrote.
 */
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

// ----------------------------------------------------------------- consent

/**
 * The shopper's cookie choice, as the storefront's banner saved it under `user_consent` in this
 * browser's storage: `{ ad_storage, analytics_storage }`, each "granted" or "denied", by Google
 * Consent Mode's names. Every checkout sends it as `metadata.consent`, which the order keeps as the
 * answer it was placed under; the engine sends a server-side ad purchase (Meta's Conversions API)
 * and keeps the pixel's browser block only where it says `ad_storage: "granted"`.
 *
 * Read from storage at the moment of the checkout rather than handed over by a setter, as the cart
 * id and the attribution are: nothing has to remember to call anything, it is right for every
 * method including the ones a storefront's shared code places with a cart alone, and a choice
 * changed in another tab is the one sent. No choice, or one that cannot be read, sends nothing,
 * which the engine reads as a no.
 */
export const CONSENT_KEY = 'user_consent'

export function shopperConsent(): { ad_storage: string; analytics_storage: string } | undefined {
	const saved = readJSON<{ ad_storage?: unknown; analytics_storage?: unknown }>(CONSENT_KEY)
	const answer = (v: unknown): v is 'granted' | 'denied' => v === 'granted' || v === 'denied'
	if (!saved || typeof saved !== 'object' || !answer(saved.ad_storage) || !answer(saved.analytics_storage)) return undefined
	return { ad_storage: saved.ad_storage, analytics_storage: saved.analytics_storage }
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
	/** How many reward points the signed-in shopper asked to spend (D454); the engine spends no more than it allows. */
	points?: number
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
		consent?: Record<string, string>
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
