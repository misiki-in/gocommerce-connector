import { keep, recall } from '../cache'
import { setMembersPrices } from './base.service'
import type { StorePassAnswer, StoreProfile } from '../engine'
import { GoCommerceError } from '../errors'
import { toMinor } from '../money'
import { readStaticStore } from '../static-store'
import { BaseService, mediaUrl } from './base.service'
import { StoreFacts } from './facts'
import { helloBarOf, newsTickerOf } from '../map'
import { MenuService } from './menu-service'
import { NewsletterService } from './newsletter-service'

/**
 * The engine's "no such store" answer to an `X-Store` it cannot resolve, and
 * nothing else: a 404 for a product or a page is a different question.
 */
const isStoreMissing = (err: unknown) =>
	err instanceof GoCommerceError &&
	err.status === 404 &&
	(err.code === 'store_not_found' || /store not found|no such store/i.test(err.message))

/** `$`, `€`, `₹` — from the platform's own tables rather than a list kept here. */
function symbolFor(code: string): string {
	try {
		const part = new Intl.NumberFormat('en', { style: 'currency', currency: code })
			.formatToParts(0)
			.find((p) => p.type === 'currency')
		return part?.value ?? code
	} catch {
		return code
	}
}

/**
 * The store record every page renders from.
 *
 * Theme and the rest are the storefront's own (its static store, registered
 * through `setStaticStore`); the engine has no opinion on them. Where the
 * engine does have one, it wins:
 * - the store's name, contact, logo and icon, as its owner set them in the
 *   panel. One storefront serves every store under `baseDomain`, so a name or
 *   a logo in the static record would be every store's;
 * - the settlement currency. Every price on the site is formatted with it, and
 *   a store record saying USD over an engine charging INR would print the
 *   wrong symbol on every price;
 * - the modules that back a storefront feature, and the menus.
 *
 * This runs on every request and a throw here takes every page down, so the
 * engine's half is best-effort: unreachable, the storefront still renders
 * from its own record, and the failure shows up where a price is fetched.
 */
/**
 * `theme` with the store's home-page SEO laid over `theme.content`, or nothing
 * when the store wrote none, so the static record's theme is left as it is.
 */
function homeSeo(theme: unknown, seo: StoreProfile['home_seo']): { theme?: Record<string, unknown> } {
	const fields = {
		...(seo?.title ? { seoTitle: seo.title } : {}),
		...(seo?.description ? { seoDescription: seo.description } : {}),
		...(seo?.image ? { seoImage: mediaUrl(seo.image) } : {}),
	}
	if (!Object.keys(fields).length) return {}
	const base = (theme && typeof theme === 'object' ? theme : {}) as Record<string, unknown>
	let content: unknown = base.content
	// The storefront tolerates theme content served as a JSON string; so does this.
	if (typeof content === 'string') {
		try {
			content = JSON.parse(content)
		} catch {
			content = {}
		}
	}
	const own = content && typeof content === 'object' && !Array.isArray(content) ? content : {}
	return { theme: { ...base, content: { ...own, ...fields } } }
}

export class StoreService extends BaseService {
	private readonly facts = new StoreFacts(this._fetch)

	async getStoreByIdOrDomain(_args: { storeId?: string; domain?: string } = {}) {
		const base = await readStaticStore()
		// The one failure that is not best-effort: a host under `baseDomain` naming
		// a store the engine has never heard of. That page is a 404, not a render
		// of the static record, so the storefront's 404 route can take it from here.
		const store = this.store
		const [plugins, live] = await Promise.all([
			this.facts.plugins().catch((err) => {
				if (store && isStoreMissing(err)) {
					throw new GoCommerceError(`store not found: no store "${store}" on this engine`, 404, 'store_not_found')
				}
				return undefined
			}),
			this.live().catch(() => ({})),
		])
		const known = `${this.creds.apiUrl ?? ''}|${store ?? ''}|closed`
		const closed = plugins ? keep(known, closedOf(plugins)) : recall<StoreClosed>(known)
		// `id` must be truthy and stable: the storefront keys a cookie on it.
		return { ...base, ...live, closed, id: base.id || 'gocommerce' }
	}

