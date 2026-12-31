/**
 * Engine shapes to storefront shapes.
 *
 * Svelte Commerce's types were drawn around Litekart's API, so every connector
 * is a translation and this file is most of ours. Four rules run through it:
 *
 *   1. Ids cross as strings. The storefront matches variants and cart lines
 *      with `===` against ids it read from a URL.
 *   2. Money crosses as a major-unit number, through money.ts and nowhere else.
 *   3. A field the engine does not have is empty, never invented. There is no
 *      popularity score, so none is made up; there is no compare-at price, so
 *      `mrp` equals the price rather than 0, which would render as a 100%
 *      discount on everything in the shop.
 *   4. Lists are always arrays. Product cards read `variants[0]` unguarded.
 */
import type {
	CustomizerLineDesign,
	AddOn,
	ColourLink,
	Address,
	Cart,
	CartOffer,
	CartLine,
	Category,
	CheckoutQuote,
	CmsPage,
	Collection,
	Customer,
	IdentityAddress,
	Order,
	OrderMessage,
	OrderSeller,
	PartialCOD,
	ReplacementOffer,
	ReplacementRequest,
	OrderLine,
	Product,
	Review,
	SearchDoc,
	SizeChart,
	Variant,
	VariantPack,
	Vendor,
	FreeShipping,
	DiscountedLine,
	CheckoutResult,
} from './engine'
import { minorToMajor, toMajor, type Money } from './money'
import type { CartExtras, StorefrontAddress } from './browser'
import { mediaUrl } from './services/base.service'

const str = (v: number | string | null | undefined): string => (v === null || v === undefined ? '' : String(v))

const arr = <T>(v: T[] | null | undefined): T[] => v ?? []

// ---------------------------------------------------------------- products

/** Variants a shopper can see: inactive ones are the merchant's business. */
const liveVariants = (p: Product): Variant[] => arr(p.variants).filter((v) => v.active)

function variantImages(v: Variant): string[] {
	const out: string[] = []
	for (const img of [v.image, ...arr(v.images)]) {
		const url = mediaUrl(img?.url)
		if (url && (img?.kind ?? 'image') === 'image' && !out.includes(url)) out.push(url)
	}
	return out
}

/**
 * The video files a variant nominates: a colour's outfit on film, uploaded to the store and
 * sniffed as MP4 or WebM by the engine, which refuses a YouTube or Vimeo link on a variant.
 */
export function variantVideos(v: Variant): string[] {
	const out: string[] = []
	for (const m of arr(v.images)) {
		const url = m.kind === 'video' ? mediaUrl(m.url) : null
		if (url && !out.includes(url)) out.push(url)
	}
	return out
}

/**
 * A variant's gallery, pictures and videos in the order the merchant put them: what the storefront
 * swaps to when the colour is picked, and plays a video from. The thumbnail is never a video.
 */
function variantGallery(v: Variant): string[] {
	const out: string[] = []
	for (const m of arr(v.images)) {
		const url = m.kind === 'image' || m.kind === 'video' ? mediaUrl(m.url) : null
		if (url && !out.includes(url)) out.push(url)
	}
	// An engine from before the list sends the thumbnail alone.
	for (const url of variantImages(v)) if (!out.includes(url)) out.push(url)
	return out
}

/**
 * Every picture the public API offers for a product: the lead image, the
 * product's gallery (on the single product, D134), then each variant's.
 */
export function productImages(p: Product): string[] {
	const out: string[] = []
	const push = (url?: string | null) => {
		if (url && !out.includes(url)) out.push(url)
	}
	// variantImages has already resolved its own; resolving twice would prefix twice.
	push(mediaUrl(p.image_url))
	// A listing has no media list, only the lead and the next picture for a card's hover.
	push(mediaUrl(p.hover_image_url))
	for (const m of arr(p.media)) if (m.kind === 'image') push(mediaUrl(m.url))
	for (const v of arr(p.variants)) for (const url of variantImages(v)) push(url)
	return out
}

/**
 * The product's videos, an upload or a YouTube link, in the gallery's order
 * (D134). They follow the pictures in `images`, where the storefront's gallery
 * plays them; a card's thumbnail is never one.
 */
export function productVideos(p: Product): string[] {
	const out: string[] = []
	for (const m of arr(p.media)) {
		const url = m.kind === 'video' ? mediaUrl(m.url) : null
		if (url && !out.includes(url)) out.push(url)
	}
	return out
}

/** A product's highlight lines: text only, the empty ones left out (D134). */
function highlightsOf(p: Product): string[] {
	const raw = p.metadata?.highlights
	if (!Array.isArray(raw)) return []
	return raw.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean)
}

/**
 * A product's named sections (GoCommerce D534): Ingredients, How to use, each
 * a title and plain text, drawn under the buy box as text, never as markup.
 * A row missing either half is left out.
 */
function sectionsOf(p: Product): { title: string; text: string }[] {
	const raw = p.metadata?.sections
	if (!Array.isArray(raw)) return []
	return raw
		.map((s: any) => ({ title: typeof s?.title === 'string' ? s.title.trim() : '', text: typeof s?.text === 'string' ? s.text.trim() : '' }))
		.filter((s) => s.title && s.text)
}

/**
 * A manufacturing or expiry month (GoCommerce D542), stored as "YYYY-MM" and
 * shown as a label prints it, "08/2026". Anything else is null: nothing shown.
 */
function monthOf(raw: unknown): string | null {
	const m = typeof raw === 'string' ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(raw.trim()) : null
	return m ? `${m[2]}/${m[1]}` : null
}

/**
 * The months a variant shows (D551): its own pair when it has either month,
 * else the product's (D542). The pair falls back whole, so a variant's expiry
 * is never shown beside another batch's manufacturing month.
 */
function monthsOf(v: Variant | undefined, p: Product): { manufactured: string | null; expires: string | null } {
	const own = { manufactured: monthOf(v?.metadata?.manufactured), expires: monthOf(v?.metadata?.expires) }
	if (own.manufactured || own.expires) return own
	return { manufactured: monthOf(p.metadata?.manufactured), expires: monthOf(p.metadata?.expires) }
}

/** The fewest units of the product one order may carry (D436): 1 when the store set no minimum. */
function minQuantityOf(raw: unknown): number {
	const n = Number(raw)
	return Number.isInteger(n) && n > 1 ? n : 1
}

/**
 * A pack's own minimum, or null when it has none. Unlike a product's, 1 is a
 * real answer here: the nearest minimum set replaces the farther ones, so a
 * box with a minimum of 1 sells alone while singles go in fives.
 */
function setMinOf(raw: unknown): number | null {
	if (raw === null || raw === undefined || raw === '') return null
	const n = Number(raw)
	return Number.isInteger(n) && n >= 1 ? n : null
}

/**
 * A variant's weight as the merchant entered it (D592): `{ weight: 1.5, weightUnit: 'L' }` for a
 * 1.5 litre bottle, not 1500 grams. The engine renders the stored grams in the variant's unit
 * ("500 ml", "1.5 L", "2 kg"), so the number and the unit are read off that and no conversion
 * factor lives here. An engine that sends grams alone gets grams; no weight is two nulls.
 */
export function weightOf(v: Variant | undefined): { weight: number | null; weightUnit: string | null } {
	if (v?.weight_grams == null) return { weight: null, weightUnit: null }
	const shown = /^\s*(-?\d+(?:\.\d+)?)\s*(\S+)\s*$/.exec(v.weight ?? '')
	if (shown) return { weight: Number(shown[1]), weightUnit: shown[2] }
	return { weight: v.weight_grams, weightUnit: 'g' }
}

