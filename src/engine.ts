/**
 * The engine's JSON, as its handlers write it.
 *
 * Field names are the Go struct tags in core/ and ext/, not the OpenAPI
 * descriptions: where the two could disagree, these follow the code. Ids are
 * int64 numbers everywhere except the cart, whose `id` is its 64-hex token.
 */
import type { Money } from './money'

export type ListMeta = {
	total: number
	limit: number
	offset: number
	page: number
	total_pages: number
	/** Only on `GET /api/products?facets=1`, from an engine that counts them (D130). */
	facets?: ProductFacets
}

export type FacetValue = { value: string; count: number }

/** core/catalog_facets.go: counted over the whole listing, each group without its own selection. */
export type ProductFacets = {
	price: { min: Money; max: Money } | null
	tags: FacetValue[] | null
	vendors: FacetValue[] | null
	product_types: FacetValue[] | null
	categories: { id: number; slug: string; title: string; count: number }[] | null
	attributes: Record<string, FacetValue[]> | null
	/** Per option name (Size, Colour), in the products' own order; engines from D264. */
	options?: Record<string, FacetValue[]> | null
}

export type Envelope<T> = { data: T; meta?: ListMeta }

export type VariantImage = { media_id: number; url: string; kind: string; alt?: string }

export type Variant = {
	id: number
	product_id: number
	sku: string
	barcode?: string
	price: Money
	compare_at_price?: Money
	taxable: boolean
	requires_shipping: boolean
	options: string[] | null
	label: string
	available: number
	track_inventory: boolean
	continue_selling: boolean
	/** The merchant's stated ship-from day for a pre-order, YYYY-MM-DD (D356); absent when none is ahead. */
	ships_from?: string
	active: boolean
	origin_country?: string
	hs_code?: string
	weight_grams?: number
	/** The unit the merchant entered the weight in: g, kg, ml, l, oz or lb (D592). */
	weight_unit?: string
	/** The stored grams rendered in `weight_unit` by the engine, e.g. "500 ml" or "1.5 L". */
	weight?: string
	dimensions?: { length_mm?: number; width_mm?: number; height_mm?: number }
	images?: VariantImage[]
	image?: VariantImage
	position: number
	metadata?: Record<string, unknown>
	/** The boxes and cartons the variant is also sold in (D485); absent while the store's Pack sizes switch is off. */
	packs?: VariantPack[]
}

/** One pack a variant is sold in (D485). `available` counts whole packs; `price` is its own or units × the unit price. */
export type VariantPack = {
	id: number
	name: string
	units: number
	price: Money
	own_price: boolean
	sku?: string
	/** The pack's own barcode; absent when the store gave it none, and the variant's applies. */
	barcode?: string
	available: number
	in_stock: boolean
	/** The pack's own minimum, in packs; null or absent when it has none, and absent from engines before it existed. */
	min_quantity?: number | null
	/** One pack's weight in grams: its own when own_weight, otherwise units × the variant's; absent when neither is known. */
	weight_grams?: number
	own_weight?: boolean
	/** The product picture shown when this pack is picked; absent when it has none. */
	image?: { media_id: number; url: string; kind: string; alt?: string }
}

export type ProductOption = {
	id: number
	name: string
	position: number
	values: { id: number; value: string; position: number }[] | null
}

/** A size chart (D329): a row per size, a column per measurement, every value text. */
export type SizeChart = {
	unit: 'in' | 'cm'
	columns: string[]
	rows: { size: string; values: string[] }[]
}

export type Product = {
	id: number
	slug: string
	title: string
	description: string
	status: string
	currency: string
	product_type: string
	vendor: string
	tags: string[] | null
	category?: { id: number; slug: string; title: string; full_name: string }
	seo_title: string
	seo_description: string
	image_url?: string
	media_count?: number
	/** The picture after the lead, which a listing card shows on hover. */
	hover_image_url?: string
	/** The gallery, pictures and videos in order: on the public product only (D134). */
	media?: VariantImage[]
	/** The sold count rounded down; absent unless the shop shows counts and it passed the threshold (D134). */
	sold_at_least?: number
	/** Sold only made to a shopper's design (D174); absent from an engine that predates the flag. */
	designable?: boolean
	/** Has a design editor (D630): with `designable` false it is sold plain too. Absent before D630. */
	customizable?: boolean
	/** The chart a shopper reads to choose a size (D329): the product's own, else its category's. */
	size_chart?: SizeChart | null
	/** Price per unit by how many are bought (D566, Pro): on the single product while they apply. */
	quantity_prices?: { min_quantity: number; amount_minor: number }[]
	options: ProductOption[] | null
	variants: Variant[] | null
	collections: { id: number; slug: string; title: string }[] | null
	metadata?: Record<string, unknown>
	created_at: string
	updated_at: string
}