	async getStore(storeId?: string) {
		return this.getStoreByIdOrDomain({ storeId })
	}

	/**
	 * The storefront's sitemap route asks for `/api/stores/<id>` and serves the
	 * `sitemap` path it gets back from `PUBLIC_SITEMAP_URL`. With ext/sitemaps
	 * installed, `/sitemaps/sitemap.xml` under `PUBLIC_SITEMAP_URL=<engine>/x`
	 * is the engine's own sitemap; without it, an empty path is the route's
	 * clean 404 rather than a crash.
	 */
	override async get<T = any>(path: string): Promise<T> {
		if (path.split('?')[0].startsWith('/api/stores/')) {
			const on = await this.facts.pluginOn('sitemap')
			return { sitemap: on ? '/sitemaps/sitemap.xml' : '' } as T
		}
		return super.get<T>(path)
	}

	/**
	 * The storefront's newsletter box posts `{ email }` to Litekart's
	 * `/api/newsletter/subscribe` through this verb; ext/newsletter is where
	 * that list lives here.
	 */
	override async post<T = any>(path: string, data?: unknown): Promise<T> {
		if (path.split('?')[0] === '/api/newsletter/subscribe') {
			const { email, name } = (data ?? {}) as { email?: string; name?: string }
			return (await new NewsletterService(this._fetch).subscribe({
				email: email ?? '',
				name,
				source: 'storefront',
			})) as T
		}
		return super.post<T>(path, data)
	}

	/**
	 * A closed store's password (D170), traded for a pass. Never throws. The
	 * engine allows 20 tries an hour per client, and sees this server as the
	 * client unless `clientAddress`, the shopper's, travels as `X-Forwarded-For`.
	 */
	async unlockStore(password: string, { clientAddress }: { clientAddress?: string } = {}): Promise<StoreUnlock> {
		const typed = password.trim()
		if (!typed) return { outcome: 'wrong' }
		try {
			return { outcome: 'unlocked', pass: await this.storePass({ password: typed }, clientAddress) }
		} catch (err) {
			return { outcome: (err instanceof GoCommerceError && UNLOCK_REFUSED[err.status]) || 'unavailable' }
		}
	}

	/**
	 * A pass checked without spending a try: the pass, or null when it is wrong,
	 * expired, ended by a new password, or the store takes none now. Throws when
	 * the engine cannot say.
	 */
	async checkStorePass(token: string): Promise<StorePass | null> {
		if (!token) return null
		try {
			return await this.storePass({ token })
		} catch (err) {
			if (err instanceof GoCommerceError && (err.status === 422 || err.status === 404)) return null
			throw err
		}
	}

	private async storePass(body: { password: string } | { token: string }, clientAddress?: string): Promise<StorePass> {
		const answer = await this.data<StorePassAnswer | null>('/api/store/password', {
			method: 'POST',
			body,
			headers: clientAddress && ONE_IP_ADDRESS.test(clientAddress) ? { 'X-Forwarded-For': clientAddress } : undefined,
		})
		const expiresAt = new Date(answer?.expires_at ?? NaN)
		if (!answer?.token || Number.isNaN(expiresAt.getTime())) {
			throw new GoCommerceError('The commerce engine answered a store pass without its token or expiry.', 502)
		}
		return { token: answer.token, expiresAt }
	}