function freeGiftOf(p: Product): string | null {
	const raw = p.metadata?.free_gift
	return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

/**
 * The product's quantity pricing (D566): `[{ from, to, price }]` in quantity
 * order, `to` null on the last slab, prices in major units like every other
 * price here. Empty when the product has none, or the store is not on Pro.
 */
export function quantityPricesOf(p: Product): { from: number; to: number | null; price: number }[] {
	const slabs = Array.isArray(p.quantity_prices) ? p.quantity_prices : []
	return slabs.map((s, i) => ({
		from: s.min_quantity,
		to: i + 1 < slabs.length ? slabs[i + 1].min_quantity - 1 : null,
		price: minorToMajor(s.amount_minor, p.currency)
	}))
}

/**
 * The product's size chart (D329), as the storefront draws it: null when there
 * is none or it is not one, short rows padded so every row answers every column.
 */
export function sizeChartOf(p: Product): SizeChart | null {
	const c = p.size_chart
	if (!c || !Array.isArray(c.columns) || !Array.isArray(c.rows)) return null
	const columns = c.columns.map((x) => String(x ?? '').trim())
	const rows = c.rows
		.filter((r) => r && typeof r.size === 'string' && r.size.trim())
		.map((r) => ({
			size: r.size.trim(),
			values: columns.map((_, i) => String((Array.isArray(r.values) ? r.values[i] : '') ?? '').trim()),
		}))
	if (!columns.length || !rows.length) return null
	return { unit: c.unit === 'cm' ? 'cm' : 'in', columns, rows }
}

export function toVariant(v: Variant, p: Product, optionless: boolean) {
	const images = variantImages(v)
	const options = arr(p.options)
	return {
		id: str(v.id),
		productId: str(v.product_id),
		// The storefront picks the default variant of an optionless product by
		// this exact title, and hides the variant name when it sees it.
		title: optionless ? 'default' : v.label || v.sku,
		sku: v.sku,
		barcode: v.barcode ?? null,
		price: toMajor(v.price),
		mrp: toMajor(v.compare_at_price ?? v.price),
		// The engine's own vocabulary, unchanged: `available` is on hand minus
		// reserved; an untracked variant is never managed, so its count is moot.
		stock: v.active ? v.available : 0,
		manageInventory: v.active ? v.track_inventory : true,
		allowBackorder: v.active && v.continue_selling,
		/** The merchant's stated ship-from day, YYYY-MM-DD, or null (D356). Show it as "Ships from", never as an arrival date. */
		shipsFrom: v.ships_from || null,
		/** This variant's own minimum order quantity, over its units alone (D592), or null when it has none. Set, it replaces the product's, so 1 sells this variant singly. */
		minQuantity: setMinOf(v.metadata?.min_quantity),
		/** Whether the product's quantityPrices price this variant (D608); false keeps its own price at any quantity. */
		quantityPriced: v.metadata?.quantity_pricing_off !== true,
		active: v.active,
		...weightOf(v),
		length: v.dimensions?.length_mm ?? null,
		width: v.dimensions?.width_mm ?? null,
		height: v.dimensions?.height_mm ?? null,
		/** Pictures and videos in the merchant's order; `videos` says which are videos. */
		images: variantGallery(v).join(','),
		videos: variantVideos(v),
		img: images[0] ?? null,
		image: images[0] ?? null,
		thumbnail: images[0] ?? null,
		// Values in option order — `options[i]` answers `p.options[i]`.
		options: arr(v.options).map((value, i) => ({ optionId: str(options[i]?.id), value })),
		metadata: v.metadata ?? null,
		/** "08/2026" or null: this variant's months, or the product's when it has none (D551). */
		...monthsOf(v, p),
		/** The boxes and cartons this variant is also sold in (D485); empty while the store's Pack sizes switch is off. */
		packs: arr(v.packs).map(toPack),
	}
}

/** One pack (D485). `available` counts whole packs, and `price` is for one pack. */
function toPack(k: VariantPack) {
	return {
		id: str(k.id),
		name: k.name,
		units: k.units,
		price: toMajor(k.price),
		ownPrice: k.own_price,
		sku: k.sku ?? null,
		/** Null when the pack has none of its own: it is then sold under the variant's barcode. */
		barcode: k.barcode || null,
		available: k.available,
		inStock: k.in_stock,
		/** The pack's own minimum, in packs, or null when it has none. */
		minQuantity: setMinOf(k.min_quantity),
		/** One pack's weight in grams, the engine's shipping figure: its own when `ownWeight`, otherwise units × the variant's; null when neither is known. */
		weightGrams: k.weight_grams ?? null,
		ownWeight: k.own_weight === true,
		/** The product picture to show when this pack is picked, or null to leave the gallery as it is. */
		image: k.image?.kind === 'image' ? (mediaUrl(k.image.url) ?? null) : null,
	}
}

/**
 * The product's category attribute answers — `metadata.category`, keyed by the
 * attribute's handle — as the specs table's rows. The handle is the only name
 * the public API carries, so it is shown humanised rather than looked up.
 */
function attributesOf(p: Product): { name: string; value: string; handle: string }[] {
	const answers = p.metadata?.category
	if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return []
	return Object.entries(answers as Record<string, unknown>).flatMap(([handle, raw]) => {
		const values = (Array.isArray(raw) ? raw : [raw]).map((v) => String(v ?? '').trim()).filter(Boolean)
		if (!values.length) return []
		const name = handle.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
		return [{ name, value: values.join(', '), handle }]
	})
}

export type StorefrontProduct = ReturnType<typeof toProduct>

export function toProduct(p: Product, extra: { categoryHierarchy?: { name: string; slug: string }[] } = {}) {
	const live = liveVariants(p)
	const lead = live[0] ?? arr(p.variants)[0]
	const optionless = arr(p.options).length === 0
	const images = productImages(p)
	const videos = productVideos(p)
	const prices = live.map((v) => toMajor(v.price))
	const tracked = live.filter((v) => v.track_inventory)
	const category = p.category
	const tags = arr(p.tags)

	return {
		id: str(p.id),
		slug: p.slug,
		title: p.title,
		name: p.title,
		// The words the store wrote for each picture, by the picture's address.
		imageAlts: Object.fromEntries(
			arr(p.media)
				.filter((m) => m.kind === 'image' && m.alt)
				.map((m) => [mediaUrl(m.url), m.alt]),
		),
		subtitle: null,
		description: p.description ?? '',
		status: p.status === 'active' ? 'published' : p.status,
		active: p.status === 'active',
		type: p.product_type ?? '',
		currency: p.currency,
		currencyCode: p.currency,
		price: lead ? toMajor(lead.price) : 0,
		mrp: lead ? toMajor(lead.compare_at_price ?? lead.price) : 0,
		// Hidden from a guest (D449): one null makes the range unknown, never 0.
		minPrice: prices.includes(null as unknown as number) ? null : prices.length ? Math.min(...prices) : 0,
		maxPrice: prices.includes(null as unknown as number) ? null : prices.length ? Math.max(...prices) : 0,
		sku: lead?.sku ?? null,
		barcode: lead?.barcode ?? null,
		...weightOf(lead),
		originCountry: lead?.origin_country ?? null,
		thumbnail: images[0] ?? null,
		image_url: images[0] ?? null,
		images: [...images, ...videos].join(','),
		imageList: images,
		videos,
		// What the buy box says beside the price (D134): plain text, drawn as text.
		highlights: highlightsOf(p),
		freeGift: freeGiftOf(p),
		sections: sectionsOf(p),
		// "08/2026", or null when the store left it blank (D542): the lead
		// variant's own months when it has them (D551), so a card shows the
		// default variant's dates.
		...monthsOf(lead, p),
		/** Start the quantity here and go no lower (D436); 1 is no minimum. */
		minQuantity: minQuantityOf(p.metadata?.min_quantity),
		/** Sell the minimum as a mix: a stepper per variant, added with cartService.addMix (D554). */
		minQuantityMixed: minQuantityOf(p.metadata?.min_quantity) > 1 && p.metadata?.min_quantity_mixed === true,
		// Counted by the engine, rounded down, and absent rather than zero.
		soldAtLeast: typeof p.sold_at_least === 'number' && p.sold_at_least > 0 ? p.sold_at_least : null,
		designable: typeof p.designable === 'boolean' ? p.designable : undefined,
		/** Has a design editor (D630). An engine before the flag sends designable alone, which then says both. */
		customizable: typeof p.customizable === 'boolean' ? p.customizable : typeof p.designable === 'boolean' ? p.designable : undefined,
		sizeChart: sizeChartOf(p),
		quantityPrices: quantityPricesOf(p),
		// Product-level stock is what a card shows before a variant is picked:
		// buyable when any live variant is, counted only where counting means
		// something.
		manageInventory: live.length > 0 && tracked.length === live.length,
		allowBackorder: live.some((v) => v.continue_selling),
		stock: tracked.reduce((n, v) => n + Math.max(0, v.available), 0),
		hasStock: live.some((v) => !v.track_inventory || v.continue_selling || v.available > 0),
		categoryId: category ? str(category.id) : null,
		category: category ? { id: str(category.id), name: category.title, slug: category.slug } : null,
		categories: category ? [{ category: { id: str(category.id), name: category.title, slug: category.slug } }] : [],
		categoryHierarchy: extra.categoryHierarchy ?? (category ? [{ name: category.title, slug: category.slug }] : []),
		collections: arr(p.collections).map((c) => ({ id: str(c.id), name: c.title, slug: c.slug })),
		// Free text on the engine's product, not a vendor record.
		vendor: p.vendor ? { businessName: p.vendor } : null,
		productTags: tags.join(','),
		keywords: tags.join(','),
		metaTitle: p.seo_title || p.title,
		metaDescription: p.seo_description || null,
		link: `/products/${p.slug}`,
		options: arr(p.options).map((o) => ({
			id: str(o.id),
			title: o.name,
			name: o.name,
			type: 'text',
			values: arr(o.values).map((val) => ({ id: str(val.id), value: val.value })),
		})),
		variants: live.map((v) => toVariant(v, p, optionless)),
		// Filled by the product page from ext/reviews when it is installed.
		ratings: [] as ReturnType<typeof toRating>[],
		rating: null as number | null,
		ratingCount: 0,
		reviewCount: 0,
		attributes: attributesOf(p),
		metadata: p.metadata ?? null,
		createdAt: p.created_at,
		updatedAt: p.updated_at,
	}
}

/** A Meilisearch hit — the search index's document, which is thinner than a product. */
export function fromSearchDoc(d: SearchDoc) {
	// Null for a guest of a members-only shop (D449), as toMajor keeps it.
	const price = d.price_minor === null ? (null as unknown as number) : minorToMajor(d.price_minor, d.currency)
	return {
		id: str(d.id),
		slug: d.slug,
		title: d.title,
		name: d.title,
		description: d.description,
		currency: d.currency,
		price,
		mrp: price,
		minPrice: price,
		maxPrice: d.price_max_minor === null ? null : minorToMajor(d.price_max_minor, d.currency),
		thumbnail: mediaUrl(d.image),
		image_url: mediaUrl(d.image),
		images: mediaUrl(d.image) ?? '',
		stock: d.in_stock ? 1 : 0,
		hasStock: d.in_stock,
		// The index cannot say how much is left, only whether any is; a card
		// built from it must not claim to count.
		manageInventory: false,
		allowBackorder: false,
		designable: typeof d.designable === 'boolean' ? d.designable : undefined,
		productTags: arr(d.tags).join(','),
		category: d.category ? { name: d.category.split(' / ').pop() ?? d.category, slug: '' } : null,
		vendor: d.vendor ? { businessName: d.vendor } : null,
		variants: [] as ReturnType<typeof toVariant>[],
		options: [],
		ratings: [],
		link: `/products/${d.slug}`,
		updatedAt: new Date(d.updated_at * 1000).toISOString(),
	}
}

// ---------------------------------------------------------------- taxonomy

export type StorefrontCategory = {
	id: string
	name: string
	title: string
	slug: string
	link: string
	parentCategoryId: string | null
	path: string
	level: number
	rank: number
	childCount: number
	thumbnail: string | null
	description: string | null
	isActive: boolean
	isFeatured: boolean
	isMegamenu: boolean
	metaTitle: string
	children: StorefrontCategory[]
	createdAt: string
	updatedAt: string
}

export function toCategory(c: Category): StorefrontCategory {
	return {
		id: str(c.id),
		name: c.title,
		title: c.title,
		slug: c.slug,
		link: `/${c.slug}`,
		parentCategoryId: c.parent_id === null || c.parent_id === undefined ? null : str(c.parent_id),
		path: c.full_name,
		level: c.depth,
		rank: c.position,
		childCount: c.child_count,
		thumbnail: mediaUrl(c.metadata?.image as string | undefined),
		description: (c.metadata?.description as string | undefined) ?? null,
		isActive: true,
		isFeatured: false,
		isMegamenu: false,
		metaTitle: c.title,
		children: arr(c.children).map(toCategory),
		createdAt: c.created_at,
		updatedAt: c.updated_at,
	}
}

export function toCollection(c: Collection) {
	return {
		id: str(c.id),
		name: c.title,
		title: c.title,
		slug: c.slug,
		description: c.description || null,
		subTitle: null,
		rank: str(c.position),
		thumbnail: mediaUrl(c.metadata?.image as string | undefined),
		isActive: true,
		metaTitle: c.title,
		metaDescription: c.description || null,
		createdAt: c.created_at,
		updatedAt: c.updated_at,
	}
}

// ---------------------------------------------------------------- addresses

/** The engine's address — on a checkout or an order — to the storefront's form shape. */
export function fromEngineAddress(a: Address | undefined, email?: string) {
	if (!a) return null
	const [firstName, ...rest] = (a.name ?? '').trim().split(/\s+/)
	return {
		firstName: firstName || '',
		lastName: rest.join(' '),
		email: email ?? null,
		phone: a.phone ?? null,
		address_1: a.line1,
		address_2: a.line2 ?? '',
		city: a.city,
		state: a.state ?? '',
		zip: a.postal_code,
		country: a.country,
		countryCode: a.country,
		...(typeof a.lat === 'number' && typeof a.lng === 'number' ? { lat: a.lat, lng: a.lng } : {}),
	}
}

/** The storefront's form shape to the engine's checkout address. */
export function toEngineAddress(a: StorefrontAddress): Address {
	const name = [a.firstName, a.lastName].filter(Boolean).join(' ').trim()
	return {
		...(name ? { name } : {}),
		...(a.phone ? { phone: String(a.phone) } : {}),
		line1: String(a.address_1 ?? '').trim(),
		...(a.address_2 || a.locality ? { line2: [a.address_2, a.locality].filter(Boolean).join(', ') } : {}),
		city: String(a.city ?? '').trim(),
		...(a.state ? { state: String(a.state) } : {}),
		postal_code: String(a.zip ?? '').trim(),
		country: String(a.countryCode || a.country || '')
			.trim()
			.toUpperCase(),
		// Both or neither, as the engine takes it: half a pin is no pin (D410).
		...(Number.isFinite(a.lat) && Number.isFinite(a.lng) ? { lat: Number(a.lat), lng: Number(a.lng) } : {}),
	}
}

/** The pin a kept address carries, for the engine's delivery options: local
 *  delivery priced by distance is offered only with one (D471). */
export function pinQuery(a: { lat?: unknown; lng?: unknown } | null | undefined): { lat?: number; lng?: number } {
	return a && Number.isFinite(a.lat) && Number.isFinite(a.lng) ? { lat: Number(a.lat), lng: Number(a.lng) } : {}
}

/** An address-book entry (ext/identity) to the storefront's Address. */
export function fromIdentityAddress(a: IdentityAddress, email?: string) {
	const [firstName, ...rest] = (a.name ?? '').trim().split(/\s+/)
	return {
		id: str(a.id),
		firstName: firstName || '',
		lastName: rest.join(' '),
		email: email ?? null,
		phone: a.phone || null,
		address_1: a.line1,
		address_2: a.line2,
		city: a.city,
		state: a.state,
		zip: a.postal_code,
		country: a.country,
		countryCode: a.country,
		label: a.label,
		isPrimary: a.is_default,
		createdAt: a.created_at,
		updatedAt: a.updated_at,
		...(typeof a.lat === 'number' && typeof a.lng === 'number' ? { lat: a.lat, lng: a.lng } : {}),
	}
}

/** The storefront's Address to ext/identity's AddressInput. Only declared fields: the engine refuses others. */
export function toIdentityAddress(a: StorefrontAddress & { isPrimary?: boolean; label?: string }) {
	const e = toEngineAddress(a)
	return {
		name: e.name ?? '',
		phone: e.phone ?? '',
		line1: e.line1,
		line2: e.line2 ?? '',
		city: e.city,
		state: e.state ?? '',
		postal_code: e.postal_code,
		country: e.country,
		// The pin, when the form holds one (D410). An edit sent without it clears the saved one, as a
		// changed address makes an old pin wrong.
		...(e.lat !== undefined && e.lng !== undefined ? { lat: e.lat, lng: e.lng } : {}),
		// Sent whenever the form has it, empty included: the engine keeps a label it is not sent, so
		// leaving out an emptied one would keep the old Home or Work (D134).
		...(typeof a.label === 'string' ? { label: a.label } : {}),
		...(a.isPrimary ? { is_default: true } : {}),
	}
}

// ---------------------------------------------------------------- cart

export function toCartLine(l: CartLine, extra: { slug?: string; thumbnail?: string | null } = {}) {
	return {
		id: str(l.id),
		productId: str(l.product_id),
		variantId: str(l.variant_id),
		sku: l.sku,
		title: l.title,
		name: l.title,
		slug: extra.slug ?? '',
		thumbnail: mediaUrl(extra.thumbnail),
		variantTitle: l.variant_label ?? '',
		qty: l.quantity,
		price: toMajor(l.unit_price),
		// The variant's compare-at price, where the shop set one above what the
		// line costs: what the basket's "you save" is measured from.
		mrp:
			l.compare_at_price && l.compare_at_price.amount_minor > l.unit_price.amount_minor
				? toMajor(l.compare_at_price)
				: toMajor(l.unit_price),
		/** The add-on this line was bought as (D133), or null on an ordinary line. */
		addOnId: l.add_on_id ? str(l.add_on_id) : null,
		addOnFor: l.add_on_for ? str(l.add_on_for) : null,
		/** The shopper's own design this line is made to (D162) and its picture, or null on a line sold as it is. */
		designId: l.design_id ?? null,
		designPreview: mediaUrl(l.design_preview_url),
		/** What the design adds to one unit (D630), already in `price`; null when it adds nothing. */
		designCharge: l.design_charge?.amount_minor ? toMajor(l.design_charge) : null,
		subtotal: toMajor(l.total),
		total: toMajor(l.total),
		inStock: l.in_stock,
		priceChanged: l.price_changed,
		currentPrice: toMajor(l.current_price),
		/** False for a download, a service or a gift card: nothing is posted, so nothing asks where to (D254). */
		requiresShipping: l.requires_shipping !== false,
		/** The variant's pre-order day, YYYY-MM-DD, or null (D356). */
		shipsFrom: l.ships_from || null,
		/** How many of the line the shopper asked to be gift-wrapped, 0 for none (D433). */
		giftWrapQty: l.gift_wrap_qty ?? 0,
		/** The product's minimum across all its lines (D436); 1 is no minimum. */
		minQuantity: minQuantityOf(l.min_quantity),
		/** The minimum counts this product's lines together in any mix (D554): one line may sit below it. */
		minQuantityMixed: l.min_quantity_mixed === true,
		/** The line's variant's own minimum, over its units alone (D592), or null when it has none. Set, it replaces minQuantity for this line, so 1 is a real "no minimum here". */
		variantMinQuantity: setMinOf(l.variant_min_quantity),
		/** The pack the line is bought as (D485), or null for single units. `qty` and `price` are then per pack. */
		packId: l.pack_id ? str(l.pack_id) : null,
		packName: l.pack_name || null,
		packUnits: l.pack_units ?? null,
		/** The pack's own minimum, in packs, or null when it has none. It replaces variantMinQuantity and minQuantity for this line. */
		packMinQuantity: setMinOf(l.pack_min_quantity),
		// The storefront's review step lists only lines marked for checkout. The
		// engine checks a cart out whole, so every line is.
		isSelectedForCheckout: true,
		variant: {
			id: str(l.variant_id),
			options: l.variant_label ? l.variant_label.split(' / ').map((value) => ({ option: { title: '' }, value })) : [],
		},
		product: { id: str(l.product_id), categories: [] as unknown[] },
	}
}

/**
 * A cart, with what the engine does not keep laid over it: the coupon and its
 * previewed saving, the delivery choice and the addresses. Totals here are an
 * estimate the engine settles at checkout — tax in particular exists only on
 * the order — and the storefront is told so by `taxIncluded: false`.
 */
export function toCart(
	c: Cart,
	extras: CartExtras = {},
	lineExtra: (l: CartLine) => { slug?: string; thumbnail?: string | null } = () => ({}),
) {
	const lines = c.status === 'converted' ? [] : arr(c.line_items)
	const currency = c.currency
	const subtotalMinor = lines.reduce((n, l) => n + l.total.amount_minor, 0)
	const discountMinor = extras.discount && !extras.discount.free_shipping ? extras.discount.amount_minor : 0
	const shippingMinor = extras.discount?.free_shipping || extras.pickup ? 0 : (extras.shippingRate?.minor ?? 0)
	const totalMinor = Math.max(0, subtotalMinor - discountMinor) + shippingMinor
	const money = (minor: number) => minorToMajor(minor, currency)
	const ship = extras.shippingAddress ?? null

	return {
		id: c.id,
		status: c.status,
		email: c.email ?? ship?.email ?? null,
		phone: extras.phone ?? ship?.phone ?? null,
		name: ship ? [ship.firstName, ship.lastName].filter(Boolean).join(' ') : null,
		lineItems: lines.map((l) => toCartLine(l, lineExtra(l))),
		qty: lines.reduce((n, l) => n + l.quantity, 0),
		currencyCode: currency,
		currency,
		subtotal: money(subtotalMinor),
		discountAmount: money(discountMinor),
		savingAmount: money(discountMinor),
		couponCode: extras.discount?.code ?? null,
		discount: extras.discount ?? null,
		/** The bag lines a typed buy-X-get-Y code marks (engine D466): `[{ lineId, qty, amount }]`. */
		discountLines: toDiscountedLines(extras.discount?.lines, currency),
		/** The gift card on the bag (D250). Checkout's quote says what it pays; this is only what is on it. */
		giftCard: extras.giftCard
			? {
					last4: extras.giftCard.last4,
					balance: minorToMajor(extras.giftCard.balanceMinor, extras.giftCard.currency),
					expiresAt: extras.giftCard.expiresAt,
				}
			: null,
		shippingCharges: money(shippingMinor),
		shippingRateId: extras.shippingRateId ?? null,
		shippingMethod: extras.pickup ? 'Pickup from the shop' : (extras.shippingRate?.name ?? null),
		/** Collect from the shop (D271), and the answers to the store's checkout questions. */
		pickup: extras.pickup === true,
		answers: extras.answers ?? null,
		/** Gift wrapping asked for (D429). Its price is the quote's, not added to this estimate. */
		giftWrap: extras.giftWrap === true,
		/** Store credit asked for (D488), in major units; the quote's `storeCredit` is what it pays. Null when none. */
		storeCredit: extras.storeCredit ?? null,
		/** Reward points asked to spend (D454); the quote's `points` is what they pay. Null when none. */
		points: extras.points ?? null,
		/** The delivery slot chosen (D435), with its label; null when none. */
		deliverySlot: extras.deliverySlot ? withSlotLabel(extras.deliverySlot) : null,
		/** The shopper's note for the order (D345), kept on the engine's cart. Empty when none. */
		note: c.note ?? '',
		tax: 0,
		taxIncluded: false,
		codCharges: 0,
		total: money(totalMinor),
		shippingAddress: ship,
		shippingAddressId: ship ? (ship.id && ship.id !== 'new' ? String(ship.id) : 'cart') : null,
		billingAddress: extras.billingAddress ?? ship,
		billingAddressId: extras.billingAddress
			? extras.billingAddress.id && extras.billingAddress.id !== 'new'
				? String(extras.billingAddress.id)
				: 'cart-billing'
			: ship
				? ship.id && ship.id !== 'new'
					? String(ship.id)
					: 'cart'
				: null,
		paymentMethod: null,
		// A basket of downloads needs no street address: checkout asks only the country and state (D254).
		needAddress: lines.some((l) => l.requires_shipping !== false),
		completedAt: c.status === 'converted' ? c.updated_at : null,
		createdAt: c.created_at,
		updatedAt: c.updated_at,
		expiresAt: c.expires_at,
	}
}

/** What the storefront shows for "no bag yet": its own initial cart, field for field. */
export function emptyCart(currency = 'USD') {
	return {
		id: '',
		status: 'open',
		email: null,
		phone: null,
		lineItems: [] as ReturnType<typeof toCartLine>[],
		qty: 0,
		currencyCode: currency,
		subtotal: 0,
		discountAmount: 0,
		savingAmount: 0,
		couponCode: null,
		shippingCharges: 0,
		tax: 0,
		total: 0,
		shippingAddress: null,
		shippingAddressId: null,
		billingAddress: null,
		billingAddressId: null,
	}
}

// ---------------------------------------------------------------- orders

const STATUS: Record<string, string> = {
	pending: 'Pending',
	confirmed: 'Confirmed',
	partial: 'Partially shipped',
	shipped: 'Shipped',
	delivered: 'Delivered',
	cancelled: 'Cancelled',
}

const PAYMENT_STATUS: Record<string, string> = {
	pending: 'Pending',
	paid: 'Paid',
	failed: 'Failed',
	refunded: 'Refunded',
}

/**
 * The second shape of a line's design (D630): each printed side with its preview and print file,
 * or each engraved position with its words, as the order keeps them. A design of the first shape
 * reads as one side, `front`. Empty on a line with no design.
 */
export function lineDesignOf(metadata: { design?: CustomizerLineDesign; design_charge?: Money } | null | undefined) {
	const d = metadata?.design
	const charge = metadata?.design_charge?.amount_minor ? toMajor(metadata.design_charge) : null
	if (!d) return { designKind: null, designSides: [], engravings: [], designCharge: charge }
	const designSides = d.sides?.length
		? d.sides.map((s) => ({
				key: s.key,
				label: s.label,
				previewUrl: mediaUrl(s.preview_url),
				printUrl: mediaUrl(s.print_url),
				dpi: s.print_size?.dpi ?? null,
				widthMm: s.print_size?.width_mm ?? null,
				heightMm: s.print_size?.height_mm ?? null,
			}))
		: d.kind === 'engrave'
			? []
			: [{ key: 'front', label: 'Front', previewUrl: mediaUrl(d.preview_url), printUrl: mediaUrl(d.print_url), dpi: null, widthMm: null, heightMm: null }]
	const engravings = (d.engravings ?? []).map((e) => ({
		position: e.position,
		label: e.label,
		lines: e.lines ?? [],
		fontFamily: e.font?.family ?? e.font?.key ?? '',
		ink: e.ink,
		anchor: e.anchor ?? null,
		previewUrl: mediaUrl(e.preview_url),
	}))
	return { designKind: d.kind === 'engrave' ? ('engrave' as const) : ('print' as const), designSides, engravings, designCharge: charge }
}

function toOrderLine(l: OrderLine, currency: string) {
	return {
		id: str(l.id),
		productId: str(l.product_id),
		variantId: str(l.variant_id),
		sku: l.sku,
		title: l.title,
		name: l.title,
		slug: '',
		thumbnail: mediaUrl(l.image_url),
		img: mediaUrl(l.image_url),
		variantTitle: l.variant_label ?? '',
		qty: l.quantity,
		shippedQty: l.shipped_quantity,
		price: toMajor(l.unit_price),
		mrp: toMajor(l.unit_price),
		subtotal: toMajor(l.total),
		total: toMajor(l.total),
		currencyCode: currency,
		status: l.shipped_quantity >= l.quantity ? 'Shipped' : 'Pending',
		/** The pre-order day the shopper was told at checkout, YYYY-MM-DD, or null (D356). */
		shipsFrom: l.ships_from || null,
		/** How many of the line were gift-wrapped and charged for, 0 for none (D433). */
		giftWrapQty: l.gift_wrap_qty ?? 0,
		/** The pack the line was bought as (D485), or null for single units. `qty` and `price` are then per pack. */
		packName: l.pack_name || null,
		packUnits: l.pack_units ?? null,
		designId: l.metadata?.design?.id ?? null,
		designPreview: mediaUrl(l.metadata?.design?.preview_url),
		...lineDesignOf(l.metadata),
		files: [],
		usedOptions: [],
	}
}

export type StorefrontOrder = ReturnType<typeof toOrder>

export function toOrder(o: Order) {
	const address = fromEngineAddress(o.address, o.email)
	const code = (o.discounts ?? []).find((d) => d.code)?.code
	return {
		id: str(o.id),
		orderNo: o.number,
		orderNumber: o.number,
		number: o.number,
		// The storefront links an order by this; the engine has no sub-orders,
		// so an order is its own parent.
		parentOrderNo: o.number,
		status: STATUS[o.status] ?? o.status,
		engineStatus: o.status,
		paymentStatus: PAYMENT_STATUS[o.payment_status] ?? o.payment_status,
		paymentMethod: o.payment_provider.toUpperCase(),
		// The words to show for it (D415); paymentMethod stays the code, which checkout's logic reads.
		...(o.payment_name ? { paymentMethodName: o.payment_name } : {}),
		currencyCode: o.currency,
		subtotal: toMajor(o.subtotal),
		shippingCharges: toMajor(o.shipping),
		discount: toMajor(o.discount),
		tax: toMajor(o.tax),
		taxIncluded: o.tax_inclusive,
		total: toMajor(o.total),
		refunded: toMajor(o.refunded),
		codCharges: toMajor(o.payment_fee),
		/** What gift wrapping added (D429); null when not asked for, 0 when the store wraps free. */
		giftWrap: o.gift_wrap ? toMajor(o.gift_wrap) : null,
		/** The store's Round Off (D576), already inside `total`; negative when it took some off, null when none. */
		roundOff: o.round_off ? toMajor(o.round_off) : null,
		/** The delivery day and window the shopper chose (D435), with its label; null when none. */
		deliverySlot: o.delivery_slot ? withSlotLabel(o.delivery_slot) : null,
		/** What gift cards paid (D250); `total` is what the payment method took, so the order came to the two together. */
		giftCardAmount: toMajor(o.gift_card),
		/** Gift cards this order bought, with their codes for the buyer. */
		giftCards: arr(o.gift_cards).map((g) => ({
			code: g.code,
			last4: g.last4,
			initial: toMajor(g.initial),
			balance: toMajor(g.balance),
			active: g.active,
		})),
		/** What store credit paid (D488), beside `total` like `giftCardAmount`; and how much of it went back on a cancel or refund. */
		storeCreditAmount: toMajor(o.store_credit),
		storeCreditReturned: toMajor(o.store_credit_returned),
		/** What reward points paid (D454), beside `total` like `giftCardAmount`, and how many were spent. */
		pointsAmount: toMajor(o.points),
		pointsUsed: o.points_used ?? 0,
		/** What the order earned in points (D454); `pending` until its return window has passed. Null when it earned none. */
		pointsEarned: o.points_earned ? { points: o.points_earned.earned, pending: o.points_earned.pending } : null,
		coupon: code ? { code } : null,
		/**
		 * The coupon this order earned for the buyer's next order (D492), once issued: `percent` or
		 * `amount` off, at least `minOrder`, until `expiresAt`. `active` is false once the order was
		 * cancelled. Null when it earned none.
		 */
		nextOrderCoupon: o.next_order_coupon
			? {
					code: o.next_order_coupon.code,
					percent: o.next_order_coupon.value_bp ? o.next_order_coupon.value_bp / 100 : null,
					amount: o.next_order_coupon.amount ? toMajor(o.next_order_coupon.amount) : null,
					minOrder: o.next_order_coupon.min_order ? toMajor(o.next_order_coupon.min_order) : null,
					expiresAt: o.next_order_coupon.expires_at,
					used: !!o.next_order_coupon.used,
					active: !!o.next_order_coupon.active,
				}
			: null,
		/**
		 * True when the engine tells Meta about this cash-on-delivery sale once it is delivered (D493):
		 * the storefront's pixel must then not fire its own Purchase for it.
		 */
		metaPurchaseDeferred: o.meta_purchase_deferred === true,
		/** How the money arrived: for Pay by UPI, the 12-digit reference the shopper entered. */
		paymentReference: o.payment_reference || null,
		/**
		 * Pay by UPI (D277), while the order is unpaid: `url` opens a UPI app with the amount and order
		 * number filled in, `qrSvg` is the same link as a QR code drawn by the engine. Null otherwise.
		 */
		upi: o.upi ? { url: o.upi.url, qrSvg: o.upi.qr_svg, vpa: o.upi.vpa, payee: o.upi.payee ?? '' } : null,
		/**
		 * Part-paid cash on delivery (D297): `paymentStatus` stays pending until the cash is in, so a
		 * page asks `partialCod.advancePaid` whether the online part went through. Null otherwise.
		 */
		partialCod: toPartialCod(o.partial_cod),
		/**
		 * Replacement requests (D335), on a signed-in shopper's own order in a store that takes them.
		 * `openUntil` is set while a new one can be asked for; `requests` are the ones already made.
		 * Null where the store does not take them.
		 */
		replacement: toReplacementOffer(o.replacement),
		/**
		 * Proof of delivery (D472): `otp` is the 4-digit code the shopper gives the rider at the door,
		 * set while the order is on its way in a store that asks for one; `photoUrl` is the rider's
		 * photo of the parcel handed over. Null when there is neither.
		 */
		deliveryProof: o.delivery_proof
			? {
					otp: o.delivery_proof.otp || null,
					photoUrl: mediaUrl(o.delivery_proof.photo_url) || null,
					otpVerifiedAt: o.delivery_proof.otp_verified_at || null,
				}
			: null,
		/**
		 * The order's steps (D577): placed, confirmed, packing, then ready for pickup and picked up, or
		 * shipped, out for delivery and delivered; a cancelled, returned or refunded order ends on that
		 * instead. `at` is null for a step done only because a later one is. Print each `at` in
		 * `timeZone`, the store's. Null on a list of orders.
		 */
		progress: o.progress
			? {
					timeZone: o.progress.time_zone || null,
					steps: (o.progress.steps ?? []).map((s) => ({
						key: s.key,
						label: s.label,
						done: !!s.done,
						current: !!s.current,
						at: s.at || null,
					})),
				}
			: null,
		/**
		 * The booked time slot, as the store wrote it: "Consultation: Mon 15 Dec, 10:00-10:15, with
		 * Dr Rao, token 5" (D465, D583). Null when the order books nothing.
		 */
		booking: typeof o.metadata?.booking === 'string' && o.metadata.booking ? o.metadata.booking : null,
		userEmail: o.email,
		email: o.email,
		phone: o.phone ?? null,
		shippingAddress: address,
		billingAddress: address,
		shippingMethod: o.shipping_method ?? null,
		shippingRate: o.shipping_method ? { name: o.shipping_method } : null,
		/** The note the shopper left at checkout (D345), as they typed it; render it as text. Null when none. */
		note: o.customer_note || null,
		lineItems: arr(o.line_items).map((l) => toOrderLine(l, o.currency)),
		fulfillments: arr(o.fulfillments).map((f) => ({
			id: str(f.id),
			status: f.status,
			carrier: f.carrier_name || f.carrier || f.provider,
			trackingNumber: f.tracking ?? null,
			trackingUrl: f.tracking_url ?? null,
			// A shipment's line names the order line it took from and nothing of
			// what it looks like, so the picture comes from that order line: the
			// same one Order Items shows.
			lineItems: arr(f.lines).map((l) => {
				const line = arr(o.line_items).find((x) => x.id === l.order_line_id)
				const image = mediaUrl(line?.image_url)
				return { id: str(l.order_line_id), title: l.title, qty: l.quantity, thumbnail: image, img: image }
			}),
			createdAt: f.created_at,
		})),
		tracking: [],
		orderHistory: [],
		isReplaceOrReturn: false,
		createdAt: o.created_at,
		updatedAt: o.updated_at,
	}
}

// ---------------------------------------------------------------- the rest

export function toRating(r: Review) {
	return {
		id: str(r.id),
		rating: r.rating,
		name: r.name,
		title: r.title ?? '',
		review: r.body,
		message: r.body,
		reply: r.reply ?? null,
		verified: r.verified,
		img: '',
		createdAt: r.created_at,
	}
}

export function toCmsPage(p: CmsPage) {
	return {
		id: str(p.id),
		slug: p.slug,
		name: p.title,
		title: p.title,
		content: p.body,
		excerpt: p.excerpt ?? null,
		layouts: [],
		language: p.language,
		metaTitle: p.seo?.title || p.title,
		metaDescription: p.seo?.description || p.excerpt || null,
		metaKeywords: p.seo?.keywords || null,
		// The picture a shared link shows (og:image); null keeps the storefront's
		// own fallback, the store's logo. A media path is put on the engine's origin.
		metaImage: mediaUrl(p.seo?.image) || null,
		publishedAt: p.published_at ?? null,
		createdAt: p.created_at,
		updatedAt: p.updated_at,
	}
}

export function toVendor(v: Vendor) {
	return {
		id: str(v.id),
		slug: v.slug,
		name: v.name,
		businessName: v.name,
		about: v.about,
		description: v.about,
		website: v.website,
		address: v.address,
		banners: [],
		rating: null,
	}
}

export function toUser(c: Customer) {
	const [firstName, ...rest] = (c.name ?? '').trim().split(/\s+/)
	return {
		id: str(c.id),
		userId: str(c.id),
		email: c.email,
		emailVerified: c.email_verified,
		phone: c.phone || null,
		phoneVerified: !!c.phone_verified,
		// Unknown on an engine older than the close route: assume a password, the common case.
		hasPassword: c.has_password ?? true,
		firstName: firstName || '',
		lastName: rest.join(' '),
		name: c.name,
		fullName: c.name,
		avatar: null,
		role: 'USER',
		createdAt: c.created_at,
		updatedAt: c.updated_at,
	}
}

export const priceOf = (m: Money | undefined) => (m ? toMajor(m) : 0)

/**
 * An add-on as the buy box draws it (D133): `price` is what ticking it adds,
 * the offer where there is one, and `regularPrice` the add-on's own, struck
 * through beside it. Without an offer the two are the same and nothing is
 * struck.
 */
export function toAddOn(a: AddOn) {
	return {
		id: str(a.id),
		productId: str(a.item.product_id),
		variantId: str(a.variant_id),
		slug: a.item.slug,
		title: a.item.title,
		variantTitle: a.item.variant_label ?? '',
		thumbnail: mediaUrl(a.item.image_url ?? null),
		price: toMajor(a.offer_price ?? a.price),
		regularPrice: toMajor(a.price),
		hasOffer: !!a.offer_price && a.offer_price.amount_minor < a.price.amount_minor,
		inStock: a.item.in_stock,
	}
}

/**
 * A colour swatch on a product page (D473): `hex` draws it, and without one
 * the sibling's `thumbnail` does. `name` may be empty; the title then labels it.
 */
export function toColourLink(c: ColourLink) {
	return {
		productId: str(c.product_id),
		slug: c.slug,
		title: c.title,
		name: c.name ?? '',
		hex: c.hex ?? '',
		thumbnail: mediaUrl(c.image_url ?? null),
	}
}

/** A listed code for one basket, in major units (D133). */
export function toCartOffer(o: CartOffer, currency: string) {
	const isPercent = o.kind === 'percentage'
	return {
		code: o.code,
		title: o.title,
		isPercent,
		freeShipping: o.kind === 'free_shipping',
		/** The percentage for a percentage code, the amount for a fixed one; for buy X get Y, the percentage off what the shopper gets (100 is free). */
		value:
			isPercent || o.kind === 'buy_x_get_y' ? (o.value_bp ?? 0) / 100 : minorToMajor(o.value_minor ?? 0, currency),
		minAmount: o.min_subtotal_minor ? minorToMajor(o.min_subtotal_minor, currency) : null,
		applies: o.applies,
		amount: o.amount ? toMajor(o.amount) : null,
		remaining: o.remaining ? toMajor(o.remaining) : null,
		reason: o.reason ?? '',
		autoApply: !!o.auto_apply,
		/** Buy X get Y (engine D466): buy this many, get that many; zero on every other kind. */
		buyQty: o.buy_quantity ?? 0,
		getQty: o.get_quantity ?? 0,
		/** When a buy-X-get-Y offer applies, the bag lines it marks. */
		lines: toDiscountedLines(o.lines, currency),
	}
}

/** A buy-X-get-Y offer's lines in the storefront's names and major units. */
export function toDiscountedLines(lines: DiscountedLine[] | null | undefined, currency: string) {
	return (lines ?? []).map((l) => ({
		lineId: String(l.line_id),
		qty: l.quantity,
		amount: minorToMajor(l.amount_minor, currency),
	}))
}

/**
 * A checkout quote under the names `toOrder` gives the order it becomes, so a
 * page shows the two the same way.
 */
export function toCheckoutQuote(q: CheckoutQuote) {
	const d = q.discount
	return {
		subtotal: toMajor(q.subtotal),
		shippingCharges: toMajor(q.shipping),
		shippingMethod: q.shipping_method ?? null,
		discount: toMajor(d?.amount),
		coupon: d ? { code: d.code, title: d.title, autoApplied: d.auto_applied, freeShipping: !!d.free_shipping } : null,
		tax: toMajor(q.tax),
		taxIncluded: q.tax_inclusive,
		codCharges: toMajor(q.payment_fee),
		/** What gift wrapping adds (D429); null when not asked for. */
		giftWrap: q.gift_wrap ? toMajor(q.gift_wrap) : null,
		giftCard: q.gift_card ? { last4: q.gift_card.last4, amount: toMajor(q.gift_card.amount) } : null,
		/** What the shopper's store credit pays (D488); null when none is used. */
		storeCredit: q.store_credit ? toMajor(q.store_credit) : null,
		/** What the shopper's reward points pay (D454): how many the engine spent and their value. Null when none. */
		points: q.points?.used ? { used: q.points.used, amount: toMajor(q.points.amount) } : null,
		/** The store's Round Off (D576), already inside `total`; negative when it takes some off, null when none. */
		roundOff: q.round_off ? toMajor(q.round_off) : null,
		total: toMajor(q.total),
		/** The split, quoted for `cod_partial` alone (D297). */
		partialCod: toPartialCod(q.partial_cod),
	}
}

/** A placed order and what to do to pay for it, as `checkoutService.checkout` answers. */
export function toCheckoutResult(result: CheckoutResult) {
	const data = result.payment.client_data ?? {}
	return {
		orderNo: result.order.number,
		order: toOrder(result.order),
		payment: {
			kind: result.payment.kind,
			provider: result.payment.provider,
			reference: result.payment.reference ?? null,
			clientSecret: data.client_secret ?? null,
			redirectUrl: data.url ?? null,
			clientData: data,
		},
	}
}

/** What part-paid cash on delivery takes online now and in cash at the door (D297), in major units. */
export function toReplacementRequest(r: ReplacementRequest) {
	return {
		id: str(r.id),
		kind: r.kind,
		status: r.status,
		/** The reason chosen from the store's list (D501); null when it asked for none. */
		policyReason: r.policy_reason || null,
		lines: arr(r.lines).map((l) => ({
			lineId: str(l.order_line_id),
			qty: l.quantity,
			title: l.title ?? '',
			/** An exchange's chosen size or colour, such as "M" (D383). */
			exchangeLabel: l.exchange_label || null,
		})),
		description: r.description,
		photos: arr(r.photos).map((p) => mediaUrl(p) ?? p),
		rejectReason: r.reject_reason || null,
		replacementOrderNo: r.replacement_order_number || null,
		/** queued or booked: a courier is coming. manual: the store books it. */
		pickupStatus: r.pickup_status || null,
		/** A return the store has recorded as back with it. Any refund is still the store's to make. */
		returned: !!r.return_id,
		/**
		 * An exchange at another price (D489): `payDifference` is what the shopper pays for a dearer
		 * choice (with `orderService.payExchangeDifference` while `differenceStatus` is `due`, before
		 * `differenceDueBy`), `refundDifference` what goes back for a cheaper one. Null at the same price.
		 */
		payDifference: r.pay_difference ? toMajor(r.pay_difference) : null,
		refundDifference: r.refund_difference ? toMajor(r.refund_difference) : null,
		differenceStatus: r.difference_status || null,
		differenceDueBy: r.difference_due_by ?? null,
		itemReceivedAt: r.item_received_at ?? null,
		/**
		 * Where the request has got to (GoCommerce D594): requested, approved, rejected, received or
		 * refunded. Read from `status` and `returned` on an engine that does not send it.
		 */
		stage: r.stage || (r.status === 'pending' ? 'requested' : r.status === 'approved' && r.return_id ? 'received' : r.status),
		/** When the store recorded a return's goods back; null until then. */
		returnedAt: r.returned_at ?? null,
		/** What the store refunded on the order since the return came back, in major units; null while nothing has. */
		returnRefunded: r.return_refunded ? toMajor(r.return_refunded) : null,
		createdAt: r.created_at,
	}
}

export function toReplacementOffer(o: ReplacementOffer | null | undefined) {
	if (!o) return null
	return {
		openUntil: o.open_until ?? null,
		photoRequired: !!o.photo_required,
		replacementOnly: !!o.replacement_only,
		/** Only a return can be asked for: show no replacement or exchange (D602). */
		returnsOnly: !!o.returns_only,
		maxPhotos: o.max_photos || 5,
		/** The store's reasons; when not empty, a request names one of them (D501). */
		reasons: arr(o.reasons) as string[],
		/** What a return offers to pick from (D594): the store's list or the engine's defaults. Empty where the store takes no returns. */
		returnReasons: arr(o.return_reasons) as string[],
		requests: arr(o.requests).map(toReplacementRequest),
		/** By `lineItems[].id`, what each line can be exchanged for. Empty when the store takes no exchanges (D383). */
		exchange: Object.fromEntries(
			Object.entries(o.exchange ?? {}).map(([lineId, opts]) => [
				lineId,
				arr(opts).map((v) => ({ variantId: str(v.variant_id), label: v.label })),
			]),
		) as Record<string, { variantId: string; label: string }[]>,
	}
}

export function toPartialCod(p: PartialCOD | null | undefined) {
	if (!p) return null
	return {
		payNow: toMajor(p.pay_now),
		payOnDelivery: toMajor(p.pay_on_delivery),
		refundNote: p.refund_note ?? '',
		gateway: p.gateway ?? null,
		advancePaid: !!p.advance_paid,
		advancePaidAt: p.advance_paid_at ?? null,
	}
}

export function toFreeShipping(f: FreeShipping) {
	return {
		qualifies: f.qualifies,
		threshold: f.threshold ? toMajor(f.threshold) : null,
		remaining: f.remaining ? toMajor(f.remaining) : null,
		subtotal: toMajor(f.subtotal),
	}
}

/**
 * One message on an order (D448). `url` opens an attachment through the order's key, so it is
 * made by the service that holds the key and passed in here.
 */
export function toOrderMessage(m: OrderMessage, url: (key: string) => string) {
	return {
		id: str(m.id),
		sellerId: m.vendor_id === null ? null : str(m.vendor_id),
		author: m.author,
		body: m.body,
		files: arr(m.files).map((f) => ({
			id: f.id,
			filename: f.filename,
			contentType: f.content_type,
			size: f.size_bytes,
			url: url(f.id),
		})),
		createdAt: m.created_at,
	}
}

/** One seller on an order, for "Rate the seller" (D452): `rating` is the buyer's own, once given. */
export function toOrderSeller(s: OrderSeller) {
	return {
		id: str(s.vendor_id),
		slug: s.slug,
		name: s.name,
		canRate: s.can_rate,
		rating: s.rating ?? null,
		comment: s.comment ?? '',
	}
}

/**
 * A delivery slot (D435) with the words the engine writes for it: "Tue 8 Dec, 09:00–12:00". Built from
 * the date's parts, since `new Date('2026-12-08')` is midnight UTC and the 7th west of Greenwich.
 */
export function withSlotLabel(slot: { date: string; window: string }) {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(slot.date)
	const window = slot.window.replace('-', '–')
	if (!m) return { date: slot.date, window: slot.window, label: `${slot.date}, ${window}` }
	const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
		.format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
		.replace(',', '')
	return { date: slot.date, window: slot.window, label: `${day}, ${window}` }
}

const escapeHtml = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

/** An https link or a path on the store; anything else (javascript:, protocol-relative) is dropped. */
const safeLink = (u: unknown) => {
	const s = String(u ?? '').trim()
	return (/^https?:\/\//i.test(s) || (s.startsWith('/') && !s.startsWith('//'))) ? s : ''
}

type PluginSettings = { settings?: Record<string, unknown> | null } | undefined

/**
 * The hello bar the store switched on (Themes › Storefront extras), for the storefront's
 * `plugins.hellobar`: its message as safe HTML, linked when it has a link, and its colour. A store's
 * words never carry markup of their own, since the storefront draws this with {@html}. Off without a
 * message.
 */
export function helloBarOf(p: PluginSettings) {
	const message = String(p?.settings?.message ?? '').trim()
	if (!p || !message) return { active: false as const }
	const link = safeLink(p.settings?.link)
	const text = escapeHtml(message)
	const background = String(p.settings?.background ?? '').trim()
	return {
		active: true as const,
		content: link ? `<a href="${escapeHtml(link)}">${text}</a>` : text,
		background: /^#[0-9a-f]{3,8}$/i.test(background) ? background : null,
	}
}

/**
 * The news ticker the store switched on, for `plugins.newsTicker`: its notices, one per line in the
 * panel, as plain items and as safe HTML. Off without a notice.
 */
export function newsTickerOf(p: PluginSettings) {
	const items = String(p?.settings?.items ?? '')
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter(Boolean)
	if (!p || !items.length) return { active: false as const, items: [] as string[] }
	return { active: true as const, items, html: items.map(escapeHtml).join(' · ') }
}