export type Category = {
	id: number
	parent_id: number | null
	slug: string
	title: string
	position: number
	full_name: string
	depth: number
	child_count: number
	children?: Category[]
	metadata?: Record<string, unknown>
	created_at: string
	updated_at: string
}

export type Collection = {
	id: number
	slug: string
	title: string
	description: string
	position: number
	metadata?: Record<string, unknown>
	created_at: string
	updated_at: string
}

export type CartLine = {
	id: number
	variant_id: number
	product_id: number
	sku: string
	title: string
	variant_label?: string
	quantity: number
	unit_price: Money
	total: Money
	current_price: Money
	available: number
	in_stock: boolean
	price_changed: boolean
	/** The add-on this line was bought as (D133), and the product it is offered with. */
	add_on_id?: number
	add_on_for?: number
	/** The shopper's own design this line is made to (D162), and its picture. */
	design_id?: string
	design_preview_url?: string
	/** What the design adds to one unit (D630), already in `unit_price`; absent when it adds nothing. */
	design_charge?: Money
	compare_at_price?: Money
	/** Whether the line is sent at all; absent from an engine before D254, which asked every basket for an address. */
	requires_shipping?: boolean
	/** The variant's pre-order day as it stands now, YYYY-MM-DD (D356). */
	ships_from?: string
	/** How many of the line the shopper asked to be gift-wrapped (D433). */
	gift_wrap_qty?: number
	/** The product's minimum order quantity, counted across its variants (D436); absent when it has none. */
	min_quantity?: number
	/** The minimum is made up across the product's variants in any mix (D554); absent otherwise. */
	min_quantity_mixed?: boolean
	/** The variant's own minimum order quantity, counted over its units alone (D592); absent when it has none. */
	variant_min_quantity?: number
	/** The pack the line is bought as (D485); absent for single units. quantity, unit_price and available are then in packs. */
	pack_id?: number
	pack_name?: string
	pack_units?: number
	/** The pack's own minimum, in packs, on a line bought by the pack; absent when it has none. It replaces the variant's and the product's. */
	pack_min_quantity?: number
}

/** One file of one paid order line, as its buyer sees it (ext/digital, D254). */
export type DigitalDownload = {
	id: number
	order_line_id: number
	title: string
	filename: string
	size_bytes: number
	downloads: number
	download_limit: number | null
	expires_at: string | null
	status: 'ready' | 'expired' | 'used_up' | 'revoked'
}

/** One message on an order's thread (D448). `vendor_id` is null on the store's own thread. */
export type OrderMessage = {
	id: number
	vendor_id: number | null
	author: 'shopper' | 'store' | 'seller'
	body: string
	files: { id: string; filename: string; content_type: string; size_bytes: number }[]
	created_at: string
}

/** An order's threads: the store's first, then one per seller with lines on it (D448). */
export type OrderMessages = {
	enabled: boolean
	threads: { vendor_id: number | null; name: string; messages: OrderMessage[] | null }[] | null
}

/** One seller on an order, as the rating form needs them (ext/reviews, D452). */
export type OrderSeller = {
	vendor_id: number
	slug: string
	name: string
	can_rate: boolean
	rating?: number
	comment?: string
}

/** A seller's published ratings, newest first, and their sum (ext/reviews, D452). */
export type SellerRatingPage = {
	ratings: { id: number; name: string; rating: number; comment?: string; created_at: string }[] | null
	summary: { vendor_id: number; count: number; average: number }
}

/** A file a shopper sent with an order, without its bytes (ext/order-files, D444). */
export type OrderFileRecord = {
	id: number
	line_id?: number
	order_line_id?: number
	variant_id?: number
	label: string
	filename: string
	content_type: string
	size_bytes: number
	created_at: string
}

/** What a store asks shoppers to upload (ext/order-files, D444). */
export type OrderFileAsksResponse = {
	order: { label: string; required: boolean } | null
	products: { product_id: number; label: string; required: boolean; accept: 'images_pdf' | 'images' | 'pdf' }[]
	max_bytes: number
}

/** One product of a colour group: separate products sold as colours of one design (D473). */
export type ColourLink = {
	product_id: number
	name: string
	hex: string
	slug: string
	title: string
	status: string
	image_url?: string
}

/** A variant offered with a product, optionally at an offer price (D133). */
export type AddOn = {
	id: number
	product_id: number
	variant_id: number
	position: number
	offer_price: Money | null
	price: Money
	compare_at_price?: Money
	item: {
		product_id: number
		slug: string
		title: string
		variant_label?: string
		sku: string
		image_url?: string
		live: boolean
		in_stock: boolean
	}
}