	private async live(): Promise<Record<string, unknown>> {
		const [ready, plugins, menus, base, profile, ships, sellers] = await Promise.all([
			this.facts.ready(),
			this.facts.plugins().catch(() => new Map()),
			new MenuService(this._fetch).engineMenus(),
			readStaticStore(),
			this.facts.profile().catch(() => null),
			// An engine without the route rules nothing out.
			this.facts.shipsTo().catch(() => ({ everywhere: true, countries: [] as string[] })),
			this.facts.hasSellers(),
		])
		const code = ready.currency
		const sameCurrency = (base.currency?.code ?? base.currencyCode) === code
		const flag = (on: boolean) => ({ ...(on ? { active: true } : { active: false }) })
		const members = (plugins.get('sign-in-to-shop')?.settings ?? {}) as Record<string, unknown>
		setMembersPrices(plugins.has('sign-in-to-shop') && members.show_products === true)
		const basePlugins = (base.plugins ?? {}) as Record<string, Record<string, unknown>>
		return {
			// Only what the owner filled in: an empty name keeps the static one.
			...(profile?.name ? { name: profile.name } : {}),
			...(profile?.email ? { businessEmail: profile.email } : {}),
			...(profile?.phone ? { businessPhone: profile.phone } : {}),
			// The store's pictures (D148), the same: one it has not chosen keeps the static one.
			// Its own logo also replaces the static dark logo, which would be the deployment's
			// mark beside this store's; without a dark one of its own, its logo is the fallback.
			...(profile?.logo_url ? { logo: mediaUrl(profile.logo_url), logoDark: undefined } : {}),
			...(profile?.logo_dark_url ? { logoDark: mediaUrl(profile.logo_dark_url) } : {}),
			...(profile?.icon_url ? { favicon: mediaUrl(profile.icon_url) } : {}),
			// What the contact page shows (D156), only what the store published. The address
			// in the shape the storefront's contact page and home-page JSON-LD already read. The
			// country beside it, not over `country`: that is the address form's default country.
			...(profile?.country ? { businessCountry: profile.country } : {}),
			...(profile?.address
				? {
						address: {
							street: [profile.address.line1, profile.address.line2].filter(Boolean).join(', '),
							city: profile.address.city,
							state: profile.address.state,
							pincode: profile.address.postal_code,
							country: profile.address.country,
						},
					}
				: {}),
			// Who the seller is, published with the address (D600), for a theme's footer.
			...(profile?.legal_name ? { businessLegalName: profile.legal_name } : {}),
			...(profile?.tax_id ? { businessTaxId: profile.tax_id } : {}),
			...(profile?.map_location ? { mapLocation: profile.map_location } : {}),
			...(profile?.opening_hours?.length ? { openingHours: profile.opening_hours } : {}),
			// The home page's head, as the owner wrote it on Store settings. Into the
			// theme content the home page already reads its title and picture from, over
			// the static record's, so the static record's other copy stays. Its own
			// key for the description: theme content's `description` is shown copy.
			...homeSeo(base.theme, profile?.home_seo),
			// Where search engines should find the store, and whether to let them (D535).
			...(profile?.storefront_url ? { storefrontUrl: profile.storefront_url } : {}),
			noindex: profile?.noindex === true,
			currencyCode: code,
			currencySymbol: sameCurrency ? (base.currencySymbol ?? symbolFor(code)) : symbolFor(code),
			currency: {
				...(base.currency ?? {}),
				code,
				symbol: sameCurrency ? (base.currency?.symbol ?? symbolFor(code)) : symbolFor(code),
				includesTax: profile?.prices_include_tax,
			},
			language: ready.language,
			languages: profile?.languages ?? [ready.language],
			plugins: {
				...basePlugins,
				// In enquiry mode the button replaces Add to bag; the contact module's question goes beside it.
				enquiryMode: {
					...basePlugins.enquiryMode,
					...flag(plugins.has('enquiry-mode')),
					buttonText: plugins.get('enquiry-mode')?.settings?.button,
				},
				// The hello bar and news ticker the store switched on in Themes › Storefront extras. They
				// were never passed on, so a store saw neither unless its theme's announcement line was on.
				hellobar: helloBarOf(plugins.get('hello-bar')),
				newsTicker: newsTickerOf(plugins.get('news-ticker')),
				// D328: checkout on one page instead of address then payment. Per store, so the
				// engine decides and a shared static record cannot switch it on for everyone.
				onePageCheckout: flag(plugins.has('one-page-checkout')),
				// D413: the home page's delivery location bar, per store like the switch above.
				locationBar: flag(plugins.has('location-bar')),
				// D414: the home page's category row on phones, the same way.
				categoryRow: flag(plugins.has('category-row')),
				// D586: the store's blog; while off, /blog and its links are absent.
				blog: flag(plugins.has('blog')),
				// The seller pages (/vendors, /store/[slug]) open once the store has a seller.
				// Not isMultiVendor: that also offers shoppers "Join as a vendor", and a
				// GoCommerce store creates its sellers itself (D308).
				marketplace: flag(sellers),
				// The "Join as a vendor" page and its links: open while the store's marketplace
				// plugin is on, before it has a seller, since that is when it needs applicants.
				vendorApplications: flag(plugins.has('marketplace')),
				// D418: checkout leaves out its free-delivery banner and a zero Shipping line.
				hideFreeDelivery: flag(plugins.has('hide-free-delivery')),
				// D484: an order's "Order again" button and the quick-order page. The engine
				// refuses both routes while it is off.
				quickOrder: flag(plugins.has('quick-order')),
				// D485: products carry their boxes and cartons, and a bag line can be one.
				packSizes: flag(plugins.has('pack-sizes')),
				// Whether a shopper may check out without signing in (D340). The engine refuses
				// a guest's order when it is off; this lets checkout ask for the sign-in first.
				// With no plugin list at all (the engine unreachable) it reads as on: the engine
				// still refuses, and a blip must not send every shopper to sign in.
				isGuestCheckout: flag((!plugins.size || plugins.has('guest-checkout')) && !plugins.has('sign-in-to-shop')),
				// D341: only signed-in customers may browse, so the storefront puts a sign-in screen
				// in front of its shopping pages. The engine refuses a guest's order either way.
				// D449: unless the store shows its products, when guests browse and see no prices.
				signInToShop: flag(plugins.has('sign-in-to-shop') && members.show_products !== true),
				pricesForMembers: flag(plugins.has('sign-in-to-shop') && members.show_products === true),
				// D449: no new accounts from the storefront; the store adds its customers.
				closedSignups: flag(plugins.has('sign-in-to-shop') && members.close_signups === true),
				// D445: the robot check on the contact, enquiry and dealer forms. The site key is
				// public; the secret stays in the engine, which checks each form's token.
				turnstile: {
					...flag(plugins.has('turnstile') && !!plugins.get('turnstile')?.settings?.site_key),
					siteKey: String(plugins.get('turnstile')?.settings?.site_key ?? ''),
				},
				productEnquiries: flag(
					plugins.has('contact-form') && String(plugins.get('contact-form')?.settings?.enquiries) !== 'false',
				),
				// Features this connector serves from a module: on exactly when the
				// module is installed and switched on, whatever the static record says.
				isWishlist: { ...basePlugins.isWishlist, ...flag(plugins.has('wishlist')) },
				// Refer a friend (D468): the account menu offers the shopper's code page while it is on.
				referrals: flag(plugins.has('referrals')),
				// Reward points (D454): the account's points page and checkout's "use my points".
				rewardPoints: flag(plugins.has('reward-points')),
				// The corner button and the contact page's WhatsApp card read the number from
				// here; the engine's plugin holds it, in international digits.
				whatsappChatButton: {
					...basePlugins.whatsappChatButton,
					...flag(plugins.has('whatsapp-chat')),
					...(plugins.has('whatsapp-chat')
						? {
								phone: String(plugins.get('whatsapp-chat')?.settings?.phone ?? ''),
								message: String(plugins.get('whatsapp-chat')?.settings?.message ?? ''),
							}
						: {}),
				},
				// Criteo's OneTag, for this store's own account. The engine decides: on a shared
				// deployment the static record is every store's, and one store's account must
				// never load on another's pages.
				criteo: {
					...basePlugins.criteo,
					...flag(plugins.has('criteo')),
					...(plugins.has('criteo') ? { accountId: String(plugins.get('criteo')?.settings?.account_id ?? '') } : {}),
				},
				// The line under a product's price about EMI. The engine alone decides, as for the
				// ad tags: a static record could promise an offer this store never set up.
				emiNote: emiNote(plugins, code),
				// The badges checkout and the product page show, one per line of the plugin's box.
				// Off or empty, the storefront keeps its own three.
				trustBadges: trustBadges(plugins),
				// BotPenguin's chatbot (GoCommerce D411): the bot's IDs and nothing else.
				botpenguin: botPenguin(plugins),
				// Freshchat and JivoChat (GoCommerce D458): the same, their IDs and nothing else.
				freshchat: freshchat(plugins),
				jivochat: jivoChat(plugins),
				// Tidio and tawk.to: the same, the IDs their script addresses need and nothing else.
				tidio: tidio(plugins),
				tawkTo: tawkTo(plugins),
				// Max, our own chat helper (GoCommerce D419): the store's welcome line and ways to reach it.
				maxChat: maxChat(plugins),
				// Order on WhatsApp, part 2 (D271): what checkout itself enforces, so the
				// bag and the address step can say it before the engine refuses.
				...orderRules(plugins),
				isProductReviewsAndRatings: {
					...basePlugins.isProductReviewsAndRatings,
					...flag(plugins.has('product-reviews')),
				},
				// Google Customer Reviews (ext/google-reviews): the confirmation page's survey offer,
				// whose fields the engine builds from the order, and Google's store widget, which
				// belongs to the same programme and so needs the survey on.
				googleReviewsOptIn: {
					...basePlugins.googleReviewsOptIn,
					...flag(googleSetting(plugins, 'customer_reviews') === true),
				},
				googleStoreWidget: storeWidget(plugins),
				// The footer's sign-up box posts to ext/newsletter, and the theme editor's footer
				// switch (D131) can only show it while that is on.
				newsletter: { ...basePlugins.newsletter, ...flag(plugins.has('newsletter')) },
				// The ad and analytics tags (D160). The engine decides, not the static record:
				// one storefront serves every store, and one store's pixel must never
				// load on another's pages.
				...adTags(plugins),
				googleTagManager: googleTags(plugins),
				...siteTags(plugins),
				// Discount codes are core: every GoCommerce store takes them, so
				// the code box is shown whatever the static record says.
				isDiscountCoupons: { ...basePlugins.isDiscountCoupons, active: true },
				// The engine resizes the store's own pictures in Cloudflare's URL shape
				// (D139), so the storefront's srcset asks it for each width. Its public
				// origin, not the proxy path: an <img> needs no CORS, and the proxy would
				// put every picture through the storefront's server.
				...(profile?.images_path && this.creds.apiUrl
					? {
							imageCdn: {
								provider: 'cloudflare',
								url: this.creds.apiUrl.trim().replace(/\/+$/, '') + profile.images_path,
								active: true,
							},
						}
					: {}),
			},
			...(menus?.length ? { menu: menus } : {}),
			...deliverable(base, ships),
			// The one way this store signs customers in (D116), which the sign-in
			// form reads as PHONE or EMAIL. Without the accounts module the static
			// record says.
			...(plugins.has('identity')
				? { loginType: LOGIN_TYPES[String(plugins.get('identity')?.settings?.login_method)] ?? 'EMAIL' }
				: {}),
		}
	}
}

export const storeService = new StoreService()

/** A store its owner closed (D170): the message to show, and whether a password lets a visitor in. */
export type StoreClosed = { message: string; password: boolean }

export type StorePass = { token: string; expiresAt: Date }

export type StoreUnlock =
	{ outcome: 'unlocked'; pass: StorePass } | { outcome: 'wrong' | 'throttled' | 'open' | 'unavailable' }

const ONE_IP_ADDRESS = /^[\da-f.:]{2,45}$/i

const UNLOCK_REFUSED: Partial<Record<number, 'wrong' | 'throttled' | 'open'>> = {
	422: 'wrong',
	429: 'throttled',
	404: 'open',
}

function closedOf(plugins: Map<string, { settings?: Record<string, unknown> }> | undefined): StoreClosed | undefined {
	const plugin = plugins?.get('store-close')
	if (!plugin) return undefined
	return { message: String(plugin.settings?.message ?? ''), password: plugin.settings?.password === true }
}

/**
 * The BotPenguin chat plugin: on with the bot's IDs, which the engine checked as it saved them. Checked
 * again here, as they go into a page: anything but letters, numbers and commas turns it off.
 */
export function botPenguin(plugins: Map<string, { settings?: Record<string, unknown> }>): { active: boolean; botId?: string } {
	const id = String(plugins.get('botpenguin')?.settings?.bot_id ?? '').replace(/\s+/g, '')
	return plugins.has('botpenguin') && /^[A-Za-z0-9]{20,32}(,[A-Za-z0-9]{20,32}){0,2}$/.test(id) ? { active: true, botId: id } : { active: false }
}