/** A listed discount code, judged against one basket (D133). */
export type CartOffer = {
	code: string
	title: string
	kind: 'percentage' | 'fixed' | 'free_shipping' | string
	value_bp?: number
	value_minor?: number
	min_subtotal_minor?: number
	applies: boolean
	amount?: Money
	free_shipping?: boolean
	remaining?: Money
	reason?: string
	/** Buy X get Y (engine D466): how many to buy and get, and the bag lines it marks when it applies. */
	buy_quantity?: number
	get_quantity?: number
	lines?: DiscountedLine[]
	/** Checkout applies it by itself when no code is typed (D179); absent on an engine before it. */
	auto_apply?: boolean
}

/** How far a basket is from free delivery (D133). */
export type FreeShipping = {
	qualifies: boolean
	threshold?: Money
	remaining?: Money
	subtotal: Money
}

export type Cart = {
	id: string
	status: 'open' | 'converted' | 'abandoned'
	currency: string
	email?: string
	verified_email?: string
	/** The shopper's note for the order (D345): a gift message, a GSTIN, a landmark. Absent on an engine before it. */
	note?: string
	channel?: string
	line_items: CartLine[] | null
	item_count: number
	subtotal: Money
	metadata?: Record<string, unknown>
	created_at: string
	updated_at: string
	expires_at: string
}

/** What `PUT /api/carts/{token}/discount` answers: a preview, re-decided at checkout. */
/** The units a buy-X-get-Y offer took off one bag line (engine D466); the amounts add up to the discount. */
export type DiscountedLine = {
	line_id: number
	quantity: number
	amount_minor: number
}

export type AppliedDiscount = {
	discount_id: number
	code?: string
	title: string
	kind: 'percentage' | 'fixed' | 'free_shipping' | 'buy_x_get_y'
	amount_minor: number
	free_shipping?: boolean
	/** Buy X get Y only: which bag lines its units came off. */
	lines?: DiscountedLine[]
}

/** What `PUT /api/carts/{token}/gift-card` answers (D250): enough to show what is left, nothing about whose it is. */
export type GiftCardBalance = {
	last4: string
	balance: Money
	expires_at: string | null
}

/** A gift card an order bought, shown to its buyer on that order (D250). */
export type IssuedGiftCard = {
	code: string
	last4: string
	initial: Money
	balance: Money
	active: boolean
}

export type Address = {
	name?: string
	phone?: string
	line1: string
	line2?: string
	city: string
	state?: string
	postal_code: string
	country: string
	/** The exact spot, when the shopper shared their location at checkout (GoCommerce D410). Both or neither. */
	lat?: number
	lng?: number
}

/** A location read as an address (GET /api/geo/reverse, D410). Any field may be empty. */
export type GeocodedAddress = {
	line1: string
	line2: string
	city: string
	state: string
	postal_code: string
	country: string
	attribution: string
}

export type OrderLine = {
	id: number
	product_id?: number
	variant_id?: number
	sku: string
	title: string
	image_url?: string
	variant_label?: string
	quantity: number
	shipped_quantity: number
	unit_price: Money
	total: Money
	/** The pre-order day the line was sold with, YYYY-MM-DD (D356), kept whatever the product says now. */
	ships_from?: string
	/** How many of the line were gift-wrapped and charged for (D433). */
	gift_wrap_qty?: number
	/** The pack the line was bought as (D485), copied at checkout; absent for single units. */
	pack_name?: string
	pack_units?: number
	/**
	 * `design` is a copy of the design a line was made to (D162), kept whatever later happens to it:
	 * of the first shape, or of the second (D630) with its sides or engravings. `design_charge` is
	 * what the design added to one unit.
	 */
	metadata?: { design?: CustomizerLineDesign; design_charge?: Money } & Record<string, unknown>
}

export type Fulfillment = {
	id: number
	provider: string
	tracking?: string
	carrier?: string
	carrier_name?: string
	tracking_url?: string
	status: string
	created_at: string
	lines: { order_line_id: number; sku: string; title: string; quantity: number }[] | null
}