/**
 * Freshchat's web messenger (GoCommerce D458): on with its token, a UUID, and the host its script comes
 * from, which must be a freshchat.com address. Checked again here, as both go into a page.
 */
export function freshchat(plugins: Map<string, { settings?: Record<string, unknown> }>): { active: boolean; token?: string; host?: string } {
	const s = plugins.get('freshchat')?.settings
	const token = String(s?.token ?? '').replace(/\s+/g, '')
	const raw = String(s?.host ?? '').replace(/\s+/g, '').replace(/\/$/, '').toLowerCase()
	const host = raw === '' ? 'https://wchat.freshchat.com' : raw.startsWith('https://') ? raw : 'https://' + raw
	return plugins.has('freshchat') &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token) &&
		/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.freshchat\.com$/.test(host)
		? { active: true, token, host }
		: { active: false }
}

/** JivoChat (GoCommerce D458): on with its widget ID, letters and numbers only. */
export function jivoChat(plugins: Map<string, { settings?: Record<string, unknown> }>): { active: boolean; widgetId?: string } {
	const id = String(plugins.get('jivochat')?.settings?.widget_id ?? '').replace(/\s+/g, '')
	return plugins.has('jivochat') && /^[A-Za-z0-9]{6,32}$/.test(id) ? { active: true, widgetId: id } : { active: false }
}

/** Tidio: on with its public key, which goes into `code.tidio.co/<key>.js`, so letters and numbers only. */
export function tidio(plugins: Map<string, { settings?: Record<string, unknown> }>): { active: boolean; publicKey?: string } {
	const key = String(plugins.get('tidio')?.settings?.public_key ?? '').replace(/\s+/g, '')
	return plugins.has('tidio') && /^[A-Za-z0-9]{20,40}$/.test(key) ? { active: true, publicKey: key } : { active: false }
}

/**
 * tawk.to: on with its property ID and widget ID, which go into `embed.tawk.to/<property>/<widget>`.
 * The shapes are the ones tawk.to's own WordPress plugin checks: 24 hex digits, and up to 50 letters
 * and numbers for the widget, "default" when the store left it empty.
 */
export function tawkTo(plugins: Map<string, { settings?: Record<string, unknown> }>): {
	active: boolean
	propertyId?: string
	widgetId?: string
} {
	const s = plugins.get('tawk-to')?.settings
	const propertyId = String(s?.property_id ?? '').replace(/\s+/g, '')
	const widgetId = String(s?.widget_id ?? '').replace(/\s+/g, '') || 'default'
	return plugins.has('tawk-to') && /^[0-9A-Fa-f]{24}$/.test(propertyId) && /^[A-Za-z0-9]{1,50}$/.test(widgetId)
		? { active: true, propertyId, widgetId }
		: { active: false }
}

/**
 * Max chat (GoCommerce D419): on with whatever the store set, each piece checked again here as it goes
 * into the page. A value that is not plain text, or not a number or an address, is left out.
 */
export function maxChat(plugins: Map<string, { settings?: Record<string, unknown> }>): {
	active: boolean
	welcome?: string
	whatsapp?: string
	phone?: string
	email?: string
	bot?: string
} {
	if (!plugins.has('max-chat')) return { active: false }
	const s = plugins.get('max-chat')?.settings ?? {}
	const text = (k: string) => String(s[k] ?? '').replace(/\s+/g, ' ').trim()
	const out: { active: boolean; welcome?: string; whatsapp?: string; phone?: string; email?: string; bot?: string } = { active: true }
	const welcome = text('welcome')
	if (welcome && welcome.length <= 200 && !/[<>]/.test(welcome)) out.welcome = welcome
	for (const k of ['whatsapp', 'phone'] as const) if (/^\+?[0-9][0-9 ()-]{5,18}$/.test(text(k))) out[k] = text(k)
	if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(text('email'))) out.email = text('email')
	if (/^[A-Za-z0-9_-]{4,64}$/.test(text('bot'))) out.bot = text('bot')
	return out
}