export type Order = {
	id: number
	number: string
	status: string
	payment_status: string
	payment_provider: string
	/** What the shopper sees for the method: the store's Name at checkout, else the provider's name (GoCommerce D415). Only on a shopper's views. */
	payment_name?: string
	currency: string
	subtotal: Money
	shipping: Money
	shipping_method?: string
	/** The note the shopper left at checkout, copied from the cart (D345). Absent when none. */
	customer_note?: string
	discount: Money
	/** What the payment method added (D165): cash on delivery's extra charge. Absent on an engine before it. */
	payment_fee?: Money
	/** What gift wrapping added (D429). Absent when not asked for; zero when the store wraps free. */
	gift_wrap?: Money
	/** What rounding the total to a whole unit added (D576); negative when it took some off. Absent when none. */
	round_off?: Money
	/** The delivery day and window the shopper chose (D435). Absent when none. */
	delivery_slot?: DeliverySlot
	tax: Money
	tax_inclusive: boolean
	total: Money
	refunded: Money
	email: string
	phone?: string
	name?: string
	address: Address
	discounts?: AppliedDiscount[] | null
	/** What gift cards paid (D250); the order's full value is `total` plus this. Absent on an engine before it. */
	gift_card?: Money
	/** Gift cards this order bought. */
	gift_cards?: IssuedGiftCard[] | null
	line_items: OrderLine[] | null
	fulfillments: Fulfillment[] | null
	/** How the money arrived: a gateway's id, or the UPI reference a shopper gave (D277). */
	payment_reference?: string
	/** On a Pay by UPI order still unpaid (D277): the upi:// link, its QR code as SVG and who is paid. */
	upi?: { url: string; qr_svg: string; vpa: string; payee?: string } | null
	/** On a part-paid cash-on-delivery order (D297): the advance paid online and the rest due in cash. */
	partial_cod?: PartialCOD | null
	/** On a signed-in shopper's own order in a store that takes replacement requests (D335). */
	replacement?: ReplacementOffer | null
	/** The handover (D472): the code to give the rider, while it is on its way in a store that asks for one, and the rider's photo. */
	delivery_proof?: { otp?: string; photo_url?: string; otp_verified_at?: string } | null
	/** Free-form facts about the order; `booking` is its booked time slot (GoCommerce D465), with its token number once the store gives them (D583). */
	metadata?: Record<string, unknown>
	/** The order's steps (D577), on a single order: each with when it happened, in the store's time zone. */
	progress?: {
		time_zone: string
		steps: { key: string; label: string; done: boolean; current?: boolean; at?: string }[]
	} | null
	/** What store credit paid (D488), beside `total` as `gift_card` is, and how much of it has gone back on a cancel or refund. */
	store_credit?: Money
	store_credit_returned?: Money
	/** What reward points paid (D454), beside `total` as `gift_card` is, and how many were spent. */
	points?: Money
	points_used?: number
	/** What the order earned in points (D454), on a single order and only when it earned any; `pending` until its return window has passed. */
	points_earned?: { earned: number; pending: boolean } | null
	/** The coupon this order earned its buyer for their next order (D492), once issued. Only on a single order. */
	next_order_coupon?: NextOrderCoupon | null
	/** On the shopper's copy (D493): Meta counts this cash-on-delivery sale on delivery, so the pixel must not fire Purchase. */
	meta_purchase_deferred?: boolean
	access_token?: string
	created_at: string
	updated_at: string
}

/** Until when a replacement can be asked for on an order, on what terms, and what was asked (D335). */
export type ReplacementOffer = {
	/** Null once no new request can be made: not delivered yet, or the window has closed. */
	open_until: string | null
	photo_required: boolean
	replacement_only: boolean
	/** The store takes returns only: no replacement or exchange can be asked for (D602). Absent from engines before it. */
	returns_only?: boolean
	max_photos: number
	requests: ReplacementRequest[] | null
	/** By order line id, the same-price, in-stock variants a line can be exchanged for (D383). Absent when the store takes no exchanges. */
	exchange?: Record<string, { variant_id: number; label: string }[]> | null
	/** The store's own reasons; a request must name one of them (D501). Absent when the store lists none. */
	reasons?: string[] | null
	/** What a return offers to pick from (D594): the store's list, or the engine's defaults. Absent where the store takes no returns. */
	return_reasons?: string[] | null
}

export type ReplacementRequest = {
	id: number
	kind: 'replacement' | 'return' | 'exchange'
	status: 'pending' | 'approved' | 'rejected'
	/** The reason chosen from the store's list (D501). D483's `reason` (damaged, wrong, missing) is another field. */
	policy_reason?: string
	lines: { order_line_id: number; quantity: number; title?: string; exchange_variant_id?: number; exchange_label?: string }[]
	description: string
	photos: string[] | null
	reject_reason?: string
	replacement_order_number?: string
	pickup_status: '' | 'queued' | 'booked' | 'failed' | 'manual'
	pickup_note?: string
	/** A return's record on the order once the store has the goods back (D355). */
	return_id?: number
	/**
	 * An exchange at another price (D489): what the shopper pays for a dearer choice, or gets back
	 * for a cheaper one; neither at the same price. `difference_status` is due, paid or lapsed;
	 * awaiting_item, refund_pending, refunded or refund_failed. An unpaid difference lapses at `difference_due_by`.
	 */
	pay_difference?: Money
	refund_difference?: Money
	difference_status?: string
	difference_due_by?: string
	item_received_at?: string
	created_at: string
	/** Where the request has got to (D594): requested, approved, rejected, received or refunded. Absent before GoCommerce D594. */
	stage?: 'requested' | 'approved' | 'rejected' | 'received' | 'refunded'
	/** When the store recorded a return's goods back (D594). */
	returned_at?: string
	/** What the store has refunded on the order since a return's goods came back (D594); absent while nothing has. */
	return_refunded?: Money
}