function trustBadges(plugins: Map<string, { settings?: Record<string, unknown> }>): { active: boolean; badges: string[] } {
	const badges = String(plugins.get('trust-badges')?.settings?.badges ?? '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
	return { active: badges.length > 0, badges }
}

type EmiNote = { active: boolean; noCostMonths?: number; minPrice?: number }

/**
 * The emi-note plugin's settings, each dropped unless it is a usable number: a monthly
 * amount is only ever shown for a real no-cost offer, so a missing, zero or malformed
 * month count must read as no offer at all. `minPrice` is in minor units.
 */
function emiNote(plugins: Map<string, { settings?: Record<string, unknown> }>, currency: string): EmiNote {
	const plugin = plugins.get('emi-note')
	if (!plugin) return { active: false }
	const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN)
	const months = num(plugin.settings?.no_cost_months)
	const min = num(plugin.settings?.min_price)
	return {
		active: true,
		noCostMonths: Number.isInteger(months) && months >= 2 ? months : undefined,
		minPrice: Number.isFinite(min) && min > 0 ? toMinor(min, currency) : undefined,
	}
}

/**
 * Pickup from the shop, a minimum order (in major units, as the storefront shows money),
 * a pause on orders, and the questions checkout asks (D271). Each is `{ active: false }`
 * while its plugin is off, so a storefront that never heard of it changes nothing.
 * A question ending in `*` must be answered; the engine knows it by its words without the star.
 */