/** The coupon an order earned for the buyer's next order (D492): a percentage (`value_bp`, 1000 is 10%) or an amount off. */
export type NextOrderCoupon = {
	discount_id: number
	code: string
	value_bp?: number
	amount?: Money
	min_order?: Money
	expires_at: string
	used: boolean
	/** False once revoked: the order that earned it was cancelled. */
	active: boolean
}

/**
 * The signed-in shopper's reward points (D454), newest entry first. `balance` can be spent now,
 * `pending` waits on its orders' return window; `value` is the balance at the store's rate, absent
 * while points cannot be spent. `expires_at` is when the balance lapses if nothing moves.
 */
export type PointsAccount = {
	enabled: boolean
	email: string
	balance: number
	pending: number
	value?: Money
	entries: { id: number; kind: string; points: number; pending: boolean; reason: string; order_id?: number; order_number?: string; created_at: string }[] | null
	total: number
	expires_at?: string
}

/** The signed-in shopper's store credit (D488), newest entry first. */
export type StoreCreditAccount = {
	email: string
	balance: Money
	entries: { id: number; kind: string; amount: Money; reason: string; order_id?: number; order_number?: string; created_at: string }[] | null
}

/**
 * Part-paid cash on delivery (D297): a fixed advance through the store's gateway, the rest in cash.
 * `payment_status` stays `pending` until the cash is in; `advance_paid` is what confirms the order.
 */
export type PartialCOD = {
	pay_now: Money
	pay_on_delivery: Money
	/** The gateway that takes the advance, `razorpay` or `cashfree`. */
	gateway?: string
	advance_paid?: boolean
	advance_paid_at?: string
	refund_note: string
}

export type PaymentIntent = {
	kind: 'none' | 'client_action' | 'redirect'
	provider: string
	reference?: string
	client_data?: Record<string, string>
}

export type CheckoutResult = { order: Order; payment: PaymentIntent }

export type CheckoutOptions = {
	payment_methods: string[]
	/**
	 * `fee` is what choosing the method adds to the order (D165); absent, it adds nothing. `advance`,
	 * `min_total` (twice the advance) and `refund_note` are on `cod_partial` alone (D297).
	 */
	methods: {
		code: string
		name: string
		fee?: Money
		advance?: Money
		min_total?: Money
		refund_note?: string
		delivery_only?: boolean
		/**
		 * What the method's checkout answers (PaymentIntent's kind), from an engine that names it.
		 * The connector reads `redirect` as a hosted-page gateway; without it, its own list decides.
		 */
		kind?: PaymentIntent['kind']
	}[]
	currency: string
}

/** What checkout would charge for a cart now, placing nothing (D185). */
export type CheckoutQuote = {
	subtotal: Money
	shipping: Money
	shipping_method?: string
	/** The code checkout took off; `auto_applied` when the shopper typed none and checkout chose it (D179). */
	discount: { code: string; title: string; auto_applied: boolean; amount: Money; free_shipping?: boolean } | null
	tax: Money
	tax_inclusive: boolean
	payment_fee: Money
	/** What gift wrapping adds (D429), present only when it was asked for. */
	gift_wrap?: Money
	/** What a gift card on the cart pays (D250); `total` is what is left for the payment method. */
	gift_card?: { last4: string; amount: Money } | null
	/** What the signed-in shopper's reward points pay (D454), present only when some are spent: how many, and their value. Before the gift card. */
	points?: { used: number; amount: Money } | null
	/** What the signed-in shopper's store credit pays (D488), present only when some is used; after the gift card. */
	store_credit?: Money
	/** What rounding the total to a whole unit adds (D576), after every balance; negative when it takes some off. */
	round_off?: Money
	total: Money
	/** The split when the method is `cod_partial` (D297). */
	partial_cod?: PartialCOD | null
}

export type ShippingRate = { rate_id: number; name: string; price: Money; zone_id: number }

export type Plugin = { key: string; title: string; settings: Record<string, unknown> }

/** `GET /x/banners` (ext/banners): a page's slides and its grids of tiles. */
export type PublicBanner = { id: number; title: string; link: string; image_url: string; mobile_image_url?: string }
export type PublicBanners = {
	slides?: PublicBanner[] | null
	grids?: { title: string; banners?: PublicBanner[] | null }[] | null
}

/** One row of `GET /x/showcases` (ext/showcases). */
export type PublicShowcase = {
	slug: string
	title: string
	description: string
	label: string
	video: { provider: string; embed_url: string; watch_url: string; thumbnail_url?: string }
}

/** `GET /x/google-reviews/place` (ext/google-reviews): Google's answer just now, never stored. */
export type GooglePlace = {
	rating: number
	user_rating_count: number
	google_maps_uri: string
	reviews: {
		author: { name: string; uri?: string; photo_uri?: string }
		rating: number
		text?: string
		language?: string
		relative_time?: string
		publish_time?: string
		visit_date?: string
		google_maps_uri?: string
		flag_uri?: string
	}[]
}

/** `GET /x/google-reviews/survey/{number}`: Google Customer Reviews' opt-in fields, from the order. */
export type GoogleSurvey = {
	merchant_id: number
	order_id: string
	email: string
	delivery_country: string
	estimated_delivery_date: string
	opt_in_style?: string
}

/** A charge the engine adds up, in the store's currency (D630). */
export type CustomizerMoney = Money & { display?: string }

/** A font a setup offers: `theme` loads as the theme's fonts do, `print` from Google Fonts by family. */
export type CustomizerFont = { key: string; family: string; subsets?: string[]; source?: 'theme' | 'print' }

export type CustomizerPicture = { url: string; width: number; height: number }

/** One side of a product printed on (D630), in its mockup's pixels. */
export type CustomizerSide = {
	key: string
	label: string
	mockup: CustomizerPicture
	overlay_url: string | null
	print_area: { x: number; y: number; width: number; height: number; radius: number }
	print_size: { width_mm: number; height_mm: number; dpi: number; bleed_mm: number; safe_mm: number }
	/** The print file's pixels, bleed included. */
	print_px: { width: number; height: number }
	charge: CustomizerMoney
	variant_mockups: { variant_id: number; mockup: CustomizerPicture }[]
}

/** A ready layout on one side: a locked frame over the print area, and boxes the shopper fills. */
export type CustomizerTemplate = {
	id: string
	name: string
	side: string
	frame: CustomizerPicture | null
	photo_slots: { id: string; x: number; y: number; width: number; height: number }[]
	text_slots: {
		id: string
		x: number
		y: number
		width: number
		height: number
		font: CustomizerFont
		color: string
		font_size: number
		text: string
		max_chars: number
		align?: 'left' | 'center' | 'right'
	}[]
}

/** A place words are engraved (D630): on its photo, inside `box`, turned by `rotation` degrees. */
export type CustomizerPosition = {
	key: string
	label: string
	photo: CustomizerPicture
	box: { x: number; y: number; width: number; height: number; rotation: number }
	max_lines: number
	max_chars: number
	fonts: CustomizerFont[]
	align: 'left' | 'center' | 'right'
	ink: string
	charge: CustomizerMoney
	anchor: string | null
}

/**
 * `GET /x/customizer/products/{id}` (ext/customizer, D162, D630): a product's design editor, in the
 * mockup's pixels. An engine before D630 sends the first shape alone: one print area and no
 * `version`, `mode` or `sides`. The second shape mirrors its first side in those fields, and an
 * engraving sends none of them.
 */
export type CustomizerSetup = {
	product_id: number
	version?: number
	mode?: 'print' | 'engrave'
	required?: boolean
	sides?: CustomizerSide[]
	templates?: CustomizerTemplate[]
	positions?: CustomizerPosition[]
	multiple_positions?: boolean
	mockup?: CustomizerPicture
	overlay_url?: string | null
	print_area?: { x: number; y: number; width: number; height: number; radius: number }
	print_size?: { width_mm: number; height_mm: number; dpi: number; bleed_mm?: number; safe_mm?: number }
	tools: { upload: boolean; text: boolean; shapes: boolean; background: boolean; stickers: boolean }
	fonts: CustomizerFont[]
	stickers: { id: number; url: string; width: number; height: number }[]
	min_photo_px: number
	consent: string
}

/** A picture on a product's 3D or 360° view: a spin frame or a poster. */
export type Product3dPicture = { url: string; alt: string }

/** A point the merchant named `anchor_<name>` in the model file: metres in model space, and its +Z axis. */
export type Product3dAnchor = { name: string; position: [number, number, number]; normal: [number, number, number] }

/**
 * `GET /x/product-3d/products/{id}` and `…/slug/{slug}` (ext/product-3d, T166): what the merchant
 * uploaded to turn the piece round, one view per variant or `variant_id: null` for every variant.
 * `model` is there only on a model view and `frames` only on a spin; `size_mm` and `anchors` are
 * left out when the file gives none. 404 unless the plugin is on, the product is on sale and it
 * has a view.
 */
export type Product3dViews = {
	product_id: number
	views: {
		variant_id: number | null
		kind: 'model' | 'spin'
		model?: {
			url: string
			mime: string
			size_bytes: number
			size_mm?: { x: number; y: number; z: number }
			anchors?: Product3dAnchor[]
		}
		frames?: Product3dPicture[]
		poster: Product3dPicture | null
	}[]
}

/**
 * `POST /x/customizer/uploads`: the file as the engine kept it, turned upright, so its size is as
 * seen. `dpi` is there for a print file, uploaded with `?dpi=` (D630).
 */