function orderRules(plugins: Map<string, { settings?: Record<string, unknown> }>) {
	const on = (key: string) => plugins.get(key)
	const pickup = on('store-pickup')
	const minimum = on('minimum-order')
	const paused = on('pause-orders')
	const asks = on('checkout-questions')
	const wrap = on('gift-wrap')
	const wrapPrice = Number(wrap?.settings?.price)
	const amount = Number(minimum?.settings?.amount)
	const questions = String(asks?.settings?.questions ?? '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => (line.endsWith('*') ? { text: line.slice(0, -1).trim(), required: true } : { text: line, required: false }))
		.filter((q) => q.text)
	return {
		pickup: pickup ? { active: true, address: String(pickup.settings?.address ?? '') } : { active: false },
		minimumOrder: minimum && amount > 0 ? { active: true, amount } : { active: false },
		ordersPaused: paused
			? {
					active: true,
					message: String(paused.settings?.message || 'We are not taking orders right now. Please check back soon.'),
				}
			: { active: false },
		checkoutQuestions: asks && questions.length ? { active: true, questions } : { active: false },
		/**
		 * Gift wrapping (D431), its price in major units; the engine charges its own figure. `byOrder`:
		 * one tick at checkout wraps the whole order; `byItem`: a tick under each basket line, the price
		 * for each item wrapped (D433). A store that never chose wraps the whole order.
		 */
		giftWrap: wrap
			? {
					active: true,
					price: wrapPrice >= 0 ? wrapPrice : 0,
					byOrder: wrap.settings?.mode !== 'By item',
					byItem: wrap.settings?.mode === 'By item' || wrap.settings?.mode === 'Both',
				}
			: { active: false },
	}
}

/** Each tag's engine plugin, the setting that holds its ID, and its name on the store record. */
const AD_TAGS = [
	['meta-pixel', 'pixel_id', 'facebookPixel'],
	['microsoft-clarity', 'project_id', 'microsoftClarity'],
	['hotjar', 'site_id', 'hotjar'],
	['tiktok-pixel', 'pixel_id', 'tiktokPixel'],
	['pinterest-tag', 'tag_id', 'pinterestTag'],
	['snapchat-pixel', 'pixel_id', 'snapchatPixel'],
	// GoCommerce D461: two more tags and three chat widgets, each one ID the storefront checks again.
	['microsoft-ads', 'tag_id', 'microsoftAds'],
	['mixpanel', 'project_token', 'mixpanel'],
	['intercom', 'app_id', 'intercom'],
	['zoho-salesiq', 'widget_code', 'zohoSalesiq'],
	['zendesk-chat', 'key', 'zendeskChat'],
] as const

/** On with its ID, or off with none, so a storefront has nothing to load by mistake. */
function adTags(plugins: Map<string, { settings?: Record<string, unknown> }>) {
	return Object.fromEntries(
		AD_TAGS.map(([key, field, name]) => {
			const id = String(plugins.get(key)?.settings?.[field] ?? '').trim()
			return [name, id ? { active: true, id } : { active: false }]
		}),
	)
}

/**
 * Umami and Plausible, which the storefront puts in each page's head. Each is on only with every
 * field it needs, so the static record's switch never decides: on a
 * shared deployment it is every store's. Plausible's script is plausible.io's unless the store
 * hosts its own, as the engine's default says.
 */
function siteTags(plugins: Map<string, { settings?: Record<string, unknown> }>) {
	const field = (key: string, name: string) => String(plugins.get(key)?.settings?.[name] ?? '').trim()
	const umami = { scriptUrl: field('umami', 'script_url'), websiteId: field('umami', 'website_id') }
	const plausible = {
		domain: field('plausible', 'domain'),
		scriptUrl: field('plausible', 'script_url') || 'https://plausible.io/js/script.js',
	}
	const scripts = { html: field('header-scripts', 'html'), thankYouHtml: field('header-scripts', 'thank_you_html') }
	return {
		umami: plugins.has('umami') && umami.scriptUrl && umami.websiteId ? { active: true, ...umami } : { active: false },
		plausible: plugins.has('plausible') && plausible.domain ? { active: true, ...plausible } : { active: false },
		// A store's own code on its own pages (GoCommerce D527): the engine's switch decides, never
		// the static record, which is every store's on a shared deployment.
		headerScripts:
			plugins.has('header-scripts') && (scripts.html || scripts.thankYouHtml) ? { active: true, ...scripts } : { active: false },
	}
}

/**
 * The google-analytics plugin in the shape the storefront has always read under
 * `googleTagManager`: its tag IDs, and the Ads conversion label as the purchase's
 * conversion. Off with no IDs when none is filled in.
 */
function googleTags(plugins: Map<string, { settings?: Record<string, unknown> }>) {
	const s = plugins.get('google-analytics')?.settings ?? {}
	const id = (field: string) => String(s[field] ?? '').trim()
	// Google Ads shows a conversion as `send_to: 'AW-…/label'`, and an owner may paste all of it.
	const [account, part] = id('conversion_label').split('/')
	const label = part === undefined ? account : part
	const ads = id('google_ads_id') || (part === undefined ? '' : account)
	const tags = [id('ga4_measurement_id'), ads, id('gtm_container_id')].filter(Boolean)
	if (!tags.length) return { active: false }
	return { active: true, tags, conversions: ads && label ? [{ event: 'purchase', label }] : [] }
}

type Country = { code: string; name: string; [k: string]: unknown }

/**
 * The address form's countries narrowed to where the store delivers (D117).
 * Each keeps the static record's entry, which may carry more than a name; a
 * country the record lacks is named by the browser's own list. One country is
 * also the default, and so is the first when the static default is not one of
 * them. Everywhere changes nothing.
 */
function deliverable(
	base: { country?: Country; countries?: Country[] },
	ships: { everywhere: boolean; countries: string[] },
): { countries?: Country[]; country?: Country } {
	if (ships.everywhere || !ships.countries.length) return {}
	const known = new Map((base.countries ?? []).map((c) => [String(c.code).toUpperCase(), c]))
	const countries = ships.countries.map((code) => known.get(code) ?? { code, name: regionName(code) })
	const keep = base.country && ships.countries.includes(String(base.country.code).toUpperCase())
	return { countries, ...(keep ? {} : { country: countries[0] }) }
}

function regionName(code: string): string {
	try {
		return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code
	} catch {
		return code
	}
}

const googleSetting = (plugins: Map<string, { settings?: Record<string, unknown> }>, key: string) =>
	plugins.get('google-reviews')?.settings?.[key]

/** Google's store widget, where the store placed it; off without the survey. */
function storeWidget(plugins: Map<string, { settings?: Record<string, unknown> }>) {
	const where = googleSetting(plugins, 'store_widget')
	if (googleSetting(plugins, 'customer_reviews') !== true || !where) return { active: false }
	return { active: true, position: where === 'Bottom left' ? 'LEFT_BOTTOM' : 'RIGHT_BOTTOM' }
}

/** The sign-in form's names for the store's choice (D116, D118). */
const LOGIN_TYPES: Record<string, string> = { phone_otp: 'PHONE', email_or_phone: 'BOTH', email_password: 'EMAIL' }