export type CustomizerUpload = { upload_id: string; url: string; width: number; height: number; dpi?: number }

/** `POST /x/customizer/designs`: `charge` is what the design adds to one unit, absent when nothing. */
export type CustomizerDesign = { design_id: string; preview_url: string; charge?: CustomizerMoney }

/**
 * A design, version 1, as the engine checks it and stores it on the order:
 * coordinates in the mockup's pixels from the print area's top left corner,
 * layers drawn first to last. The engine refuses a field a layer's type does
 * not carry.
 */
export type CustomizerDocument = {
	version: 1
	background?: string | null
	layers: CustomizerLayer[]
}

export type CustomizerLayer = {
	id: string
	/** The template box the layer fills (D630), in a version 2 document only. */
	slot?: string
	x: number
	y: number
	width: number
	height: number
	/** Degrees clockwise about the box's centre. */
	rotation: number
	opacity: number
} & (
	| { type: 'image'; upload_id: string }
	| { type: 'text'; text: string; font: string; color: string; font_size: number; align?: 'left' | 'center' | 'right' }
	| { type: 'shape'; shape: 'rect' | 'circle' | 'heart' | 'star'; color: string }
	| { type: 'sticker'; sticker_media_id: number }
)

/**
 * A design, version 2 (D630): each side the shopper put anything on, by key, or the words at
 * each engraved position. A text layer's words may hold a new line; an engraving's lines are
 * items of their own.
 */
export type CustomizerDocumentV2 =
	| {
			version: 2
			template_id?: string
			sides: { key: string; background: string | null; layers: CustomizerLayer[] }[]
	  }
	| { version: 2; engravings: { position: string; lines: string[]; font: string }[] }

/** A side's or a position's file as the engine names it, by its key. */
export type CustomizerEngineFileRef = { side: string; upload_id: string }

/** The copy of a design an order line keeps: the first shape's fields, and the second's when it is one. */
export type CustomizerLineDesign = {
	id: string
	preview_url: string
	print_url?: string
	version?: number
	kind?: 'print' | 'engrave'
	sides?: {
		key: string
		label: string
		preview_url: string
		print_url: string
		print_size: { width_mm: number; height_mm: number; dpi: number; bleed_mm?: number; safe_mm?: number }
		print_px?: { width: number; height: number }
		charge?: CustomizerMoney
	}[]
	engravings?: {
		position: string
		label: string
		lines: string[]
		font: CustomizerFont
		ink: string
		align?: 'left' | 'center' | 'right'
		anchor: string | null
		preview_url: string
		charge?: CustomizerMoney
	}[]
	template?: { id: string; name: string } | null
	charge?: CustomizerMoney
}

/** `GET /api/store`: what anyone may read about the shop. */
export type StoreProfile = {
	name: string
	email: string
	phone: string
	support_url: string
	language: string
	languages?: string[]
	/** Whether the store's prices include tax (D177); absent on an engine before it. */
	prices_include_tax?: boolean
	/** Where the engine serves this store's pictures resized (D139); absent on an engine before it. */
	images_path?: string
	/** The store's logo, logo for dark backgrounds and square icon (D148); empty or absent when it has none. */
	logo_url?: string
	logo_dark_url?: string
	icon_url?: string
	/**
	 * For a contact page (D156); absent on an engine before it. The address is
	 * null unless the store chose to show it; the map location is a Google Maps
	 * link or "lat,long"; the hours are one range per open day, Monday first.
	 * The country (ISO alpha-2) is public on its own, for the phone's country code.
	 */
	country?: string
	address?: { line1: string; line2: string; city: string; state: string; postal_code: string; country: string } | null
	/** The registered name and tax id (a GSTIN in India), only while the address is shown (D600). */
	legal_name?: string
	tax_id?: string
	map_location?: string
	opening_hours?: OpeningHours[]
	/**
	 * The home page's title, meta description and sharing picture, as the owner
	 * wrote them on Store settings; each empty when unset, and absent on an
	 * engine before it. The picture is a media path or an https link.
	 */
	home_seo?: { title?: string; description?: string; image?: string }
	/**
	 * The one address the store is indexed at (D535), https://host with no
	 * trailing slash: its primary domain, else its shopnx.in address. Empty or
	 * absent on an engine before it.
	 */
	storefront_url?: string
	/** True while the store has no product on sale (D535): keep it out of search. */
	noindex?: boolean
}

/** When the shop is open on one day: `day` is mon…sun, the times 24-hour HH:MM. */
export type OpeningHours = { day: string; opens: string; closes: string }

/** `POST /api/store/password` (D170): a closed store's pass, from its password or a pass still good. */
export type StorePassAnswer = { token: string; expires_at: string }

export type Vendor = {
	id: number
	slug: string
	name: string
	about: string
	website: string
	logo_media_id: number | null
	address: { line1: string; line2: string; city: string; state: string; postal_code: string; country: string }
}

// ---------------------------------------------------------------- ext/identity

export type Customer = {
	id: number
	email: string
	email_verified: boolean
	/** The phone was proved with a code and signs in to this account (D118). */
	phone_verified?: boolean
	/** Closing the account confirms with the password; without one, with a texted code. Absent on an older engine. */
	has_password?: boolean
	name: string
	phone: string
	created_at: string
	updated_at: string
	/** The new account's own sign-up coupon (engine D467), on the sign-up that opened it only. */
	welcome_code?: string
}

export type AuthResponse = { token: string; expires_at: string; record: Customer }

/** `POST /x/identity/me/close`: what closing the account erased. */
export type AccountErasure = { orders: number; carts: number; modules: string[] }

/** `POST /x/identity/me/close/code`: where the code went, all but the last four digits masked. */
export type CloseCode = { expires_in_minutes: number; code_length?: number; phone: string }

/**
 * The 202 a texted or emailed code answers with. `code_length` is how many digits the code has;
 * an engine from before six-digit codes leaves it out, and its codes are four, so the services
 * read it as `code_length ?? 4`.
 */
export type CodeSent = { expires_in_minutes: number; code_length?: number }

export type IdentityAddress = {
	id: number
	label: string
	name: string
	phone: string
	line1: string
	line2: string
	city: string
	state: string
	postal_code: string
	country: string
	is_default: boolean
	/** The pin the shopper shared when saving it (GoCommerce D410). Both or neither. */
	lat?: number
	lng?: number
	created_at: string
	updated_at: string
}

// ---------------------------------------------------------------- other modules

export type Review = {
	id: number
	name: string
	rating: number
	title?: string
	body: string
	verified: boolean
	reply?: string
	created_at: string
}

export type ReviewPage = {
	reviews: Review[] | null
	summary: { product_id: number; count: number; average: number; distribution: Record<string, number> }
	meta: { total: number; limit: number; offset: number }
}

export type WishlistItem = {
	id: number
	product_id: number
	variant_id?: number
	title: string
	slug: string
	sku?: string
	price?: Money
	available: number
	in_stock: boolean
	deleted?: boolean
	created_at: string
}

export type Wishlist = { id: number; token?: string; email?: string; items: WishlistItem[] | null }

export type CmsPage = {
	id: number
	slug: string
	title: string
	body: string
	excerpt?: string
	/** "post" for a blog post (D586), else "page". */
	kind?: string
	status: string
	language: string
	seo?: Record<string, string>
	published_at?: string
	created_at: string
	updated_at: string
}

export type MenuItem = {
	id?: number
	title: string
	kind: string
	target?: string
	url: string
	children: MenuItem[] | null
}

export type Menu = { id: number; handle: string; title: string; items: MenuItem[] | null }

export type Faq = {
	heading: string
	blurb: string
	sections: { section: string; entries: { id: number; question: string; answer: string }[] | null }[] | null
}

export type SearchDoc = {
	id: number
	slug: string
	title: string
	description: string
	vendor?: string
	product_type?: string
	tags: string[] | null
	category?: string
	image?: string
	currency: string
	price_minor: number
	price_max_minor: number
	in_stock: boolean
	skus: string[] | null
	/** As on the product (D174), as of its last change or reindex; absent from an index built before the flag. */
	designable?: boolean
	updated_at: number
}

export type SearchResult = {
	hits: SearchDoc[] | null
	query: string
	total: number
	limit: number
	offset: number
	/** The search service did not answer, or Algolia was asked to sort: search the product listing instead. */
	unavailable?: boolean
}

/** One approved vendor's offer on a variant, from `GET /api/variants/{id}/offers`. Cheapest first. */
export type Offer = {
	vendor_id: number
	vendor: string
	vendor_slug: string
	price: Money
	in_stock: boolean
	variant_id: number
}

/** A menu's name, from `GET /x/navigation/menus`. */
export type MenuSummary = { handle: string; title: string }

/** GET /api/postcodes/{country}/{code} (D134). */
export type Postcode = { country: string; postcode: string; city: string; state: string; state_code: string }

/** GET /api/shipping/check (D286): does the store deliver to a postcode, and roughly when. */
export type DeliveryCheck = {
	postcode: string
	country: string
	city: string
	state: string
	deliverable: boolean
	unknown_postcode?: boolean
	min_days?: number
	max_days?: number
}

/** A delivery day and time window (D435): `date` is the store's calendar day, `window` its hours, "09:00-12:00". */
export type DeliverySlot = { date: string; window: string }

/** GET /api/checkout/delivery-slots (D435). `required` with no slots is every window full or closed. */
export type DeliverySlotOffer = { required: boolean; slots: DeliverySlot[] }
