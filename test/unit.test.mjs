/**
 * The translation layer, without an engine: money, the mappers, the guard on
 * Litekart paths, and the export surface the storefront imports by name.
 *
 * The fixtures are shaped from the engine's Go struct tags (see src/engine.ts),
 * not invented. Whether the engine still answers in that shape is the live
 * suite's question, not this one's.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const m = await import('../dist/index.js')

const money = (amount_minor, currency = 'USD') => ({ amount_minor, currency })

const variant = (over = {}) => ({
	id: 11,
	product_id: 7,
	sku: 'TEE-M-BLK',
	price: money(2500),
	taxable: true,
	requires_shipping: true,
	options: ['M', 'Black'],
	label: 'M / Black',
	available: 8,
	track_inventory: true,
	continue_selling: false,
	active: true,
	position: 0,
	images: [{ media_id: 1, url: 'https://cdn.example/v11.jpg', kind: 'image' }],
	image: { media_id: 1, url: 'https://cdn.example/v11.jpg', kind: 'image' },
	...over,
})

const product = (over = {}) => ({
	id: 7,
	slug: 'cotton-tee',
	title: 'Cotton tee',
	description: '<p>Plain.</p>',
	status: 'active',
	currency: 'USD',
	product_type: '',
	vendor: '',
	tags: ['cotton', 'basics'],
	category: { id: 3, slug: 'shirts', title: 'Shirts', full_name: 'Apparel / Shirts' },
	seo_title: '',
	seo_description: '',
	image_url: 'https://cdn.example/lead.jpg',
	options: [
		{ id: 1, name: 'Size', position: 0, values: [{ id: 1, value: 'M', position: 0 }] },
		{ id: 2, name: 'Colour', position: 1, values: [{ id: 2, value: 'Black', position: 0 }] },
	],
	variants: [
		variant(),
		variant({ id: 12, sku: 'TEE-L-BLK', options: ['L', 'Black'], label: 'L / Black', active: false }),
	],
	collections: [],
	metadata: {},
	created_at: '2026-09-01T00:00:00Z',
	updated_at: '2026-09-02T00:00:00Z',
	...over,
})

// ---------------------------------------------------------------- money

test('minor units become the number the storefront renders, per currency', () => {
	assert.equal(m.toMajor(money(2500)), 25)
	assert.equal(m.toMajor(money(1999)), 19.99)
	// The yen writes no decimals: dividing by 100 would price ¥2,500 at ¥25.
	assert.equal(m.toMajor(money(2500, 'JPY')), 2500)
	assert.equal(m.toMajor(money(2500, 'KWD')), 2.5)
	assert.equal(m.toMinor(19.99, 'USD'), 1999, '19.99 * 100 is 1998.999…, and must round, not truncate')
	assert.equal(m.toMinor(2500, 'JPY'), 2500)
	assert.equal(m.toMajor(null), 0)
	// A members-only shop's guest gets no price (D449): it stays unknown, never 0.
	assert.equal(m.toMajor({ amount_minor: null, currency: 'INR' }), null)
})

// ---------------------------------------------------------------- products

test('a product crosses with string ids, major-unit prices and only live variants', () => {
	const p = m.toProduct(product())
	assert.equal(p.id, '7')
	assert.equal(p.price, 25)
	assert.equal(p.mrp, 25, 'no compare-at price is no discount, not a 100% one')
	assert.equal(p.variants.length, 1, 'an inactive variant is the merchant’s business')
	assert.equal(p.variants[0].id, '11')
	assert.deepEqual(p.variants[0].options, [
		{ optionId: '1', value: 'M' },
		{ optionId: '2', value: 'Black' },
	])
	assert.equal(typeof p.images, 'string', 'the storefront splits images on commas')
	assert.deepEqual(p.images.split(','), ['https://cdn.example/lead.jpg', 'https://cdn.example/v11.jpg'])
	assert.equal(p.productTags, 'cotton,basics')
	assert.equal(p.categoryId, '3')
	assert.deepEqual(p.categories, [{ category: { id: '3', name: 'Shirts', slug: 'shirts' } }])
	assert.equal(p.stock, 8)
	assert.equal(p.manageInventory, true)
})

test('an engine upload is loaded from the engine, never the storefront’s own origin', () => {
	const uploaded = () =>
		m.toProduct(
			product({
				image_url: '/media/lead.png',
				variants: [variant({ image: null, images: [{ media_id: 2, url: '/media/v11.png', kind: 'image' }] })],
			}),
		)
	try {
		m.BaseService.setCredentials({ apiUrl: 'https://engine.example/', proxyPath: '/backend' })
		assert.deepEqual(uploaded().images.split(','), ['/backend/media/lead.png', '/backend/media/v11.png'])
		assert.equal(uploaded().variants[0].thumbnail, '/backend/media/v11.png')

		m.BaseService.setCredentials({ proxyPath: '' })
		assert.equal(uploaded().thumbnail, 'https://engine.example/media/lead.png')

		assert.equal(m.toProduct(product()).thumbnail, 'https://cdn.example/lead.jpg', 'a linked picture stays put')
		assert.equal(m.mediaUrl('//cdn.example/x.png'), '//cdn.example/x.png')
	} finally {
		m.BaseService.setCredentials({ apiUrl: '', proxyPath: '' })
	}
})

test('a compare-at price is the struck-through mrp', () => {
	const p = m.toProduct(product({ variants: [variant({ compare_at_price: money(3000) })] }))
	assert.equal(p.price, 25)
	assert.equal(p.mrp, 30)
})

test('an optionless product’s one variant is titled "default"', () => {
	const p = m.toProduct(product({ options: [], variants: [variant({ options: [], label: '' })] }))
	assert.equal(p.variants[0].title, 'default')
})

test('nulls from the engine become arrays, so a card can read variants[0]', () => {
	const p = m.toProduct(product({ variants: null, options: null, tags: null, collections: null }))
	assert.deepEqual(p.variants, [])
	assert.deepEqual(p.options, [])
	assert.equal(p.productTags, '')
	assert.equal(p.price, 0)
})

test('a weight is read in the unit the merchant saved it in, not always grams (D592)', () => {
	// The engine renders the stored grams in the variant's unit; the number and the unit are both that.
	const of = (over) => m.toProduct(product({ variants: [variant(over)] }))
	const ml = of({ weight_grams: 500, weight_unit: 'ml', weight: '500 ml' })
	assert.equal(ml.variants[0].weight, 500)
	assert.equal(ml.variants[0].weightUnit, 'ml')
	assert.equal(ml.weightUnit, 'ml', 'the product record reads its lead variant the same way')
	const litre = of({ weight_grams: 1500, weight_unit: 'l', weight: '1.5 L' })
	assert.equal(litre.variants[0].weight, 1.5)
	assert.equal(litre.variants[0].weightUnit, 'L', 'a litre is written L, as on the bottle')
	assert.equal(litre.weight, 1.5)
	const kg = of({ weight_grams: 2000, weight_unit: 'kg', weight: '2 kg' })
	assert.equal(kg.variants[0].weight, 2)
	assert.equal(kg.variants[0].weightUnit, 'kg')
	const g = of({ weight_grams: 250, weight_unit: 'g', weight: '250 g' })
	assert.equal(g.variants[0].weight, 250)
	assert.equal(g.variants[0].weightUnit, 'g')
	// An engine from before the unit was carried sends grams alone, and grams they stay.
	const old = of({ weight_grams: 750 })
	assert.equal(old.variants[0].weight, 750)
	assert.equal(old.variants[0].weightUnit, 'g')
	const none = of({})
	assert.equal(none.variants[0].weight, null)
	assert.equal(none.variants[0].weightUnit, null)
})

test('an untracked variant is never "managed", so it is never out of stock', () => {
	const v = m.toProduct(product({ variants: [variant({ track_inventory: false, available: 0 })] })).variants[0]
	assert.equal(v.manageInventory, false)
})

// ---------------------------------------------------------------- cart

const cart = (over = {}) => ({
	id: 'a'.repeat(64),
	status: 'open',
	currency: 'USD',
	email: 'shopper@example.com',
	line_items: [
		{
			id: 5,
			variant_id: 11,
			product_id: 7,
			sku: 'TEE-M-BLK',
			title: 'Cotton tee',
			variant_label: 'M / Black',
			quantity: 2,
			unit_price: money(2500),
			total: money(5000),
			current_price: money(2500),
			available: 8,
			in_stock: true,
			price_changed: false,
		},
	],
	item_count: 2,
	subtotal: money(5000),
	created_at: '2026-10-01T00:00:00Z',
	updated_at: '2026-10-01T00:00:00Z',
	expires_at: '2026-10-31T00:00:00Z',
	...over,
})

test('a cart carries its lines with string ids, selected for checkout', () => {
	const c = m.toCart(cart())
	assert.equal(c.id, 'a'.repeat(64))
	assert.equal(c.qty, 2)
	assert.equal(c.subtotal, 50)
	assert.equal(c.total, 50)
	assert.equal(c.lineItems[0].id, '5')
	assert.equal(c.lineItems[0].variantId, '11')
	assert.equal(c.lineItems[0].isSelectedForCheckout, true)
	assert.equal('message' in c, false, 'the storefront discards a cart that has a message key')
})

test('a buy-X-get-Y offer and a typed code name the bag lines they mark (engine D466)', () => {
	const o = m.toCartOffer(
		{
			code: 'B2G1',
			title: 'Buy 2 get 1',
			kind: 'buy_x_get_y',
			value_bp: 10000,
			applies: true,
			amount: money(2500),
			auto_apply: true,
			buy_quantity: 2,
			get_quantity: 1,
			lines: [{ line_id: 5, quantity: 1, amount_minor: 2500 }],
		},
		'INR',
	)
	assert.equal(o.buyQty, 2)
	assert.equal(o.getQty, 1)
	assert.equal(o.value, 100)
	assert.deepEqual(o.lines, [{ lineId: '5', qty: 1, amount: 25 }])
	const plain = m.toCartOffer({ code: 'TEN', title: 'Ten', kind: 'percentage', value_bp: 1000, applies: true }, 'INR')
	assert.deepEqual(plain.lines, [])
	assert.equal(plain.buyQty, 0)

	const c = m.toCart(cart(), {
		discount: {
			discount_id: 1,
			code: 'B2G1',
			title: 'Buy 2 get 1',
			kind: 'buy_x_get_y',
			amount_minor: 2500,
			lines: [{ line_id: 5, quantity: 1, amount_minor: 2500 }],
		},
	})
	assert.deepEqual(c.discountLines, [{ lineId: '5', qty: 1, amount: 25 }])
	assert.equal(c.total, 25)
	assert.deepEqual(m.toCart(cart()).discountLines, [])
})

test('a basket of downloads needs no delivery address; one parcel in it does (D254)', () => {
	const line = cart().line_items[0]
	const ebook = { ...line, id: 6, sku: 'GUIDE-PDF', requires_shipping: false }
	const digital = m.toCart(cart({ line_items: [ebook] }))
	assert.equal(digital.needAddress, false)
	assert.equal(digital.lineItems[0].requiresShipping, false)
	const mixed = m.toCart(cart({ line_items: [ebook, { ...line, requires_shipping: true }] }))
	assert.equal(mixed.needAddress, true)
	// An engine from before the field asked every basket for an address, and still does.
	assert.equal(m.toCart(cart()).needAddress, true)
	assert.equal(m.toCart(cart()).lineItems[0].requiresShipping, true)
})

test('a cart’s totals take the kept coupon and delivery choice', () => {
	const c = m.toCart(cart(), {
		discount: { discount_id: 1, code: 'TENOFF', title: '10 off', kind: 'fixed', amount_minor: 1000 },
		shippingRate: { id: '4', name: 'Standard', minor: 500, currency: 'USD' },
		shippingRateId: '4',
	})
	assert.equal(c.couponCode, 'TENOFF')
	assert.equal(c.discountAmount, 10)
	assert.equal(c.shippingCharges, 5)
	assert.equal(c.total, 45)
})

test('free shipping zeroes the delivery charge rather than discounting the goods', () => {
	const c = m.toCart(cart(), {
		discount: {
			discount_id: 1,
			code: 'SHIPFREE',
			title: 'Free shipping',
			kind: 'free_shipping',
			amount_minor: 0,
			free_shipping: true,
		},
		shippingRate: { id: '4', name: 'Standard', minor: 500, currency: 'USD' },
	})
	assert.equal(c.shippingCharges, 0)
	assert.equal(c.total, 50)
})

test('a checked-out cart answers no lines, which is how the bag learns to empty', () => {
	const c = m.toCart(cart({ status: 'converted' }))
	assert.deepEqual(c.lineItems, [])
	assert.equal(c.total, 0)
})

// ---------------------------------------------------------------- addresses and orders

test('a checkout address carries only the fields the engine declares', () => {
	const a = m.toEngineAddress({
		id: 'new',
		firstName: 'Ada',
		lastName: 'Lovelace',
		email: 'ada@example.com',
		phone: '0123',
		address_1: '1 Analytical Way',
		address_2: '',
		city: 'London',
		state: '',
		zip: 'N1 1AA',
		countryCode: 'gb',
	})
	assert.deepEqual(a, {
		name: 'Ada Lovelace',
		phone: '0123',
		line1: '1 Analytical Way',
		city: 'London',
		postal_code: 'N1 1AA',
		country: 'GB',
	})
})

test('an order is its own parent, with lines as an array', () => {
	const o = m.toOrder({
		id: 123,
		number: 'GC-000123',
		status: 'confirmed',
		payment_status: 'pending',
		payment_provider: 'cod',
		currency: 'INR',
		subtotal: money(50000, 'INR'),
		shipping: money(0, 'INR'),
		discount: money(0, 'INR'),
		tax: money(9000, 'INR'),
		tax_inclusive: true,
		total: money(50000, 'INR'),
		refunded: money(0, 'INR'),
		email: 'a@example.com',
		address: { name: 'Ada Lovelace', line1: '1 Way', city: 'Pune', postal_code: '411001', country: 'IN' },
		line_items: null,
		fulfillments: null,
		created_at: '2026-10-01T00:00:00Z',
		updated_at: '2026-10-01T00:00:00Z',
	})
	assert.equal(o.orderNo, 'GC-000123')
	assert.equal(o.parentOrderNo, 'GC-000123')
	assert.equal(o.paymentMethod, 'COD')
	assert.equal(o.total, 500)
	assert.deepEqual(o.lineItems, [])
	assert.equal(o.shippingAddress.firstName, 'Ada')
	assert.equal(o.codCharges, 0, 'an engine before D165 sends no payment fee')
})

test("cash on delivery's extra charge is on its method before the choice and on the order after", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const svc = new m.PaymentMethodService(async () =>
		Response.json({
			data: {
				payment_methods: ['cod', 'razorpay'],
				methods: [
					{ code: 'cod', name: 'Cash on delivery', fee: money(6000, 'INR') },
					{ code: 'razorpay', name: 'Razorpay' },
				],
				currency: 'INR',
			},
		}),
	)
	const { data } = await svc.list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.fee]),
		[
			['COD', 60],
			['RAZORPAY', 0],
		],
	)

	const o = m.toOrder({
		id: 124,
		number: 'GC-000124',
		status: 'confirmed',
		payment_status: 'pending',
		payment_provider: 'cod',
		currency: 'INR',
		subtotal: money(1400, 'INR'),
		shipping: money(4900, 'INR'),
		discount: money(0, 'INR'),
		payment_fee: money(6000, 'INR'),
		tax: money(0, 'INR'),
		tax_inclusive: true,
		total: money(12300, 'INR'),
		refunded: money(0, 'INR'),
		email: 'a@example.com',
		address: { name: 'Ada Lovelace', line1: '1 Way', city: 'Pune', postal_code: '411001', country: 'IN' },
		line_items: null,
		fulfillments: null,
		created_at: '2026-10-31T00:00:00Z',
		updated_at: '2026-10-31T00:00:00Z',
	})
	assert.equal(o.codCharges, 60)
	assert.equal(o.total, 123)
})

// ---------------------------------------------------------- google reviews

const googlePlace = {
	rating: 4.6,
	user_rating_count: 182,
	google_maps_uri: 'https://maps.google.com/?cid=1',
	reviews: [
		{
			author: {
				name: 'Asha R',
				uri: 'https://www.google.com/maps/contrib/1',
				photo_uri: 'https://lh3.googleusercontent.com/a/1',
			},
			rating: 5,
			text: 'Lovely staff.',
			language: 'en',
			relative_time: 'a month ago',
			publish_time: '2026-09-28T10:00:00Z',
			visit_date: '2026-09',
			google_maps_uri: 'https://www.google.com/maps/reviews/1',
			flag_uri: 'https://www.google.com/local/review/rap/report?postId=1',
		},
		{ author: { name: 'Vikram' }, rating: 1 },
	],
}

/** An engine with ext/google-reviews: `plugins` is GET /api/plugins, `answers` the module's routes. */
function googleEngine(plugins, answers, seen) {
	return async (url) => {
		const u = new URL(String(url))
		seen?.push(u.pathname + u.search)
		if (u.pathname === '/api/plugins') return Response.json({ data: plugins })
		const answer = answers[u.pathname]
		if (typeof answer === 'number') return Response.json({ error: { code: 'x', message: 'no' } }, { status: answer })
		if (answer) return Response.json({ data: answer })
		return Response.json({ error: { code: 'not_found', message: 'no route' } }, { status: 404 })
	}
}

test('a file asked for with the order: nothing while off, the asks and the upload while on (D444)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const asks = {
		order: { label: 'Upload your ID', required: false },
		products: [{ product_id: 7, label: 'Upload prescription', required: true, accept: 'pdf' }],
		max_bytes: 10485760,
	}
	const asked = []
	const off = new m.OrderFileService(googleEngine([], { '/x/order-files/asks': asks }, asked))
	assert.deepEqual(await off.asks([7]), { order: null, products: [], maxBytes: 10485760 })
	assert.ok(!asked.some((p) => p.startsWith('/x/order-files')), 'nothing is asked of a store with it off')

	m.clearStoreCache()
	const on = [{ key: 'order-files', title: 'Files with orders', settings: {} }]
	const svc = new m.OrderFileService(googleEngine(on, { '/x/order-files/asks': asks }))
	const got = await svc.asks([7, '8'])
	assert.deepEqual(got.products, [{ productId: '7', label: 'Upload prescription', required: true, accept: 'pdf' }])
	assert.equal(got.order.label, 'Upload your ID')
	assert.equal(m.orderFileInputAccept('pdf'), 'application/pdf,.pdf')
	assert.equal(m.orderFileInputAccept(), 'image/*,application/pdf,.pdf')

	let sent
	const up = new m.OrderFileService(async (url, init) => {
		sent = { url: String(url), body: init.body }
		return Response.json(
			{ data: { id: 3, line_id: 11, label: 'Upload prescription', filename: 'rx.pdf', content_type: 'application/pdf', size_bytes: 9, created_at: '2026-12-07T10:00:00Z' } },
			{ status: 201 },
		)
	})
	const f = await up.upload({ cartId: 'tok', lineId: '11', file: new Blob(['%PDF-1.4'], { type: 'application/pdf' }), filename: 'rx.pdf' })
	assert.equal(sent.url, 'http://engine.test/x/order-files/carts/tok/files')
	assert.ok(sent.body instanceof FormData)
	assert.equal(sent.body.get('line_id'), '11')
	assert.deepEqual(f, { id: '3', lineId: '11', orderLineId: null, label: 'Upload prescription', filename: 'rx.pdf', contentType: 'application/pdf', size: 9, createdAt: '2026-12-07T10:00:00Z' })
})

test("Google's rating and reviews are Google's answer, asked for every time, and nothing while off", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const seen = []
	const on = [{ key: 'google-reviews', title: 'Google reviews', settings: { show_place: true } }]
	const svc = new m.GoogleReviewService(googleEngine(on, { '/x/google-reviews/place': googlePlace }, seen))
	const got = await svc.place()
	assert.equal(got.rating, 4.6)
	assert.equal(got.count, 182)
	assert.equal(got.mapsUrl, 'https://maps.google.com/?cid=1')
	assert.deepEqual(got.reviews[0], {
		author: 'Asha R',
		authorUrl: 'https://www.google.com/maps/contrib/1',
		authorPhoto: 'https://lh3.googleusercontent.com/a/1',
		rating: 5,
		text: 'Lovely staff.',
		language: 'en',
		when: 'a month ago',
		visited: '2026-09',
		url: 'https://www.google.com/maps/reviews/1',
		reportUrl: 'https://www.google.com/local/review/rap/report?postId=1',
	})
	// The one-star review is there too, as Google sent it.
	assert.equal(got.reviews[1].rating, 1)
	assert.equal(got.reviews[1].text, '')
	// Google's terms forbid keeping the answer, so a second read asks again.
	await svc.place()
	assert.equal(seen.filter((p) => p === '/x/google-reviews/place').length, 2)

	// The day's lookups spent, or Google refusing: nothing, not an error.
	for (const status of [429, 502]) {
		m.clearStoreCache()
		const quiet = new m.GoogleReviewService(googleEngine(on, { '/x/google-reviews/place': status }))
		assert.equal(await quiet.place(), null)
	}
	// Anything else is still a failure the caller sees.
	m.clearStoreCache()
	const broken = new m.GoogleReviewService(googleEngine(on, { '/x/google-reviews/place': 500 }))
	await assert.rejects(broken.place(), (err) => err instanceof m.GoCommerceError && err.status === 500)

	// A place with no ratings yet shows nothing rather than "0 reviews".
	m.clearStoreCache()
	const unrated = new m.GoogleReviewService(
		googleEngine(on, { '/x/google-reviews/place': { ...googlePlace, rating: 0, user_rating_count: 0, reviews: [] } }),
	)
	assert.equal(await unrated.place(), null)

	// The switch off, or the plugin off: Google is not asked at all.
	for (const plugins of [[{ key: 'google-reviews', title: 'Google reviews', settings: { show_place: false } }], []]) {
		m.clearStoreCache()
		const asked = []
		const off = new m.GoogleReviewService(googleEngine(plugins, { '/x/google-reviews/place': googlePlace }, asked))
		assert.equal(await off.place(), null)
		assert.ok(!asked.includes('/x/google-reviews/place'), `asked Google with ${JSON.stringify(plugins)}`)
	}
})

test("the survey is asked for with the order's own key, and only for an order placed in this browser", async () => {
	const kept = { gocommerce_orders: JSON.stringify([{ number: 'GC-000049', token: 'tok_49', cartId: 'c1' }]) }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	const survey = {
		merchant_id: 1234567,
		order_id: 'GC-000049',
		email: 'a@example.com',
		delivery_country: 'IN',
		estimated_delivery_date: '2026-11-04',
		opt_in_style: 'BOTTOM_TRAY',
	}
	try {
		m.clearStoreCache()
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const on = [{ key: 'google-reviews', title: 'Google reviews', settings: { customer_reviews: true } }]
		const seen = []
		const svc = new m.GoogleReviewService(googleEngine(on, { '/x/google-reviews/survey/GC-000049': survey }, seen))
		assert.deepEqual(await svc.survey('GC-000049'), survey)
		assert.deepEqual(
			seen.filter((p) => p.startsWith('/x/')),
			['/x/google-reviews/survey/GC-000049?token=tok_49'],
		)

		// Another browser's order, or none: there is no key, so nothing is asked.
		assert.equal(await svc.survey('GC-000050'), null)
		assert.equal(await svc.survey(''), null)
		assert.equal(seen.filter((p) => p.startsWith('/x/')).length, 1)

		// The survey switched off: nothing.
		m.clearStoreCache()
		const off = new m.GoogleReviewService(
			googleEngine([{ key: 'google-reviews', title: 'Google reviews', settings: { customer_reviews: false } }], {
				'/x/google-reviews/survey/GC-000049': survey,
			}),
		)
		assert.equal(await off.survey('GC-000049'), null)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

test("the store record turns on Google's survey and store widget from the engine alone", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { googleReviewsOptIn: { active: true } } }))
	let settings = { customer_reviews: true, store_widget: 'Bottom left', show_place: true }
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins')
			return Response.json({ data: settings ? [{ key: 'google-reviews', title: 'Google reviews', settings }] : [] })
		return Response.json({ data: [] })
	})
	m.clearStoreCache()
	let store = await svc.getStoreByIdOrDomain()
	assert.equal(store.plugins.googleReviewsOptIn.active, true)
	assert.deepEqual(store.plugins.googleStoreWidget, { active: true, position: 'LEFT_BOTTOM' })

	// The widget belongs to the survey's programme: without the survey, no widget.
	m.clearStoreCache()
	settings = { customer_reviews: false, store_widget: 'Bottom right' }
	store = await svc.getStoreByIdOrDomain()
	assert.equal(store.plugins.googleReviewsOptIn.active, false)
	assert.deepEqual(store.plugins.googleStoreWidget, { active: false })

	// The plugin off: both off, whatever the static record says.
	m.clearStoreCache()
	settings = null
	store = await svc.getStoreByIdOrDomain()
	assert.equal(store.plugins.googleReviewsOptIn.active, false)
	assert.equal(store.plugins.googleStoreWidget.active, false)
})

// ---------------------------------------------------------------- the surface

test('every service the storefront imports by name is exported', () => {
	for (const name of [
		'BaseService',
		'productService',
		'ProductService',
		'cartService',
		'checkoutService',
		'orderService',
		'userService',
		'authService',
		'profileService',
		'addressService',
		'wishlistService',
		'reviewService',
		'googleReviewService',
		'showcaseService',
		'GoogleReviewService',
		'customizerService',
		'product3dService',
		'Product3dService',
		'CustomizerService',
		'orderFileService',
		'OrderFileService',
		'orderFileInputAccept',
		'storeService',
		'menuService',
		'pageService',
		'layoutService',
		'LayoutService',
		'faqService',
		'FaqService',
		'searchService',
		'SearchService',
		'meilisearchService',
		'categoryService',
		'collectionService',
		'paymentMethodService',
		'couponService',
		'vendorService',
		'blogService',
		'bannerService',
		'reelsService',
		'chatService',
		'contactService',
		'enquiryService',
		'countryService',
		'currencyService',
		'stateService',
		'regionService',
		'initService',
		'homeService',
		'pluginsService',
		'PluginsService',
		'settingsService',
		'SettingsService',
		'pluginService',
		'settingService',
		'popularSearchService',
		'popularityService',
		'dealService',
		'galleryService',
		'feedbackService',
		'uploadService',
		'warrantyService',
		'varniCustomDesignService',
		'varniCustomProductService',
		'autocompleteService',
		'whatsappService',
		'WhatsappService',
	]) {
		assert.ok(m[name] !== undefined, `${name} is exported`)
	}
	assert.equal(m.connectorName, 'gocommerce')
	assert.equal(typeof m.BaseService.setCredentials, 'function')
	assert.equal(typeof m.setStaticStore, 'function')
	assert.equal(typeof m.serveRestLocally, 'function')
	assert.equal(typeof m.searchService.emptyResult().data.length, 'number', 'emptyResult is synchronous')
})

test('checkout offers the WhatsApp boxes the store has, and none when the engine cannot say', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const answering = (status, body) => new m.WhatsappService(async () => Response.json(body, { status }))
	assert.deepEqual(await answering(200, { data: { enabled: true, marketing: true } }).consentOffer(), {
		enabled: true,
		marketing: true,
	})
	assert.deepEqual(await answering(200, { data: { enabled: true, marketing: false } }).consentOffer(), {
		enabled: true,
		marketing: false,
	})
	// Marketing alone is not an offer: there is no order-update box to sit under.
	assert.deepEqual(await answering(200, { data: { enabled: false, marketing: true } }).consentOffer(), {
		enabled: false,
		marketing: false,
	})
	for (const [status, body] of [
		[404, { error: { code: 'not_found', message: 'no route for GET /x/notify-whatsapp/consent' } }],
		[500, { error: { code: 'internal', message: 'boom' } }],
	]) {
		assert.deepEqual(await answering(status, body).consentOffer(), { enabled: false, marketing: false })
	}
	const down = new m.WhatsappService(async () => {
		throw new TypeError('fetch failed')
	})
	assert.deepEqual(await down.consentOffer(), { enabled: false, marketing: false })
})

test('a WhatsApp answer is sent for the bag with both boxes, unticked as false', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => (k === 'cart_id' ? 'cart_tok' : null), setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	const sent = []
	const svc = new m.WhatsappService(async (url, init) => {
		sent.push({ url: String(url), method: init?.method, body: JSON.parse(init.body) })
		const b = JSON.parse(init.body)
		if (b.phone === '12') {
			return Response.json(
				{ error: { code: 'validation_failed', message: 'not a WhatsApp number' } },
				{ status: 400 },
			)
		}
		return Response.json({ data: { phone: '+919876543210', order_updates: b.order_updates, marketing: b.marketing } })
	})
	try {
		assert.deepEqual(
			await svc.setConsent({ cartId: 'cart_abc', phone: ' 98765 43210 ', orderUpdates: true, marketing: false }),
			{ phone: '+919876543210', orderUpdates: true, marketing: false },
		)
		await svc.setConsent({ phone: '9876543210', orderUpdates: false, marketing: false })
		assert.deepEqual(sent, [
			{
				url: 'http://engine.test/x/notify-whatsapp/consent',
				method: 'PUT',
				body: { cart_id: 'cart_abc', phone: '98765 43210', order_updates: true, marketing: false },
			},
			{
				url: 'http://engine.test/x/notify-whatsapp/consent',
				method: 'PUT',
				body: { cart_id: 'cart_tok', phone: '9876543210', order_updates: false, marketing: false },
			},
		])
		await assert.rejects(
			svc.setConsent({ phone: '12', orderUpdates: true, marketing: false }),
			(err) => err instanceof m.GoCommerceError && err.status === 400 && /WhatsApp number/.test(err.message),
		)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

test('credentials merge, so an unset variable does not erase a set one', () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.BaseService.setCredentials({ channel: 'web' })
	assert.equal(m.BaseService.getCredentials().apiUrl, 'http://engine.test')
	assert.equal(m.BaseService.getCredentials().channel, 'web')
})

// ---------------------------------------------------------------- Litekart paths

test('a Litekart path is answered locally or refused, never sent', async () => {
	let called = false
	const svc = new m.BlogService(async () => {
		called = true
		return new Response('{}')
	})
	m.serveRestLocally((url) => (url.startsWith('/api/menu') ? { data: ['local'] } : undefined))
	assert.deepEqual(await svc.get('/api/menu'), { data: ['local'] })
	assert.deepEqual((await svc.get('/api/blogs/list')).data, [], 'a collection is empty')
	await assert.rejects(svc.get('/api/blogs/42'), /not available/, 'one record is a dead link')
	await assert.rejects(svc.post('/api/feedback', {}), /not available/, 'a write never pretends')
	assert.equal(called, false)
})

test('the category filter’s raw path is served from the engine’s tree', async () => {
	m.clearStoreCache()
	const seen = []
	const svc = new m.CategoryService(async (url) => {
		seen.push(String(url))
		return Response.json({
			data: [
				{
					id: 1,
					parent_id: null,
					slug: 'apparel',
					title: 'Apparel',
					position: 0,
					full_name: 'Apparel',
					depth: 0,
					child_count: 1,
				},
				{
					id: 3,
					parent_id: 1,
					slug: 'shirts',
					title: 'Shirts',
					position: 0,
					full_name: 'Apparel / Shirts',
					depth: 1,
					child_count: 0,
				},
			],
		})
	})
	const res = await svc.get('/api/categories/all')
	assert.deepEqual(
		res.data.map((c) => [c.slug, c.parentCategoryId]),
		[
			['apparel', null],
			['shirts', '1'],
		],
	)
	assert.match(
		seen[0],
		/^http:\/\/engine\.test\/api\/categories\?flat=1$/,
		'absolute, so the storefront’s guard lets it through',
	)
})

test('an engine error arrives as an Error carrying the engine’s message and status', async () => {
	const svc = new m.PageService(async () =>
		Response.json({ error: { code: 'not_found', message: 'no page at "nope"' } }, { status: 404 }),
	)
	await assert.rejects(
		svc.getOne('nope'),
		(err) => err instanceof m.GoCommerceError && err.status === 404 && /no page/.test(err.message),
	)
})

test('the store record never fails, even with no engine to ask', async () => {
	m.clearStoreCache()
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', currency: { code: 'USD', symbol: '$' } }))
	const svc = new m.StoreService(async () => {
		throw new TypeError('fetch failed')
	})
	const store = await svc.getStoreByIdOrDomain({ domain: 'shop.example' })
	assert.equal(store.id, 'from_config')
	assert.equal(store.name, 'Shop')
})

// ---------------------------------------------------------------- 0.3.0: the rest of the engine

test('category attribute answers become the specs table', () => {
	const p = m.toProduct(
		product({ metadata: { category: { color: ['Black', 'White'], 'neck-style': 'Crew', empty: [] } } }),
	)
	assert.deepEqual(p.attributes, [
		{ name: 'Color', value: 'Black, White', handle: 'color' },
		{ name: 'Neck style', value: 'Crew', handle: 'neck-style' },
	])
})

test('a hosted-page gateway rides the storefront’s redirect flow under its own name, never a PayPal mark', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const svc = new m.PaymentMethodService(async () =>
		Response.json({
			data: {
				payment_methods: ['cod', 'stripe', 'paddle', 'adyen'],
				methods: [
					{ code: 'cod', name: 'Cash on delivery' },
					{ code: 'stripe', name: 'Card (Stripe)' },
					{ code: 'paddle', name: 'Paddle' },
					{ code: 'adyen', name: 'Adyen' },
				],
				currency: 'USD',
			},
		}),
	)
	const { data } = await svc.list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.name]),
		[
			['COD', 'cod', 'Cash on delivery'],
			['PAYPAL', 'paddle', 'Paddle'],
			['ADYEN', 'adyen', 'Adyen'],
		],
		'Stripe has no flow here; every hosted-page gateway does',
	)
	assert.equal(data[1].img, '/payment/card.svg')
	assert.equal(data[2].img, '/payment/card.svg')
	assert.equal(data[1].redirects, undefined, 'the first keeps the storefront’s own PAYPAL flow')
	assert.equal(data[2].redirects, true)
})

test('reading an order on a gateway with a check asks it while the order is unpaid, and only then', async () => {
	const kept = { gocommerce_orders: JSON.stringify([{ number: 'GC-1', token: 't', cartId: 'c', reference: 'ref/1' }]) }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const order = {
		id: 1, number: 'GC-1', status: 'pending', currency: 'NGN',
		subtotal: { amount_minor: 1000, currency: 'NGN' }, total: { amount_minor: 1000, currency: 'NGN' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	}
	const run = async (provider, status, answer) => {
		const seen = []
		let current = status
		const svc = new m.OrderService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${url.replace('http://engine.test', '').split('?')[0]}`)
			if (init.method !== 'POST') return Response.json({ data: { ...order, payment_provider: provider, payment_status: current } })
			if (answer === 500) return Response.json({ error: { code: 'x', message: 'x' } }, { status: 500 })
			current = answer
			return Response.json({ data: { order: 'GC-1', payment_status: answer } })
		})
		return { seen, read: await svc.getOrder('GC-1') }
	}
	const GET = 'GET /api/orders/GC-1'
	// The files sent with the order (D444), read whether it is paid or not.
	const FILES = 'GET /x/order-files/orders/GC-1'
	try {
		let r = await run('paystack', 'pending', 'paid')
		assert.deepEqual(r.seen, [GET, 'POST /x/payments-paystack/transactions/ref%2F1/verify', GET, FILES, 'GET /x/invoices/GC-1', 'GET /x/digital/orders/GC-1'])
		assert.equal(r.read.paymentStatus, (await run('cod', 'paid')).read.paymentStatus, 'the paid order is what comes back')
		r = await run('flutterwave', 'pending', 'pending')
		assert.deepEqual(r.seen, [GET, 'POST /x/payments-flutterwave/transactions/ref%2F1/verify', FILES])
		r = await run('cashfree', 'pending', 'pending')
		assert.deepEqual(r.seen, [GET, 'POST /x/payments-cashfree/orders/ref%2F1/verify', FILES])
		r = await run('phonepe', 'pending', 'pending')
		assert.deepEqual(r.seen, [GET, 'POST /x/payments-phonepe/orders/ref%2F1/verify', FILES])
		r = await run('paypal', 'pending', 'pending')
		assert.deepEqual(r.seen, [GET, 'POST /x/payments-paypal/orders/ref%2F1/capture', FILES])
		r = await run('paystack', 'pending', 500)
		assert.equal(r.seen.length, 3, 'a failed check still answers with the order')
		assert.deepEqual((await run('paystack', 'paid')).seen, [GET, FILES, 'GET /x/invoices/GC-1', 'GET /x/digital/orders/GC-1'])
		assert.deepEqual((await run('adyen', 'pending')).seen, [GET, FILES])
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})
test('a store’s videos are listed for a place, and a store without them has none', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	let answer = () =>
		Response.json({
			data: [{
				slug: 'ring', title: 'The ring', description: '', label: 'Video',
				video: { provider: 'youtube', embed_url: 'https://e', watch_url: 'https://w', thumbnail_url: 'https://t' },
			}],
		})
	const svc = new m.ShowcaseService(async (url, init) => {
		const path = url.replace('http://engine.test', '')
		if (path.startsWith('/api/plugins')) return Response.json({ data: [{ key: 'showcases' }] })
		seen.push(`${init.method ?? 'GET'} ${path} ${init.body ?? ''}`.trim())
		return answer()
	})
	assert.deepEqual(await svc.list({ product: 7 }), [{
		slug: 'ring', title: 'The ring', description: '', label: 'Video', provider: 'youtube',
		embedUrl: 'https://e', watchUrl: 'https://w', thumbnailUrl: 'https://t',
	}])
	assert.equal(seen.pop(), 'GET /x/showcases?product=7')
	await svc.list({ on: 'home' })
	assert.equal(seen.pop(), 'GET /x/showcases?on=home')
	answer = () => Response.json({ error: { code: 'not_found', message: 'none' } }, { status: 404 })
	assert.deepEqual(await svc.list({ collection: 3 }), [])
	await svc.recordView('ring')
	assert.equal(seen.pop(), 'POST /x/showcases/ring/events {"type":"view"}')
})
test('the home page carries the store’s banners, with or without a page record', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const banners = {
		slides: [{ id: 1, title: 'Sale', link: '/sale', image_url: 'https://cdn/d.jpg', mobile_image_url: 'https://cdn/m.jpg' }],
		grids: [{ title: 'Shop', banners: [{ id: 2, title: 'Rings', link: '/rings', image_url: 'https://cdn/r.jpg' }] }],
	}
	const none = () => Response.json({ error: { code: 'not_found', message: 'none' } }, { status: 404 })
	let answers = { banners: () => Response.json({ data: banners }), cms: none }
	const svc = new m.PageService(async (url) => (url.includes('/x/banners') ? answers.banners() : answers.cms()))
	const page = await svc.getOne('home')
	assert.deepEqual(page.desktopBanners, [{ url: 'https://cdn/d.jpg', link: '/sale', title: 'Sale' }])
	assert.equal(page.mobileBanners[0].url, 'https://cdn/m.jpg')
	assert.equal(page.sections[0].title, 'Shop')
	assert.equal(page.sections[0].banners[0].link, '/rings')
	assert.deepEqual(page.sections.map((s) => s.screenType), ['desktop', 'mobile'])
	answers = { banners: none, cms: none }
	await assert.rejects(svc.getOne('home'), (e) => e.status === 404, 'nothing at all is still the page’s 404')
})
test('a product enquiry goes to its own route, naming the product', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.EnquiryService(async (url, init) => {
		seen.push([url.replace('http://engine.test', ''), JSON.parse(init.body)])
		return Response.json({ data: { status: 'new' } }, { status: 201 })
	})
	await svc.create({ name: 'A', email: 'a@example.com', phone: '1', message: 'Price?', productId: '7' })
	assert.deepEqual(seen.pop(), ['/x/contact/enquiries', { product_id: 7, name: 'A', email: 'a@example.com', phone: '1', body: 'Price?' }])
	await svc.create({ name: 'A', email: 'a@example.com', message: 'Hello' })
	assert.equal(seen.pop()[0], '/x/contact/messages')
})
test('reads ask in the language the shopper chose, and a bad cookie is ignored', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', language: undefined })
	globalThis.window = { location: { origin: 'http://s.test', hostname: 's.test' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } }
	const seen = []
	const svc = new m.PageService(async (url) => {
		seen.push(url)
		return Response.json({ data: { slug: 'about', title: 'About', body: '' } })
	})
	try {
		globalThis.document = { cookie: 'x=1; gc_lang=hi' }
		await svc.getOne('about')
		assert.match(seen.pop(), /[?&]lang=hi\b/)
		globalThis.document = { cookie: 'gc_lang=<script>' }
		await svc.getOne('about')
		assert.doesNotMatch(seen.pop(), /lang=/)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})
test('Paystack and Flutterwave are offered as hosted-page gateways', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const svc = new m.PaymentMethodService(async () =>
		Response.json({
			data: {
				methods: [
					{ code: 'paystack', name: 'Paystack' },
					{ code: 'flutterwave', name: 'Flutterwave' },
				],
				currency: 'NGN',
			},
		}),
	)
	const { data } = await svc.list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.redirects]),
		[
			['PAYPAL', 'paystack', undefined],
			['FLUTTERWAVE', 'flutterwave', true],
		],
	)
})
test('the engine’s Indian hosted-page gateways are offered, not dropped', async () => {
	// A store with PayU switched on saw only cash on delivery: PayU and the other
	// Indian gateways answer `redirect` like PayPal, but were missing from the set.
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const codes = ['payu', 'ccavenue', 'instamojo', 'paytm', 'clover']
	const svc = new m.PaymentMethodService(async () =>
		Response.json({
			data: {
				methods: [{ code: 'cod', name: 'Cash on delivery' }, ...codes.map((code) => ({ code, name: code })), { code: 'whatsapp', name: 'Pay on WhatsApp' }],
				currency: 'INR',
			},
		}),
	)
	const { data } = await svc.list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.redirects]),
		[
			['COD', 'cod', undefined],
			['PAYPAL', 'payu', undefined],
			['CCAVENUE', 'ccavenue', true],
			['INSTAMOJO', 'instamojo', true],
			['PAYTM', 'paytm', true],
			['CLOVER', 'clover', true],
		],
	)
})
test('the engine’s PayPal rides the storefront’s redirect flow', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const svc = new m.PaymentMethodService(async () =>
		Response.json({
			data: {
				payment_methods: ['paypal'],
				methods: [{ code: 'paypal', name: 'PayPal' }],
				currency: 'USD',
			},
		}),
	)
	const { data } = await svc.list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.name]),
		[['PAYPAL', 'paypal', 'PayPal']],
	)
})

test('a configured language is asked for on reads, never on writes', async () => {
	const seen = []
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', language: 'fr' })
	const svc = new m.PageService(async (url, init) => {
		seen.push(`${init?.method ?? 'GET'} ${url}`)
		return Response.json({
			data: {
				id: 1,
				slug: 'a',
				title: 'A',
				body: '',
				status: 'published',
				language: 'fr',
				created_at: '',
				updated_at: '',
			},
		})
	})
	await svc.getOne('a')
	const news = new m.NewsletterService(async (url, init) => {
		seen.push(`${init?.method ?? 'GET'} ${url}`)
		return Response.json({ data: { status: 'subscribed' } })
	})
	await news.subscribe({ email: 'a@example.com' })
	m.BaseService.setCredentials({ language: undefined })
	assert.deepEqual(seen, [
		'GET http://engine.test/x/cms/pages/a?lang=fr',
		'POST http://engine.test/x/newsletter/subscribe',
	])
})

test('the signup popup sends only what it asks, with the tick, and the welcome code comes back (D467)', async () => {
	let sent
	const news = new m.NewsletterService(async (url, init) => {
		sent = { url, body: JSON.parse(init.body) }
		return Response.json({ data: { subscribed: false, code: 'HELLO10' } })
	})
	const res = await news.popup({ phone: ' +919876543210 ' })
	assert.equal(res.code, 'HELLO10')
	assert.match(sent.url, /\/x\/newsletter\/popup$/)
	assert.deepEqual(sent.body, { phone: '+919876543210', consent: false })
	await news.popup({ email: 'a@example.com', consent: true })
	assert.deepEqual(sent.body, { email: 'a@example.com', consent: true })
})

test('a shopper reads their referral code, invites and rewards, and a build without the module reads off (D468)', async () => {
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: { getItem: () => 'tok', setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	try {
		let auth
		const svc = new m.ReferralService(async (url, init = {}) => {
			auth = new Headers(init.headers).get('authorization')
			return Response.json({ data: { on: true, code: 'REFK7Q2MX', link: 'https://shop.test/?refer=REFK7Q2MX', invites: 2, monthly_cap: 5,
				rewards: [{ status: 'rewarded', code: 'THANKSAB12CD', used: false, rewarded_at: '2026-12-07T00:00:00Z', created_at: '2026-12-01T00:00:00Z' }] } })
		})
		const mine = await svc.mine()
		assert.equal(auth, 'Bearer tok')
		assert.equal(mine.code, 'REFK7Q2MX')
		assert.equal(mine.invites, 2)
		assert.deepEqual(mine.rewards[0], { status: 'rewarded', code: 'THANKSAB12CD', used: false, rewardedAt: '2026-12-07T00:00:00Z', createdAt: '2026-12-01T00:00:00Z' })
		const none = new m.ReferralService(async () => Response.json({ error: { code: 'not_found', message: 'no route' } }, { status: 404 }))
		assert.equal((await none.mine()).on, false)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

test('a company’s record reaches the storefront without the store’s own notes', async () => {
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: { getItem: () => 'tok', setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	try {
		const svc = new m.B2bService(async (_url, init) => {
			assert.equal(init.headers.Authorization, 'Bearer tok', 'a b2b call carries the shopper’s session')
			return Response.json({
				data: {
					company: { id: 1, name: 'Acme', notes: 'slow payer', metadata: { internal: true } },
					role: 'buyer',
					credit: { limit: null },
				},
			})
		})
		const me = await svc.me()
		assert.equal(me.company.name, 'Acme')
		assert.equal('notes' in me.company, false)
		assert.equal('metadata' in me.company, false)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

// ---------------------------------------------------------------- 0.4.0: one storefront, every store

test('a host under the base domain names its store; anything else names none', () => {
	assert.equal(m.storeForHost('acme.shopnx.in', 'shopnx.in'), 'acme')
	assert.equal(m.storeForHost('ACME.ShopNX.in.', 'shopnx.in'), 'acme', 'case and a trailing dot do not matter')
	assert.equal(m.storeForHost('acme.shopnx.in:3000', 'shopnx.in'), 'acme', 'nor does a port')
	assert.equal(m.storeForHost('shopnx.in', 'shopnx.in'), undefined, 'the base domain itself is no store')
	assert.equal(m.storeForHost('a.b.shopnx.in', 'shopnx.in'), undefined, 'one label only, as the engine rules')
	assert.equal(m.storeForHost('localhost', 'shopnx.in'), undefined)
	assert.equal(m.storeForHost('acme.shopnx.in', undefined), undefined, 'no base domain, no mapping')
	assert.equal(m.storeForHost('evilshopnx.in', 'shopnx.in'), undefined, 'a suffix match needs the dot')
})

test('X-Store follows the request host, not a process-wide value', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', baseDomain: 'shopnx.in', store: 'fallback' })
	let host
	m.setRequestHost(() => host)
	const seen = []
	const svc = new m.PageService(async (url, init) => {
		seen.push(init.headers['X-Store'])
		return Response.json({
			data: { id: 1, slug: 'a', title: 'A', body: '', status: 'published', language: 'en', created_at: '', updated_at: '' },
		})
	})
	try {
		host = 'acme.shopnx.in'
		await svc.getOne('a')
		host = 'zed.shopnx.in'
		await svc.getOne('a')
		host = 'localhost'
		await svc.getOne('a')
		assert.deepEqual(seen, ['acme', 'zed', 'fallback'])
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined, store: undefined })
	}
})

test('an unknown store under the base domain is a 404 the storefront can show', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', baseDomain: 'shopnx.in' })
	m.setRequestHost(() => 'zz123.shopnx.in')
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', currency: { code: 'USD', symbol: '$' } }))
	const svc = new m.StoreService(async () =>
		Response.json({ error: { code: 'not_found', message: 'store not found' } }, { status: 404 }),
	)
	try {
		await assert.rejects(
			svc.getStoreByIdOrDomain({ domain: 'zz123.shopnx.in' }),
			(err) => err instanceof m.GoCommerceError && err.status === 404 && /store not found/i.test(err.message),
		)
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined })
	}
})

test('a store the engine knows still renders, keyed apart from its neighbours', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', baseDomain: 'shopnx.in' })
	m.setRequestHost(() => 'acme.shopnx.in')
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', currency: { code: 'USD', symbol: '$' } }))
	const stores = []
	const svc = new m.StoreService(async (url, init) => {
		stores.push(init.headers['X-Store'])
		if (String(url).endsWith('/api/checkout')) return Response.json({ data: { currency: 'INR', methods: [] } })
		return Response.json({ data: [] })
	})
	try {
		const store = await svc.getStoreByIdOrDomain({ domain: 'acme.shopnx.in' })
		assert.equal(store.id, 'from_config')
		assert.equal(store.currencyCode, 'INR')
		assert.ok(stores.length > 0 && stores.every((s) => s === 'acme'), `every call named acme: ${stores}`)
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined })
	}
})

test('each store under the base domain renders its own name, not the static record’s', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', baseDomain: 'shopnx.in' })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Test', businessEmail: null }))
	const names = { chillish: 'Chillish', bee: '' }
	const svc = new m.StoreService(async (url, init) => {
		const store = init.headers['X-Store']
		if (String(url).endsWith('/api/checkout')) return Response.json({ data: { currency: 'INR', methods: [] } })
		if (new URL(String(url)).pathname === '/api/store')
			return Response.json({ data: { name: names[store], email: names[store] ? 'hi@chillish.example' : '', phone: '' } })
		return Response.json({ data: [] })
	})
	try {
		m.setRequestHost(() => 'chillish.shopnx.in')
		const chillish = await svc.getStoreByIdOrDomain()
		assert.equal(chillish.name, 'Chillish')
		assert.equal(chillish.businessEmail, 'hi@chillish.example')
		m.setRequestHost(() => 'bee.shopnx.in')
		const bee = await svc.getStoreByIdOrDomain()
		assert.equal(bee.name, 'Test', 'a store with no name of its own keeps the static one')
		assert.equal(bee.businessEmail, null)
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined })
	}
})

test('each store is priced in its own currency, not the install’s', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', baseDomain: 'shopnx.in' })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Test', currency: { code: 'USD', symbol: '$' } }))
	const currencies = { chillish: 'INR', bee: 'EUR' }
	const svc = new m.StoreService(async (url, init) => {
		const store = init.headers['X-Store']
		const path = new URL(String(url)).pathname
		// The install's own answer, whichever store asks.
		if (path === '/health/ready') return Response.json({ data: { currency: 'USD', language: 'en', version: 'x' } })
		if (path === '/api/checkout') return Response.json({ data: { currency: currencies[store], methods: [] } })
		if (path === '/api/store') return Response.json({ data: { name: '', email: '', phone: '', language: store === 'bee' ? 'de' : 'en' } })
		return Response.json({ data: [] })
	})
	try {
		m.setRequestHost(() => 'chillish.shopnx.in')
		const chillish = await svc.getStoreByIdOrDomain()
		assert.equal(chillish.currencyCode, 'INR')
		assert.equal(chillish.currency.symbol, '₹')
		m.setRequestHost(() => 'bee.shopnx.in')
		const bee = await svc.getStoreByIdOrDomain()
		assert.equal(bee.currencyCode, 'EUR')
		assert.equal(bee.language, 'de')
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined })
	}
})

test("a store's own domain names it, after the subdomain and the static store", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', baseDomain: 'shopnx.in' })
	let host
	m.setRequestHost(() => host)
	const seen = []
	const svc = new m.PageService(async (url, init) => {
		seen.push(init.headers['X-Store'])
		return Response.json({
			data: { id: 1, slug: 'a', title: 'A', body: '', status: 'published', language: 'en', created_at: '', updated_at: '' },
		})
	})
	try {
		for (host of ['Chillish.in.', 'www.chillish.in:443', 'acme.shopnx.in', 'shopnx.in', 'localhost', '127.0.0.1', '[::1]']) {
			await svc.getOne('a')
		}
		assert.deepEqual(seen, ['chillish.in', 'www.chillish.in', 'acme', undefined, undefined, undefined, undefined])

		// A storefront pinned to one store keeps it on any address.
		m.BaseService.setCredentials({ store: 'pinned' })
		seen.length = 0
		host = 'chillish.in'
		await svc.getOne('a')
		assert.deepEqual(seen, ['pinned'])
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined, store: undefined })
	}
})

test('a guest opens an order with a code, and the browser keeps it', async () => {
	const store = {}
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => store[k] ?? null,
			setItem: (k, v) => {
				store[k] = v
			},
			removeItem: (k) => {
				delete store[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const order = {
		id: 7, number: 'GC-000049', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
		subtotal: { amount_minor: 1000, currency: 'INR' }, total: { amount_minor: 1000, currency: 'INR' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	}
	try {
		const svc = new m.OrderService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`)
			if (url.endsWith('/code')) return Response.json({ data: { expires_in_minutes: 10, code_length: 6 } }, { status: 202 })
			if (url.endsWith('/code/verify')) return Response.json({ data: { order, access_token: 'tok_49' } })
			return Response.json({ data: order })
		})
		const sent = await svc.requestOrderCode({ orderNo: ' GC-000049 ', contact: 'a@example.com' })
		assert.equal(sent.expiresInMinutes, 10)
		assert.equal(sent.codeLength, 6)
		const res = await svc.getOrderByEmailAndOTP({ orderNo: 'GC-000049', otp: '0420' })
		assert.equal(res.data[0].orderNo, 'GC-000049')
		// Kept like an order placed here, so the order page reads it again.
		await svc.getOrder('GC-000049')
		assert.deepEqual(seen, [
			'POST http://engine.test/api/orders/GC-000049/code {"contact":"a@example.com"}',
			'POST http://engine.test/api/orders/GC-000049/code/verify {"code":"0420"}',
			'GET http://engine.test/x/order-files/orders/GC-000049?token=tok_49 ',
			'GET http://engine.test/api/orders/GC-000049?token=tok_49 ',
			'GET http://engine.test/x/order-files/orders/GC-000049?token=tok_49 ',
		])
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a guest opens an order with its number and email, or the key in their email link', async () => {
	const store = {}
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => store[k] ?? null,
			setItem: (k, v) => {
				store[k] = v
			},
			removeItem: (k) => {
				delete store[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const order = (number) => ({
		id: 7, number, status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
		subtotal: { amount_minor: 1000, currency: 'INR' }, total: { amount_minor: 1000, currency: 'INR' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	})
	try {
		const svc = new m.OrderService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`)
			if (url.endsWith('/open')) return Response.json({ data: { order: order('GC-000050'), access_token: 'tok_50' } })
			return Response.json({ data: order(url.includes('GC-000004') ? 'GC-000004' : 'GC-000050') })
		})
		const opened = await svc.openOrder({ orderNo: ' GC-000050 ', contact: ' a@example.com ' })
		assert.equal(opened.data[0].orderNo, 'GC-000050')
		await svc.getOrder('GC-000050')
		const linked = await svc.openOrderWithKey({ orderNo: 'GC-000004', key: 'key_4' })
		assert.equal(linked.data[0].orderNo, 'GC-000004')
		// Kept like an order placed here, so the order page reads it again.
		await svc.getOrder('GC-000004')
		assert.deepEqual(seen, [
			'POST http://engine.test/api/orders/GC-000050/open {"contact":"a@example.com"}',
			'GET http://engine.test/x/order-files/orders/GC-000050?token=tok_50 ',
			'GET http://engine.test/api/orders/GC-000050?token=tok_50 ',
			'GET http://engine.test/x/order-files/orders/GC-000050?token=tok_50 ',
			'GET http://engine.test/api/orders/GC-000004?token=key_4 ',
			'GET http://engine.test/x/order-files/orders/GC-000004?token=key_4 ',
			'GET http://engine.test/api/orders/GC-000004?token=key_4 ',
			'GET http://engine.test/x/order-files/orders/GC-000004?token=key_4 ',
		])
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a Pay by UPI order carries its link and QR, and takes the UPI reference with the order key', async () => {
	const store = {}
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => store[k] ?? null,
			setItem: (k, v) => {
				store[k] = v
			},
			removeItem: (k) => {
				delete store[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const upi = { url: 'upi://pay?pa=shop@upi&am=10.00&cu=INR&tn=GC-000060', qr_svg: '<svg></svg>', vpa: 'shop@upi', payee: 'Shop' }
	const order = (over = {}) => ({
		id: 8, number: 'GC-000060', status: 'confirmed', payment_status: 'pending', payment_provider: 'upi', currency: 'INR',
		subtotal: { amount_minor: 1000, currency: 'INR' }, total: { amount_minor: 1000, currency: 'INR' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '', upi, ...over,
	})
	try {
		const svc = new m.OrderService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`)
			if (url.endsWith('/upi-reference')) return Response.json({ data: order({ payment_reference: '412345678901' }) })
			return Response.json({ data: order() })
		})
		const opened = await svc.openOrderWithKey({ orderNo: 'GC-000060', key: 'key_60' })
		assert.deepEqual(opened.data[0].upi, { url: upi.url, qrSvg: '<svg></svg>', vpa: 'shop@upi', payee: 'Shop' })
		assert.equal(opened.data[0].paymentReference, null)
		const sent = await svc.submitUpiReference({ orderNo: 'GC-000060', reference: ' 412345678901 ' })
		assert.equal(sent.paymentReference, '412345678901')
		assert.equal(seen.at(-1), 'POST http://engine.test/api/orders/GC-000060/upi-reference {"token":"key_60","reference":"412345678901"}')
		await assert.rejects(svc.submitUpiReference({ orderNo: 'GC-000099', reference: '412345678901' }), /Open this order again/)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a shopper signs in with a code texted to their phone', async () => {
	const store = {}
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => store[k] ?? null,
			setItem: (k, v) => {
				store[k] = v
			},
			removeItem: (k) => {
				delete store[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.clearStoreCache()
	const seen = []
	try {
		const svc = new m.AuthService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`)
			if (url.endsWith('/api/plugins')) {
				return Response.json({ data: [{ key: 'identity', title: 'Customer sign-in', settings: { login_method: 'phone_otp' } }] })
			}
			if (url.endsWith('/x/identity/otp')) return Response.json({ data: { expires_in_minutes: 10, code_length: 6 } }, { status: 202 })
			return Response.json({
				data: {
					token: 'sess_1',
					expires_at: new Date(Date.now() + 86400000).toISOString(),
					record: { id: 9, email: '', email_verified: false, name: '', phone: '+919876543210', created_at: '', updated_at: '' },
				},
			})
		})
		assert.equal(await svc.loginMethod(), 'phone_otp')
		assert.deepEqual(await svc.getOtp({ phone: '+91 98765 43210' }), { expiresInMinutes: 10, codeLength: 6 })
		const me = await svc.verifyOtp({ phone: '+91 98765 43210', otp: '042017' })
		assert.equal(me.phone, '+919876543210')
		assert.ok(Object.values(store).includes('sess_1'), 'the session is kept in the browser')
		assert.deepEqual(seen.slice(1, 3), [
			'POST http://engine.test/x/identity/otp {"phone":"+91 98765 43210","domain":"storefront.test"}',
			'POST http://engine.test/x/identity/otp/verify {"phone":"+91 98765 43210","code":"042017"}',
		])
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a store that says nothing signs in by email and password', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	try {
		const svc = new m.AuthService(async () => Response.json({ data: [] }))
		assert.equal(await svc.loginMethod(), 'email_password')
	} finally {
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('the sign-in form follows the way the store chose', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', loginType: 'BOTH' }))
	let method
	const svc = new m.StoreService(async (url) => {
		if (String(url).endsWith('/api/checkout')) return Response.json({ data: { currency: 'INR', methods: [] } })
		if (new URL(String(url)).pathname === '/api/plugins')
			return Response.json({ data: method ? [{ key: 'identity', title: 'Customer sign-in', settings: { login_method: method } }] : [] })
		return Response.json({ data: [] })
	})
	for (const [chosen, want] of [['phone_otp', 'PHONE'], ['email_password', 'EMAIL'], [undefined, 'BOTH']]) {
		m.clearStoreCache()
		method = chosen
		const store = await svc.getStoreByIdOrDomain()
		assert.equal(store.loginType, want, `login_method ${chosen}`)
	}
})

test('the address form offers only the countries the store delivers to', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.setStaticStore(() => ({
		id: 'from_config',
		name: 'Shop',
		country: { code: 'US', name: 'United States' },
		countries: [
			{ code: 'IN', name: 'India' },
			{ code: 'US', name: 'United States' },
		],
	}))
	let ships
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/checkout/countries') return Response.json({ data: ships })
		return Response.json({ data: [] })
	})

	m.clearStoreCache()
	ships = { everywhere: false, countries: ['IN'] }
	let store = await svc.getStoreByIdOrDomain()
	assert.deepEqual(store.countries, [{ code: 'IN', name: 'India' }])
	assert.equal(store.country.code, 'IN', 'the one country is the default')

	m.clearStoreCache()
	ships = { everywhere: false, countries: ['IN', 'NP'] }
	store = await svc.getStoreByIdOrDomain()
	assert.deepEqual(
		store.countries.map((c) => c.code),
		['IN', 'NP'],
	)
	assert.ok(store.countries[1].name, 'a country the static list lacks still has a name')
	assert.equal(store.country.code, 'IN', 'a default the store does not deliver to gives way to the first it does')

	m.clearStoreCache()
	ships = { everywhere: true, countries: [] }
	store = await svc.getStoreByIdOrDomain()
	assert.equal(store.countries.length, 2, 'everywhere keeps the static list')
})

test('a signed-in shopper adds a phone with a code, and the account says it is verified', async () => {
	const store = { gocommerce_token: 'sess_1' }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => store[k] ?? null,
			setItem: (k, v) => {
				store[k] = v
			},
			removeItem: (k) => {
				delete store[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const record = { id: 9, email: 'ada@example.com', email_verified: false, name: 'Ada', phone: '+919876543210', phone_verified: true, created_at: '', updated_at: '' }
	try {
		const svc = new m.ProfileService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${new URL(String(url)).pathname} ${init.body ?? ''}`)
			if (String(url).endsWith('/me/phone')) return Response.json({ data: { expires_in_minutes: 10 } }, { status: 202 })
			return Response.json({ data: record })
		})
		const sent = await svc.requestPhoneLink({ phone: '+91 98765 43210' })
		assert.equal(sent.expiresInMinutes, 10)
		// An engine from before six-digit codes says no length: its codes are four.
		assert.equal(sent.codeLength, 4)
		const me = await svc.verifyPhoneLink({ phone: '+91 98765 43210', otp: '0420' })
		assert.equal(me.phoneVerified, true)
		assert.deepEqual(seen, [
			'POST /x/identity/me/phone {"phone":"+91 98765 43210"}',
			'POST /x/identity/me/phone/verify {"phone":"+91 98765 43210","code":"0420"}',
		])
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('the profile form saves the first and last name typed, not the name it loaded', async () => {
	const store = { gocommerce_token: 'sess_1' }
	globalThis.window = { location: { origin: 'http://storefront.test', hostname: 'storefront.test' }, localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => (store[k] = v), removeItem: (k) => delete store[k] } }
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const bodies = []
	try {
		const svc = new m.ProfileService(async (_url, init) => {
			if (init.body) bodies.push(JSON.parse(init.body))
			return Response.json({ data: { id: 9, email: 'asha@example.com', name: bodies.at(-1)?.name ?? 'Test Shopper', phone: '', created_at: '', updated_at: '' } })
		})
		// The form saves back the whole user it loaded, so the old `name` comes along.
		const me = await svc.save({ name: 'Test Shopper', firstName: 'Asha', lastName: 'Verma', email: 'asha@example.com' })
		assert.equal(bodies[0].name, 'Asha Verma')
		assert.equal(me.firstName, 'Asha')
		assert.equal(me.lastName, 'Verma')
		await svc.updateProfile({ name: 'Ravi Kumar' })
		assert.equal(bodies[1].name, 'Ravi Kumar')
		// Saving only a phone leaves the name alone.
		await svc.updateProfile({ phone: '+919876543210' })
		assert.equal('name' in bodies[2], false)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a store allowing email or phone offers both on the sign-in form', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', loginType: 'EMAIL' }))
	m.clearStoreCache()
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins')
			return Response.json({ data: [{ key: 'identity', title: 'Customer sign-in', settings: { login_method: 'email_or_phone' } }] })
		return Response.json({ data: [] })
	})
	const store = await svc.getStoreByIdOrDomain()
	assert.equal(store.loginType, 'BOTH')
	assert.equal(await new m.AuthService(async (url) => Response.json({ data: [{ key: 'identity', title: '', settings: { login_method: 'email_or_phone' } }] })).loginMethod(), 'email_or_phone')
})

test('a new phone asks "already have an account?" before one opens (D123)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const calls = []
	const auth = { token: 't', expires_at: '2030-01-01T00:00:00Z', record: { id: 9, email: 'ada@example.com', phone: '+919876543210' } }
	const svc = new m.AuthService(async (url, init) => {
		const path = new URL(String(url)).pathname
		calls.push({ path, body: JSON.parse(init.body ?? '{}') })
		if (path === '/x/identity/otp/verify') return Response.json({ data: { new_phone: true, phone_token: 'proof' } })
		return Response.json({ data: auth })
	})

	const asked = await svc.verifyOtp({ phone: '+919876543210', otp: '0420', askIfNew: true })
	assert.deepEqual(asked, { newPhone: true, phoneToken: 'proof' })
	assert.equal(calls[0].body.ask_if_new, true)

	await svc.login({ email: 'ada@example.com', password: 'pw', phone: '+919876543210', phoneToken: 'proof' })
	assert.deepEqual(calls[1], { path: '/x/identity/login', body: { email: 'ada@example.com', password: 'pw', phone: '+919876543210', phone_token: 'proof' } })

	await svc.openPhoneAccount({ phone: '+919876543210', phoneToken: 'proof' })
	assert.deepEqual(calls[2], { path: '/x/identity/otp/new-account', body: { phone: '+919876543210', phone_token: 'proof' } })

	await svc.login({ email: 'ada@example.com', password: 'pw' })
	assert.deepEqual(calls[3].body, { email: 'ada@example.com', password: 'pw' })
})

test('a sign-in code names the site it is asked from, for Chrome to fill it in (D124)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const bodies = []
	const svc = new m.AuthService(async (_url, init) => {
		bodies.push(JSON.parse(init.body))
		return new Response(JSON.stringify({ data: { expires_in_minutes: 10 } }), { status: 202, headers: { 'Content-Type': 'application/json' } })
	})
	await svc.getOtp({ phone: '+919876543210', domain: 'chillish.in' })
	await svc.getOtp({ phone: '+919876543210' })
	assert.deepEqual(bodies, [{ phone: '+919876543210', domain: 'chillish.in' }, { phone: '+919876543210' }])
})

// ---------------------------------------------------------------- composed home page (ext/layouts)

test('a published home layout keeps its order and settings, and its grids carry storefront products', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		if (!url.includes('/x/layouts/theme')) seen.push(url) // the theme read only lists the published pages
		return Response.json({
			data: {
				page: 'home',
				theme: 'default',
				revision: 3,
				sections: [
					{ id: 'a', type: 'announcement-bar', settings: { text: 'Free shipping', link: '/sale' } },
					{ id: 'h', type: 'hero', settings: { heading: 'New in', image: '/media/hero.jpg', mobile_image: 'https://cdn.example/m.jpg' } },
					{ id: 'g', type: 'product-grid', settings: { heading: 'Best sellers', columns: 4 }, products: [product()] },
					{ id: 'e', type: 'product-grid', settings: { heading: 'Empty' } },
					{ id: 'x', type: 'from-the-future', settings: { anything: 1 } },
				],
			},
		})
	})
	const layout = await svc.getHomeLayout()
	assert.equal(seen[0], 'http://engine.test/x/layouts/home', 'no preview asked for, none sent')
	assert.equal(layout.revision, 3)
	assert.equal(layout.preview, false)
	assert.deepEqual(layout.sections.map((s) => s.type), ['announcement-bar', 'hero', 'product-grid', 'product-grid', 'from-the-future'])
	assert.deepEqual(layout.sections[0].settings, { text: 'Free shipping', link: '/sale' })
	assert.equal(layout.sections[1].settings.image, 'http://engine.test/media/hero.jpg', 'an upload is loaded from the engine')
	assert.equal(layout.sections[1].settings.mobile_image, 'https://cdn.example/m.jpg')
	assert.equal(layout.sections[1].products, undefined)
	const [card] = layout.sections[2].products
	assert.equal(card.id, '7')
	assert.equal(card.price, 25, 'mapped like a collection product: major units')
	assert.equal(card.link, '/products/cotton-tee')
	assert.deepEqual(layout.sections[3].products, [])
	assert.deepEqual(layout.sections[4].settings, { anything: 1 }, 'an unknown type passes through for the storefront to skip')
})

test("a shop-the-look line-up carries its products and each look's picture from the engine", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '' })
	const svc = new m.LayoutService(async () =>
		Response.json({
			data: {
				page: 'home',
				sections: [{ id: 'l', type: 'shop-the-look', settings: { looks: [{ image: '/api/files/a.webp', name: 'Festive', products: [7] }] }, products: [product()] }],
			},
		}),
	)
	const [line] = (await svc.getHomeLayout()).sections
	assert.equal(line.settings.looks[0].image, 'http://engine.test/api/files/a.webp')
	assert.deepEqual(line.settings.looks[0].products, [7], 'a look keeps the ids the shop picked')
	assert.equal(line.products[0].id, '7')
})

test("a fitting room carries its products and each outfit's picture from the engine", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '' })
	const svc = new m.LayoutService(async () =>
		Response.json({
			data: {
				page: 'home',
				sections: [{ id: 'f', type: 'fitting-room', settings: { tops: [7], bottoms: [], outfits: [{ image: '/api/files/o.webp', products: [7] }] }, products: [product()] }],
			},
		}),
	)
	const [room] = (await svc.getHomeLayout()).sections
	assert.equal(room.settings.outfits[0].image, 'http://engine.test/api/files/o.webp')
	assert.equal(room.products[0].id, '7')
})

test('a preview key asks for the draft', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		seen.push(url)
		return Response.json({ data: { page: 'home', theme: 'default', preview: true, sections: [] } })
	})
	const layout = await svc.getHomeLayout({ preview: 'k3y' })
	assert.equal(seen[0], 'http://engine.test/x/layouts/home?preview=k3y')
	assert.equal(layout.preview, true)
	assert.deepEqual(layout.sections, [])
})

test('no layout — plugin off, nothing published, a bad key or no module — is null, and other failures still throw', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const missing = new m.LayoutService(async () =>
		Response.json({ error: { code: 'not_found', message: 'no published layout' } }, { status: 404 }),
	)
	assert.equal(await missing.getHomeLayout(), null)
	assert.equal(await missing.getHomeLayout({ preview: 'expired' }), null)
	const noRoute = new m.LayoutService(async () => new Response('', { status: 404 }))
	assert.equal(await noRoute.getHomeLayout(), null)
	const broken = new m.LayoutService(async () =>
		Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 }),
	)
	await assert.rejects(broken.getHomeLayout(), (err) => err instanceof m.GoCommerceError && err.status === 500)
})

test('a layout carries its theme settings, its nested uploads and its collection cards', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '' })
	const svc = new m.LayoutService(async () =>
		Response.json({
			data: {
				page: 'home',
				theme: 'default',
				revision: 4,
				theme_settings: { accent: '#aa3300', body_font: 'lora' },
				sections: [
					{ id: 's', type: 'slideshow', settings: { slides: [{ image: '/media/s1.jpg', mobile_image: '/media/s1m.jpg', heading: '/media/words' }, { image: 'https://cdn.example/s2.jpg' }] } },
					{ id: 'v', type: 'video', settings: { video_file: '/media/v.mp4', poster: '/media/v.jpg' } },
					{ id: 'c', type: 'collection-list', settings: { collections: [2, 1] }, collections: [{ id: 2, slug: 'rings', title: 'Rings', image: '/media/r.jpg', description: 'Bands in gold and silver' }, { id: 1, slug: 'chains', title: 'Chains' }] },
					{ id: 'e', type: 'collection-list', settings: {} },
				],
			},
		}),
	)
	const layout = await svc.getHomeLayout()
	assert.deepEqual(layout.themeSettings, { accent: '#aa3300', body_font: 'lora' })
	const slides = layout.sections[0].settings.slides
	assert.equal(slides[0].image, 'http://engine.test/media/s1.jpg', 'an upload inside a list is loaded from the engine')
	assert.equal(slides[0].mobile_image, 'http://engine.test/media/s1m.jpg')
	assert.equal(slides[0].heading, '/media/words', 'only picture and video settings are addresses')
	assert.equal(slides[1].image, 'https://cdn.example/s2.jpg')
	assert.equal(layout.sections[1].settings.video_file, 'http://engine.test/media/v.mp4')
	assert.equal(layout.sections[1].settings.poster, 'http://engine.test/media/v.jpg')
	assert.deepEqual(layout.sections[2].collections, [
		{ id: '2', title: 'Rings', slug: 'rings', link: '/collections/rings', image: 'http://engine.test/media/r.jpg', description: 'Bands in gold and silver' },
		{ id: '1', title: 'Chains', slug: 'chains', link: '/collections/chains', image: null, description: null },
	])
	assert.deepEqual(layout.sections[3].collections, [])
})

test('a layout without theme settings says so with null', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const svc = new m.LayoutService(async () => Response.json({ data: { page: 'home', theme: 'default', sections: [] } }))
	assert.equal((await svc.getHomeLayout()).themeSettings, null)
})

test('the theme settings come alone for every page, and a preview key asks for the draft', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		seen.push(url)
		return Response.json({ data: { revision: 2, settings: { radius: 'large' } } })
	})
	assert.deepEqual(await svc.getThemeSettings(), { revision: 2, preview: false, settings: { radius: 'large' } })
	assert.equal(seen[0], 'http://engine.test/x/layouts/theme')
	await svc.getThemeSettings({ preview: 'k3y' })
	assert.equal(seen[1], 'http://engine.test/x/layouts/theme?preview=k3y')

	const missing = new m.LayoutService(async () => Response.json({ error: { code: 'not_found', message: 'none' } }, { status: 404 }))
	assert.equal(await missing.getThemeSettings(), null, 'nothing published, or the editor off: the storefront keeps its look')
	const broken = new m.LayoutService(async () => Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 }))
	assert.equal(await broken.getThemeSettings(), null, 'a failure costs the look, never the page')
})

// ---------------------------------------------------------------- product and collection templates (ext/layouts, D128)

test('the product page template keeps its core where the shop put it, and its own sections', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		seen.push(url)
		return Response.json({
			data: {
				page: 'product',
				theme: 'default',
				revision: 2,
				sections: [
					{ id: 'h', type: 'hero', settings: { heading: 'Made by hand', image: '/media/h.jpg' } },
					{ id: 'product', type: 'main-product', settings: {} },
					{ id: 'r', type: 'product-reviews', settings: null },
					{ id: 'rel', type: 'related-products', settings: { heading: 'You may also like' } },
					{ id: 'g', type: 'product-grid', settings: { heading: 'Pairs well with' }, products: [product()] },
				],
			},
		})
	})
	const layout = await svc.getProductLayout()
	assert.equal(seen[0], 'http://engine.test/x/layouts/product')
	assert.equal(layout.page, 'product')
	assert.equal(layout.revision, 2)
	assert.deepEqual(layout.sections.map((s) => s.type), ['hero', 'main-product', 'product-reviews', 'related-products', 'product-grid'])
	assert.equal(layout.sections[0].settings.image, 'http://engine.test/media/h.jpg')
	assert.deepEqual(layout.sections[1].settings, {}, 'the core carries no settings: the catalogue draws it')
	assert.deepEqual(layout.sections[2].settings, {}, 'a null settings object is an empty one')
	assert.equal(layout.sections[3].settings.heading, 'You may also like')
	assert.equal(layout.sections[4].products[0].link, '/products/cotton-tee')
	assert.equal(layout.themeSettings, null, 'the design tokens come with the home page, not with a template')
})

test('the collection page template and its preview', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		seen.push(url)
		return Response.json({ data: { page: 'collection', theme: 'default', preview: true, sections: [{ id: 'products', type: 'main-collection', settings: {} }] } })
	})
	const layout = await svc.getCollectionLayout({ preview: 'k3y' })
	assert.equal(seen[0], 'http://engine.test/x/layouts/collection?preview=k3y')
	assert.equal(layout.preview, true)
	assert.deepEqual(layout.sections.map((s) => s.id), ['products'])
	await svc.getProductLayout({ preview: '  ' })
	assert.equal(seen[1], 'http://engine.test/x/layouts/product', 'a blank key is no key')
})

test('no template published, the editor off, or an engine without templates: null, so the page draws as before', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const missing = new m.LayoutService(async () => Response.json({ error: { code: 'not_found', message: 'the product page has not been published' } }, { status: 404 }))
	assert.equal(await missing.getProductLayout(), null)
	assert.equal(await missing.getCollectionLayout({ preview: 'expired' }), null)
	const older = new m.LayoutService(async () => new Response('', { status: 404 }))
	assert.equal(await older.getCollectionLayout(), null)
	const broken = new m.LayoutService(async () => Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 }))
	await assert.rejects(broken.getProductLayout(), (err) => err instanceof m.GoCommerceError && err.status === 500)
})

// ---------------------------------------------------------------- related products

// A shop that never filled in categories still shows related products: the
// product's own category first, then its collections, then the newest — never
// the product itself, and never the same product twice.
test('related products fall back from the category to the collections to the newest', async () => {
	m.clearStoreCache()
	const p = (id) => product({ id, slug: `p${id}` })
	const answer = (path) => {
		if (path === '/api/products/slug/p1') {
			return { data: p(1) }
		}
		if (path === '/api/products/slug/p2') {
			return { data: product({ id: 2, slug: 'p2', category: null, collections: [{ id: 5, slug: 'gifts', title: 'Gifts' }] }) }
		}
		if (path === '/api/products/slug/p3') {
			return { data: product({ id: 3, slug: 'p3', category: null, collections: [] }) }
		}
		if (path === '/api/categories') return { data: [{ id: 3, parent_id: null, slug: 'shirts', title: 'Shirts', position: 0, full_name: 'Shirts', depth: 0, child_count: 0 }] }
		if (path === '/api/categories/shirts') return { data: { products: [p(1), p(4)] }, meta: { total: 2, page: 1, limit: 13, total_pages: 1 } }
		if (path === '/api/collections/gifts') return { data: { products: [p(2), p(6)] }, meta: { total: 2, page: 1, limit: 13, total_pages: 1 } }
		if (path === '/api/products') return { data: [p(9), p(6), p(3), p(4), p(1)], meta: { total: 5, page: 1, limit: 13, total_pages: 1 } }
		return null
	}
	const svc = new m.ProductService(async (url) => {
		const body = answer(new URL(String(url)).pathname)
		return body ? Response.json(body) : Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 })
	})
	const ids = async (slug) => (await svc.listRelatedProducts({ product: slug, limit: 12 })).data.map((x) => x.id)

	assert.deepEqual(await ids('p1'), ['4', '9', '6', '3'], 'its category, then the newest, without itself')
	assert.deepEqual(await ids('p2'), ['6', '9', '3', '4', '1'], 'no category: its collection, then the newest')
	assert.deepEqual(await ids('p3'), ['9', '6', '4', '1'], 'nothing to go on: the newest')
	assert.equal((await svc.listRelatedProducts({ product: 'p3', limit: 2 })).data.length, 2, 'the limit holds')
})

// ---------------------------------------------------------------- listing facets

/** An engine that answers the store, the category tree and the listing; `facets` is what its listing counts, or nothing. */
function listingEngine(base, facets) {
	const asked = []
	const fetch = async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR' } })
		if (u.pathname === '/api/store') return Response.json({ data: { language: 'en' } })
		if (u.pathname === '/api/categories') return Response.json({ data: [{ id: 1, slug: 'rings', title: 'Rings', parent_id: null, depth: 0 }] })
		asked.push(u)
		const meta = { total: 1, limit: 24, offset: 0, page: 1, total_pages: 1, ...(facets && u.searchParams.get('facets') ? { facets } : {}) }
		if (u.pathname === '/api/categories/rings') return Response.json({ data: { products: [product()] }, meta })
		return Response.json({ data: [product()], meta })
	}
	m.BaseService.setCredentials({ apiUrl: base })
	return { svc: new m.SearchService(fetch), asked }
}

test('every filter the storefront writes reaches the engine, and its counts come back in the rail’s shape', async () => {
	const { svc, asked } = listingEngine('http://facets.test', {
		price: { min: money(150000, 'INR'), max: money(1299950, 'INR') },
		tags: [{ value: 'bridal', count: 4 }],
		vendors: [{ value: 'Acme', count: 3 }],
		product_types: [],
		categories: [{ id: 1, slug: 'rings', title: 'Rings', count: 4 }],
		attributes: { metal: [{ value: 'Gold', count: 2 }, { value: 'Silver, sterling', count: 1 }] },
	})
	const res = await svc.searchWithUrl(
		new URL(
			'http://storefront.test/rings?tags=bridal,daily&vendor=Acme&product_type=Ring&attributes.metal=Gold%2CSilver&priceFrom=1500&priceTo=12999.5&sort=-price&search=band',
		),
		'rings',
	)
	assert.equal(asked.length, 1, 'one request answers the whole page')
	const q = asked[0].searchParams
	assert.equal(asked[0].pathname, '/api/products')
	assert.deepEqual(
		{
			q: q.get('q'),
			category: q.get('category'),
			tag: q.getAll('tag'),
			vendor: q.getAll('vendor'),
			product_type: q.getAll('product_type'),
			attr: q.getAll('attr'),
			price_min: q.get('price_min'),
			price_max: q.get('price_max'),
			sort: q.get('sort'),
			order: q.get('order'),
			facets: q.get('facets'),
		},
		{
			q: 'band',
			category: 'rings',
			tag: ['bridal', 'daily'],
			vendor: ['Acme'],
			product_type: ['Ring'],
			attr: ['metal:Gold', 'metal:Silver'],
			price_min: '150000',
			price_max: '1299950',
			sort: 'price',
			order: 'desc',
			facets: '1',
		},
	)
	assert.deepEqual(res.facets, {
		priceStat: { min: 1500, max: 12999.5 },
		categories: [{ name: 'Rings', slug: 'rings', count: 4, depth: 0 }],
		tags: [{ name: 'bridal', count: 4 }],
		allFilters: { vendor: { Acme: 3 }, 'attributes.metal': { Gold: 2, 'Silver, sterling': 1 } },
	})
	assert.deepEqual(res.categoryHierarchy, [{ name: 'Rings', slug: 'rings' }])
})

test('a ticked size or colour reaches the engine as option=Name:value, and their counts come back as filter groups', async () => {
	const { svc, asked } = listingEngine('http://options.test', {
		price: null,
		tags: [],
		vendors: [],
		product_types: [],
		categories: [],
		attributes: {},
		options: { Size: [{ value: 'S', count: 4 }, { value: 'M', count: 6 }], Colour: [{ value: 'Royal blue', count: 2 }] },
	})
	const res = await svc.searchWithUrl(new URL('http://storefront.test/products?options.Size=M%2CL&options.Colour=Royal%20blue'))
	assert.deepEqual(asked[0].searchParams.getAll('option'), ['Size:M', 'Size:L', 'Colour:Royal blue'])
	assert.deepEqual(res.facets.allFilters, { 'options.Size': { S: 4, M: 6 }, 'options.Colour': { 'Royal blue': 2 } })
})

test('an engine that does not count facets is asked the old way, once, and the rail stays empty', async () => {
	const { svc, asked } = listingEngine('http://old-engine.test', null)
	const first = await svc.searchWithUrl(new URL('http://storefront.test/rings'), 'rings')
	assert.deepEqual(
		asked.map((u) => u.pathname),
		['/api/products', '/api/categories/rings'],
	)
	assert.deepEqual(first.facets, { priceStat: {}, categories: [], tags: [], allFilters: {} })
	assert.equal(first.count, 1)
	asked.length = 0
	await svc.searchWithUrl(new URL('http://storefront.test/rings'), 'rings')
	assert.deepEqual(
		asked.map((u) => u.pathname),
		['/api/categories/rings'],
		'remembered: no second wasted request',
	)
})

const cat = (id, slug, title, parent_id = null, depth = 0, position = 0) => ({ id, slug, title, parent_id, depth, position })

async function railCategories(base, tree, counted) {
	const fetch = async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR' } })
		if (u.pathname === '/api/categories') return tree ? Response.json({ data: tree }) : new Response('', { status: 500 })
		const facets = { categories: counted.map(([id, slug, title, count]) => ({ id, slug, title, count })) }
		return Response.json({ data: [product()], meta: { total: 1, limit: 24, offset: 0, page: 1, total_pages: 1, facets } })
	}
	m.BaseService.setCredentials({ apiUrl: base, channel: undefined })
	return (await new m.SearchService(fetch).searchWithUrl(new URL('http://storefront.test/products'))).facets.categories
}

const keychains = cat(1, 'keychains', 'Keychains')
const naruto = cat(2, 'naruto-keychains', 'Naruto keychains', 1, 1)
const anime = cat(3, 'anime-keychains', 'Anime keychains', 1, 1, 1)
const mugs = cat(4, 'mugs', 'Mugs', null, 0, 1)
const village = cat(5, 'village-emblems', 'Village emblems', 2, 2)

test('a counted category comes under its parent, which counts it too', async () => {
	assert.deepEqual(await railCategories('http://tree-child.test', [keychains, naruto, mugs], [[2, 'naruto-keychains', 'Naruto keychains', 2]]), [
		{ name: 'Keychains', slug: 'keychains', count: 2, depth: 0 },
		{ name: 'Naruto keychains', slug: 'naruto-keychains', count: 2, depth: 1 },
	])
})

test('a parent counts every child under it, and the rail keeps the tree’s order rather than the counts’', async () => {
	const counted = [
		[3, 'anime-keychains', 'Anime keychains', 3],
		[2, 'naruto-keychains', 'Naruto keychains', 1],
	]
	assert.deepEqual(await railCategories('http://tree-siblings.test', [keychains, naruto, anime], counted), [
		{ name: 'Keychains', slug: 'keychains', count: 4, depth: 0 },
		{ name: 'Naruto keychains', slug: 'naruto-keychains', count: 1, depth: 1 },
		{ name: 'Anime keychains', slug: 'anime-keychains', count: 3, depth: 1 },
	])
})

test('a tree the engine sends level by level and by name, as it does past 500 categories, still lists each child under its parent, in the store’s order', async () => {
	const counted = [
		[5, 'village-emblems', 'Village emblems', 2],
		[3, 'anime-keychains', 'Anime keychains', 1],
		[4, 'mugs', 'Mugs', 1],
	]
	assert.deepEqual(await railCategories('http://tree-levels.test', [keychains, mugs, anime, naruto, village], counted), [
		{ name: 'Keychains', slug: 'keychains', count: 3, depth: 0 },
		{ name: 'Naruto keychains', slug: 'naruto-keychains', count: 2, depth: 1 },
		{ name: 'Village emblems', slug: 'village-emblems', count: 2, depth: 2 },
		{ name: 'Anime keychains', slug: 'anime-keychains', count: 1, depth: 1 },
		{ name: 'Mugs', slug: 'mugs', count: 1, depth: 0 },
	])
})

test('a root with products of its own adds them to its children’s, and an unrelated root stands alone', async () => {
	const counted = [
		[2, 'naruto-keychains', 'Naruto keychains', 2],
		[1, 'keychains', 'Keychains', 1],
		[4, 'mugs', 'Mugs', 1],
	]
	assert.deepEqual(await railCategories('http://tree-root.test', [keychains, naruto, mugs], counted), [
		{ name: 'Keychains', slug: 'keychains', count: 3, depth: 0 },
		{ name: 'Naruto keychains', slug: 'naruto-keychains', count: 2, depth: 1 },
		{ name: 'Mugs', slug: 'mugs', count: 1, depth: 0 },
	])
})

test('a counted category the tree does not hold is kept, at the top level', async () => {
	const counted = [
		[9, 'posters', 'Posters', 5],
		[2, 'naruto-keychains', 'Naruto keychains', 2],
	]
	assert.deepEqual(await railCategories('http://tree-missing.test', [keychains, naruto], counted), [
		{ name: 'Keychains', slug: 'keychains', count: 2, depth: 0 },
		{ name: 'Naruto keychains', slug: 'naruto-keychains', count: 2, depth: 1 },
		{ name: 'Posters', slug: 'posters', count: 5, depth: 0 },
	])
})

test('without the tree the rail lists what the engine counted, as it did before', async () => {
	const counted = [
		[2, 'naruto-keychains', 'Naruto keychains', 2],
		[4, 'mugs', 'Mugs', 1],
	]
	assert.deepEqual(await railCategories('http://tree-down.test', null, counted), [
		{ name: 'Naruto keychains', slug: 'naruto-keychains', count: 2, depth: 0 },
		{ name: 'Mugs', slug: 'mugs', count: 1, depth: 0 },
	])
})

// ---------------------------------------------------------------- Meilisearch, and the database behind it

/** An engine with the Meilisearch plugin on; `index` answers its search route (a Response), or it is down. */
function indexedEngine(base, index) {
	const asked = []
	const fetch = async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR' } })
		if (u.pathname === '/api/store') return Response.json({ data: { language: 'en' } })
		if (u.pathname === '/api/plugins') return Response.json({ data: [{ key: 'meilisearch', settings: {} }] })
		asked.push(u)
		if (u.pathname === '/x/meilisearch/search') return index(u)
		const facets = u.searchParams.get('facets') ? { facets: { tags: [{ value: 'silver', count: 1 }] } } : {}
		return Response.json({ data: [product({ title: 'From the database' })], meta: { total: 1, limit: 24, offset: 0, page: 1, total_pages: 1, ...facets } })
	}
	m.BaseService.setCredentials({ apiUrl: base, channel: undefined })
	return { search: new m.SearchService(fetch), typeahead: new m.MeilisearchService(fetch), products: new m.ProductService(fetch), asked }
}

const down = () => Response.json({ data: { hits: [], query: '', total: 0, limit: 24, offset: 0, configured: true, unavailable: true } })
const hit = { id: 7, slug: 'silver-bracelet', title: 'Silver bracelet', currency: 'INR', price_minor: 250000, price_max_minor: 250000, in_stock: true, tags: [], skus: [], updated_at: 1793169689 }

test('a search on a store with Meilisearch on is answered by the index, typos and all', async () => {
	const { search, typeahead, asked } = indexedEngine('http://meili-on.test', () =>
		Response.json({ data: { hits: [hit], total: 1, limit: 24, offset: 0 } }),
	)
	const res = await search.searchWithUrl(new URL('http://storefront.test/search?search=braclet'))
	assert.deepEqual(res.data.map((p) => p.title), ['Silver bracelet'])
	assert.equal(res.count, 1)
	assert.deepEqual(res.facets.tags, [{ name: 'silver', count: 1 }], 'the rail is still there to narrow by')
	assert.ok(asked.some((u) => u.pathname === '/x/meilisearch/search' && u.searchParams.get('q') === 'braclet'))
	assert.deepEqual((await typeahead.searchAutoComplete({ query: 'braclet' })).data.map((p) => p.title), ['Silver bracelet'])
})

test('a search narrowed by tags or attributes stays with the database, which counts those filters', async () => {
	const { search, asked } = indexedEngine('http://meili-refined.test', () => assert.fail('the index was asked'))
	await search.searchWithUrl(new URL('http://storefront.test/search?search=band&tags=bridal'))
	assert.ok(asked.length && asked.every((u) => u.pathname === '/api/products'), asked.map((u) => u.pathname).join(' '))
})

test('words the index has nothing for, or a channel the index does not know, are asked of the database', async () => {
	const empty = indexedEngine('http://meili-empty.test', () => Response.json({ data: { hits: [], total: 0, limit: 24, offset: 0 } }))
	assert.deepEqual((await empty.typeahead.searchAutoComplete({ query: 'bracelet' })).data.map((p) => p.title), ['From the database'])
	const channel = indexedEngine('http://meili-channel.test', () => assert.fail('the index was asked'))
	m.BaseService.setCredentials({ apiUrl: 'http://meili-channel.test', channel: 'wholesale' })
	try {
		assert.deepEqual((await channel.typeahead.searchAutoComplete({ query: 'bracelet' })).data.map((p) => p.title), ['From the database'])
	} finally {
		m.BaseService.setCredentials({ apiUrl: 'http://meili-channel.test', channel: undefined })
	}
})

test('a store with Meilisearch off counts its facets once per search', async () => {
	const asked = []
	const svc = new m.SearchService(async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/plugins') return Response.json({ data: [] })
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR' } })
		asked.push(u.pathname)
		return Response.json({ data: [product()], meta: { total: 1, limit: 24, offset: 0, page: 1, total_pages: 1, facets: { tags: [] } } })
	})
	m.BaseService.setCredentials({ apiUrl: 'http://meili-off.test', channel: undefined })
	await svc.searchWithUrl(new URL('http://storefront.test/products?search=bracelet'))
	assert.deepEqual(asked.filter((p) => p === '/api/products'), ['/api/products'])
})

test('with Meilisearch down, search, the type-ahead and a sorted listing answer from the database', async () => {
	const { search, typeahead, products } = indexedEngine('http://meili-down.test', down)
	assert.deepEqual((await indexedEngine('http://meili-broken.test', () => new Response('', { status: 502 })).typeahead.searchAutoComplete({ query: 'x' })).data.map((p) => p.title), ['From the database'], 'an engine error too')
	const res = await search.searchWithUrl(new URL('http://storefront.test/search?search=bracelet&sort=-price'))
	assert.deepEqual(res.data.map((p) => p.title), ['From the database'])
	assert.deepEqual((await typeahead.searchAutoComplete({ query: 'bracelet' })).data.map((p) => p.title), ['From the database'])
	assert.deepEqual((await products.list({ sort: '-price' })).data.map((p) => p.title), ['From the database'])
})

// ---------------------------------------------------------------- Algolia and Typesense: which search module answers

/** An engine with the plugins `keys` on; `index(key, url)` answers each search module's route. */
function searchEngine(base, keys, index = () => Response.json({ data: { hits: [hit], total: 1, limit: 24, offset: 0 } })) {
	const asked = []
	const fetch = async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR' } })
		if (u.pathname === '/api/store') return Response.json({ data: { language: 'en' } })
		if (u.pathname === '/api/plugins') return Response.json({ data: keys.map((key) => ({ key, settings: {} })) })
		asked.push(u)
		const route = u.pathname.match(/^\/x\/([^/]+)\/search$/)
		if (route) return index(route[1], u)
		const facets = u.searchParams.get('facets') ? { facets: { tags: [{ value: 'silver', count: 1 }] } } : {}
		return Response.json({ data: [product({ title: 'From the database' })], meta: { total: 1, limit: 24, offset: 0, page: 1, total_pages: 1, ...facets } })
	}
	m.BaseService.setCredentials({ apiUrl: base, channel: undefined })
	return { search: new m.SearchService(fetch), typeahead: new m.MeilisearchService(fetch), products: new m.ProductService(fetch), asked }
}

/** The search-module routes a run asked, each once. */
const searchRoutes = (asked) => [...new Set(asked.filter((u) => u.pathname.startsWith('/x/')).map((u) => u.pathname))]
const titles = (res) => res.data.map((p) => p.title)

test('search goes to the first search plugin the store has on: Meilisearch, then Algolia, then Typesense', async () => {
	const cases = [
		[[], []],
		[['meilisearch'], ['/x/meilisearch/search']],
		[['algolia'], ['/x/algolia/search']],
		[['typesense'], ['/x/typesense/search']],
		[['typesense', 'algolia', 'meilisearch'], ['/x/meilisearch/search']],
		[['typesense', 'meilisearch'], ['/x/meilisearch/search']],
		[['typesense', 'algolia'], ['/x/algolia/search']],
	]
	for (const [i, [keys, want]] of cases.entries()) {
		const name = keys.join(' + ') || 'none on'
		const { search, typeahead, asked } = searchEngine(`http://provider-${i}.test`, keys)
		const found = want.length ? ['Silver bracelet'] : ['From the database']
		assert.deepEqual(titles(await search.searchWithUrl(new URL('http://storefront.test/search?search=braclet'))), found, name)
		assert.deepEqual(titles(await typeahead.searchAutoComplete({ query: 'braclet' })), found, name)
		assert.deepEqual(searchRoutes(asked), want, name)
	}
})

test('Algolia and Typesense are asked exactly what Meilisearch is', async () => {
	const question = async (key) => {
		const { search, asked } = searchEngine(`http://same-question-${key}.test`, [key])
		await search.searchWithUrl(new URL('http://storefront.test/products?search=bracelet&sort=price&priceFrom=500&priceTo=2000'))
		return asked.find((u) => u.pathname === `/x/${key}/search`)?.search
	}
	const meilisearch = await question('meilisearch')
	assert.match(meilisearch, /sort=price_minor%3Aasc/)
	assert.match(meilisearch, /filter=price_minor/)
	assert.equal(await question('algolia'), meilisearch)
	assert.equal(await question('typesense'), meilisearch)
})

test('Algolia, which sorts only with replicas, hands a sorted search back to the product listing', async () => {
	const algolia = (key, u) =>
		u.searchParams.get('sort')
			? Response.json({ data: { hits: [], query: '', total: 0, limit: 24, offset: 0, configured: true, unavailable: true } })
			: Response.json({ data: { hits: [hit], total: 1, limit: 24, offset: 0 } })
	const { search, typeahead, products, asked } = searchEngine('http://algolia-sorted.test', ['algolia'], algolia)
	assert.deepEqual(titles(await search.searchWithUrl(new URL('http://storefront.test/search?search=bracelet&sort=-price'))), ['From the database'])
	assert.deepEqual(titles(await products.list({ sort: 'price' })), ['From the database'], 'a sorted listing without words too')
	assert.ok(
		asked.some((u) => u.pathname === '/x/algolia/search' && u.searchParams.get('sort') === 'price_minor:desc'),
		'Algolia was asked first',
	)
	// Unsorted, the same store's words are still Algolia's.
	assert.deepEqual(titles(await search.searchWithUrl(new URL('http://storefront.test/search?search=braclet'))), ['Silver bracelet'])
	assert.deepEqual(titles(await typeahead.searchAutoComplete({ query: 'braclet' })), ['Silver bracelet'])
})

test('with Algolia or Typesense down, failing or timing out, search answers from the database', async () => {
	const answers = {
		down,
		failing: () => new Response('', { status: 502 }),
		'timing out': () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
	}
	for (const key of ['algolia', 'typesense']) {
		for (const [how, answer] of Object.entries(answers)) {
			const name = `${key} ${how}`
			const { search, typeahead, products, asked } = searchEngine(`http://${key}-${how.replace(' ', '-')}.test`, [key], answer)
			assert.deepEqual(titles(await search.searchWithUrl(new URL('http://storefront.test/search?search=bracelet'))), ['From the database'], name)
			assert.deepEqual(titles(await typeahead.searchAutoComplete({ query: 'bracelet' })), ['From the database'], name)
			assert.deepEqual(titles(await products.list({ sort: '-price' })), ['From the database'], name)
			assert.deepEqual(searchRoutes(asked), [`/x/${key}/search`], name)
		}
	}
})

// ---------------------------------------------------------------- the header and footer (ext/layouts, D131)

const engineMenu = (handle, items) => ({ id: 3, handle, title: handle === 'main' ? 'Main menu' : 'Footer', items })
const menuItem = (id, title, kind, target, children = null) => ({ id, title, kind, target, url: '', position: id, children })

test('the header comes with its settings and its menu, read live by handle', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		if (!url.includes('/x/layouts/theme')) seen.push(url) // the theme read only lists the published pages
		if (String(url).includes('/x/navigation/menus/main')) {
			return Response.json({ data: engineMenu('main', [menuItem(1, 'Rings', 'collection', 'rings'), menuItem(2, 'About', 'page', 'about-us')]) })
		}
		return Response.json({
			data: {
				page: 'header',
				theme: 'default',
				revision: 4,
				sections: [
					{
						id: 'header',
						type: 'header',
						settings: { show_announcement: true, announcement_text: 'Free returns', announcement_link: '/products', announcement_pages: 'all', menu: 'main' },
					},
				],
			},
		})
	})
	const header = await svc.getHeader()
	assert.equal(seen[0], 'http://engine.test/x/layouts/header')
	assert.equal(seen[1], 'http://engine.test/x/navigation/menus/main')
	assert.equal(header.revision, 4)
	assert.equal(header.preview, false)
	assert.equal(header.settings.announcement_text, 'Free returns')
	assert.equal(header.settings.announcement_pages, 'all')
	assert.equal(header.menu.menuId, 'main')
	assert.deepEqual(
		header.menu.items.map((i) => [i.name, i.link]),
		[
			['Rings', '/collections/rings'],
			['About', '/p/about-us'],
		],
	)
})

test('the footer comes with its columns menu, its words and social links; a preview key asks for the draft', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		seen.push(url)
		if (String(url).includes('/x/navigation/menus/')) {
			return Response.json({ data: engineMenu('footer', [menuItem(1, 'Help', 'url', '', [menuItem(2, 'Shipping', 'page', 'shipping')])]) })
		}
		return Response.json({
			data: {
				page: 'footer',
				theme: 'default',
				preview: true,
				sections: [
					{
						id: 'footer',
						type: 'footer',
						settings: {
							menu: 'footer',
							about: 'Small-batch goods.',
							newsletter: true,
							social: [{ network: 'instagram', url: 'https://instagram.com/example' }],
							copyright: '© The shop',
						},
					},
				],
			},
		})
	})
	const footer = await svc.getFooter({ preview: 'k3y' })
	assert.equal(seen[0], 'http://engine.test/x/layouts/footer?preview=k3y')
	assert.equal(footer.preview, true)
	assert.equal(footer.settings.about, 'Small-batch goods.')
	assert.equal(footer.settings.newsletter, true)
	assert.deepEqual(footer.settings.social, [{ network: 'instagram', url: 'https://instagram.com/example' }])
	assert.equal(footer.menu.items[0].name, 'Help')
	assert.equal(footer.menu.items[0].items[0].link, '/p/shipping')
})

test('a menu that is gone, or none named, leaves the menu null and the rest standing', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const svc = new m.LayoutService(async (url) => {
		if (String(url).includes('/x/navigation/menus/')) return Response.json({ error: { code: 'not_found', message: 'no menu' } }, { status: 404 })
		return Response.json({ data: { page: 'header', theme: 'default', revision: 1, sections: [{ id: 'header', type: 'header', settings: { menu: 'gone' } }] } })
	})
	const header = await svc.getHeader()
	assert.equal(header.menu, null)
	assert.equal(header.settings.menu, 'gone')

	const none = new m.LayoutService(async () =>
		Response.json({ data: { page: 'footer', theme: 'default', revision: 1, sections: [{ id: 'footer', type: 'footer', settings: { copyright: '© Shop' } }] } }),
	)
	const footer = await none.getFooter()
	assert.equal(footer.menu, null)
	assert.equal(footer.settings.copyright, '© Shop')
})

test('no header or footer published, the editor off, an older engine, or any failure: null, so the storefront keeps its own', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const missing = new m.LayoutService(async () => Response.json({ error: { code: 'not_found', message: 'the header has not been published' } }, { status: 404 }))
	assert.equal(await missing.getHeader(), null)
	assert.equal(await missing.getFooter({ preview: 'expired' }), null)
	const broken = new m.LayoutService(async () => Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 }))
	assert.equal(await broken.getHeader(), null, 'a failure costs the header its settings, never the page')
	const empty = new m.LayoutService(async () => Response.json({ data: { page: 'footer', theme: 'default', revision: 1, sections: [] } }))
	assert.equal(await empty.getFooter(), null)
})

test("the store's header and footer menus are the ones the shop chose in the theme editor", async () => {
	// An address of its own: store-level facts are remembered per engine.
	m.BaseService.setCredentials({ apiUrl: 'http://chosen-menus.test' })
	const seen = []
	const svc = new m.MenuService(async (url) => {
		const u = String(url)
		seen.push(u)
		if (u.endsWith('/api/plugins')) return Response.json({ data: [{ key: 'navigation' }, { key: 'layouts' }] })
		if (u.endsWith('/x/layouts/header')) {
			return Response.json({ data: { page: 'header', theme: 'default', revision: 1, sections: [{ id: 'header', type: 'header', settings: { menu: 'main' } }] } })
		}
		if (u.endsWith('/x/layouts/footer')) return Response.json({ error: { code: 'not_found', message: 'the footer has not been published' } }, { status: 404 })
		if (u.endsWith('/x/navigation/menus/main')) return Response.json({ data: engineMenu('main', [menuItem(1, 'Rings', 'collection', 'rings')]) })
		if (u.endsWith('/x/navigation/menus/footer')) return Response.json({ data: engineMenu('footer', [menuItem(2, 'Help', 'page', 'help')]) })
		return Response.json({ error: { code: 'not_found', message: u } }, { status: 404 })
	})
	const menus = await svc.engineMenus()
	assert.deepEqual(
		menus.map((x) => [x.menuId, x.name, x.items.map((i) => i.name).join(',')]),
		[
			['header', 'Main menu', 'Rings'],
			['footer', 'Footer', 'Help'],
		],
		'the header reads the chosen menu under the name every storefront looks for; an unpublished footer keeps "footer"',
	)
	assert.ok(!seen.some((u) => u.endsWith('/x/navigation/menus/header')), 'the menu the shop did not choose is not read')
})

test('the newsletter sign-up is on exactly when the newsletter module is', async () => {
	for (const [list, want] of [
		[[{ key: 'newsletter' }], true],
		[[], false],
	]) {
		m.clearStoreCache()
		m.BaseService.setCredentials({ apiUrl: 'http://newsletter.test' })
		m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { newsletter: { active: !want, label: 'kept' } } }))
		const svc = new m.StoreService(async (url) => {
			const path = new URL(String(url)).pathname
			if (path === '/api/checkout') return Response.json({ data: { currency: 'USD', methods: [] } })
			if (path === '/api/plugins') return Response.json({ data: list })
			return Response.json({ data: [] })
		})
		const store = await svc.getStoreByIdOrDomain()
		assert.equal(store.plugins.newsletter.active, want)
		assert.equal(store.plugins.newsletter.label, 'kept', 'the static record’s other settings stay')
	}
})

test('the EMI note comes from the engine alone, and only usable numbers come with it', async () => {
	const read = async (list) => {
		m.clearStoreCache()
		m.BaseService.setCredentials({ apiUrl: 'http://emi.test' })
		// A static record that would switch it on with an offer must not count.
		m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { emiNote: { active: true, noCostMonths: 6 } } }))
		const svc = new m.StoreService(async (url) => {
			const path = new URL(String(url)).pathname
			if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
			if (path === '/api/plugins') return Response.json({ data: list })
			return Response.json({ data: [] })
		})
		return (await svc.getStoreByIdOrDomain()).plugins.emiNote
	}
	assert.deepEqual(await read([]), { active: false })
	assert.deepEqual(await read([{ key: 'emi-note', settings: { no_cost_months: 3, min_price: 2999.5 } }]), {
		active: true,
		noCostMonths: 3,
		minPrice: 299950,
	})
	assert.deepEqual(await read([{ key: 'emi-note', settings: { no_cost_months: '6', min_price: '3000' } }]), {
		active: true,
		noCostMonths: 6,
		minPrice: 300000,
	})
	for (const settings of [
		{},
		{ no_cost_months: null, min_price: null },
		{ no_cost_months: '', min_price: '' },
		{ no_cost_months: 0, min_price: 0 },
		{ no_cost_months: 1, min_price: -5 },
		{ no_cost_months: 2.5, min_price: 'lots' },
		{ no_cost_months: true, min_price: [] },
	]) {
		const note = await read([{ key: 'emi-note', settings }])
		assert.equal(note.active, true)
		assert.equal(note.noCostMonths, undefined, JSON.stringify(settings))
		assert.equal(note.minPrice, undefined, JSON.stringify(settings))
	}
})

test('trust badges are the store’s own lines, and absent when the plugin is off or empty', async () => {
	const read = async (list) => {
		m.clearStoreCache()
		m.BaseService.setCredentials({ apiUrl: 'http://trust.test' })
		m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
		const svc = new m.StoreService(async (url) => {
			const path = new URL(String(url)).pathname
			if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
			if (path === '/api/plugins') return Response.json({ data: list })
			return Response.json({ data: [] })
		})
		return (await svc.getStoreByIdOrDomain()).plugins.trustBadges
	}
	assert.deepEqual(await read([]), { active: false, badges: [] })
	assert.deepEqual(await read([{ key: 'trust-badges', settings: { badges: ' \r\n' } }]), { active: false, badges: [] })
	assert.deepEqual(
		await read([{ key: 'trust-badges', settings: { badges: '100% SECURE PAYMENTS\r\n EASY REPLACEMENT \n\nQUALITY ASSURANCE' } }]),
		{ active: true, badges: ['100% SECURE PAYMENTS', 'EASY REPLACEMENT', 'QUALITY ASSURANCE'] },
	)
})

// ---------------------------------------------------------------- 0.12.0: add-ons, suggestions, offers (D133)

const withCart = async (fn) => {
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: { getItem: (k) => (k === 'cart_id' ? 'cart1' : null), setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	try {
		return await fn()
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
}

const cartLine = (over = {}) => ({
	id: 1, variant_id: 11, product_id: 7, sku: 'GRIP', title: 'Phone grip', quantity: 1,
	unit_price: money(4900, 'INR'), total: money(4900, 'INR'), current_price: money(4900, 'INR'),
	available: 5, in_stock: true, price_changed: false, ...over,
})

test('a cart line carries its compare-at price as its MRP, and says it is an add-on', () => {
	const l = m.toCartLine(cartLine({ add_on_id: 3, add_on_for: 9, compare_at_price: money(12900, 'INR') }))
	assert.equal(l.mrp, 129)
	assert.equal(l.price, 49)
	assert.equal(l.addOnId, '3')
	assert.equal(l.addOnFor, '9')
	const plain = m.toCartLine(cartLine({ compare_at_price: money(1000, 'INR') }))
	assert.equal(plain.mrp, 49, 'a compare-at below the price is no MRP')
	assert.equal(plain.addOnId, null)
})

test('a product’s add-ons arrive priced, the own price struck and the offer added', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.ProductService(async (url) => {
		const u = new URL(String(url))
		seen.push(u.pathname + u.search)
		if (u.pathname === '/api/products/slug/case') return Response.json({ data: product({ id: 9, slug: 'case' }) })
		return Response.json({
			data: [{
				id: 3, product_id: 9, variant_id: 11, position: 0,
				offer_price: money(4900, 'INR'), price: money(12900, 'INR'),
				item: { product_id: 7, slug: 'grip', title: 'Phone grip', sku: 'GRIP', image_url: '/m/g.jpg', live: true, in_stock: true },
			}, {
				id: 4, product_id: 9, variant_id: 12, position: 1, offer_price: null, price: money(9900, 'INR'),
				item: { product_id: 8, slug: 'key', title: 'Key chain', sku: 'KEY', live: true, in_stock: false },
			}],
		})
	})
	const addOns = await svc.listAddOns({ product: 'case' })
	assert.ok(seen.includes('/api/add-ons?product_id=9'))
	assert.equal(addOns.length, 2)
	assert.deepEqual(
		[addOns[0].id, addOns[0].variantId, addOns[0].price, addOns[0].regularPrice, addOns[0].hasOffer, addOns[0].title],
		['3', '11', 49, 129, true, 'Phone grip'],
	)
	assert.equal(addOns[1].price, 99, 'no offer is its own price')
	assert.equal(addOns[1].hasOffer, false)
	assert.equal(addOns[1].inStock, false)
})

test('a product page that passes its product id is not looked up again for add-ons or cross-sells', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.ProductService(async (url) => {
		const u = new URL(String(url))
		seen.push(u.pathname + u.search)
		return Response.json({ data: [] })
	})
	await svc.listAddOns({ product: 'case', productId: 9 })
	await svc.listCrossSells({ product: 'case', productId: '9', limit: 12 })
	assert.deepEqual(seen, ['/api/add-ons?product_id=9', '/api/cross-sells?product_id=9&limit=12'])
})

test('a product’s other colours arrive as swatches, each with its link and picture', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const svc = new m.ProductService(async (url) => {
		const u = new URL(String(url))
		seen.push(u.pathname + u.search)
		if (u.pathname === '/api/products/slug/kurta-red') return Response.json({ data: product({ id: 9, slug: 'kurta-red' }) })
		return Response.json({
			data: [
				{ product_id: 9, name: 'Red', hex: '#b22222', slug: 'kurta-red', title: 'Kurta, red', status: 'active' },
				{ product_id: 10, name: '', hex: '', slug: 'kurta-blue', title: 'Kurta, blue', status: 'active', image_url: '/m/b.jpg' },
			],
		})
	})
	const colours = await svc.listColourLinks({ product: 'kurta-red' })
	assert.ok(seen.includes('/api/colour-links?product_id=9'))
	assert.deepEqual(
		colours.map((c) => [c.productId, c.slug, c.name, c.hex]),
		[['9', 'kurta-red', 'Red', '#b22222'], ['10', 'kurta-blue', '', '']],
	)
	assert.ok(colours[1].thumbnail.endsWith('/m/b.jpg'))
})

test('an add-on goes into the stored cart by its id', async () => {
	await withCart(async () => {
		const bodies = []
		const svc = new m.CartService(async (url, init) => {
			const u = new URL(String(url))
			if (init?.method === 'POST') bodies.push([u.pathname, JSON.parse(init.body)])
			return Response.json({ data: { id: 'cart1', status: 'open', currency: 'INR', line_items: [cartLine({ add_on_id: 3 })], item_count: 1, subtotal: money(4900, 'INR') } })
		})
		const cart = await svc.addAddOn({ addOnId: '3' })
		assert.deepEqual(bodies, [['/api/carts/cart1/line-items', { add_on_id: 3, quantity: 1 }]])
		assert.equal(cart.lineItems[0].addOnId, '3')

		bodies.length = 0
		await svc.addAddOn({ addOnId: '3', designId: 'des_grip' })
		await svc.addToCart({ variantId: '120', addOnId: '3', designId: 'des_grip2' })
		assert.deepEqual(bodies, [
			['/api/carts/cart1/line-items', { add_on_id: 3, quantity: 1, design_id: 'des_grip' }],
			['/api/carts/cart1/line-items', { add_on_id: 3, quantity: 1, design_id: 'des_grip2' }],
		], 'an add-on made to the shopper\'s design goes with its design, by either call')
	})
})

test('a mix of variants goes into the bag in one call, and lines and products say the minimum is a mix', async () => {
	await withCart(async () => {
		const bodies = []
		const svc = new m.CartService(async (url, init) => {
			const u = new URL(String(url))
			if (init?.method === 'POST') bodies.push([u.pathname, JSON.parse(init.body)])
			return Response.json({ data: { id: 'cart1', status: 'open', currency: 'INR', line_items: [cartLine({ min_quantity: 2, min_quantity_mixed: true })], item_count: 1, subtotal: money(4900, 'INR') } })
		})
		const cart = await svc.addMix({ lines: [{ variantId: '7', qty: 1 }, { variantId: '8', qty: 0 }, { variantId: 9, qty: 2 }] })
		assert.deepEqual(bodies, [['/api/carts/cart1/line-items', { lines: [{ variant_id: 7, quantity: 1 }, { variant_id: 9, quantity: 2 }] }]])
		assert.equal(cart.lineItems[0].minQuantity, 2)
		assert.equal(cart.lineItems[0].minQuantityMixed, true)
		await assert.rejects(svc.addMix({ lines: [{ variantId: '7', qty: 0 }] }), /Choose how many/)
	})
})

test('the basket’s offers and its distance from free delivery are in major units', async () => {
	await withCart(async () => {
		const svc = new m.CartService(async (url) => {
			const u = new URL(String(url))
			if (u.pathname.endsWith('/offers')) {
				return Response.json({ data: [
					{ code: 'HELLO5', title: '5% off', kind: 'percentage', value_bp: 500, applies: true, amount: money(645, 'INR') },
					{ code: 'BIG100', title: '₹100 off', kind: 'fixed', value_minor: 10000, min_subtotal_minor: 30000, applies: false, remaining: money(17100, 'INR') },
				] })
			}
			if (u.pathname.endsWith('/free-shipping')) {
				assert.equal(u.searchParams.get('country'), 'IN')
				return Response.json({ data: { qualifies: false, threshold: money(49900, 'INR'), remaining: money(37000, 'INR'), subtotal: money(12900, 'INR') } })
			}
			return Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 })
		})
		const offers = await svc.getOffers()
		assert.deepEqual(offers.map((o) => [o.code, o.applies, o.amount, o.remaining, o.isPercent, o.value]), [
			['HELLO5', true, 6.45, null, true, 5],
			['BIG100', false, null, 171, false, 100],
		])
		const free = await svc.getFreeShipping({ country: 'IN' })
		assert.deepEqual(free, { qualifies: false, threshold: 499, remaining: 370, subtotal: 129 })
	})
})

test('with no basket the offers are the shop’s order-wide codes, and an older engine has none', async () => {
	const asked = []
	const rows = [{ code: 'BIG100', title: '₹100 off', kind: 'fixed', value_minor: 10000, min_subtotal_minor: 30000, applies: false, remaining: money(30000, 'INR') }]
	const offers = await new m.CartService(async (url) => {
		asked.push(new URL(String(url)).pathname)
		return Response.json({ data: rows })
	}).getOffers()
	assert.deepEqual(asked.filter((p) => p.endsWith('offers')), ['/api/offers'])
	assert.deepEqual(offers.map((o) => [o.code, o.applies, o.remaining, o.minAmount]), [['BIG100', false, 300, 300]])
	const older = await new m.CartService(async () => Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 })).getOffers()
	assert.deepEqual(older, [])
})

test('the coupon drawer lists the shop’s listed codes for the stored cart', async () => {
	await withCart(async () => {
		const svc = new m.CouponService(async () =>
			Response.json({ data: [{ code: 'BIG100', title: '₹100 off', kind: 'fixed', value_minor: 10000, min_subtotal_minor: 30000, applies: false, remaining: money(17100, 'INR') }] }),
		)
		const page = await svc.listCoupons()
		assert.equal(page.count, 1)
		assert.deepEqual([page.data[0].code, page.data[0].amount, page.data[0].isPercent, page.data[0].minAmount], ['BIG100', 100, false, 300])
		assert.match(page.data[0].description, /171/)
	})
})

test('a basket’s suggestions fall back to its first product’s related products', async () => {
	await withCart(async () => {
		const svc = new m.CartService(async (url) => {
			const u = new URL(String(url))
			if (u.pathname === '/api/carts/cart1/cross-sells') return Response.json({ data: [] })
			if (u.pathname === '/api/carts/cart1') return Response.json({ data: { id: 'cart1', status: 'open', currency: 'USD', line_items: [cartLine({ product_id: 7 })], item_count: 1, subtotal: money(4900) } })
			if (u.pathname === '/api/products/7') return Response.json({ data: product({ category: null }) })
			if (u.pathname === '/api/products') return Response.json({ data: [product({ id: 4, slug: 'p4' }), product()], meta: { total: 2, limit: 12, offset: 0 } })
			return Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 })
		})
		const got = await svc.listCrossSells({ limit: 4 })
		assert.deepEqual(got.map((p) => p.id), ['4'], 'what the basket holds is not suggested')
	})
})

// ---------------------------------------------------------------- D134

test('a product’s gallery carries its pictures, then its videos, and the thumbnail stays a picture', () => {
	const p = m.toProduct(
		product({
			media: [
				{ media_id: 3, url: 'https://cdn.example/lead.jpg', kind: 'image' },
				{ media_id: 4, url: 'https://cdn.example/clip.mp4', kind: 'video' },
				{ media_id: 5, url: 'https://cdn.example/side.jpg', kind: 'image' },
				{ media_id: 6, url: 'https://www.youtube.com/watch?v=abc', kind: 'video' },
			],
		}),
	)
	assert.deepEqual(p.images.split(','), [
		'https://cdn.example/lead.jpg',
		'https://cdn.example/side.jpg',
		'https://cdn.example/v11.jpg',
		'https://cdn.example/clip.mp4',
		'https://www.youtube.com/watch?v=abc',
	])
	assert.deepEqual(p.imageList, ['https://cdn.example/lead.jpg', 'https://cdn.example/side.jpg', 'https://cdn.example/v11.jpg'], 'a card’s list is pictures only')
	assert.deepEqual(p.videos, ['https://cdn.example/clip.mp4', 'https://www.youtube.com/watch?v=abc'])
	assert.equal(p.thumbnail, 'https://cdn.example/lead.jpg')
	const onlyVideo = m.toProduct(product({ image_url: undefined, variants: [variant({ images: [], image: undefined })], media: [{ media_id: 4, url: 'https://cdn.example/clip.mp4', kind: 'video' }] }))
	assert.equal(onlyVideo.thumbnail, null, 'a video is never drawn as an <img>')
})

test('a colour’s video rides in its gallery, in the merchant’s order, and its thumbnail stays a picture', () => {
	const rose = variant({
		images: [
			{ media_id: 5, url: 'https://cdn.example/rose.mp4', kind: 'video' },
			{ media_id: 6, url: 'https://cdn.example/rose.jpg', kind: 'image' },
		],
		image: { media_id: 6, url: 'https://cdn.example/rose.jpg', kind: 'image' },
	})
	const v = m.toProduct(product({ variants: [rose] })).variants[0]
	assert.deepEqual(v.images.split(','), ['https://cdn.example/rose.mp4', 'https://cdn.example/rose.jpg'])
	assert.deepEqual(v.videos, ['https://cdn.example/rose.mp4'])
	assert.equal(v.thumbnail, 'https://cdn.example/rose.jpg', 'a video is never drawn as an <img>')
	assert.equal(v.img, 'https://cdn.example/rose.jpg')
	const p = m.toProduct(product({ variants: [rose] }))
	assert.ok(!p.imageList.includes('https://cdn.example/rose.mp4'), 'a card’s list is pictures only')
	const still = m.toProduct(product()).variants[0]
	assert.deepEqual(still.videos, [])
	assert.deepEqual(still.images.split(','), ['https://cdn.example/v11.jpg'])
})

test('highlights, the free gift note and the sold count cross as the engine keeps them', () => {
	const p = m.toProduct(product({ metadata: { highlights: ['Shockproof', '', 7, 'Slim'], free_gift: ' A screen guard ' }, sold_at_least: 45000 }))
	assert.deepEqual(p.highlights, ['Shockproof', 'Slim'])
	assert.equal(p.freeGift, 'A screen guard')
	assert.equal(p.soldAtLeast, 45000)
	const bare = m.toProduct(product())
	assert.deepEqual(bare.highlights, [])
	assert.equal(bare.freeGift, null)
	assert.equal(bare.soldAtLeast, null, 'no count is no count, never zero')
})

test('named sections cross as title and text, half-filled rows left out', () => {
	const p = m.toProduct(product({ metadata: { sections: [{ title: ' Ingredients ', text: 'Neem\nAloe ' }, { title: 'Care', text: '' }, 'x', { title: 'How to use', text: 'Daily' }] } }))
	assert.deepEqual(p.sections, [{ title: 'Ingredients', text: 'Neem\nAloe' }, { title: 'How to use', text: 'Daily' }])
	assert.deepEqual(m.toProduct(product()).sections, [])
})

test('manufacturing and expiry months cross as 08/2026, and blank or bad as null (D542)', () => {
	const p = m.toProduct(product({ metadata: { manufactured: '2026-08', expires: ' 2028-01 ' } }))
	assert.equal(p.manufactured, '08/2026')
	assert.equal(p.expires, '01/2028')
	const bad = m.toProduct(product({ metadata: { manufactured: '2026-13', expires: 202608 } }))
	assert.equal(bad.manufactured, null)
	assert.equal(bad.expires, null)
	assert.equal(m.toProduct(product()).expires, null)
})

test("a variant's own months win, as a pair, and the card takes the lead variant's (D551)", () => {
	const p = m.toProduct(
		product({
			metadata: { manufactured: '2026-01', expires: '2027-01' },
			variants: [
				variant({ metadata: { expires: '2027-06' } }),
				variant({ id: 13, sku: 'TEE-S-BLK', options: ['S', 'Black'], label: 'S / Black' }),
			],
		}),
	)
	// The pair falls back whole: the lead's expiry is not shown beside the product's made month.
	assert.deepEqual([p.manufactured, p.expires], [null, '06/2027'])
	assert.deepEqual([p.variants[0].manufactured, p.variants[0].expires], [null, '06/2027'])
	assert.deepEqual([p.variants[1].manufactured, p.variants[1].expires], ['01/2026', '01/2027'])
	const none = m.toProduct(product())
	assert.equal(none.variants[0].manufactured, null)
	assert.equal(none.variants[0].expires, null)
})

test('quantity pricing crosses as ranges in major units (D566)', () => {
	const p = m.toProduct(product({ quantity_prices: [{ min_quantity: 1, amount_minor: 3000 }, { min_quantity: 2, amount_minor: 2800 }, { min_quantity: 5, amount_minor: 2500 }] }))
	assert.deepEqual(p.quantityPrices, [
		{ from: 1, to: 1, price: 30 },
		{ from: 2, to: 4, price: 28 },
		{ from: 5, to: null, price: 25 }
	])
	assert.deepEqual(m.toProduct(product()).quantityPrices, [])
})

test('a variant left out of quantity pricing crosses as quantityPriced false (D608)', () => {
	assert.equal(m.toProduct(product()).variants[0].quantityPriced, true)
	const off = m.toProduct(product({ variants: [{ ...product().variants[0], metadata: { quantity_pricing_off: true } }] }))
	assert.equal(off.variants[0].quantityPriced, false)
})

test('the size chart crosses padded, and anything else is no chart (D329)', () => {
	const p = m.toProduct(product({ size_chart: { unit: 'cm', columns: ['Chest', 'Length'], rows: [{ size: ' M ', values: ['102'] }, { size: '', values: ['1', '2'] }] } }))
	assert.deepEqual(p.sizeChart, { unit: 'cm', columns: ['Chest', 'Length'], rows: [{ size: 'M', values: ['102', ''] }] })
	assert.equal(m.toProduct(product()).sizeChart, null)
	assert.equal(m.toProduct(product({ size_chart: null })).sizeChart, null)
	assert.equal(m.toProduct(product({ size_chart: { unit: 'in', columns: [], rows: [] } })).sizeChart, null)
	assert.equal(m.toProduct(product({ size_chart: { unit: 'mm', columns: ['Chest'], rows: [{ size: 'S', values: ['38'] }] } })).sizeChart.unit, 'in')
})

test('a PIN code is looked up on the engine, and an unknown one is null', async () => {
	const asked = []
	const svc = new m.AddressService(async (url) => {
		const u = new URL(String(url))
		asked.push(u.pathname)
		if (u.pathname === '/api/postcodes/IN/400001')
			return Response.json({ data: { country: 'IN', postcode: '400001', city: 'Mumbai', state: 'Maharashtra', state_code: 'MH' } })
		return Response.json({ error: { code: 'not_found', message: 'no address is known for that postcode' } }, { status: 404 })
	})
	assert.deepEqual(await svc.lookupPostcode({ country: 'IN', postcode: '400001' }), {
		country: 'IN',
		postcode: '400001',
		city: 'Mumbai',
		state: 'Maharashtra',
		stateCode: 'MH',
	})
	assert.equal(await svc.lookupPostcode({ country: 'IN', postcode: '999999' }), null)
	assert.equal(await svc.lookupPostcode({ country: 'IN', postcode: '40' }), null, 'not six digits is not asked')
	assert.deepEqual(asked, ['/api/postcodes/IN/400001', '/api/postcodes/IN/999999'])
})

test('delivery to a PIN code is asked of the engine and read into the page shape', async () => {
	const asked = []
	const svc = new m.AddressService(async (url) => {
		const u = new URL(String(url))
		asked.push(u.pathname + u.search)
		if (u.searchParams.get('postcode') === '560001')
			return Response.json({ data: { postcode: '560001', country: 'IN', city: 'Bengaluru', state: 'Karnataka', deliverable: true, min_days: 1, max_days: 3 } })
		if (u.searchParams.get('postcode') === '999999')
			return Response.json({ data: { postcode: '999999', country: 'IN', city: '', state: '', deliverable: false, unknown_postcode: true } })
		return Response.json({ error: { code: 'internal', message: 'down' } }, { status: 500 })
	})
	assert.deepEqual(await svc.checkDelivery({ postcode: ' 560001 ', country: 'in' }), {
		postcode: '560001',
		country: 'IN',
		city: 'Bengaluru',
		state: 'Karnataka',
		deliverable: true,
		unknownPostcode: false,
		minDays: 1,
		maxDays: 3,
	})
	const unknown = await svc.checkDelivery({ postcode: '999999' })
	assert.equal(unknown.deliverable, false)
	assert.equal(unknown.unknownPostcode, true)
	assert.equal(unknown.minDays, null, 'no days stated is null, never zero')
	await assert.rejects(svc.checkDelivery({ postcode: '110001' }), 'a failure throws rather than answering no')
	assert.deepEqual(asked.slice(0, 2), ['/api/shipping/check?postcode=560001&country=IN', '/api/shipping/check?postcode=999999'])
})

test('an address keeps its label, and a label cleared in the form is sent as cleared', () => {
	const base = { firstName: 'A', lastName: 'B', address_1: '1 Marine Drive', city: 'Mumbai', state: 'Maharashtra', zip: '400001', countryCode: 'IN' }
	assert.equal(m.toIdentityAddress({ ...base, label: 'Work' }).label, 'Work')
	assert.equal(m.toIdentityAddress({ ...base, label: '' }).label, '', 'the engine keeps a label it is not sent')
	assert.equal('label' in m.toIdentityAddress(base), false, 'a form without the chips says nothing about it')
})

test('the store record points the image CDN at the engine when it resizes pictures', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { imageCdn: { provider: '', url: '', active: false } } }))
	let imagesPath = '/images/store_01ABC'
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/store') return Response.json({ data: { name: '', email: '', phone: '', images_path: imagesPath } })
		return Response.json({ data: [] })
	})
	const store = await svc.getStoreByIdOrDomain()
	assert.deepEqual(store.plugins.imageCdn, {
		provider: 'cloudflare',
		url: 'http://engine.test/images/store_01ABC',
		active: true,
	})

	// An engine from before D139 says nothing, and the static record stands.
	m.clearStoreCache()
	imagesPath = undefined
	const old = await svc.getStoreByIdOrDomain()
	assert.equal(old.plugins.imageCdn.active, false)
})

test("the store's own logo and icon win over the storefront's, and an absent one keeps the static", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', logo: '/static-logo.png', logoDark: '/static-dark.png', favicon: '/favicon.png' }))
	let profile = { name: '', email: '', phone: '', logo_url: '/media/stores/s1/logo.png', logo_dark_url: '', icon_url: 'https://cdn.example/icon.png' }
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/store') return Response.json({ data: profile })
		return Response.json({ data: [] })
	})
	const store = await svc.getStoreByIdOrDomain()
	assert.equal(store.logo, 'http://engine.test/media/stores/s1/logo.png', "the engine's logo, on the engine's origin")
	assert.equal(store.favicon, 'https://cdn.example/icon.png', 'an icon held elsewhere is used as it is')
	assert.equal(store.logoDark, undefined, "the store's own logo is not paired with the deployment's dark one")

	// A store that has chosen none, or an engine from before D148, changes nothing.
	m.clearStoreCache()
	profile = { name: '', email: '', phone: '' }
	const plain = await svc.getStoreByIdOrDomain()
	assert.equal(plain.logo, '/static-logo.png')
	assert.equal(plain.favicon, '/favicon.png')
	assert.equal(plain.logoDark, '/static-dark.png')
})

test("whether prices include tax is the store's own answer, and unknown on an engine that does not say", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', currency: { code: 'INR', symbol: '₹', includesTax: false } }))
	let profile
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/store') return Response.json({ data: profile })
		return Response.json({ data: [] })
	})
	const includesTax = async (answer) => {
		m.clearStoreCache()
		profile = { name: '', email: '', phone: '', ...answer }
		return (await svc.getStoreByIdOrDomain()).currency.includesTax
	}
	assert.equal(await includesTax({ prices_include_tax: true }), true)
	assert.equal(await includesTax({ prices_include_tax: false }), false)
	assert.equal(await includesTax({}), undefined, 'not the static record’s false: that would be every store’s')
})

test('the store says which address search engines should index, and whether to index it at all (D535)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop' }))
	let profile
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/store') return Response.json({ data: profile })
		return Response.json({ data: [] })
	})
	const read = async (answer) => {
		m.clearStoreCache()
		profile = { name: '', email: '', phone: '', ...answer }
		return svc.getStoreByIdOrDomain()
	}
	const own = await read({ storefront_url: 'https://shop.example.com', noindex: false })
	assert.equal(own.storefrontUrl, 'https://shop.example.com')
	assert.equal(own.noindex, false)
	const empty = await read({ storefront_url: '', noindex: true })
	assert.equal(empty.storefrontUrl, undefined, 'no address: the storefront keeps the one it was opened at')
	assert.equal(empty.noindex, true)
	assert.equal((await read({})).noindex, false, 'an older engine says nothing, and the store stays indexable')
})

test('a contact page gets the address, map, hours and WhatsApp number the store published, and nothing it did not', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { whatsappChatButton: { active: false } } }))
	let profile = {
		name: '',
		email: '',
		phone: '',
		country: 'IN',
		address: { line1: '12 Market Road', line2: 'Unit 4', city: 'Pune', state: 'Maharashtra', postal_code: '411001', country: 'IN' },
		legal_name: 'Shop Retail Pvt Ltd',
		tax_id: '27ABCDE1234F1Z5',
		map_location: '18.5204,73.8567',
		opening_hours: [{ day: 'mon', opens: '10:00', closes: '19:00' }],
	}
	let plugins = [{ key: 'whatsapp-chat', title: 'WhatsApp', settings: { phone: '919800000000', message: 'Hi' } }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/store') return Response.json({ data: profile })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const store = await svc.getStoreByIdOrDomain()
	// The shape the storefront's contact page and home-page JSON-LD already read.
	assert.deepEqual(store.address, { street: '12 Market Road, Unit 4', city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'IN' })
	assert.equal(store.mapLocation, '18.5204,73.8567')
	// Who the seller is, published with the address (GoCommerce D600), for a theme's footer.
	assert.equal(store.businessLegalName, 'Shop Retail Pvt Ltd')
	assert.equal(store.businessTaxId, '27ABCDE1234F1Z5')
	// Beside the address form's default country, never over it.
	assert.equal(store.businessCountry, 'IN')
	assert.equal(store.country, undefined)
	assert.deepEqual(store.openingHours, [{ day: 'mon', opens: '10:00', closes: '19:00' }])
	assert.deepEqual(store.plugins.whatsappChatButton, { active: true, phone: '919800000000', message: 'Hi' })

	// A store that keeps its address to itself, sets no map or hours and has no
	// WhatsApp button — or an engine from before D156 — publishes none of them.
	m.clearStoreCache()
	profile = { name: '', email: '', phone: '', address: null, map_location: '', opening_hours: [] }
	plugins = []
	const quiet = await svc.getStoreByIdOrDomain()
	assert.equal(quiet.address, undefined)
	assert.equal(quiet.mapLocation, undefined)
	assert.equal(quiet.openingHours, undefined)
	assert.equal(quiet.businessCountry, undefined)
	assert.equal(quiet.businessLegalName, undefined)
	assert.equal(quiet.businessTaxId, undefined)
	assert.equal(quiet.plugins.whatsappChatButton.active, false)
	assert.equal(quiet.plugins.whatsappChatButton.phone, undefined)
})

test("Criteo loads with the store's own account, and only when the store switched it on", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	// A shared deployment's static record is every store's: it must not switch Criteo on.
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { criteo: { active: true, accountId: '111' } } }))
	let plugins = [{ key: 'criteo', title: 'Criteo', settings: { account_id: '67357' } }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const store = await svc.getStoreByIdOrDomain()
	assert.deepEqual(store.plugins.criteo, { active: true, accountId: '67357' })

	m.clearStoreCache()
	plugins = []
	const off = await svc.getStoreByIdOrDomain()
	assert.equal(off.plugins.criteo.active, false)
})

test('one-page checkout is on only when the store switched it on', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	// The static record is every store's on a shared deployment: it must not switch it on.
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { onePageCheckout: { active: true } } }))
	let plugins = [{ key: 'one-page-checkout', title: 'One-page checkout', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.onePageCheckout, { active: true })

	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.onePageCheckout, { active: false })
})

test('the delivery location bar is on only when the store switched it on (D413)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { locationBar: { active: true } } }))
	let plugins = [{ key: 'location-bar', title: 'Delivery location bar', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.locationBar, { active: true })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.locationBar, { active: false })
})

test('the seller pages open only when the store has a seller, and never as isMultiVendor', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let vendors = () => Response.json({ data: [{ id: 1, slug: 'asha', name: 'Asha' }], meta: { total: 3 } })
	const asked = []
	const svc = new m.StoreService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (u.pathname === '/api/vendors') {
			asked.push(u.searchParams.get('limit'))
			return vendors()
		}
		return Response.json({ data: [] })
	})
	const on = await svc.getStoreByIdOrDomain()
	assert.deepEqual(on.plugins.marketplace, { active: true })
	assert.equal(on.plugins.isMultiVendor, undefined, 'no "Join as a vendor" links')
	await svc.getStoreByIdOrDomain()
	assert.deepEqual(asked, ['1'], 'one small request, remembered across reads')

	m.clearStoreCache()
	vendors = () => Response.json({ data: [], meta: { total: 0 } })
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.marketplace, { active: false })

	m.clearStoreCache()
	vendors = () => Response.json({ error: { message: 'boom' } }, { status: 500 })
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.marketplace, { active: false })
})

test('the category row is on only when the store switched it on (D414)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { categoryRow: { active: true } } }))
	let plugins = [{ key: 'category-row', title: 'Category row', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.categoryRow, { active: true })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.categoryRow, { active: false })
})

test('the blog reads ext/cms posts, cover from the SEO picture, and says whether it is on (D586)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	const post = {
		id: 4, slug: 'summer', title: 'Summer', body: '<p>Hi</p>', excerpt: 'New range', language: 'en',
		kind: 'post', status: 'published', seo: { image: 'https://cdn.example/c.jpg' },
		published_at: '2026-12-01T00:00:00Z', created_at: '2026-11-30T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
	}
	const seen = []
	const svc = new m.BlogService(async (url) => {
		seen.push(String(url))
		if (String(url).includes('/x/cms/posts/nope')) return Response.json({ error: { message: 'no post' } }, { status: 404 })
		if (String(url).includes('/x/cms/posts/')) return Response.json({ data: post })
		return Response.json({ data: [post], meta: { total: 1, page: 1, limit: 20 } })
	})
	const list = await svc.list({ page: 1 })
	assert.equal(list.data.length, 1)
	assert.equal(list.data[0].imageUrl, 'https://cdn.example/c.jpg')
	assert.equal(list.data[0].createdAt, '2026-12-01T00:00:00Z', 'a post is dated by its publication')
	assert.match(seen[0], /\/x\/cms\/posts\?/)
	const one = await svc.getOne('summer')
	assert.equal(one.title, 'Summer')
	assert.equal(one.metaDescription, 'New range')
	await assert.rejects(svc.getOne('nope'), (err) => err.status === 404, 'a missing post, or the blog off, is a 404')

	m.clearStoreCache()
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop' }))
	let plugins = [{ key: 'blog', title: 'Blog', settings: {} }]
	const store = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await store.getStoreByIdOrDomain()).plugins.blog, { active: true })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await store.getStoreByIdOrDomain()).plugins.blog, { active: false })
})

test('free-delivery messages at checkout hide only when the store switched it on (D418)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { hideFreeDelivery: { active: true } } }))
	let plugins = [{ key: 'hide-free-delivery', title: 'Hide free-delivery messages at checkout', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.hideFreeDelivery, { active: true })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.hideFreeDelivery, { active: false })
})

test('guest checkout reads the store’s own switch, and stays on when the engine cannot say (D340)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { isGuestCheckout: { active: false } } }))
	let plugins = [{ key: 'guest-checkout', title: 'Guest checkout', settings: {} }, { key: 'sitemap', title: 'Sitemap', settings: {} }]
	let down = false
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/plugins' && down) return Response.json({ error: { message: 'down' } }, { status: 503 })
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.isGuestCheckout, { active: true })

	m.clearStoreCache()
	plugins = [{ key: 'sitemap', title: 'Sitemap', settings: {} }]
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.isGuestCheckout, { active: false })

	m.clearStoreCache()
	down = true
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.isGuestCheckout, { active: true })
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.signInToShop, { active: false })
})

test('a members-only store that shows its products lets guests browse without prices (D449)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let settings = { show_products: true, close_signups: true }
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: [{ key: 'sign-in-to-shop', title: 'Members', settings }] })
		return Response.json({ data: [] })
	})
	let p = (await svc.getStoreByIdOrDomain()).plugins
	assert.deepEqual([p.signInToShop, p.pricesForMembers, p.closedSignups, p.isGuestCheckout], [{ active: false }, { active: true }, { active: true }, { active: false }])
	m.clearStoreCache()
	settings = {}
	p = (await svc.getStoreByIdOrDomain()).plugins
	assert.deepEqual([p.signInToShop, p.pricesForMembers, p.closedSignups], [{ active: true }, { active: false }, { active: false }], 'both settings are off until set')

	const hidden = m.toProduct(product({ variants: [{ ...product().variants[0], price: { amount_minor: null, currency: 'INR' }, compare_at_price: null }] }))
	assert.deepEqual([hidden.price, hidden.minPrice, hidden.maxPrice], [null, null, null])
})

test('a store whose customers must sign in to shop says so, and takes no guest checkout (D341)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { signInToShop: { active: true } } }))
	let plugins = [{ key: 'guest-checkout', title: 'Guest checkout', settings: {} }, { key: 'sign-in-to-shop', title: 'Customers must sign in to shop', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const on = (await svc.getStoreByIdOrDomain()).plugins
	assert.deepEqual([on.signInToShop, on.isGuestCheckout], [{ active: true }, { active: false }])

	m.clearStoreCache()
	plugins = [{ key: 'guest-checkout', title: 'Guest checkout', settings: {} }]
	const off = (await svc.getStoreByIdOrDomain()).plugins
	assert.deepEqual([off.signInToShop, off.isGuestCheckout], [{ active: false }, { active: true }], 'the static record cannot switch it on')
})

test('the robot check reaches the storefront with its site key only while it is on (D445)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let plugins = [{ key: 'turnstile', title: 'Robot check on forms', settings: { site_key: '1x00000000000000000000AA' } }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.turnstile, { active: true, siteKey: '1x00000000000000000000AA' })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.turnstile, { active: false, siteKey: '' })
})

test('the contact form sends the honeypot, so the engine is the one that drops a bot', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	const sent = []
	const svc = new m.ContactService(async (url, init) => {
		sent.push(`${new URL(String(url)).pathname} ${init.body}`)
		return Response.json({ data: { status: 'new' } }, { status: 201 })
	})
	await svc.submitContactUsForm({ name: 'Asha', email: 'asha@example.com', message: 'Hello', subject: 'An order', website: 'http://spam.example' })
	await svc.submitContactUsForm({ name: 'Asha', email: 'asha@example.com', message: 'Hello' })
	await svc.submitContactUsForm({ name: 'Asha', email: 'asha@example.com', message: 'Hello', turnstileToken: 'tok' })
	assert.deepEqual(sent, [
		'/x/contact/messages {"name":"Asha","email":"asha@example.com","subject":"An order","body":"Hello","website":"http://spam.example"}',
		'/x/contact/messages {"name":"Asha","email":"asha@example.com","body":"Hello"}',
		'/x/contact/messages {"name":"Asha","email":"asha@example.com","body":"Hello","turnstile_token":"tok"}',
	])
})

test('each ad and analytics tag reaches the storefront with its ID only while it is on', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { facebookPixel: {} } }))
	let plugins = [
		{ key: 'meta-pixel', title: 'Meta pixel', settings: { pixel_id: '1234567890' } },
		{ key: 'microsoft-clarity', title: 'Microsoft Clarity', settings: { project_id: 'abcd1234ef' } },
		{ key: 'hotjar', title: 'Hotjar', settings: { site_id: '3712345' } },
		{ key: 'tiktok-pixel', title: 'TikTok pixel', settings: { pixel_id: 'C4ABCDEF' } },
		{ key: 'pinterest-tag', title: 'Pinterest tag', settings: { tag_id: '2612345678901' } },
		{ key: 'snapchat-pixel', title: 'Snap pixel', settings: { pixel_id: '6abc82ca-4a3a-4391-98ba-0317a8471234' } },
		{ key: 'microsoft-ads', title: 'Microsoft Advertising (UET)', settings: { tag_id: '187654321' } },
		{ key: 'mixpanel', title: 'Mixpanel', settings: { project_token: '0123456789abcdef0123456789abcdef' } },
		{ key: 'intercom', title: 'Intercom', settings: { app_id: 'abc12def' } },
		{ key: 'zoho-salesiq', title: 'Zoho SalesIQ', settings: { widget_code: 'siq0123456789abcdef0123456789abcdef' } },
		{ key: 'zendesk-chat', title: 'Zendesk Chat', settings: { key: '1a2b3c4d-0000-4111-8222-123456789abc' } },
	]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const tags = (store) => ({
		facebookPixel: store.plugins.facebookPixel,
		microsoftClarity: store.plugins.microsoftClarity,
		hotjar: store.plugins.hotjar,
		tiktokPixel: store.plugins.tiktokPixel,
		pinterestTag: store.plugins.pinterestTag,
		snapchatPixel: store.plugins.snapchatPixel,
		microsoftAds: store.plugins.microsoftAds,
		mixpanel: store.plugins.mixpanel,
		intercom: store.plugins.intercom,
		zohoSalesiq: store.plugins.zohoSalesiq,
		zendeskChat: store.plugins.zendeskChat,
	})
	assert.deepEqual(tags(await svc.getStoreByIdOrDomain()), {
		facebookPixel: { active: true, id: '1234567890' },
		microsoftClarity: { active: true, id: 'abcd1234ef' },
		hotjar: { active: true, id: '3712345' },
		tiktokPixel: { active: true, id: 'C4ABCDEF' },
		pinterestTag: { active: true, id: '2612345678901' },
		snapchatPixel: { active: true, id: '6abc82ca-4a3a-4391-98ba-0317a8471234' },
		microsoftAds: { active: true, id: '187654321' },
		mixpanel: { active: true, id: '0123456789abcdef0123456789abcdef' },
		intercom: { active: true, id: 'abc12def' },
		zohoSalesiq: { active: true, id: 'siq0123456789abcdef0123456789abcdef' },
		zendeskChat: { active: true, id: '1a2b3c4d-0000-4111-8222-123456789abc' },
	})

	// Off on the engine, each is off here, whatever the static record says,
	// and carries no ID for a storefront to load by mistake.
	m.clearStoreCache()
	plugins = []
	for (const [name, tag] of Object.entries(tags(await svc.getStoreByIdOrDomain()))) {
		assert.deepEqual(tag, { active: false }, name)
	}
})

test('Umami, Plausible and header scripts reach the storefront only while the engine has them set', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	// The static record switching them on must not decide: it is every store's.
	m.setStaticStore(() => ({
		id: 'from_config',
		name: 'Shop',
		plugins: { umami: { active: true }, plausible: { active: true }, headerScripts: { active: true, html: '<meta name="x">' } },
	}))
	let plugins = [
		{ key: 'umami', title: 'Umami', settings: { script_url: ' https://stats.example.com/script.js ', website_id: '94db1cb1-74f4-4a40-ad6c-962362670409' } },
		{ key: 'plausible', title: 'Plausible', settings: { domain: 'shop.example.com', script_url: '' } },
		{ key: 'header-scripts', title: 'Header scripts', settings: { html: ' <meta name="google-site-verification" content="abc"> ', thank_you_html: '<script>t("{{order_number}}")</script>' } },
	]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const on = (await svc.getStoreByIdOrDomain()).plugins
	assert.deepEqual(on.umami, { active: true, scriptUrl: 'https://stats.example.com/script.js', websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' })
	assert.deepEqual(on.plausible, { active: true, domain: 'shop.example.com', scriptUrl: 'https://plausible.io/js/script.js' })
	// The engine's, not the static record's.
	assert.deepEqual(on.headerScripts, {
		active: true,
		html: '<meta name="google-site-verification" content="abc">',
		thankYouHtml: '<script>t("{{order_number}}")</script>',
	})

	// A field it needs left empty is off, with nothing for a storefront to load.
	m.clearStoreCache()
	plugins = [
		{ key: 'umami', title: 'Umami', settings: { script_url: 'https://stats.example.com/script.js', website_id: ' ' } },
		{ key: 'plausible', title: 'Plausible', settings: { domain: '' } },
		{ key: 'header-scripts', title: 'Header scripts', settings: { html: '' } },
	]
	const empty = (await svc.getStoreByIdOrDomain()).plugins
	for (const name of ['umami', 'plausible', 'headerScripts']) assert.deepEqual(empty[name], { active: false }, name)

	// Switched off on the engine, the same.
	m.clearStoreCache()
	plugins = []
	const off = (await svc.getStoreByIdOrDomain()).plugins
	for (const name of ['umami', 'plausible', 'headerScripts']) assert.deepEqual(off[name], { active: false }, name)
})

test('Google Analytics, Tag Manager and Ads reach the storefront in the shape it reads, only while set', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { googleTagManager: { id: 'GTM-STATIC', active: true } } }))
	let settings = { ga4_measurement_id: ' G-ABC123XYZ ', gtm_container_id: 'GTM-K9ZZ1', google_ads_id: 'AW-1234567890', conversion_label: 'AbC-dEf_1' }
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: settings ? [{ key: 'google-analytics', title: 'Google Analytics', settings }] : [] })
		return Response.json({ data: [] })
	})

	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.googleTagManager, {
		active: true,
		tags: ['G-ABC123XYZ', 'AW-1234567890', 'GTM-K9ZZ1'],
		conversions: [{ event: 'purchase', label: 'AbC-dEf_1' }],
	})

	// GA4 alone: no Ads conversion to send.
	m.clearStoreCache()
	settings = { ga4_measurement_id: 'G-ABC123XYZ', gtm_container_id: '', google_ads_id: '', conversion_label: 'orphan' }
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.googleTagManager, {
		active: true,
		tags: ['G-ABC123XYZ'],
		conversions: [],
	})

	// The whole `send_to` Google Ads shows, pasted as the label, still names the conversion.
	m.clearStoreCache()
	settings = { ga4_measurement_id: '', gtm_container_id: '', google_ads_id: '', conversion_label: 'AW-1234567890/AbC-dEf_1' }
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.googleTagManager, {
		active: true,
		tags: ['AW-1234567890'],
		conversions: [{ event: 'purchase', label: 'AbC-dEf_1' }],
	})

	// Installed with nothing filled in, or not installed: off, with no ID to load by mistake,
	// whatever the static record says.
	for (const off of [{ ga4_measurement_id: ' ', gtm_container_id: '', google_ads_id: '' }, null]) {
		m.clearStoreCache()
		settings = off
		assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.googleTagManager, { active: false })
	}
})

test('a checkout from a browser where Meta’s pixel ran tells the engine so, and one without it does not', async () => {
	const local = {
		cart_id: 'cart_1',
		gocommerce_cart_cart_1: JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '1 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } }),
	}
	globalThis.window = {
		location: { origin: 'https://shop.test', pathname: '/checkout/payment', hostname: 'shop.test', href: 'https://shop.test/checkout/payment?email=a%40example.com' },
		navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile' },
		fbq() {},
		localStorage: {
			getItem: (k) => local[k] ?? null,
			setItem: (k, v) => {
				local[k] = v
			},
			removeItem: (k) => {
				delete local[k]
			},
		},
	}
	globalThis.document = { cookie: '_fbp=fb.1.1700000000000.1234567890; other=1; _fbc=fb.1.1700000000000.AbC' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const bodies = []
	const order = { id: 1, number: 'GC-1', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
		total: { amount_minor: 1000, currency: 'INR' }, lines: [], address: {}, created_at: '', updated_at: '' }
	const svc = new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_1') return Response.json({ data: { id: 'cart_1', email: 'a@example.com', lines: [], currency: 'INR' } })
		if (path === '/api/checkout/cod') {
			bodies.push(JSON.parse(init.body))
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		await svc.checkoutCOD({ cartId: 'cart_1' })
		assert.deepEqual(bodies[0].metadata, {
			meta_capi: {
				fbp: 'fb.1.1700000000000.1234567890',
				fbc: 'fb.1.1700000000000.AbC',
				client_user_agent: 'Mozilla/5.0 (Linux; Android 14) Mobile',
				// The page without its query, which can carry the shopper's details.
				event_source_url: 'https://shop.test/checkout/payment',
			},
		})

		// The cookie from an earlier visit, but no pixel on this page: the
		// shopper took the choice back, and the engine is told nothing.
		delete globalThis.window.fbq
		await svc.checkoutCOD({ cartId: 'cart_1' })
		assert.equal(bodies[1].metadata, undefined)

		// No _fbp: the pixel never ran here, refused or blocked.
		globalThis.window.fbq = () => {}
		globalThis.document.cookie = 'other=1'
		await svc.checkoutCOD({ cartId: 'cart_1' })
		assert.equal(bodies[2].metadata, undefined)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a retry after a failed checkout keeps its key and body, though the pixel started in between', async () => {
	const local = {
		cart_id: 'cart_2',
		gocommerce_cart_cart_2: JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '1 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } }),
	}
	globalThis.window = {
		location: { origin: 'https://shop.test', pathname: '/checkout/payment', hostname: 'shop.test' },
		navigator: { userAgent: 'UA' },
		localStorage: {
			getItem: (k) => local[k] ?? null,
			setItem: (k, v) => {
				local[k] = v
			},
			removeItem: (k) => {
				delete local[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const sent = []
	let fail = true
	const order = { id: 2, number: 'GC-2', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
		total: { amount_minor: 1000, currency: 'INR' }, lines: [], address: {}, created_at: '', updated_at: '' }
	const svc = new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_2') return Response.json({ data: { id: 'cart_2', email: 'a@example.com', lines: [], currency: 'INR' } })
		if (path === '/api/checkout/cod') {
			sent.push({ key: init.headers['Idempotency-Key'], body: JSON.stringify(init.body) })
			if (fail) {
				fail = false
				return Response.json({ error: { code: 'internal', message: 'gateway timeout' } }, { status: 502 })
			}
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		// No pixel on the first attempt; the shopper accepts the banner before retrying.
		await assert.rejects(svc.checkoutCOD({ cartId: 'cart_2' }))
		globalThis.window.fbq = () => {}
		globalThis.document.cookie = '_fbp=fb.1.1700000000000.42'
		await svc.checkoutCOD({ cartId: 'cart_2' })
		assert.equal(sent.length, 2)
		assert.equal(sent[1].key, sent[0].key, 'the retry resumes the first attempt')
		assert.equal(sent[1].body, sent[0].body, 'and sends exactly what it sent')
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

const customizerSetup = {
	product_id: 41,
	mockup: { url: '/media/stores/s1/mock.png', width: 1000, height: 2000 },
	overlay_url: '/media/stores/s1/over.png',
	print_area: { x: 100, y: 100, width: 800, height: 1600, radius: 80 },
	print_size: { width_mm: 75, height_mm: 150, dpi: 300 },
	tools: { upload: true, text: true, shapes: true, background: true, stickers: true },
	fonts: [{ key: 'inter', family: 'Inter' }, { key: 'poppins', family: 'Poppins' }],
	stickers: [{ id: 7, url: '/media/stores/s1/heart.png', width: 256, height: 256 }],
	min_photo_px: 1000,
	consent: 'Your photo is used only to print your order.',
}

const refused = (status) => () => Response.json({ error: { code: 'x', message: `refused ${status}` } }, { status })

function customizerEngine(plugins, answers, seen) {
	return async (url, init) => {
		const u = new URL(String(url))
		const route = `${init?.method ?? 'GET'} ${u.pathname}`
		seen?.push([route, init])
		const answer = u.pathname === '/api/plugins' ? plugins : answers[route]
		if (typeof answer === 'function') return answer()
		if (answer) return Response.json({ data: answer }, { status: init?.method === 'POST' ? 201 : 200 })
		return Response.json({ error: { code: 'not_found', message: 'this product cannot be designed here' } }, { status: 404 })
	}
}

const customizerOn = [{ key: 'customizer', title: 'Product customizer', settings: {} }]

const withProxy = async (fn) => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '/engine', baseDomain: undefined })
	try {
		return await fn()
	} finally {
		m.BaseService.setCredentials({ proxyPath: undefined })
	}
}

test("a product's editor arrives camelCased, every picture loaded through the proxy", async () => {
	await withProxy(async () => {
		const seen = []
		const svc = new m.CustomizerService(
			customizerEngine(customizerOn, { 'GET /x/customizer/products/41': customizerSetup }, seen),
		)
		const front = {
			key: 'front',
			label: 'Front',
			mockup: { url: '/engine/media/stores/s1/mock.png', width: 1000, height: 2000 },
			overlayUrl: '/engine/media/stores/s1/over.png',
			printArea: { x: 100, y: 100, width: 800, height: 1600, radius: 80 },
			printSize: { widthMm: 75, heightMm: 150, dpi: 300, bleedMm: 0, safeMm: 0 },
			printPx: { width: 886, height: 1772 },
			charge: null,
			variantMockups: [],
		}
		assert.deepEqual(await svc.setup('41'), {
			productId: '41',
			version: 1,
			mode: 'print',
			required: true,
			sides: [front],
			templates: [],
			positions: [],
			multiplePositions: false,
			mockup: { url: '/engine/media/stores/s1/mock.png', width: 1000, height: 2000 },
			overlayUrl: '/engine/media/stores/s1/over.png',
			printArea: { x: 100, y: 100, width: 800, height: 1600, radius: 80 },
			printSize: { widthMm: 75, heightMm: 150, dpi: 300 },
			tools: { upload: true, text: true, shapes: true, background: true, stickers: true },
			fonts: [
				{ key: 'inter', family: 'Inter', subsets: [], source: 'theme' },
				{ key: 'poppins', family: 'Poppins', subsets: [], source: 'theme' },
			],
			stickers: [{ id: 7, url: '/engine/media/stores/s1/heart.png', width: 256, height: 256 }],
			minPhotoPx: 1000,
			consent: 'Your photo is used only to print your order.',
		}, 'a setup of the first shape reads as one side, front, with no bleed and no charge')
		assert.deepEqual(seen.map(([route]) => route), ['GET /api/plugins', 'GET /x/customizer/products/41'])

		m.clearStoreCache()
		const plain = new m.CustomizerService(
			customizerEngine(customizerOn, { 'GET /x/customizer/products/41': { ...customizerSetup, overlay_url: null } }),
		)
		assert.equal((await plain.setup(41)).overlayUrl, null)
	})
})

test('a product with no editor is null, and with the plugin off no product is asked about', async () => {
	await withProxy(async () => {
		const seen = []
		const svc = new m.CustomizerService(customizerEngine(customizerOn, {}, seen))
		assert.equal(await svc.setup(42), null)
		assert.deepEqual(seen.map(([route]) => route), ['GET /api/plugins', 'GET /x/customizer/products/42'])

		m.clearStoreCache()
		const broken = new m.CustomizerService(customizerEngine(customizerOn, { 'GET /x/customizer/products/41': refused(500) }))
		assert.equal(await broken.setup(41), null, 'the page draws without the editor')

		m.clearStoreCache()
		const asked = []
		const off = new m.CustomizerService(
			customizerEngine([], { 'GET /x/customizer/products/41': customizerSetup }, asked),
		)
		assert.equal(await off.setup(41), null)
		assert.deepEqual(asked.map(([route]) => route), ['GET /api/plugins'])

		m.clearStoreCache()
		const unread = new m.CustomizerService(customizerEngine(refused(503), { 'GET /x/customizer/products/41': customizerSetup }))
		assert.equal((await unread.setup(41)).productId, '41', 'a plugin list that could not be read hides nothing')
	})
})

const product3dOn = [{ key: 'product-3d', title: '3D and 360° view', settings: {} }]
const product3dViews = {
	product_id: 12,
	views: [
		{
			variant_id: null,
			kind: 'model',
			model: {
				url: '/media/stores/s1/ring.glb',
				mime: 'model/gltf-binary',
				size_bytes: 39924,
				size_mm: { x: 20.4, y: 20.4, z: 2.4 },
				anchors: [{ name: 'inside', position: [0, 0, 0], normal: [0, 0, 1] }],
			},
			poster: { url: '/media/stores/s1/poster.png', alt: '' },
		},
		{ variant_id: 34, kind: 'spin', frames: [{ url: '/media/stores/s1/1.jpg', alt: 'Front' }, { url: '/media/stores/s1/2.jpg', alt: '' }], poster: null },
		{ variant_id: 35, kind: 'hologram', poster: null },
	],
}

test("a product's 3D and 360° views arrive camelCased, every address through the proxy", async () => {
	await withProxy(async () => {
		const seen = []
		const svc = new m.Product3dService(customizerEngine(product3dOn, { 'GET /x/product-3d/products/slug/gold%20ring': product3dViews }, seen))
		assert.deepEqual(await svc.bySlug('gold ring'), {
			productId: '12',
			views: [
				{
					variantId: null,
					kind: 'model',
					model: {
						url: '/engine/media/stores/s1/ring.glb',
						mime: 'model/gltf-binary',
						sizeBytes: 39924,
						sizeMm: { x: 20.4, y: 20.4, z: 2.4 },
						anchors: [{ name: 'inside', position: [0, 0, 0], normal: [0, 0, 1] }],
					},
					frames: [],
					poster: { url: '/engine/media/stores/s1/poster.png', alt: '' },
				},
				{
					variantId: '34',
					kind: 'spin',
					model: null,
					frames: [
						{ url: '/engine/media/stores/s1/1.jpg', alt: 'Front' },
						{ url: '/engine/media/stores/s1/2.jpg', alt: '' },
					],
					poster: null,
				},
			],
		})
		assert.deepEqual(seen.map(([route]) => route), ['GET /api/plugins', 'GET /x/product-3d/products/slug/gold%20ring'])

		m.clearStoreCache()
		const bare = { ...product3dViews.views[0], model: { url: '/media/a.glb', mime: 'model/gltf-binary', size_bytes: 1 } }
		const plain = new m.Product3dService(customizerEngine(product3dOn, { 'GET /x/product-3d/products/12': { product_id: 12, views: [bare] } }))
		const model = (await plain.byId(12)).views[0].model
		assert.equal(model.sizeMm, null, 'a file with no size gives none')
		assert.deepEqual(model.anchors, [])
	})
})

test('a product with no view is null, and with the plugin off no product is asked about', async () => {
	await withProxy(async () => {
		const seen = []
		const missing = new m.Product3dService(customizerEngine(product3dOn, {}, seen))
		assert.equal(await missing.bySlug('plain-ring'), null, "the engine's 404 is no view")
		assert.deepEqual(seen.map(([route]) => route), ['GET /api/plugins', 'GET /x/product-3d/products/slug/plain-ring'])

		m.clearStoreCache()
		const broken = new m.Product3dService(customizerEngine(product3dOn, { 'GET /x/product-3d/products/12': refused(500) }))
		assert.equal(await broken.byId(12), null, 'the page draws its photos')

		m.clearStoreCache()
		const asked = []
		const off = new m.Product3dService(customizerEngine([], { 'GET /x/product-3d/products/12': product3dViews }, asked))
		assert.equal(await off.byId(12), null)
		assert.deepEqual(asked.map(([route]) => route), ['GET /api/plugins'])

		m.clearStoreCache()
		const unknown = new m.Product3dService(
			customizerEngine(product3dOn, { 'GET /x/product-3d/products/12': { product_id: 12, views: [product3dViews.views[2]] } }),
		)
		assert.equal(await unknown.byId(12), null, 'only kinds this connector knows are drawn')
	})
})

test('a photo is uploaded as the multipart field "file", with the boundary left to fetch', async () => {
	await withProxy(async () => {
		const seen = []
		const svc = new m.CustomizerService(
			customizerEngine(customizerOn, {
				'POST /x/customizer/uploads': { upload_id: 'up_1', url: '/media/stores/s1/up_1.jpg', width: 3000, height: 4000 },
			}, seen),
		)
		const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
		assert.deepEqual(await svc.upload(photo, 'asha.jpg'), {
			uploadId: 'up_1',
			url: '/engine/media/stores/s1/up_1.jpg',
			width: 3000,
			height: 4000,
			dpi: null,
		})
		const [[route, init]] = seen
		assert.equal(route, 'POST /x/customizer/uploads')
		assert.equal(init.headers['Content-Type'], undefined)
		const file = init.body.get('file')
		assert.equal(file.name, 'asha.jpg')
		assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0xff, 0xd8, 0xff])
		const wire = new Request('http://engine.test/x/customizer/uploads', init)
		assert.match(wire.headers.get('content-type'), /^multipart\/form-data; boundary=/)

		const unsupported = new m.CustomizerService(customizerEngine(customizerOn, { 'POST /x/customizer/uploads': refused(415) }))
		await assert.rejects(
			unsupported.upload(photo),
			(err) => err instanceof m.GoCommerceError && err.status === 415 && err.message === 'refused 415',
		)
	})
})

test('a design is saved with its document exactly as the editor wrote it', async () => {
	await withProxy(async () => {
		const seen = []
		const svc = new m.CustomizerService(
			customizerEngine(customizerOn, {
				'POST /x/customizer/designs': { design_id: 'des_1', preview_url: '/media/stores/s1/prev.png' },
			}, seen),
		)
		const document = {
			version: 1,
			background: '#f4e1d2',
			layers: [
				{ id: 'p1', type: 'image', x: -40, y: 0, width: 880, height: 1600, rotation: 0, opacity: 1, upload_id: 'up_1' },
				{ id: 't1', type: 'text', x: 100, y: 1400, width: 600, height: 120, rotation: -4, opacity: 1,
					text: 'Asha', font: 'poppins', color: '#ffffff', font_size: 96, align: 'center' },
				{ id: 'k1', type: 'sticker', x: 600, y: 80, width: 160, height: 160, rotation: 12, opacity: 1, sticker_media_id: 7 },
			],
		}
		const saved = await svc.saveDesign({
			productId: '41',
			variantId: '97',
			previewUploadId: 'up_prev',
			printUploadId: 'up_print',
			document,
		})
		assert.deepEqual(saved, { designId: 'des_1', previewUrl: '/engine/media/stores/s1/prev.png', charge: null })
		const [[route, init]] = seen
		assert.equal(route, 'POST /x/customizer/designs')
		assert.equal(init.headers['Content-Type'], 'application/json')
		assert.deepEqual(JSON.parse(init.body), {
			product_id: 41,
			variant_id: 97,
			preview_upload_id: 'up_prev',
			print_upload_id: 'up_print',
			document,
		})
	})
})

const sideSetup = {
	version: 2,
	product_id: 41,
	mode: 'print',
	required: false,
	sides: [
		{
			key: 'front', label: 'Front',
			mockup: { url: '/media/stores/s1/white.png', width: 1000, height: 1200 },
			overlay_url: null,
			print_area: { x: 300, y: 250, width: 400, height: 500, radius: 0 },
			print_size: { width_mm: 240, height_mm: 300, dpi: 150, bleed_mm: 3, safe_mm: 5 },
			print_px: { width: 1453, height: 1807 },
			charge: { amount_minor: 0, currency: 'INR', display: '₹0.00' },
			variant_mockups: [{ variant_id: 98, mockup: { url: '/media/stores/s1/black.png', width: 1000, height: 1200 } }],
		},
		{
			key: 'back', label: 'Back',
			mockup: { url: '/media/stores/s1/back.png', width: 1000, height: 1200 },
			overlay_url: '/media/stores/s1/collar.png',
			print_area: { x: 300, y: 200, width: 400, height: 560, radius: 0 },
			print_size: { width_mm: 250, height_mm: 350, dpi: 150, bleed_mm: 0, safe_mm: 0 },
			print_px: { width: 1476, height: 2067 },
			charge: { amount_minor: 15000, currency: 'INR', display: '₹150.00' },
			variant_mockups: [],
		},
	],
	templates: [
		{
			id: 'polaroid', name: 'Polaroid', side: 'front',
			frame: { url: '/media/stores/s1/polaroid.png', width: 400, height: 500 },
			photo_slots: [{ id: 'photo', x: 30, y: 30, width: 340, height: 340 }],
			text_slots: [{ id: 'caption', x: 30, y: 400, width: 340, height: 60,
				font: { key: 'great-vibes', family: 'Great Vibes', subsets: ['latin', 'latin-ext'], source: 'print' },
				color: '#1a1a1a', font_size: 42, text: 'Goa, 2026', max_chars: 24, align: 'center' }],
		},
	],
	tools: { upload: true, text: true, shapes: true, background: true, stickers: false },
	fonts: [{ key: 'inter', family: 'Inter', subsets: ['latin', 'cyrillic'], source: 'theme' }],
	stickers: [],
	positions: [],
	multiple_positions: false,
	min_photo_px: 1000,
	consent: 'Your photo is used only to print your order.',
	mockup: { url: '/media/stores/s1/white.png', width: 1000, height: 1200 },
	overlay_url: null,
	print_area: { x: 300, y: 250, width: 400, height: 500, radius: 0 },
	print_size: { width_mm: 240, height_mm: 300, dpi: 150, bleed_mm: 3, safe_mm: 5 },
}

test('a setup of the second shape gives each side its mockups, bleed, print pixels and charge, and its templates', async () => {
	await withProxy(async () => {
		const svc = new m.CustomizerService(customizerEngine(customizerOn, { 'GET /x/customizer/products/41': sideSetup }))
		const s = await svc.setup(41)
		assert.deepEqual([s.version, s.mode, s.required], [2, 'print', false])
		assert.deepEqual(s.sides.map((x) => [x.key, x.label, x.printPx, x.charge?.amount ?? null]), [
			['front', 'Front', { width: 1453, height: 1807 }, null],
			['back', 'Back', { width: 1476, height: 2067 }, 150],
		], 'a free side has no charge, so nothing shows "+₹0"')
		assert.deepEqual(s.sides[1].charge, { amount: 150, amountMinor: 15000, currency: 'INR', display: '₹150.00' })
		assert.deepEqual(s.sides[0].printSize, { widthMm: 240, heightMm: 300, dpi: 150, bleedMm: 3, safeMm: 5 })
		assert.deepEqual(s.sides[0].variantMockups, [{ variantId: '98', mockup: { url: '/engine/media/stores/s1/black.png', width: 1000, height: 1200 } }])
		assert.equal(s.sides[1].overlayUrl, '/engine/media/stores/s1/collar.png')
		assert.deepEqual(s.templates, [{
			id: 'polaroid', name: 'Polaroid', side: 'front',
			frame: { url: '/engine/media/stores/s1/polaroid.png', width: 400, height: 500 },
			photoSlots: [{ id: 'photo', x: 30, y: 30, width: 340, height: 340 }],
			textSlots: [{ id: 'caption', x: 30, y: 400, width: 340, height: 60,
				font: { key: 'great-vibes', family: 'Great Vibes', subsets: ['latin', 'latin-ext'], source: 'print' },
				color: '#1a1a1a', fontSize: 42, text: 'Goa, 2026', maxChars: 24, align: 'center' }],
		}])
		assert.deepEqual(s.fonts, [{ key: 'inter', family: 'Inter', subsets: ['latin', 'cyrillic'], source: 'theme' }])
		assert.deepEqual(s.printSize, { widthMm: 240, heightMm: 300, dpi: 150 }, 'the first side, for an editor of the first shape')
	})
})

test('an engraving setup names its positions, with their limits, fonts, ink, charge and 3D anchor, and no print area', async () => {
	await withProxy(async () => {
		const ring = {
			version: 2, product_id: 52, mode: 'engrave', required: false, sides: [], templates: [],
			positions: [{
				key: 'inside', label: 'Inside the band',
				photo: { url: '/media/stores/s1/band.jpg', width: 1200, height: 1200 },
				box: { x: 180, y: 520, width: 840, height: 160, rotation: -3 },
				max_lines: 2, max_chars: 20,
				fonts: [{ key: 'great-vibes', family: 'Great Vibes', subsets: ['latin'], source: 'print' }],
				align: 'center', ink: '#c9a227',
				charge: { amount_minor: 30000, currency: 'INR', display: '₹300.00' },
				anchor: 'band-inner',
			}],
			multiple_positions: false,
			tools: { upload: false, text: false, shapes: false, background: false, stickers: false },
			fonts: [], stickers: [], min_photo_px: 0, consent: '',
		}
		const svc = new m.CustomizerService(customizerEngine(customizerOn, { 'GET /x/customizer/products/52': ring }))
		const s = await svc.setup(52)
		assert.deepEqual([s.mode, s.sides, s.mockup, s.printArea, s.printSize], ['engrave', [], null, null, null])
		assert.deepEqual(s.positions, [{
			key: 'inside', label: 'Inside the band',
			photo: { url: '/engine/media/stores/s1/band.jpg', width: 1200, height: 1200 },
			box: { x: 180, y: 520, width: 840, height: 160, rotation: -3 },
			maxLines: 2, maxChars: 20,
			fonts: [{ key: 'great-vibes', family: 'Great Vibes', subsets: ['latin'], source: 'print' }],
			align: 'center', ink: '#c9a227',
			charge: { amount: 300, amountMinor: 30000, currency: 'INR', display: '₹300.00' },
			anchor: 'band-inner',
		}])
	})
})

test('a print file is uploaded with its dpi, and a design of the second shape names its files by side', async () => {
	await withProxy(async () => {
		const seen = []
		const svc = new m.CustomizerService(
			customizerEngine(customizerOn, {
				'POST /x/customizer/uploads': { upload_id: 'up_p', url: '/media/stores/s1/up_p.png', width: 1453, height: 1807, dpi: 150 },
				'POST /x/customizer/designs': { design_id: 'des_2', preview_url: '/media/stores/s1/prev.png',
					charge: { amount_minor: 15000, currency: 'INR', display: '₹150.00' } },
			}, seen),
		)
		const png = new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' })
		assert.equal((await svc.upload(png, 'front.png', { dpi: 150 })).dpi, 150)
		const document = {
			version: 2,
			sides: [{ key: 'back', background: '#ffffff', layers: [
				{ id: 't2', type: 'text', x: 40, y: 60, width: 320, height: 80, rotation: 0, opacity: 1, text: 'ASHA\n07', font: 'inter', color: '#111111', font_size: 64 },
			] }],
		}
		const saved = await svc.saveDesign({
			productId: '41',
			variantId: '98',
			document,
			prints: [{ side: 'back', uploadId: 'up_p' }],
			previews: [{ side: 'back', uploadId: 'up_v' }],
		})
		assert.deepEqual(saved, {
			designId: 'des_2',
			previewUrl: '/engine/media/stores/s1/prev.png',
			charge: { amount: 150, amountMinor: 15000, currency: 'INR', display: '₹150.00' },
		})
		const body = JSON.parse(seen.at(-1)[1].body)
		assert.deepEqual(body, {
			product_id: 41,
			variant_id: 98,
			prints: [{ side: 'back', upload_id: 'up_p' }],
			previews: [{ side: 'back', upload_id: 'up_v' }],
			document,
		}, 'no preview_upload_id or print_upload_id, which the engine refuses beside a version 2 document')

		const engraved = await svc.saveDesign({
			productId: '52',
			variantId: '120',
			document: { version: 2, engravings: [{ position: 'inside', lines: ['Asha & Ravi'], font: 'great-vibes' }] },
			previews: [{ side: 'inside', uploadId: 'up_e' }],
		})
		assert.equal(engraved.designId, 'des_2')
		assert.deepEqual(JSON.parse(seen.at(-1)[1].body).prints, [], 'an engraving has no print file')
	})
})

test('the upload route takes ?dpi= only for a print file', async () => {
	await withProxy(async () => {
		const routes = []
		const svc = new m.CustomizerService(async (url, init) => {
			const u = new URL(String(url))
			routes.push(u.pathname + u.search)
			if (u.pathname === '/api/plugins') return Response.json({ data: customizerOn })
			return Response.json({ data: { upload_id: 'u', url: '/media/u.png', width: 1, height: 1 } }, { status: 201 })
		})
		const png = new Blob([new Uint8Array([0x89])], { type: 'image/png' })
		await svc.upload(png, 'photo.png')
		await svc.upload(png, 'print.png', { dpi: 300 })
		assert.deepEqual(routes, ['/x/customizer/uploads', '/x/customizer/uploads?dpi=300'])
	})
})

test('a design goes into the bag beside its variant, on the retry to a fresh cart too', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const posts = []
		let checkedOut = false
		const svc = new m.CartService(async (url, init) => {
			const path = new URL(String(url)).pathname
			if (init?.method === 'POST') posts.push([path, init.body && JSON.parse(init.body)])
			if (path === '/api/carts') return Response.json({ data: { id: 'cart2', status: 'open', currency: 'INR', line_items: [] } })
			if (path.endsWith('/line-items')) {
				if (checkedOut && path === '/api/carts/cart1/line-items')
					return Response.json({ error: { code: 'conflict', message: 'this cart has already been checked out' } }, { status: 409 })
				const id = path.split('/')[3]
				return Response.json({ data: { id, status: 'open', currency: 'INR', item_count: 1, subtotal: money(4900, 'INR'),
					line_items: [cartLine({ variant_id: 97, design_id: 'des_1', design_preview_url: '/media/stores/s1/prev.png' })] } })
			}
			return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
		})
		const cart = await svc.addToCart({ variantId: '97', designId: 'des_1' })
		assert.equal(cart.lineItems[0].designId, 'des_1')
		assert.deepEqual(posts, [['/api/carts/cart1/line-items', { variant_id: 97, quantity: 1, design_id: 'des_1' }]])

		posts.length = 0
		checkedOut = true
		await svc.addToCart({ variantId: '97', designId: 'des_1' })
		assert.deepEqual(posts, [
			['/api/carts/cart1/line-items', { variant_id: 97, quantity: 1, design_id: 'des_1' }],
			['/api/carts', undefined],
			['/api/carts/cart2/line-items', { variant_id: 97, quantity: 1, design_id: 'des_1' }],
		])

		posts.length = 0
		checkedOut = false
		await svc.addToCart({ variantId: '97' })
		assert.deepEqual(posts, [['/api/carts/cart1/line-items', { variant_id: 97, quantity: 1 }]])
	})
})

test('only a missing cart starts a new one; a missing design is refused and the bag stays', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const posts = []
		let missing = 'no design des_9 in this store'
		const svc = new m.CartService(async (url, init) => {
			const path = new URL(String(url)).pathname
			if (init?.method === 'POST') posts.push(path)
			if (path === '/api/carts') return Response.json({ data: { id: 'cart2', status: 'open', currency: 'INR', line_items: [] } })
			if (path === '/api/carts/cart2/line-items')
				return Response.json({ data: { id: 'cart2', status: 'open', currency: 'INR', line_items: [cartLine({ variant_id: 97 })] } })
			return Response.json({ error: { code: 'not_found', message: missing } }, { status: 404 })
		})
		await assert.rejects(svc.addToCart({ variantId: '97', designId: 'des_9' }), /no design des_9/)
		assert.deepEqual(posts, ['/api/carts/cart1/line-items'])

		posts.length = 0
		missing = 'cart not found'
		const cart = await svc.addToCart({ variantId: '97' })
		assert.equal(cart.id, 'cart2')
		assert.deepEqual(posts, ['/api/carts/cart1/line-items', '/api/carts', '/api/carts/cart2/line-items'])
	})
})

const freshBrowser = () => {
	const local = {}
	const jar = new Map()
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => local[k] ?? null,
			setItem: (k, v) => {
				local[k] = String(v)
			},
			removeItem: (k) => {
				delete local[k]
			},
		},
	}
	globalThis.document = {
		get cookie() {
			return [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
		},
		set cookie(line) {
			const [pair] = line.split(';')
			const at = pair.indexOf('=')
			jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
		},
	}
}

const accountEngine = ({ confirmed = false, putFails = false } = {}) => {
	const carts = {}
	const puts = []
	const fetch = async (url, init = {}) => {
		const path = new URL(String(url)).pathname
		const body = init.body ? JSON.parse(init.body) : {}
		const id = path.split('/')[3]
		if (init.method === 'POST' && path === '/api/carts') {
			carts.cart2 = { id: 'cart2', status: 'open', currency: 'INR', line_items: [] }
			return Response.json({ data: carts.cart2 }, { status: 201 })
		}
		if (path === '/x/identity/login') {
			const record = { id: 9, email: 'ada@example.com', name: 'Ada' }
			return Response.json({ data: { token: 'sess_1', expires_at: '2099-01-01T00:00:00Z', record } })
		}
		if (path === '/x/identity/me/carts') {
			if (!confirmed)
				return Response.json({ error: { code: 'forbidden', message: 'confirm your email first' } }, { status: 403 })
			carts[body.cart_id].email = 'ada@example.com'
			return Response.json({ data: carts[body.cart_id] })
		}
		if (path.endsWith('/email')) {
			puts.push(id)
			if (putFails) return Response.json({ error: { code: 'internal', message: 'try again' } }, { status: 500 })
			carts[id].email = body.email
			return Response.json({ data: carts[id] })
		}
		if (path.endsWith('/line-items')) {
			carts[id].line_items = [cartLine({ variant_id: 97 })]
			return Response.json({ data: carts[id] })
		}
		return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
	}
	return { carts, puts, fetch }
}

test('a signed-in shopper’s bag carries their email, confirmed or not, and a failed write never fails the bag', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const signIn = (engine) => new m.UserService(engine.fetch).login({ email: 'ada@example.com', password: 'pw' })
	const addToBag = (engine) => new m.CartService(engine.fetch).addToCart({ variantId: '97' })
	try {
		freshBrowser()
		let engine = accountEngine()
		assert.equal((await addToBag(engine)).email, null, 'a guest')
		await signIn(engine)
		assert.equal(engine.carts.cart2.email, 'ada@example.com', 'a guest’s bag, then signing in')

		freshBrowser()
		engine = accountEngine()
		await signIn(engine)
		assert.equal((await addToBag(engine)).email, 'ada@example.com', 'signed in, then a bag')

		freshBrowser()
		engine = accountEngine({ confirmed: true })
		await signIn(engine)
		assert.equal((await addToBag(engine)).email, 'ada@example.com', 'a confirmed account')
		assert.deepEqual(engine.puts, [], 'the claim set it')

		freshBrowser()
		engine = accountEngine({ putFails: true })
		await signIn(engine)
		const bag = await addToBag(engine)
		assert.equal(bag.lineItems.length, 1, 'the line goes in')
		assert.deepEqual(engine.puts, ['cart2'])
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

function refusingCart(status, code, message) {
	const posts = []
	const svc = new m.CartService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (init?.method === 'POST') posts.push(path)
		if (path === '/api/carts') return Response.json({ data: { id: 'cart2', status: 'open', currency: 'INR', line_items: [] } })
		if (path === '/api/carts/cart1/line-items') return Response.json({ error: { code, message } }, { status })
		if (path === '/api/carts/cart2/line-items')
			return Response.json({ data: { id: 'cart2', status: 'open', currency: 'INR', line_items: [cartLine({ variant_id: 97 })] } })
		return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
	})
	return { svc, posts }
}

test('a gone or checked-out cart is replaced, told by its code, or by its words from an older engine', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		for (const [status, code, message] of [
			[404, 'cart_not_found', 'this bag has expired'],
			[409, 'cart_checked_out', 'this bag is an order now'],
			[404, 'not_found', 'cart not found'],
			[409, 'conflict', 'this cart has already been checked out'],
		]) {
			const { svc, posts } = refusingCart(status, code, message)
			const cart = await svc.addToCart({ variantId: '97' })
			assert.equal(cart.id, 'cart2', code)
			assert.deepEqual(posts, ['/api/carts/cart1/line-items', '/api/carts', '/api/carts/cart2/line-items'], code)
		}
	})
})

test('design_required, or any refusal not about the cart itself, reaches the storefront with its code, and the bag stays', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		for (const [code, message] of [
			['design_required', 'this product is made to your design; design it before adding it to the bag'],
			['design_required', 'design this case before it is checked out'],
			['conflict', 'part of this basket is already being checked out; wait for it to finish'],
		]) {
			const { svc, posts } = refusingCart(409, code, message)
			const err = await svc.addToCart({ variantId: '97' }).catch((e) => e)
			assert.deepEqual([err instanceof m.GoCommerceError, err.status, err.code, err.message], [true, 409, code, message])
			assert.deepEqual(posts, ['/api/carts/cart1/line-items'], message)
		}
	})
})

test('a product says whether it is made to a design, and one from an engine that does not say is unknown', () => {
	assert.deepEqual(
		[
			m.toProduct(product({ designable: true })).designable,
			m.toProduct(product({ designable: false })).designable,
			m.toProduct(product()).designable,
			m.toProduct(product({ designable: null })).designable,
		],
		[true, false, undefined, undefined],
	)
})

test('a search hit says whether its product is made to a design, and a hit from an index that does not say is unknown', () => {
	const hit = (over = {}) => ({ id: 7, slug: 'cotton-tee', title: 'Cotton tee', description: '', tags: null, currency: 'USD',
		price_minor: 2500, price_max_minor: 2500, in_stock: true, skus: null, updated_at: 1790000000, ...over })
	assert.deepEqual(
		[
			m.fromSearchDoc(hit({ designable: true })).designable,
			m.fromSearchDoc(hit({ designable: false })).designable,
			m.fromSearchDoc(hit()).designable,
			m.fromSearchDoc(hit({ designable: null })).designable,
		],
		[true, false, undefined, undefined],
	)
})

test('buy again says which past lines were designed and which products are made to a design', async () => {
	const store = { gocommerce_token: 'sess_1' }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: {
			getItem: (k) => store[k] ?? null,
			setItem: (k, v) => {
				store[k] = v
			},
			removeItem: (k) => {
				delete store[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const line = (id, product_id, over = {}) => ({ id, product_id, variant_id: 90 + id, sku: `S${id}`, title: `Line ${id}`, quantity: 1,
		shipped_quantity: 1, unit_price: money(49900, 'INR'), total: money(49900, 'INR'), ...over })
	const lines = [
		line(1, 41, { metadata: { design: { id: 'des_1', preview_url: '/media/stores/s1/prev.png' } } }),
		line(2, 42),
		line(3, 43),
		line(4, 44),
	]
	const flags = { 41: { designable: true }, 42: { designable: true }, 43: { designable: false }, 44: {} }
	try {
		const svc = new m.OrderService(async (url) => {
			const path = new URL(String(url)).pathname
			if (path === '/x/identity/me/orders') return Response.json({ data: [{ id: 9, number: 'GC-000009', currency: 'INR', line_items: lines }] })
			const id = Number(path.split('/').pop())
			return Response.json({ data: product({ id, slug: `case-${id}`, ...flags[id] }) })
		})
		assert.deepEqual(
			(await svc.buyAgain()).map((l) => [l.slug, l.designId, l.designable]),
			[
				['case-41', 'des_1', true],
				['case-42', null, true],
				['case-43', null, false],
				['case-44', null, undefined],
			],
		)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a designed line, in the bag and on the order, carries its design and its picture through the proxy', async () => {
	await withProxy(async () => {
		const bagged = m.toCartLine(cartLine({ design_id: 'des_1', design_preview_url: '/media/stores/s1/prev.png' }))
		assert.deepEqual([bagged.designId, bagged.designPreview], ['des_1', '/engine/media/stores/s1/prev.png'])
		const plainLine = m.toCartLine(cartLine())
		assert.deepEqual([plainLine.designId, plainLine.designPreview], [null, null])

		const line = (over) => ({ id: 1, product_id: 41, variant_id: 97, sku: 'CASE', title: 'Phone case', quantity: 1,
			shipped_quantity: 0, unit_price: money(49900, 'INR'), total: money(49900, 'INR'), ...over })
		const o = m.toOrder({
			id: 9, number: 'GC-000009', status: 'confirmed', payment_status: 'paid', payment_provider: 'razorpay', currency: 'INR',
			subtotal: money(99800, 'INR'), shipping: money(0, 'INR'), discount: money(0, 'INR'), tax: money(0, 'INR'),
			tax_inclusive: true, total: money(99800, 'INR'), refunded: money(0, 'INR'), email: 'a@example.com',
			address: { name: 'Asha', line1: '1 MG Road', city: 'Pune', postal_code: '411001', country: 'IN' },
			line_items: [
				line({ metadata: { design: { id: 'des_1', preview_url: '/media/stores/s1/prev.png', print_url: '/media/stores/s1/print.png' } } }),
				line({ id: 2 }),
			],
			fulfillments: null, created_at: '2026-10-30T00:00:00Z', updated_at: '2026-10-30T00:00:00Z',
		})
		assert.deepEqual(
			o.lineItems.map((l) => [l.designId, l.designPreview]),
			[['des_1', '/engine/media/stores/s1/prev.png'], [null, null]],
		)
		assert.deepEqual(o.lineItems[0].designSides, [
			{ key: 'front', label: 'Front', previewUrl: '/engine/media/stores/s1/prev.png', printUrl: '/engine/media/stores/s1/print.png', dpi: null, widthMm: null, heightMm: null },
		], 'a design of the first shape reads as one side')
	})
})

test('a design charge shows on the bag line, and an order line keeps each side or engraving of its design', async () => {
	await withProxy(async () => {
		const charged = m.toCartLine(cartLine({ design_id: 'des_2', design_charge: money(15000, 'INR') }))
		assert.equal(charged.designCharge, 150)
		assert.equal(m.toCartLine(cartLine({ design_id: 'des_1' })).designCharge, null)

		const sides = m.lineDesignOf({
			design: {
				version: 2, id: 'des_2', kind: 'print', preview_url: '/media/stores/s1/front.png',
				sides: [
					{ key: 'front', label: 'Front', preview_url: '/media/stores/s1/front.png', print_url: '/media/stores/s1/front-print.png',
						print_size: { width_mm: 240, height_mm: 300, dpi: 150, bleed_mm: 3, safe_mm: 5 } },
					{ key: 'back', label: 'Back', preview_url: '/media/stores/s1/back.png', print_url: '/media/stores/s1/back-print.png',
						print_size: { width_mm: 250, height_mm: 350, dpi: 150 } },
				],
			},
			design_charge: money(15000, 'INR'),
		})
		assert.equal(sides.designKind, 'print')
		assert.equal(sides.designCharge, 150)
		assert.deepEqual(sides.designSides.map((s) => [s.key, s.previewUrl, s.printUrl, s.dpi]), [
			['front', '/engine/media/stores/s1/front.png', '/engine/media/stores/s1/front-print.png', 150],
			['back', '/engine/media/stores/s1/back.png', '/engine/media/stores/s1/back-print.png', 150],
		])

		const ring = m.lineDesignOf({
			design: {
				version: 2, id: 'des_3', kind: 'engrave', preview_url: '/media/stores/s1/band.jpg',
				engravings: [{ position: 'inside', label: 'Inside the band', lines: ['Asha & Ravi', '20.12.2026'],
					font: { key: 'great-vibes', family: 'Great Vibes', subsets: ['latin'], source: 'print' },
					ink: '#c9a227', align: 'center', anchor: 'band-inner', preview_url: '/media/stores/s1/band.jpg' }],
			},
		})
		assert.deepEqual([ring.designKind, ring.designSides, ring.designCharge], ['engrave', [], null])
		assert.deepEqual(ring.engravings, [{ position: 'inside', label: 'Inside the band', lines: ['Asha & Ravi', '20.12.2026'],
			fontFamily: 'Great Vibes', ink: '#c9a227', anchor: 'band-inner', previewUrl: '/engine/media/stores/s1/band.jpg' }])
		assert.deepEqual(m.lineDesignOf(undefined), { designKind: null, designSides: [], engravings: [], designCharge: null })
	})
})

test('a product says whether it has an editor: customizable, or designable from an engine before the flag', () => {
	assert.deepEqual(
		[
			m.toProduct(product({ designable: false, customizable: true })).customizable,
			m.toProduct(product({ designable: true, customizable: true })).customizable,
			m.toProduct(product({ designable: false, customizable: false })).customizable,
			m.toProduct(product({ designable: true })).customizable,
			m.toProduct(product()).customizable,
		],
		[true, true, false, true, undefined],
	)
})

test('a checkout carries where the shopper came from, as the storefront recorded it, and nothing stale', async () => {
	const now = Date.now()
	const ago = (days) => new Date(now - days * 86400000).toISOString()
	const local = {
		cart_id: 'cart_3',
		gocommerce_cart_cart_3: JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '1 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } }),
		gc_attribution: JSON.stringify({
			first: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'Launch', fbclid: 'IwAR1', at: ago(12) },
			last: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'Diwali', gclid: 'Cj0', referrer: 'www.google.com', at: ago(1), email: 'x@y.z' },
		}),
	}
	globalThis.window = {
		location: { origin: 'https://shop.test', pathname: '/checkout/payment', hostname: 'shop.test' },
		navigator: { userAgent: 'UA' },
		localStorage: {
			getItem: (k) => local[k] ?? null,
			setItem: (k, v) => {
				local[k] = v
			},
			removeItem: (k) => {
				delete local[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const bodies = []
	const order = { id: 3, number: 'GC-3', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
		total: { amount_minor: 1000, currency: 'INR' }, lines: [], address: {}, created_at: '', updated_at: '' }
	const svc = new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_3') return Response.json({ data: { id: 'cart_3', email: 'a@example.com', lines: [], currency: 'INR' } })
		if (path === '/api/checkout/cod') {
			bodies.push(JSON.parse(init.body))
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		await svc.checkoutCOD({ cartId: 'cart_3' })
		assert.deepEqual(bodies[0].metadata, {
			attribution: {
				first: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'Launch', fbclid: 'IwAR1', at: ago(12) },
				// Only the names the engine reads travel; anything else in storage stays there.
				last: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'Diwali', gclid: 'Cj0', referrer: 'www.google.com', at: ago(1) },
			},
		})

		// A first visit older than 30 days is forgotten, and the last one, still fresh, is the first
		// visit in the window too. A visit naming no source, or dated in the future, is none.
		local.gc_attribution = JSON.stringify({ first: { utm_source: 'old', at: ago(31) }, last: { utm_source: 'google', at: ago(2) } })
		await svc.checkoutCOD({ cartId: 'cart_3' })
		const google = { utm_source: 'google', at: ago(2) }
		assert.deepEqual(bodies[1].metadata, { attribution: { first: google, last: google } })
		local.gc_attribution = JSON.stringify({ first: { at: ago(1) }, last: { utm_source: 'x', at: ago(-5) } })
		await svc.checkoutCOD({ cartId: 'cart_3' })
		assert.equal(bodies[2].metadata, undefined)

		// Nothing recorded, or nothing readable: no attribution at all.
		local.gc_attribution = '{not json'
		await svc.checkoutCOD({ cartId: 'cart_3' })
		assert.equal(bodies[3].metadata, undefined)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('every checkout carries the shopper’s cookie choice, and none when they never chose', async () => {
	const local = {
		cart_id: 'cart_c',
		gocommerce_cart_cart_c: JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '1 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } }),
		user_consent: JSON.stringify({ ad_storage: 'granted', analytics_storage: 'denied' }),
	}
	globalThis.window = {
		location: { origin: 'https://shop.test', pathname: '/checkout/payment', hostname: 'shop.test' },
		navigator: { userAgent: 'UA' },
		fbq: () => {},
		localStorage: {
			getItem: (k) => local[k] ?? null,
			setItem: (k, v) => {
				local[k] = v
			},
			removeItem: (k) => {
				delete local[k]
			},
		},
	}
	globalThis.document = { cookie: '_fbp=fb.1.1700000000000.123' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const bodies = []
	let fail = false
	const order = { id: 5, number: 'GC-5', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
		total: { amount_minor: 1000, currency: 'INR' }, lines: [], address: {}, created_at: '', updated_at: '' }
	const svc = new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_c') return Response.json({ data: { id: 'cart_c', email: 'a@example.com', lines: [], currency: 'INR' } })
		if (path.startsWith('/api/checkout/')) {
			bodies.push({ path, key: init.headers['Idempotency-Key'], ...JSON.parse(init.body) })
			if (fail) return Response.json({ error: { code: 'internal', message: 'down' } }, { status: 500 })
			if (path === '/api/checkout/razorpay') {
				return Response.json({ data: { order, payment: { kind: 'client_action', provider: 'razorpay', client_data: { razorpay_order_id: 'rp_1', key_id: 'k', amount: '1000', currency: 'INR' } } } })
			}
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	const granted = { ad_storage: 'granted', analytics_storage: 'denied' }
	try {
		// The methods a storefront's shared code places with a cart alone carry it, next to the pixel's block.
		await svc.checkoutCOD({ cartId: 'cart_c' })
		assert.deepEqual(bodies[0].metadata.consent, granted)
		assert.equal(bodies[0].metadata.meta_capi.fbp, 'fb.1.1700000000000.123')
		local.gocommerce_cart_cart_c = JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '2 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } })
		await svc.checkoutRazorpay({ cartId: 'cart_c' })
		assert.deepEqual(bodies[1].metadata.consent, granted)

		// A later no is sent as it is, so the order records it.
		local.user_consent = JSON.stringify({ ad_storage: 'denied', analytics_storage: 'denied' })
		local.gocommerce_cart_cart_c = JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '3 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } })
		await svc.checkout('cod', { cartId: 'cart_c' })
		assert.deepEqual(bodies[2].metadata.consent, { ad_storage: 'denied', analytics_storage: 'denied' })

		// Never chose, or a choice that cannot be read: no consent at all, which the engine reads as a no.
		for (const [i, saved] of [[3, undefined], [4, '{not json'], [5, JSON.stringify({ ad_storage: 'yes', analytics_storage: 'denied' })]]) {
			if (saved === undefined) delete local.user_consent
			else local.user_consent = saved
			local.gocommerce_cart_cart_c = JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: `${i + 1} MG Road`, city: 'Pune', zip: '411001', countryCode: 'IN' } })
			await svc.checkoutCOD({ cartId: 'cart_c' })
			assert.equal(bodies[i].metadata.consent, undefined, `saved ${saved}`)
		}

		// A retry of a failed attempt sends the first attempt's answer with its browser block, since
		// the engine refuses a key replayed with a different body.
		local.user_consent = JSON.stringify(granted)
		local.gocommerce_cart_cart_c = JSON.stringify({ shippingAddress: { firstName: 'Asha', email: 'a@example.com', address_1: '9 MG Road', city: 'Pune', zip: '411001', countryCode: 'IN' } })
		fail = true
		await assert.rejects(svc.checkoutCOD({ cartId: 'cart_c' }))
		fail = false
		local.user_consent = JSON.stringify({ ad_storage: 'denied', analytics_storage: 'denied' })
		await svc.checkoutCOD({ cartId: 'cart_c' })
		const [first, retry] = bodies.slice(-2)
		assert.equal(retry.key, first.key)
		assert.deepEqual(retry.metadata, first.metadata)
		assert.deepEqual(retry.metadata.consent, granted)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

const quoteBrowser = (extras) => {
	const local = { cart_id: 'cart_q', gocommerce_cart_cart_q: JSON.stringify(extras) }
	globalThis.window = {
		location: { origin: 'https://shop.test', pathname: '/checkout/payment', hostname: 'shop.test', href: 'https://shop.test/checkout/payment' },
		navigator: { userAgent: 'test' },
		localStorage: {
			getItem: (k) => local[k] ?? null,
			setItem: (k, v) => {
				local[k] = v
			},
			removeItem: (k) => {
				delete local[k]
			},
		},
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
}

const leaveBrowser = () => {
	delete globalThis.window
	delete globalThis.document
	m.BaseService.setCredentials({ apiUrl: undefined })
}

const shopper = {
	shippingAddress: { firstName: 'Asha', email: 'asha@example.com', address_1: '1 Test Road', city: 'Pune', state: 'Maharashtra', zip: '411001', countryCode: 'IN' },
	shippingRateId: '7',
}

const inr = (n) => money(n, 'INR')

const quoteCart = (email) => Response.json({ data: { id: 'cart_q', email, line_items: [], currency: 'INR' } })

test('a quote asks the engine with what checkout sends, and its figures arrive in rupees under the order’s names', async () => {
	quoteBrowser(shopper)
	const asked = []
	let placed
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/quote') {
			asked.push(init?.method === 'POST' ? JSON.parse(init.body) : Object.fromEntries(u.searchParams))
			return Response.json({
				data: {
					subtotal: inr(100000),
					shipping: inr(4900),
					shipping_method: 'Standard',
					discount: { code: 'AUTO10', title: 'Ten percent', auto_applied: true, amount: inr(10000) },
					tax: inr(16219),
					tax_inclusive: false,
					payment_fee: inr(4000),
					total: inr(115119),
				},
			})
		}
		if (u.pathname === '/api/checkout/cod') {
			placed = JSON.parse(init.body)
			const order = { id: 1, number: 'GC-1', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: inr(115119), address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const quote = await svc.getQuote({ method: 'COD' })
		assert.deepEqual(quote, {
			subtotal: 1000,
			shippingCharges: 49,
			shippingMethod: 'Standard',
			discount: 100,
			coupon: { code: 'AUTO10', title: 'Ten percent', autoApplied: true, freeShipping: false },
			tax: 162.19,
			taxIncluded: false,
			codCharges: 40,
			giftWrap: null,
			giftCard: null,
			storeCredit: null,
			points: null,
			roundOff: null,
			partialCod: null,
			total: 1151.19,
		})
		assert.deepEqual(asked[0], { cart: 'cart_q', country: 'IN', state: 'Maharashtra', postcode: '411001', shipping_rate_id: 7, method: 'cod', email: 'asha@example.com' })

		await svc.checkoutCOD({ cartId: 'cart_q' })
		assert.deepEqual(
			{ cart: placed.cart_id, country: placed.address.country, state: placed.address.state, postcode: placed.address.postal_code, shipping_rate_id: placed.shipping_rate_id, method: 'cod', email: placed.email },
			asked[0],
			'the order is placed with exactly what was quoted',
		)
	} finally {
		leaveBrowser()
	}
})

test('checkout sends a signed-in shopper’s session, and a store’s sign-in refusal arrives as its own error (D340)', async () => {
	quoteBrowser(shopper)
	const sent = []
	let refuse = false
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (u.pathname === '/api/checkout/cod') {
			sent.push(init.headers.Authorization)
			if (refuse)
				return Response.json(
					{ error: { code: 'sign_in_required', message: 'Please sign in or create an account to place your order.' } },
					{ status: 401 },
				)
			const order = { id: 1, number: 'GC-1', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: inr(1000), address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		await svc.checkoutCOD({ cartId: 'cart_q' })
		assert.equal(sent[0], undefined, 'a guest sends no Authorization')

		window.localStorage.setItem('gocommerce_token', 'sess_1')
		refuse = true
		await assert.rejects(svc.checkoutCOD({ cartId: 'cart_q' }), (err) => {
			assert.equal(sent[1], 'Bearer sess_1')
			assert.equal(err.status, 401)
			assert.equal(err.code, 'sign_in_required')
			assert.equal(err.message, 'Please sign in or create an account to place your order.')
			return true
		})
	} finally {
		leaveBrowser()
	}
})

test('a pickup checkout needs no street: it is quoted and placed with pickup, the answers, and no address or delivery option (D271)', async () => {
	quoteBrowser({
		pickup: true,
		shippingRateId: '7',
		shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '9800000000', email: 'asha@example.com' },
		answers: { 'Gift message': '  Happy birthday ', 'Preferred time': '' },
	})
	const asked = []
	const placed = []
	const keys = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/quote') {
			asked.push(init?.method === 'POST' ? JSON.parse(init.body) : Object.fromEntries(u.searchParams))
			return Response.json({ data: { subtotal: inr(25000), shipping: inr(0), shipping_method: 'Pickup from the shop', discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), total: inr(25000) } })
		}
		if (u.pathname === '/api/checkout/cod') {
			placed.push(JSON.parse(init.body))
			keys.push(init.headers['Idempotency-Key'] ?? new Headers(init.headers).get('Idempotency-Key'))
			if (placed.length === 1) return Response.json({ error: { code: 'below_minimum_order', message: 'The minimum order is ₹200. Add ₹50 more to place it.' } }, { status: 400 })
			const order = { id: 1, number: 'GC-2', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: inr(25000), address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const quote = await svc.getQuote({ method: 'COD' })
		assert.equal(quote.shippingCharges, 0)
		assert.deepEqual(asked[0], { cart: 'cart_q', pickup: true, method: 'cod', email: 'asha@example.com' })

		await assert.rejects(svc.checkoutCOD({ cartId: 'cart_q' }), (err) => err.code === 'below_minimum_order' && err.message.startsWith('The minimum order is ₹200.'))
		await svc.checkoutCOD({ cartId: 'cart_q' })
		assert.deepEqual(placed[1], {
			cart_id: 'cart_q',
			email: 'asha@example.com',
			phone: '9800000000',
			name: 'Asha Rao',
			pickup: true,
			answers: { 'Gift message': 'Happy birthday' },
		})
		assert.equal(keys[0], keys[1], 'the same request again is a retry under the same key')
	} finally {
		leaveBrowser()
	}
})

test('a table set on the cart goes with a card-gateway checkout as metadata.table, and nothing else moves (D573)', async () => {
	quoteBrowser({ pickup: true, shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '9800000000', email: 'asha@example.com' } })
	const placed = []
	const fetcher = async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/razorpay') {
			placed.push(JSON.parse(init.body))
			const order = { id: 1, number: 'GC-9', status: 'pending', payment_status: 'pending', payment_provider: 'razorpay', currency: 'INR', total: inr(25000), address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'client_action', provider: 'razorpay', client_data: { razorpay_order_id: 'order_1', key_id: 'rzp_test', amount: 25000, currency: 'INR' } } } })
		}
		return Response.json({ data: [] })
	}
	try {
		await new m.CartService(fetcher).updateCart2({ cartId: 'cart_q', table: ' Patio 2 ' })
		const rp = await new m.CheckoutService(fetcher).checkoutRazorpay({ cartId: 'cart_q' })
		assert.equal(placed[0].metadata?.table, 'Patio 2')
		assert.deepEqual([rp.amount, rp.currency], [25000, 'INR'])
		const { metadata, ...rest } = placed[0]
		assert.deepEqual(rest, { cart_id: 'cart_q', email: 'asha@example.com', phone: '9800000000', name: 'Asha Rao', pickup: true })
	} finally {
		leaveBrowser()
	}
})

test('gift wrapping is asked for on the quote and the order, and its charge comes back on both (D429)', async () => {
	quoteBrowser({
		giftWrap: true,
		shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '9800000000', email: 'asha@example.com', country: 'IN', state: 'MH', zip: '411001', address1: '1 MG Road', city: 'Pune' },
	})
	const asked = []
	const placed = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/quote') {
			asked.push(JSON.parse(init.body))
			return Response.json({ data: { subtotal: inr(25000), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), gift_wrap: inr(3000), total: inr(28000) } })
		}
		if (u.pathname === '/api/checkout/cod') {
			placed.push(JSON.parse(init.body))
			const order = { id: 1, number: 'GC-3', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: inr(28000), gift_wrap: inr(3000), address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const quote = await svc.getQuote({ method: 'COD' })
		assert.equal(asked[0].gift_wrap, true)
		assert.deepEqual([quote.giftWrap, quote.total], [30, 280])
		await svc.checkoutCOD({ cartId: 'cart_q' })
		assert.equal(placed[0].gift_wrap, true)
	} finally {
		leaveBrowser()
	}
	const order = { id: 1, number: 'GC-3', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', subtotal: inr(25000), shipping: inr(0), discount: inr(0), tax: inr(0), tax_inclusive: true, total: inr(25000), refunded: inr(0), address: {}, lines: [], created_at: '', updated_at: '' }
	assert.equal(m.toOrder(order).giftWrap, null, 'not asked for')
	assert.equal(m.toOrder({ ...order, gift_wrap: inr(0) }).giftWrap, 0, 'wrapped free')
	const cart = { id: 'c1', status: 'open', currency: 'INR', line_items: [], created_at: '', updated_at: '' }
	assert.equal(m.toCart(cart, { giftWrap: true }).giftWrap, true)
	assert.equal(m.toCart(cart, {}).giftWrap, false)
})

test('the Round Off comes back on the quote and the order, signed, and is absent when the store does not round (D576)', () => {
	const q = { subtotal: inr(44937), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), total: inr(44900) }
	assert.equal(m.toCheckoutQuote(q).roundOff, null, 'not rounding')
	assert.deepEqual([m.toCheckoutQuote({ ...q, round_off: inr(-37) }).roundOff, m.toCheckoutQuote({ ...q, round_off: inr(-37) }).total], [-0.37, 449])
	const order = { id: 1, number: 'GC-4', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', subtotal: inr(10050), shipping: inr(0), discount: inr(0), tax: inr(0), tax_inclusive: true, total: inr(10100), refunded: inr(0), address: {}, lines: [], created_at: '', updated_at: '' }
	assert.equal(m.toOrder(order).roundOff, null, 'placed without rounding')
	assert.equal(m.toOrder({ ...order, round_off: inr(50) }).roundOff, 0.5)
})

test('delivery slots are offered for the PIN code on the cart, and the one chosen goes with checkout (D435)', async () => {
	const slot = { date: '2026-12-08', window: '09:00-12:00' }
	quoteBrowser({
		deliverySlot: slot,
		shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '9800000000', email: 'asha@example.com', country: 'IN', state: 'MH', zip: '411001', address1: '1 MG Road', city: 'Pune' },
	})
	const asked = []
	const placed = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/checkout/delivery-slots') {
			asked.push(u.searchParams.get('postcode'))
			return Response.json({ data: { required: true, slots: [slot] } })
		}
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/cod') {
			placed.push(JSON.parse(init.body))
			const order = { id: 1, number: 'GC-5', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: inr(25000), delivery_slot: slot, address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const offer = await svc.getDeliverySlots()
		assert.deepEqual(asked, ['411001'])
		assert.deepEqual(offer, { required: true, slots: [{ ...slot, label: 'Tue 8 Dec, 09:00–12:00' }] })
		await svc.checkoutCOD({ cartId: 'cart_q' })
		assert.deepEqual(placed[0].delivery_slot, slot)
	} finally {
		leaveBrowser()
	}
	const order = { id: 1, number: 'GC-5', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', subtotal: inr(25000), shipping: inr(0), discount: inr(0), tax: inr(0), tax_inclusive: true, total: inr(25000), refunded: inr(0), address: {}, lines: [], created_at: '', updated_at: '' }
	assert.equal(m.toOrder(order).deliverySlot, null)
	assert.equal(m.toOrder({ ...order, delivery_slot: slot }).deliverySlot.label, 'Tue 8 Dec, 09:00–12:00')
	const cart = { id: 'c1', status: 'open', currency: 'INR', line_items: [], created_at: '', updated_at: '' }
	assert.equal(m.toCart(cart, {}).deliverySlot, null)
	assert.equal(m.toCart(cart, { deliverySlot: slot }).deliverySlot.window, '09:00-12:00')
})

test('an Order on WhatsApp order, as the /order page places it, carries the delivery slot too (D435)', async () => {
	const slot = { date: '2026-12-08', window: '09:00-12:00' }
	quoteBrowser({
		deliverySlot: slot,
		shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '9800000000', email: 'asha@example.com', country: 'IN', state: 'KA', zip: '560001', address1: '1 MG Road', city: 'Bengaluru' },
	})
	const placed = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/whatsapp') {
			placed.push(JSON.parse(init.body))
			const order = { id: 2, number: 'GC-6', status: 'confirmed', payment_status: 'pending', payment_provider: 'whatsapp', currency: 'INR', total: inr(25000), delivery_slot: slot, address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'whatsapp', client_data: { whatsapp_url: 'https://wa.me/1' } } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const res = await svc.checkout('whatsapp', { cartId: 'cart_q' })
		assert.deepEqual(placed[0].delivery_slot, slot)
		assert.equal(res.order.deliverySlot.label, 'Tue 8 Dec, 09:00–12:00')
	} finally {
		leaveBrowser()
	}
})

test('gift wrapping by item: a line keeps how many to wrap, the order line says how many were, and the store says which way it wraps (D433)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	const sent = []
	const cartLine = { id: 9, variant_id: 3, product_id: 2, sku: 'MUG', title: 'Mug', quantity: 3, unit_price: inr(45000), total: inr(135000), current_price: inr(45000), in_stock: true, price_changed: false, gift_wrap_qty: 2 }
	const svc = new m.CartService(async (url, init) => {
		const u = new URL(String(url))
		if (init?.method === 'PUT') sent.push([u.pathname, JSON.parse(init.body)])
		return Response.json({ data: { id: 'cart_w', status: 'open', currency: 'INR', line_items: [cartLine], created_at: '', updated_at: '' } })
	})
	const cart = await svc.setLineGiftWrap({ cartId: 'cart_w', lineId: '9', qty: 2.7 })
	assert.deepEqual(sent, [['/api/carts/cart_w/line-items/9/gift-wrap', { quantity: 2 }]])
	assert.equal(cart.lineItems[0].giftWrapQty, 2)
	assert.equal(m.toCart({ id: 'c', status: 'open', currency: 'INR', line_items: [{ ...cartLine, gift_wrap_qty: undefined }], created_at: "", updated_at: "" }, {}).lineItems[0].giftWrapQty, 0)

	const order = { id: 1, number: 'GC-4', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', subtotal: inr(135000), shipping: inr(0), discount: inr(0), tax: inr(0), tax_inclusive: true, total: inr(141000), refunded: inr(0), gift_wrap: inr(6000), address: {}, created_at: '', updated_at: '',
		line_items: [{ id: 1, sku: 'MUG', title: 'Mug', quantity: 3, shipped_quantity: 0, unit_price: inr(45000), total: inr(135000), gift_wrap_qty: 2 }] }
	const shown = m.toOrder(order)
	assert.deepEqual([shown.giftWrap, shown.lineItems[0].giftWrapQty], [60, 2])

	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	for (const [mode, byOrder, byItem] of [[undefined, true, false], ['Whole order', true, false], ['By item', false, true], ['Both', true, true]]) {
		m.clearStoreCache()
		const store = new m.StoreService(async (url) => {
			const path = new URL(String(url)).pathname
			if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
			if (path === '/api/plugins') return Response.json({ data: [{ key: 'gift-wrap', settings: { price: '30', mode } }] })
			return Response.json({ data: [] })
		})
		const wrap = (await store.getStoreByIdOrDomain()).plugins.giftWrap
		assert.deepEqual([wrap.byOrder, wrap.byItem], [byOrder, byItem], String(mode))
	}
})

test('the bag shows no delivery charge for a pickup, whatever delivery option was kept (D271)', () => {
	const cart = { id: 'c1', status: 'open', currency: 'INR', line_items: [], created_at: '', updated_at: '' }
	const shown = m.toCart(cart, { pickup: true, shippingRate: { id: '7', name: 'Standard', minor: 4900, currency: 'INR' }, answers: { Q: 'A' } })
	assert.deepEqual([shown.shippingCharges, shown.shippingMethod, shown.pickup, shown.answers], [0, 'Pickup from the shop', true, { Q: 'A' }])
	const delivered = m.toCart(cart, { shippingRate: { id: '7', name: 'Standard', minor: 4900, currency: 'INR' } })
	assert.deepEqual([delivered.shippingCharges, delivered.pickup, delivered.answers], [49, false, null])
})

test('pickup, a minimum order, a pause and checkout questions reach the store record only while each plugin is on (D271)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let plugins = [
		{ key: 'store-pickup', settings: { address: '12 Market Road\nPune' } },
		{ key: 'minimum-order', settings: { amount: 200 } },
		{ key: 'pause-orders', settings: { message: '' } },
		{ key: 'checkout-questions', settings: { questions: 'Gift message\r\n\n  Delivery date *  \n*\n' } },
		{ key: 'gift-wrap', settings: { price: '30' } },
	]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const on = (await svc.getStoreByIdOrDomain()).plugins
	assert.deepEqual(on.pickup, { active: true, address: '12 Market Road\nPune' })
	assert.deepEqual(on.minimumOrder, { active: true, amount: 200 })
	assert.deepEqual(on.giftWrap, { active: true, price: 30, byOrder: true, byItem: false })
	assert.deepEqual(on.ordersPaused, { active: true, message: 'We are not taking orders right now. Please check back soon.' })
	assert.deepEqual(on.checkoutQuestions, {
		active: true,
		questions: [
			{ text: 'Gift message', required: false },
			{ text: 'Delivery date', required: true },
		],
	})

	m.clearStoreCache()
	plugins = []
	const off = (await svc.getStoreByIdOrDomain()).plugins
	for (const k of ['pickup', 'minimumOrder', 'ordersPaused', 'checkoutQuestions', 'giftWrap']) assert.deepEqual(off[k], { active: false }, k)
})

test('a quote with no method chosen is a preview, and PAYPAL is quoted as the store’s hosted-page gateway', async () => {
	quoteBrowser({ shippingAddress: shopper.shippingAddress })
	const asked = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('cart@example.com')
		if (u.pathname === '/api/checkout') {
			return Response.json({ data: { payment_methods: ['cod', 'paddle'], methods: [{ code: 'cod', name: 'Cash on delivery' }, { code: 'paddle', name: 'Card' }], currency: 'INR' } })
		}
		if (u.pathname === '/api/checkout/quote') {
			asked.push(init?.method === 'POST' ? JSON.parse(init.body) : Object.fromEntries(u.searchParams))
			return Response.json({ data: { subtotal: inr(25000), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), total: inr(25000) } })
		}
		return Response.json({ data: [] })
	})
	try {
		const preview = await svc.getQuote()
		assert.deepEqual(asked[0], { cart: 'cart_q', country: 'IN', state: 'Maharashtra', postcode: '411001', email: 'cart@example.com' }, 'no method and no delivery choice yet: neither is sent')
		assert.deepEqual([preview.coupon, preview.discount, preview.taxIncluded, preview.total], [null, 0, true, 250])

		await svc.getQuote({ method: 'PAYPAL' })
		assert.equal(asked[1].method, 'paddle')
	} finally {
		leaveBrowser()
	}
})

test('a free-delivery code is named on the quote, with nothing off the lines and nothing charged for delivery', async () => {
	quoteBrowser(shopper)
	const svc = new m.CheckoutService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		return Response.json({
			data: {
				subtotal: inr(100000),
				shipping: inr(0),
				shipping_method: 'Express',
				discount: { code: 'FREESHIP', title: 'Free delivery', auto_applied: true, amount: inr(0), free_shipping: true },
				tax: inr(18000),
				tax_inclusive: false,
				payment_fee: inr(0),
				total: inr(118000),
			},
		})
	})
	try {
		const quote = await svc.getQuote({ method: 'RAZORPAY' })
		assert.deepEqual(
			[quote.coupon, quote.discount, quote.shippingCharges, quote.total],
			[{ code: 'FREESHIP', title: 'Free delivery', autoApplied: true, freeShipping: true }, 0, 0, 1180],
		)
	} finally {
		leaveBrowser()
	}
})

test('there is nothing to quote before the address step, and the engine is not asked', async () => {
	quoteBrowser({})
	let calls = 0
	const svc = new m.CheckoutService(async () => {
		calls++
		return Response.json({ data: {} })
	})
	try {
		assert.equal(await svc.getQuote({ method: 'COD' }), null)
		assert.equal(calls, 0)
	} finally {
		leaveBrowser()
	}
})

test('a quote the engine refuses fails with the words and status placing the order would get', async () => {
	quoteBrowser(shopper)
	const svc = new m.CheckoutService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		return Response.json({ error: { code: 'validation', message: 'this store does not deliver to IN' } }, { status: 422 })
	})
	try {
		const quoted = await svc.getQuote({ method: 'COD' }).catch((e) => e)
		const placed = await svc.checkoutCOD({ cartId: 'cart_q' }).catch((e) => e)
		assert.deepEqual([quoted.name, quoted.status, quoted.message], ['GoCommerceError', 422, 'this store does not deliver to IN'])
		assert.deepEqual([placed.status, placed.message], [quoted.status, quoted.message])
	} finally {
		leaveBrowser()
	}
})

test('an automatic code is marked on the basket’s offers and in the coupon drawer, and an older engine marks none', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const rows = [
			{ code: 'AUTO10', title: 'Ten percent', kind: 'percentage', value_bp: 1000, applies: true, amount: inr(10000), auto_apply: true },
			{ code: 'TYPED15', title: 'Fifteen percent', kind: 'percentage', value_bp: 1500, applies: true, amount: inr(15000) },
		]
		const fetcher = async () => Response.json({ data: rows })
		const offers = await new m.CartService(fetcher).getOffers()
		assert.deepEqual(
			offers.map((o) => [o.code, o.autoApply]),
			[
				['AUTO10', true],
				['TYPED15', false],
			],
		)
		const drawer = await new m.CouponService(fetcher).listCoupons()
		assert.deepEqual(
			drawer.data.map((c) => [c.code, c.autoApply]),
			[
				['AUTO10', true],
				['TYPED15', false],
			],
		)
	})
})

test('an engine before the quote has nothing to quote, while an unknown cart on a newer one is a refusal', async () => {
	quoteBrowser(shopper)
	let answer
	const svc = new m.CheckoutService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		return answer()
	})
	try {
		answer = () =>
			Response.json({ error: { code: 'not_found', message: 'no route for GET /api/checkout/quote — see /docs for what this store serves' } }, { status: 404 })
		assert.equal(await svc.getQuote({ method: 'COD' }), null)

		answer = () => Response.json({ error: { code: 'cart_not_found', message: 'cart not found' } }, { status: 404 })
		const refused = await svc.getQuote({ method: 'COD' }).catch((e) => e)
		assert.deepEqual([refused.status, refused.message], [404, 'cart not found'])
	} finally {
		leaveBrowser()
	}
})

test('a quote goes in the body, and an engine from before the POST form is asked the old way', async () => {
	quoteBrowser(shopper)
	const seen = []
	const figures = { subtotal: inr(100000), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), total: inr(100000) }
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('')
		if (u.pathname === '/api/checkout/quote') {
			seen.push({ method: init?.method ?? 'GET', search: u.search, body: init?.body })
			// How a hosted engine before the POST form answers it: as a payment method named "quote".
			if (init?.method === 'POST') return Response.json({ error: { code: 'not_found', message: 'no payment method named "quote"' } }, { status: 404 })
			return Response.json({ data: figures })
		}
		return Response.json({ data: [] })
	})
	const quote = await svc.getQuote({ method: 'COD' })
	assert.equal(quote.total, 1000)
	assert.equal(seen[0].method, 'POST')
	assert.equal(seen[0].search, '', 'nothing about the shopper in the address')
	assert.equal(JSON.parse(seen[0].body).email, 'asha@example.com')
	assert.equal(seen[1].method, 'GET')
	assert.match(seen[1].search, /email=asha%40example\.com/)
})

test('an API-only engine before the quote refuses the method, and quotes nothing too', async () => {
	quoteBrowser(shopper)
	const svc = new m.CheckoutService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		return Response.json({ error: { code: 'method_not_allowed', message: 'GET is not allowed on /api/checkout/quote (try POST)' } }, { status: 405 })
	})
	try {
		assert.equal(await svc.getQuote({ method: 'COD' }), null)
	} finally {
		leaveBrowser()
	}
})

test('an order carries the total the shopper confirmed, in paise, and none when nothing was quoted', async () => {
	quoteBrowser(shopper)
	const placed = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		placed.push(JSON.parse(init.body))
		const order = { id: 1, number: 'GC-1', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: inr(115009), address: {}, created_at: '', updated_at: '' }
		return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
	})
	try {
		await svc.checkoutCOD({ cartId: 'cart_q' })
		svc.expectTotal({ cartId: 'cart_q', total: 1150.09 })
		await svc.checkoutCOD({ cartId: 'cart_q' })
		svc.expectTotal({ cartId: 'cart_q', total: null })
		await svc.checkoutCOD({ cartId: 'cart_q' })
		assert.deepEqual(
			placed.map((body) => body.quoted_total_minor),
			[undefined, 115009, undefined],
		)
	} finally {
		leaveBrowser()
	}
})

test('only a total_changed refusal reads as a moved total, and a key already used reads as the other tab', async () => {
	quoteBrowser(shopper)
	const figures = { subtotal: inr(100000), shipping: inr(15000), discount: null, tax: inr(5100), tax_inclusive: false, payment_fee: inr(0), total: inr(120100) }
	let answer
	const svc = new m.CheckoutService(async (url) => {
		if (new URL(String(url)).pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		return answer()
	})
	try {
		const changes = []
		svc.expectTotal({ cartId: 'cart_q', total: 1151, onChange: (...args) => changes.push(args) })
		answer = () => Response.json({ error: { code: 'conflict', message: 'a line in this basket changed', details: figures } }, { status: 409 })
		const line = await svc.checkoutCOD({ cartId: 'cart_q' }).catch((e) => e)
		assert.deepEqual([line.status, line.code, line.message, changes.length], [409, 'conflict', 'a line in this basket changed', 0])

		answer = () =>
			Response.json({ error: { code: 'validation_failed', message: 'this Idempotency-Key was already used for a different request' } }, { status: 400 })
		const tab = await svc.checkoutCOD({ cartId: 'cart_q' }).catch((e) => e)
		assert.deepEqual([tab.status, tab.message], [400, 'This order was already placed in another tab. Check that tab for its confirmation.'])
	} finally {
		leaveBrowser()
	}
})

test('a total that moved since the quote is refused with the new figures, and confirming the new one places one order under the same key', async () => {
	quoteBrowser(shopper)
	const now = {
		subtotal: inr(100000),
		shipping: inr(15000),
		shipping_method: 'Express',
		discount: null,
		tax: inr(5100),
		tax_inclusive: false,
		payment_fee: inr(0),
		total: inr(120100),
	}
	const order = { id: 9, number: 'GC-9', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', total: now.total, address: {}, created_at: '', updated_at: '' }
	const placedBy = new Map()
	const sent = []
	let loseAnswer = false
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		const key = init.headers['Idempotency-Key']
		const quoted = JSON.parse(init.body).quoted_total_minor
		sent.push([key, quoted])
		const placed = Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		if (placedBy.has(key)) {
			if (placedBy.get(key) === init.body) return placed
			return Response.json({ error: { code: 'validation_failed', message: 'this Idempotency-Key was already used for a different request' } }, { status: 400 })
		}
		if (quoted !== now.total.amount_minor) {
			return Response.json(
				{ error: { code: 'total_changed', message: `the total is now 120100, not the ${quoted} quoted; show the shopper the new figures`, details: now } },
				{ status: 409 },
			)
		}
		placedBy.set(key, init.body)
		if (loseAnswer) {
			loseAnswer = false
			return Response.json({ error: { code: 'internal_error', message: 'internal error' } }, { status: 502 })
		}
		return placed
	})
	try {
		const changes = []
		svc.expectTotal({ cartId: 'cart_q', total: 1151, onChange: (...args) => changes.push(args) })
		const refused = await svc.checkoutCOD({ cartId: 'cart_q' }).catch((e) => e)
		const figures = { subtotal: 1000, shippingCharges: 150, shippingMethod: 'Express', discount: 0, coupon: null, tax: 51, taxIncluded: false, codCharges: 0, giftWrap: null, giftCard: null, storeCredit: null, points: null, roundOff: null, total: 1201, partialCod: null }
		const sentence = 'Your total changed to ₹1,201. Check the new total and confirm again.'
		assert.deepEqual([refused.status, refused.message, refused.details], [409, sentence, figures])
		assert.deepEqual(changes, [[figures, sentence]])
		assert.equal(placedBy.size, 0)

		loseAnswer = true
		svc.expectTotal({ cartId: 'cart_q', total: 1201 })
		await assert.rejects(svc.checkoutCOD({ cartId: 'cart_q' }), { status: 502 })
		svc.expectTotal({ cartId: 'cart_q', total: 1201 })
		assert.equal((await svc.checkoutCOD({ cartId: 'cart_q' })).order_no, 'GC-9')

		const key = sent[0][0]
		assert.deepEqual(sent, [
			[key, 115100],
			[key, 120100],
			[key, 120100],
		])
		assert.equal(placedBy.size, 1)
	} finally {
		leaveBrowser()
	}
})

test("a closed store's message, and whether it takes a password, come from the engine alone", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', closed: { message: 'x', password: true } }))
	let plugins = [
		{ key: 'store-close', title: 'Store closed', settings: { message: 'Launching soon\nBack in May', password: true } },
	]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/plugins')
			return plugins ? Response.json({ data: plugins }) : Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 })
		if (path === '/api/checkout')
			return Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 })
		return Response.json({ data: [] })
	})
	m.clearStoreCache()
	assert.deepEqual(
		(await svc.getStoreByIdOrDomain()).closed,
		{ message: 'Launching soon\nBack in May', password: true },
		'the rest of the record failing does not open the store',
	)

	m.clearStoreCache()
	plugins = [{ key: 'store-close', title: 'Store closed', settings: { message: 'Closed for Diwali', password: false } }]
	assert.deepEqual((await svc.getStoreByIdOrDomain()).closed, { message: 'Closed for Diwali', password: false })

	m.clearStoreCache()
	plugins = []
	assert.equal((await svc.getStoreByIdOrDomain()).closed, undefined)

})

test('a closed store stays closed when the engine cannot list its plugins for a while', async (t) => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	let plugins = [{ key: 'store-close', title: 'Store closed', settings: { message: 'Launching soon', password: true } }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/plugins')
			return plugins ? Response.json({ data: plugins }) : Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 })
		return Response.json({ data: [] })
	})
	m.clearStoreCache()
	t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 })
	assert.deepEqual((await svc.getStoreByIdOrDomain()).closed, { message: 'Launching soon', password: true })

	plugins = null
	t.mock.timers.tick(61_000)
	assert.deepEqual((await svc.getStoreByIdOrDomain()).closed, { message: 'Launching soon', password: true }, 'a failed read keeps the last answer')

	m.clearStoreCache()
	assert.equal((await svc.getStoreByIdOrDomain()).closed, undefined, 'with nothing read yet, an unreadable list reads as open')
})

test("a typed password is trimmed and traded for a pass, carrying the shopper's address for the throttle", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: 'shopnx.in' })
	m.setRequestHost(() => 'acme.shopnx.in')
	const sent = []
	const svc = new m.StoreService(async (url, init) => {
		const { pathname } = new URL(String(url))
		sent.push([pathname, init.method, init.body, init.headers['X-Forwarded-For'], init.headers['X-Store']])
		return Response.json({ data: { token: '1793000000.c2ln', expires_at: '2026-11-30T00:00:00Z' } })
	})
	try {
		assert.deepEqual(await svc.unlockStore('  launch-day ', { clientAddress: '203.0.113.9' }), {
			outcome: 'unlocked',
			pass: { token: '1793000000.c2ln', expiresAt: new Date('2026-11-30T00:00:00Z') },
		})
		await svc.unlockStore('launch-day')
		await svc.unlockStore('launch-day', { clientAddress: '203.0.113.9, 198.51.100.7' })
		assert.deepEqual(sent, [
			['/api/store/password', 'POST', '{"password":"launch-day"}', '203.0.113.9', 'acme'],
			['/api/store/password', 'POST', '{"password":"launch-day"}', undefined, 'acme'],
			['/api/store/password', 'POST', '{"password":"launch-day"}', undefined, 'acme'],
		])
	} finally {
		m.setRequestHost(() => undefined)
		m.BaseService.setCredentials({ baseDomain: undefined })
	}
})

test('a password the engine refuses is wrong, throttled, open or unavailable, never a throw', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	let answer
	let requests = 0
	const svc = new m.StoreService(async () => {
		requests++
		return answer()
	})
	const refused = (status, code) => () => Response.json({ error: { code, message: 'No.' } }, { status })
	const unlock = (reply, typed = 'launch-day') => {
		answer = reply
		return svc.unlockStore(typed)
	}
	assert.deepEqual(await unlock(refused(422, 'invalid_password')), { outcome: 'wrong' })
	assert.deepEqual(await unlock(refused(429, 'too_many_requests')), { outcome: 'throttled' })
	assert.deepEqual(await unlock(refused(404, 'not_found')), { outcome: 'open' })
	assert.deepEqual(await unlock(refused(400, 'validation_failed')), { outcome: 'unavailable' })
	assert.deepEqual(await unlock(refused(500, 'internal')), { outcome: 'unavailable' })
	assert.deepEqual(
		await unlock(() => {
			throw new TypeError('fetch failed')
		}),
		{ outcome: 'unavailable' },
	)
	assert.deepEqual(
		await unlock(() => Response.json({ data: { token: '', expires_at: 'soon' } })),
		{ outcome: 'unavailable' },
		'a pass the engine did not fill in',
	)
	requests = 0
	assert.deepEqual(await unlock(refused(422, 'invalid_password'), '   '), { outcome: 'wrong' })
	assert.equal(requests, 0, "nothing typed spends none of the hour's tries")
})

test('a pass is checked without spending a try: the pass, null when refused, a throw when the engine cannot say', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	let answer
	const bodies = []
	const svc = new m.StoreService(async (url, init) => {
		bodies.push(init.body)
		return answer()
	})
	const refused = (status, code) => () => Response.json({ error: { code, message: 'No.' } }, { status })
	answer = () => Response.json({ data: { token: 't', expires_at: '2026-11-30T00:00:00Z' } })
	assert.deepEqual(await svc.checkStorePass('t'), { token: 't', expiresAt: new Date('2026-11-30T00:00:00Z') })
	assert.deepEqual(bodies, ['{"token":"t"}'])
	answer = refused(422, 'invalid_password')
	assert.equal(await svc.checkStorePass('t'), null, 'wrong, expired, or from before the password changed')
	answer = refused(404, 'not_found')
	assert.equal(await svc.checkStorePass('t'), null, 'the store is open, or closed without a password')
	answer = refused(500, 'internal')
	await assert.rejects(svc.checkStorePass('t'), (err) => err instanceof m.GoCommerceError && err.status === 500)
	bodies.length = 0
	assert.equal(await svc.checkStorePass(''), null)
	assert.deepEqual(bodies, [], 'no token, no request')
})

test('a listed product carries its hover picture second, so a card can swap to it', () => {
	const p = m.toProduct(product({ image_url: 'https://cdn.example/lead.jpg', hover_image_url: 'https://cdn.example/back.jpg', variants: [variant({ images: [], image: undefined })] }))
	assert.deepEqual(p.imageList, ['https://cdn.example/lead.jpg', 'https://cdn.example/back.jpg'])
	assert.equal(p.thumbnail, 'https://cdn.example/lead.jpg')
})

const cashfreeMethods = (currency) => async () =>
	Response.json({ data: { payment_methods: ['cod', 'cashfree'], methods: [{ code: 'cod', name: 'Cash on delivery' }, { code: 'cashfree', name: 'Cashfree' }], currency } })

test('Cashfree is offered under its own name on a rupee store, and not on any other', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.clearStoreCache()
	const { data } = await new m.PaymentMethodService(cashfreeMethods('INR')).list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.name, x.img]),
		[
			['COD', 'cod', 'Cash on delivery', '/payment/cod.svg'],
			['CASHFREE', 'cashfree', 'Cashfree', '/payment/card.svg'],
		],
	)
	m.clearStoreCache()
	const dollars = await new m.PaymentMethodService(cashfreeMethods('USD')).list({})
	assert.deepEqual(dollars.data.map((x) => x.code), ['COD'], 'the engine would refuse it only after creating the order')
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: undefined })
})

const cashfreeOrder = { id: 5, number: 'GC-5', access_token: 'tok', status: 'pending', payment_status: 'pending', payment_provider: 'cashfree', currency: 'INR', total: inr(115119), address: {}, created_at: '', updated_at: '' }

const cashfreeEngine = (payment, bodies = []) =>
	new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (path === '/api/checkout/cashfree') {
			bodies.push({ body: JSON.parse(init.body), key: init.headers['Idempotency-Key'] })
			return payment()
		}
		return Response.json({ data: [] })
	})

const withPhone = { ...shopper, phone: '+919800000000' }

test('checkoutCashfree answers in the names the storefront reads, with the store’s order number', async () => {
	quoteBrowser(withPhone)
	const bodies = []
	const svc = cashfreeEngine(
		() =>
			Response.json({
				data: {
					order: cashfreeOrder,
					payment: { kind: 'client_action', provider: 'cashfree', reference: 'GC-5-ab12', client_data: { payment_session_id: 'session_1', order_id: 'GC-5-ab12', environment: 'sandbox' } },
				},
			}),
		bodies,
	)
	try {
		const cf = await svc.checkoutCashfree({ cartId: 'cart_q', email: 'asha@example.com', origin: 'https://shop.test/' })
		assert.deepEqual(cf, { order_no: 'GC-5', payment_session_id: 'session_1', order_id: 'GC-5-ab12', environment: 'sandbox' })
		assert.equal(bodies[0].body.phone, '+919800000000')
		assert.equal(bodies[0].body.return_url, 'https://shop.test/checkout/success?cart_id=cart_q')
		assert.ok(bodies[0].key, 'an Idempotency-Key goes with it')

		await svc.checkoutCashfree({ cartId: 'cart_q', origin: 'http://localhost:5173' })
		assert.equal(bodies[1].body.return_url, undefined, 'only an https address is sent')

		assert.deepEqual(await svc.captureCashfreePayment({ order_no: 'GC-5' }), { order_no: 'GC-5', status: 'processing' }, 'never paid on its own say-so')
	} finally {
		leaveBrowser()
	}
})

test('PhonePe is offered on a rupee store, and checkoutPhonepe answers with its PayPage', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const methods = (currency) => async () =>
		Response.json({ data: { methods: [{ code: 'cod', name: 'Cash on delivery' }, { code: 'payu', name: 'PayU' }, { code: 'phonepe', name: 'PhonePe' }], currency } })
	m.clearStoreCache()
	const { data } = await new m.PaymentMethodService(methods('INR')).list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.redirects]),
		[
			['COD', 'cod', undefined],
			['PAYPAL', 'payu', undefined],
			['PHONEPE', 'phonepe', true],
		],
	)
	m.clearStoreCache()
	const dollars = await new m.PaymentMethodService(methods('USD')).list({})
	assert.ok(!dollars.data.some((x) => x.engineCode === 'phonepe'), 'the engine would refuse it only after creating the order')
	m.clearStoreCache()

	quoteBrowser(withPhone)
	const bodies = []
	const svc = new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (path === '/api/checkout/phonepe') {
			bodies.push(JSON.parse(init.body))
			return Response.json({
				data: {
					order: { ...cashfreeOrder, payment_provider: 'phonepe' },
					payment: { kind: 'redirect', provider: 'phonepe', reference: 'GC-5-ab12', client_data: { url: 'https://mercury.phonepe.test/pay/1', merchant_order_id: 'GC-5-ab12', environment: 'sandbox' } },
				},
			})
		}
		return Response.json({ data: [] })
	})
	try {
		const pp = await svc.checkoutPhonepe({ cartId: 'cart_q', email: 'asha@example.com', phone: '', origin: 'https://shop.test/' })
		assert.deepEqual(pp, { redirectUrl: 'https://mercury.phonepe.test/pay/1', redirect_url: 'https://mercury.phonepe.test/pay/1', order_no: 'GC-5' })
		assert.equal(bodies[0].return_url, 'https://shop.test/checkout/success?cart_id=cart_q')
		await assert.rejects(svc.checkoutPhonepe({ cartId: 'cart_q' }), { status: 400 })
		assert.equal(bodies.length, 1, 'no order is placed without a page to come back to')
	} finally {
		leaveBrowser()
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('the listed Cashfree method tells the SDK the mode of the session just opened', async () => {
	quoteBrowser(withPhone)
	const session = (environment) => () =>
		Response.json({ data: { order: cashfreeOrder, payment: { kind: 'client_action', provider: 'cashfree', client_data: { payment_session_id: 's', order_id: 'o', environment } } } })
	try {
		m.clearStoreCache()
		const { data } = await new m.PaymentMethodService(cashfreeMethods('INR')).list({})
		const listed = data.find((x) => x.code === 'CASHFREE')
		await cashfreeEngine(session('sandbox')).checkoutCashfree({ cartId: 'cart_q' })
		assert.equal(listed.isTest, true)
		await cashfreeEngine(session('production')).checkoutCashfree({ cartId: 'cart_q' })
		assert.equal(listed.isTest, false, 'the storefront opens anything but false as sandbox')
	} finally {
		m.clearStoreCache()
		leaveBrowser()
	}
})

test('Cashfree failures: no phone never reaches the engine, a refusal keeps its key, no session is an error', async () => {
	quoteBrowser(shopper)
	const bodies = []
	let answer = () => Response.json({ error: { code: 'internal_error', message: 'could not start payment with cashfree' } }, { status: 500 })
	const svc = cashfreeEngine(() => answer(), bodies)
	try {
		await assert.rejects(svc.checkoutCashfree({ cartId: 'cart_q' }), { status: 400, message: 'Add a phone number to pay with Cashfree.' })
		assert.equal(bodies.length, 0, 'no order was created to strand')
	} finally {
		leaveBrowser()
	}

	quoteBrowser(withPhone)
	try {
		await assert.rejects(svc.checkoutCashfree({ cartId: 'cart_q' }), { status: 500, message: 'could not start payment with cashfree' })
		await assert.rejects(svc.checkoutCashfree({ cartId: 'cart_q' }))
		assert.equal(bodies[1].key, bodies[0].key, 'the retry resumes the order the failure left')

		answer = () => Response.json({ data: { order: cashfreeOrder, payment: { kind: 'client_action', provider: 'cashfree', client_data: {} } } })
		await assert.rejects(svc.checkoutCashfree({ cartId: 'cart_q' }), { status: 502 })
	} finally {
		leaveBrowser()
	}
})

test('closing Cashfree’s window and paying again sends the first request under its key, and a paid order is not reopened', async () => {
	quoteBrowser(withPhone)
	const bodies = []
	const answer = (over = {}, session = 'session_1') =>
		Response.json({ data: { order: { ...cashfreeOrder, ...over }, payment: { kind: 'client_action', provider: 'cashfree', reference: 'GC-5-ab12', client_data: { payment_session_id: session, order_id: 'GC-5-ab12', environment: 'sandbox' } } } })
	let next = () => answer()
	const svc = cashfreeEngine(() => next(), bodies)
	try {
		svc.expectTotal({ cartId: 'cart_q', total: 1151.19 })
		await svc.checkoutCashfree({ cartId: 'cart_q' })

		// The quote is gone by now: nothing the page does may change what the engine hashes.
		svc.expectTotal({ cartId: 'cart_q', total: null })
		assert.equal(await svc.getQuote({ cartId: 'cart_q', method: 'CASHFREE' }), null, 'the cart is converted, so it is not asked')
		next = () => answer({ access_token: undefined }, 'session_2')
		const again = await svc.checkoutCashfree({ cartId: 'cart_q' })
		assert.equal(again.payment_session_id, 'session_2')
		assert.equal(bodies[1].key, bodies[0].key)
		assert.deepEqual(bodies[1].body, bodies[0].body)
		assert.equal(bodies[1].body.quoted_total_minor, 115119)

		next = () => answer({ access_token: undefined, payment_status: 'paid' })
		await assert.rejects(svc.checkoutCashfree({ cartId: 'cart_q' }), { status: 409, code: 'already_paid' })
		assert.equal(bodies[2].key, bodies[0].key)
	} finally {
		leaveBrowser()
	}
})

test('the shop assistant hides without the module, and draws cards from the engine in major units', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const seen = []
	const answer = (status, body) => async (url, init) => {
		seen.push({ url: String(url), init })
		return new Response(JSON.stringify(body), { status })
	}
	assert.equal(await new m.ShopAssistantService(answer(404, { error: { message: 'no' } })).enabled(), false)
	assert.equal(await new m.ShopAssistantService(answer(200, { data: { enabled: false } })).enabled(), false)
	assert.equal(await new m.ShopAssistantService(answer(200, { data: { enabled: true } })).enabled(), true)

	const svc = new m.ShopAssistantService(
		answer(200, {
			data: {
				reply: 'Let me look.',
				closest: true,
				handover: false,
				faqs: [{ id: 3, question: 'Q', answer: 'A' }],
				products: [
					{
						product_id: 7,
						slug: 'hoops',
						title: 'Hoops',
						image_url: 'https://cdn.example/h.jpg',
						price: money(150000, 'INR'),
						compare_at_price: money(200000, 'INR'),
						variant_id: 11,
					},
					{ product_id: 8, slug: 'studs', title: 'Studs', price: money(1000, 'JPY'), variant_id: null },
				],
			},
		}),
	)
	const out = await svc.turn([{ role: 'user', text: 'earrings' }])
	const last = seen.at(-1)
	assert.match(last.url, /\/x\/shop-assistant\/turn$/)
	assert.deepEqual(JSON.parse(last.init.body), { messages: [{ role: 'user', text: 'earrings' }] })
	assert.equal(out.closest, true)
	assert.deepEqual(out.products[0], {
		productId: 7,
		slug: 'hoops',
		title: 'Hoops',
		image: 'https://cdn.example/h.jpg',
		price: 1500,
		compareAtPrice: 2000,
		currency: 'INR',
		variantId: 11,
	})
	assert.equal(out.products[1].price, 1000, 'yen has no decimals')
	assert.equal(out.products[1].variantId, null)

	const limited = new m.ShopAssistantService(answer(429, { error: { message: 'Wait a little.', code: 'rate_limited' } }))
	await assert.rejects(limited.turn([{ role: 'user', text: 'x' }]), /Wait a little/)
})

// ---------------------------------------------------------------- gift cards (D250)

test('a gift card goes on the cart, is shown by its last four, and comes off again', async () => {
	const kept = {}
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: {
			getItem: (k) => (k === 'cart_id' ? 'cart1' : (kept[k] ?? null)),
			setItem: (k, v) => (kept[k] = v),
			removeItem: (k) => delete kept[k],
		},
	}
	globalThis.document = { cookie: '' }
	try {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
		const calls = []
		const svc = new m.CartService(async (url, init = {}) => {
			const u = new URL(String(url))
			calls.push([init.method ?? 'GET', u.pathname, init.body ? JSON.parse(init.body) : undefined])
			if (u.pathname.endsWith('/gift-card') && init.method === 'PUT') {
				return Response.json({ data: { last4: 'WXYZ', balance: money(50000, 'INR'), expires_at: null } })
			}
			if (u.pathname.endsWith('/gift-card')) return new Response(null, { status: 204 })
			return Response.json({ data: { id: 'cart1', status: 'open', currency: 'INR', line_items: [cartLine()], item_count: 1, subtotal: money(4900, 'INR') } })
		})
		const cart = await svc.applyGiftCard({ code: ' abcd-efgh ' })
		assert.deepEqual(calls[0], ['PUT', '/api/carts/cart1/gift-card', { code: 'abcd-efgh' }])
		assert.deepEqual(cart.giftCard, { last4: 'WXYZ', balance: 500, expiresAt: null })
		assert.ok(!JSON.stringify(kept).includes('abcd'), 'the code itself is not kept in the browser')

		const after = await svc.removeGiftCard()
		assert.ok(calls.some(([method, path]) => method === 'DELETE' && path === '/api/carts/cart1/gift-card'))
		assert.equal(after.giftCard, null)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

test('the engine’s refusal of a gift card reaches the shopper word for word', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
		const svc = new m.CartService(async () =>
			Response.json({ error: { code: 'bad_request', message: 'that gift card has expired' } }, { status: 400 }),
		)
		await assert.rejects(svc.applyGiftCard({ code: 'X' }), /that gift card has expired/)
	})
})

test('a quote and an order carry what the gift card paid, and the cards the order bought', () => {
	const q = m.toCheckoutQuote({
		subtotal: money(150000, 'INR'),
		shipping: money(0, 'INR'),
		discount: null,
		tax: money(0, 'INR'),
		tax_inclusive: true,
		payment_fee: money(0, 'INR'),
		gift_card: { last4: 'WXYZ', amount: money(50000, 'INR') },
		total: money(100000, 'INR'),
	})
	assert.deepEqual(q.giftCard, { last4: 'WXYZ', amount: 500 })
	assert.equal(q.total, 1000)
	assert.equal(m.toCheckoutQuote({ ...q, subtotal: money(1, 'INR'), shipping: money(0, 'INR'), tax: money(0, 'INR'), payment_fee: money(0, 'INR'), total: money(1, 'INR'), gift_card: null }).giftCard, null)

	const o = m.toOrder({
		id: 1, number: 'GC-1', status: 'confirmed', payment_status: 'paid', payment_provider: 'cod', currency: 'INR',
		subtotal: money(150000, 'INR'), shipping: money(0, 'INR'), discount: money(0, 'INR'), tax: money(0, 'INR'),
		tax_inclusive: true, total: money(100000, 'INR'), refunded: money(0, 'INR'), gift_card: money(50000, 'INR'),
		gift_cards: [{ code: 'ABCDEFGHJKLMNPQR', last4: 'NPQR', initial: money(100000, 'INR'), balance: money(100000, 'INR'), active: true }],
		email: 'a@example.com', address: { line1: '1 Way', city: 'Pune', postal_code: '411001', country: 'IN' },
		line_items: null, fulfillments: null, created_at: '2026-11-07T00:00:00Z', updated_at: '2026-11-07T00:00:00Z',
	})
	assert.equal(o.giftCardAmount, 500)
	assert.equal(o.total, 1000)
	assert.deepEqual(o.giftCards, [{ code: 'ABCDEFGHJKLMNPQR', last4: 'NPQR', initial: 1000, balance: 1000, active: true }])
})

test('a paid order lists its downloads, and a link is minted with the key this browser holds (D254)', async () => {
	const kept = { gocommerce_orders: JSON.stringify([{ number: 'GC-2', token: 'key-2', cartId: 'c' }]) }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const order = {
		id: 2, number: 'GC-2', status: 'delivered', payment_status: 'paid', payment_provider: 'razorpay', currency: 'INR',
		subtotal: { amount_minor: 49900, currency: 'INR' }, total: { amount_minor: 49900, currency: 'INR' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	}
	const asked = []
	try {
		const svc = new m.OrderService(async (url, init) => {
			const u = new URL(url)
			asked.push(`${init.method ?? 'GET'} ${u.pathname} token=${u.searchParams.get('token')}`)
			if (u.pathname === '/x/digital/orders/GC-2') {
				return Response.json({ data: { downloads: [{ id: 9, order_line_id: 1, title: 'Guide', filename: 'guide.pdf',
					size_bytes: 300000, downloads: 0, download_limit: 3, expires_at: null, status: 'ready' }] } })
			}
			if (u.pathname === '/x/digital/orders/GC-2/downloads/9') {
				return Response.json({ data: { url: '/x/digital/download/abc', expires_at: '2026-11-09T10:00:00Z' } }, { status: 201 })
			}
			if (u.pathname.startsWith('/x/invoices/')) return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
			return Response.json({ data: order })
		})
		const read = await svc.getOrder('GC-2')
		assert.deepEqual(read.downloads, [{ id: '9', title: 'Guide', filename: 'guide.pdf', size: 300000, lineId: '1', downloads: 0, used: 0, limit: 3, expiresAt: null, status: 'ready' }])
		const link = await svc.downloadLink({ orderNo: 'GC-2', id: '9' })
		assert.equal(new URL(link.url).origin + new URL(link.url).pathname, 'http://engine.test/x/digital/download/abc')
		assert.ok(asked.includes('POST /x/digital/orders/GC-2/downloads/9 token=key-2'), asked.join('\n'))
		await assert.rejects(svc.downloadLink({ orderNo: 'GC-9', id: '9' }), /Open this order again/)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

// ---------------------------------------------------------------- the return offer on an order this browser placed (D335)

test('a signed-in shopper opening an order this browser placed still gets its return offer', async () => {
	// The engine's guest read (/api/orders/{n}?token=) never carries `replacement`: only the account's
	// read does. A shopper who places an order on their phone and opens it there later, signed in,
	// was read through the kept token and so never saw "Request a return" (Suyaki, 18 Dec 2026).
	const kept = { gocommerce_orders: JSON.stringify([{ number: 'GC-7', token: 'key-7', cartId: 'c' }]), gocommerce_token: 'session-1' }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const order = {
		id: 7, number: 'GC-7', status: 'delivered', payment_status: 'paid', payment_provider: 'cod', currency: 'INR',
		subtotal: { amount_minor: 49900, currency: 'INR' }, total: { amount_minor: 49900, currency: 'INR' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	}
	const offer = { open_until: '2026-12-25T10:00:00Z', photo_required: true, replacement_only: false, max_photos: 5,
		requests: [], reasons: ['Damaged'], return_reasons: ['Damaged'] }
	const run = async (account) => {
		const asked = []
		const svc = new m.OrderService(async (url, init) => {
			const u = new URL(url)
			asked.push(`${u.pathname} auth=${new Headers(init?.headers).get('authorization') ?? ''}`)
			if (u.pathname === '/x/identity/me/orders/GC-7') return account()
			if (u.pathname.startsWith('/x/')) return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
			return Response.json({ data: order })
		})
		return { asked, read: await svc.getOrder('GC-7') }
	}
	try {
		const mine = await run(() => Response.json({ data: { ...order, replacement: offer } }))
		assert.equal(mine.read.replacement?.openUntil, '2026-12-25T10:00:00Z', mine.asked.join('\n'))
		assert.equal(mine.read.replacement?.photoRequired, true)
		assert.ok(mine.asked.includes('/x/identity/me/orders/GC-7 auth=Bearer session-1'), mine.asked.join('\n'))

		// An order this account does not hold (another shopper signed in on the same browser): the
		// token's copy, as before, with no offer.
		const theirs = await run(() => Response.json({ error: { code: 'not_found', message: 'order not found' } }, { status: 404 }))
		assert.equal(theirs.read.orderNo, 'GC-7')
		assert.equal(theirs.read.replacement ?? null, null)

		// Signed out: the account is not asked at all.
		delete kept.gocommerce_token
		const guest = await run(() => assert.fail('a signed-out read must not ask the account'))
		assert.equal(guest.read.orderNo, 'GC-7')
		assert.ok(!guest.asked.some((a) => a.startsWith('/x/identity/')), guest.asked.join('\n'))
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

// ---------------------------------------------------------------- only the published layouts are asked for (GoCommerce #367)

test('a layout the theme does not list is not asked for, and a preview still is', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://pages.test' })
	const seen = []
	const svc = new m.LayoutService(async (url) => {
		seen.push(url)
		if (url.includes('/x/layouts/theme')) return Response.json({ data: { settings: {}, pages: ['home', 'footer'] } })
		return Response.json({ data: { page: 'footer', theme: 'default', sections: [] } })
	})
	assert.equal(await svc.getProductLayout(), null, 'no product template published: none asked for')
	assert.equal(await svc.getHeader(), null)
	assert.ok(await svc.getPageLayout('footer'), 'a published page is still read')
	await svc.getProductLayout({ preview: 'k3y' })
	assert.deepEqual(
		seen.map((u) => u.replace('http://pages.test', '')),
		['/x/layouts/theme', '/x/layouts/footer', '/x/layouts/product?preview=k3y'],
		'one theme read for all of them, and only the published page and the preview asked for',
	)
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
})

test("a cart's cross-sells ask for their product by id", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://xsell.test' })
	const seen = []
	const svc = new m.CartService(async (url) => {
		seen.push(url.replace('http://xsell.test', ''))
		if (url.includes('/cross-sells')) return Response.json({ data: [] })
		if (/\/api\/carts\/[^/?]+$/.test(url)) return Response.json({ data: { id: 'c1', line_items: [{ id: 1, product_id: 257 }] } })
		if (url.endsWith('/api/products/257')) return Response.json({ data: { id: 257, slug: 'satin-saree', title: 'Saree', variants: [] } })
		return Response.json({ data: [], meta: { total: 0 } })
	})
	await svc.listCrossSells({ cartId: 'c1' }).catch(() => [])
	assert.ok(seen.includes('/api/products/257'), 'asked by id')
	assert.ok(!seen.some((u) => u.startsWith('/api/products/slug/257')), 'never through the slug route first')
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
})

test('a kept delivery choice is priced again from the engine each time the bag is read', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const store = {
		gocommerce_cart_tok: JSON.stringify({
			shippingAddress: { country: 'IN', state: 'Odisha' },
			shippingRateId: '266',
			// Kept when the bag was small, or the store priced in dollars: 700 minor read as ₹7.
			shippingRate: { id: '266', name: 'Standard', minor: 700, currency: 'USD' },
		}),
	}
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => (store[k] = v), removeItem: (k) => delete store[k] },
	}
	globalThis.document = { cookie: '' }
	let offered = [{ rate_id: 266, name: 'Standard', price: money(0, 'INR'), zone_id: 1 }]
	const svc = new m.CartService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/checkout/rates') return Response.json({ data: { currency: 'INR', rates: offered } })
		if (u.pathname === '/api/carts/tok') {
			return Response.json({
				data: {
					id: 'tok', status: 'open', currency: 'INR', item_count: 1, subtotal: money(229900, 'INR'),
					line_items: [{ id: 1, product_id: 7, variant_id: 11, title: 'Kurta', quantity: 1, unit_price: money(229900, 'INR'), total: money(229900, 'INR') }],
				},
			})
		}
		return Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 })
	})
	try {
		const cart = await svc.getCartByCartId('tok')
		assert.equal(cart.shippingCharges, 0)
		assert.equal(cart.total, 2299)
		assert.equal(JSON.parse(store.gocommerce_cart_tok).shippingRate.currency, 'INR')

		// A rate the address is no longer offered is dropped, so the shopper chooses again.
		offered = []
		const again = await svc.getCartByCartId('tok')
		assert.equal(again.shippingRateId, null)
		assert.equal(again.shippingCharges, 0)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

test('delivery options carry the shared pin, so local delivery priced by distance can be offered', () => {
	assert.deepEqual(m.pinQuery({ lat: 20.2961, lng: 85.8245 }), { lat: 20.2961, lng: 85.8245 })
	assert.deepEqual(m.pinQuery({ lat: 20.2961 }), {})
	assert.deepEqual(m.pinQuery(null), {})
})

test('delivery options are asked for with the address PIN code, so a zone limited to PIN codes matches', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const store = {
		gocommerce_cart_pin: JSON.stringify({ shippingAddress: { countryCode: 'IN', state: 'Madhya Pradesh', zip: ' 473001 ' }, shippingRateId: '9', shippingRate: { id: '9', name: 'Local', minor: 0, currency: 'INR' } }),
	}
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => (store[k] = v), removeItem: (k) => delete store[k] },
	}
	globalThis.document = { cookie: '' }
	const asked = []
	const fetcher = async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/checkout/rates') {
			asked.push(init?.method === 'POST' ? JSON.parse(init.body) : Object.fromEntries(u.searchParams))
			return Response.json({ data: { currency: 'INR', rates: [{ rate_id: 9, name: 'Local', price: money(0, 'INR'), zone_id: 1 }] } })
		}
		if (u.pathname === '/api/carts/pin') {
			return Response.json({ data: { id: 'pin', status: 'open', currency: 'INR', item_count: 1, subtotal: money(5000, 'INR'),
				line_items: [{ id: 1, product_id: 7, variant_id: 11, title: 'Kurta', quantity: 1, unit_price: money(5000, 'INR'), total: money(5000, 'INR') }] } })
		}
		return Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 })
	}
	try {
		const { data } = await new m.CheckoutService(fetcher).getShippingRates({ cartId: 'pin' })
		assert.equal(data.length, 1)
		await new m.CartService(fetcher).getCartByCartId('pin')
		assert.ok(asked.length >= 2, 'both the options list and the kept choice asked')
		for (const q of asked) {
			assert.equal(q.postcode, '473001')
			assert.equal(q.state, 'Madhya Pradesh')
			assert.equal(q.country, 'IN')
		}
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

// Part-paid cash on delivery (GoCommerce D297).

test('part-paid cash on delivery is listed with its advance, least total and refund note, in rupees', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	m.clearStoreCache()
	const note = 'The advance is refunded in full if the order is cancelled, refused at delivery or returned.'
	const { data } = await new m.PaymentMethodService(async () =>
		Response.json({
			data: {
				payment_methods: ['cod', 'cod_partial', 'razorpay'],
				methods: [
					{ code: 'cod', name: 'Cash on delivery', fee: inr(4000) },
					{ code: 'cod_partial', name: 'Pay part now, rest in cash on delivery', fee: inr(2000), advance: inr(9900), min_total: inr(19800), refund_note: note },
					{ code: 'razorpay', name: 'Razorpay' },
				],
				currency: 'INR',
			},
		}),
	).list({})
	const part = data.find((x) => x.engineCode === 'cod_partial')
	assert.deepEqual(
		[part.code, part.name, part.img, part.fee, part.advance, part.minTotal, part.refundNote],
		['COD_PARTIAL', 'Pay part now, rest in cash on delivery', '/payment/cod.svg', 20, 99, 198, note],
	)
	assert.equal(data.find((x) => x.code === 'COD').advance, undefined, 'only the part-paid method has an advance')
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: undefined })
})

test('a part-paid quote and order carry the split; an unavailable basket is checkout’s own 422', async () => {
	const split = { pay_now: inr(9900), pay_on_delivery: inr(115219), gateway: 'razorpay', advance_paid: false, refund_note: 'Refunded in full.' }
	assert.deepEqual(
		m.toCheckoutQuote({ subtotal: inr(100000), shipping: inr(0), tax: inr(0), tax_inclusive: true, payment_fee: inr(0), total: inr(125119), partial_cod: split }).partialCod,
		{ payNow: 99, payOnDelivery: 1152.19, refundNote: 'Refunded in full.', gateway: 'razorpay', advancePaid: false, advancePaidAt: null },
	)
	const o = m.toOrder({ ...cashfreeOrder, payment_provider: 'cod_partial', partial_cod: { ...split, advance_paid: true, advance_paid_at: '2026-11-22T10:00:00Z' } })
	assert.equal(o.paymentMethod, 'COD_PARTIAL')
	assert.equal(o.paymentStatus, m.toOrder(cashfreeOrder).paymentStatus, 'payment_status stays pending while the cash is due')
	assert.deepEqual([o.partialCod.advancePaid, o.partialCod.advancePaidAt, o.partialCod.payNow], [true, '2026-11-22T10:00:00Z', 99])
	assert.equal(m.toOrder(cashfreeOrder).partialCod, null)

	quoteBrowser(shopper)
	const asked = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		asked.push(init?.method === 'POST' ? JSON.parse(init.body).method : u.searchParams.get('method'))
		return Response.json(
			{ error: { code: 'partial_cod_unavailable', message: 'part payment with cash on delivery is offered on orders of at least 19800; this one is 9000' } },
			{ status: 422 },
		)
	})
	try {
		await assert.rejects(svc.getQuote({ method: 'COD_PARTIAL' }), (err) => err.status === 422 && err.code === 'partial_cod_unavailable')
		assert.deepEqual(asked, ['cod_partial'])
	} finally {
		leaveBrowser()
	}
})

test('checkoutCodPartial opens the gateway the engine names, for the advance', async () => {
	quoteBrowser(withPhone)
	const bodies = []
	let clientData
	const svc = new m.CheckoutService(async (url, init) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (path === '/api/checkout') return Response.json({ data: { methods: [{ code: 'razorpay', name: 'Razorpay' }], currency: 'INR' } })
		if (path === '/api/checkout/cod_partial') {
			bodies.push(JSON.parse(init.body))
			const order = { ...cashfreeOrder, payment_provider: 'cod_partial' }
			return Response.json({ data: { order, payment: { kind: 'client_action', provider: 'cod_partial', reference: 'ref_1', client_data: clientData } } })
		}
		return Response.json({ data: [] })
	})
	try {
		clientData = { gateway: 'razorpay', razorpay_order_id: 'order_rp1', key_id: 'rzp_test', amount: '9900', currency: 'INR' }
		assert.deepEqual(await svc.checkoutCodPartial({ cartId: 'cart_q', origin: 'https://shop.test' }), {
			gateway: 'razorpay',
			order_no: 'GC-5',
			id: 'order_rp1',
			key_id: 'rzp_test',
			amount: 9900,
			currency: 'INR',
		})
		assert.equal(bodies[0].return_url, 'https://shop.test/checkout/success?cart_id=cart_q')

		clientData = { gateway: 'cashfree', payment_session_id: 'session_1', order_id: 'GC-5-ab12', environment: 'sandbox' }
		assert.deepEqual(await svc.checkoutCodPartial({ cartId: 'cart_q' }), {
			gateway: 'cashfree',
			order_no: 'GC-5',
			payment_session_id: 'session_1',
			order_id: 'GC-5-ab12',
			environment: 'sandbox',
		})

		clientData = { gateway: 'stripe', client_secret: 'x' }
		await assert.rejects(svc.checkoutCodPartial({ cartId: 'cart_q' }), /did not open/, 'a gateway with no flow here is an error, not a silent order')
	} finally {
		leaveBrowser()
	}
})

test('a store with Razorpay Hosted Checkout on still takes payment: its redirect answer opens the modal', async () => {
	quoteBrowser(withPhone)
	let payment
	const svc = new m.CheckoutService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (path === '/api/checkout') return Response.json({ data: { methods: [{ code: 'razorpay', name: 'Razorpay' }], currency: 'INR' } })
		if (path === '/api/checkout/razorpay' || path === '/api/checkout/cod_partial') {
			return Response.json({ data: { order: { ...cashfreeOrder, payment_provider: 'razorpay' }, payment } })
		}
		return Response.json({ data: [] })
	})
	try {
		const hosted = { razorpay_order_id: 'order_h1', key_id: 'rzp_test', amount: '9900', currency: 'INR', callback_url: 'https://shop.test/back' }
		payment = { kind: 'redirect', provider: 'razorpay', reference: 'order_h1', client_data: hosted }
		assert.deepEqual(await svc.checkoutRazorpay({ cartId: 'cart_q' }), { order_no: 'GC-5', id: 'order_h1', key_id: 'rzp_test', amount: 9900, currency: 'INR' })

		payment = { kind: 'redirect', provider: 'cod_partial', reference: 'order_h1', client_data: { ...hosted, gateway: 'razorpay' } }
		assert.equal((await svc.checkoutCodPartial({ cartId: 'cart_q' })).id, 'order_h1', 'the part-paid advance opens the same way')

		payment = { kind: 'redirect', provider: 'razorpay', reference: 'x', client_data: {} }
		await assert.rejects(svc.checkoutRazorpay({ cartId: 'cart_q' }), /own page/, 'a redirect with no Razorpay order is still refused')
	} finally {
		leaveBrowser()
	}
})

test('a part-paid order is checked at the gateway that took its advance, until the advance is in', async () => {
	const kept = { gocommerce_orders: JSON.stringify([{ number: 'GC-1', token: 't', cartId: 'c', reference: 'cf_1' }]) }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const run = async (advancePaid, answer) => {
		const seen = []
		let paid = advancePaid
		const svc = new m.OrderService(async (url, init) => {
			seen.push(`${init.method ?? 'GET'} ${url.replace('http://engine.test', '').split('?')[0]}`)
			if (init.method === 'POST') {
				paid = answer
				return Response.json({ data: { order: 'GC-1', payment_status: 'pending', advance_paid: String(answer) } })
			}
			if (url.includes('/x/')) return Response.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 })
			const partial_cod = { pay_now: inr(9900), pay_on_delivery: inr(105219), gateway: 'cashfree', advance_paid: paid, refund_note: '' }
			return Response.json({ data: { ...cashfreeOrder, number: 'GC-1', payment_provider: 'cod_partial', partial_cod } })
		})
		return { seen, read: await svc.getOrder('GC-1') }
	}
	const GET = 'GET /api/orders/GC-1'
	try {
		let r = await run(false, true)
		assert.deepEqual(r.seen.slice(0, 3), [GET, 'POST /x/payments-cashfree/orders/cf_1/verify', GET], 'an advance that arrived is read again')
		assert.equal(r.read.partialCod.advancePaid, true)
		r = await run(true)
		assert.equal(r.seen.includes('POST /x/payments-cashfree/orders/cf_1/verify'), false, 'nothing is left to check online')
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a replacement request goes as the signed-in shopper, photos and all, and reads back mapped (D335)', async () => {
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: { getItem: () => 'tok', setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const request = {
		id: 4, kind: 'replacement', status: 'approved', lines: [{ order_line_id: 31, quantity: 1, title: 'Lamp' }],
		description: 'Cracked', photos: ['/media/stores/s1/ab.jpg'], pickup_status: 'booked', pickup_note: 'AWB1',
		replacement_order_number: 'GC-000071', created_at: '2026-11-25T10:00:00Z',
	}
	try {
		let sent
		const svc = new m.OrderService(async (url, init) => {
			sent = { url, init }
			return Response.json({ data: request }, { status: 201 })
		})
		const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
		const got = await svc.requestReplacement({ orderNo: 'GC-000070', lines: [{ lineId: '31', qty: 1 }], description: ' Cracked ', photos: [photo] })
		assert.equal(sent.url, 'http://engine.test/x/identity/me/orders/GC-000070/replacements')
		assert.equal(sent.init.headers.Authorization, 'Bearer tok')
		assert.equal(sent.init.headers['Content-Type'], undefined, 'fetch writes the multipart boundary itself')
		assert.equal(sent.init.body.get('lines'), '[{"order_line_id":31,"quantity":1}]')
		assert.equal(sent.init.body.get('description'), 'Cracked')
		assert.equal(sent.init.body.getAll('photos').length, 1)
		assert.deepEqual(got.lines, [{ lineId: '31', qty: 1, title: 'Lamp', exchangeLabel: null }])
		assert.deepEqual(got.photos, ['http://engine.test/media/stores/s1/ab.jpg'])
		assert.equal(got.replacementOrderNo, 'GC-000071')

		const offer = m.toReplacementOffer({ open_until: '2026-12-01T00:00:00Z', photo_required: true, replacement_only: true, max_photos: 5, requests: [request] })
		assert.equal(offer.openUntil, '2026-12-01T00:00:00Z')
		assert.equal(offer.requests[0].status, 'approved')
		assert.equal(m.toReplacementOffer(null), null)
		assert.deepEqual(offer.exchange, {}, 'a store that takes no exchanges offers none')

		// An exchange (D383): the choices per line, and the chosen variant sent with the line.
		const ex = m.toReplacementOffer({ open_until: null, max_photos: 5, requests: [], exchange: { 31: [{ variant_id: 8, label: 'M' }] } })
		assert.deepEqual(ex.exchange, { 31: [{ variantId: '8', label: 'M' }] })
		await svc.requestReplacement({ orderNo: 'GC-000070', kind: 'exchange', lines: [{ lineId: '31', qty: 1, variantId: '8' }], description: 'Too small' })
		assert.equal(sent.init.body.get('kind'), 'exchange')
		assert.equal(sent.init.body.get('lines'), '[{"order_line_id":31,"quantity":1,"exchange_variant_id":8}]')
		assert.equal(m.toReplacementRequest({ ...request, kind: 'exchange', lines: [{ order_line_id: 31, quantity: 1, title: 'Lamp', exchange_label: 'M' }] }).lines[0].exchangeLabel, 'M')

		// The store's reasons (D501): offered on the order, the chosen one sent and read back.
		assert.deepEqual(m.toReplacementOffer({ open_until: null, max_photos: 5, requests: [], reasons: ['Damaged', 'Wrong item'] }).reasons, ['Damaged', 'Wrong item'])
		assert.deepEqual(offer.reasons, [], 'a store with no list asks for no reason')
		await svc.requestReplacement({ orderNo: 'GC-000070', lines: [{ lineId: '31', qty: 1 }], description: 'Cracked', policyReason: ' Damaged ' })
		assert.equal(sent.init.body.get('policy_reason'), 'Damaged')
		assert.equal(m.toReplacementRequest({ ...request, policy_reason: 'Damaged' }).policyReason, 'Damaged')
		assert.equal(got.policyReason, null)
		// A return reads as returned once the store records it back (D355).
		assert.equal(got.returned, false)
		assert.equal(m.toReplacementRequest({ ...request, kind: 'return', return_id: 9 }).returned, true)

		// D594: where a return has got to, and what came back, to follow from My Orders.
		const back = m.toReplacementRequest({
			...request, kind: 'return', return_id: 9, stage: 'refunded',
			returned_at: '2026-12-05T10:00:00Z', return_refunded: inr(150000),
		})
		assert.equal(back.stage, 'refunded')
		assert.equal(back.returnedAt, '2026-12-05T10:00:00Z')
		assert.equal(back.returnRefunded, 1500)
		assert.equal(got.stage, 'approved')
		assert.equal(got.returnRefunded, null)
		// An engine before D594 sends no stage: it is read from the status and the recorded return.
		assert.equal(m.toReplacementRequest({ ...request, status: 'pending', stage: undefined }).stage, 'requested')
		assert.equal(m.toReplacementRequest({ ...request, kind: 'return', return_id: 9 }).stage, 'received')
		assert.equal(m.toReplacementRequest({ ...request, status: 'rejected' }).stage, 'rejected')
		assert.deepEqual(m.toReplacementOffer({ open_until: null, max_photos: 5, requests: [], return_reasons: ['Does not fit'] }).returnReasons, ['Does not fit'])
		assert.deepEqual(offer.returnReasons, [], 'a store that takes no returns offers no reasons for one')
		// D602: a store that takes returns only says so; an engine before it reads as not.
		assert.equal(m.toReplacementOffer({ open_until: null, max_photos: 5, requests: [], returns_only: true }).returnsOnly, true)
		assert.equal(offer.returnsOnly, false)
		// A return that names its reason sends no note.
		await svc.requestReplacement({ orderNo: 'GC-000070', kind: 'return', lines: [{ lineId: '31', qty: 1 }], policyReason: 'Does not fit' })
		assert.equal(sent.init.body.get('description'), '')
		assert.equal(sent.init.body.get('kind'), 'return')
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('signing up asks the engine to send the confirmation email, and a refusal never fails the signup', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	for (const verifyStatus of [202, 500]) {
		freshBrowser()
		const calls = []
		const fetch = async (url, init = {}) => {
			const path = new URL(String(url)).pathname
			calls.push({ path, auth: new Headers(init.headers).get('authorization') })
			if (path === '/x/identity/register') {
				const record = { id: 9, email: 'ada@example.com', name: 'Ada', welcome_code: 'WELCOME10K7Q2MX' }
				return Response.json({ data: { token: 'sess_1', expires_at: '2099-01-01T00:00:00Z', record } }, { status: 201 })
			}
			if (path === '/x/identity/me/email-verification') {
				return verifyStatus === 202
					? Response.json({ data: { accepted: true } }, { status: 202 })
					: Response.json({ error: { code: 'internal', message: 'email is not set up' } }, { status: 500 })
			}
			return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
		}
		const me = await new m.UserService(fetch).signup({ email: 'ada@example.com', password: 'pw-long-enough' })
		assert.equal(me?.email, 'ada@example.com', `signed up (verification answered ${verifyStatus})`)
		assert.equal(me?.welcomeCode, 'WELCOME10K7Q2MX', 'the new account’s sign-up coupon (D467) reaches the page that signed up')
		assert.ok(!decodeURIComponent(document.cookie).includes('WELCOME10K7Q2MX'), 'and stays out of the me cookie')
		const ask = calls.find((c) => c.path === '/x/identity/me/email-verification')
		assert.ok(ask, 'the confirmation email was asked for')
		assert.equal(ask.auth, 'Bearer sess_1', 'as the new account')
		assert.ok(calls.findIndex((c) => c.path === '/x/identity/register') < calls.indexOf(ask), 'after the account exists')
	}
})

test("the home page's SEO from Store settings reaches theme content, over the static record's, and none leaves it alone", async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', theme: { name: 'noor', content: { description: 'Footer copy', seoTitle: 'Static title' } } }))
	let profile = { name: '', email: '', phone: '', home_seo: { title: 'Silver rings', description: 'Made in Pune.', image: '/media/s1/share.jpg' } }
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/store') return Response.json({ data: profile })
		return Response.json({ data: [] })
	})
	const store = await svc.getStoreByIdOrDomain()
	assert.equal(store.theme.name, 'noor')
	assert.deepEqual(store.theme.content, {
		description: 'Footer copy',
		seoTitle: 'Silver rings',
		seoDescription: 'Made in Pune.',
		seoImage: 'http://engine.test/media/s1/share.jpg',
	})

	// Blank, or an engine from before it, keeps the static theme as it was.
	m.clearStoreCache()
	profile = { name: '', email: '', phone: '', home_seo: { title: '', description: '', image: '' } }
	const plain = await svc.getStoreByIdOrDomain()
	assert.deepEqual(plain.theme.content, { description: 'Footer copy', seoTitle: 'Static title' })
})

test("a content page's sharing image is its own metaImage, on the engine's origin, and null without one", () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	const page = (seo) => ({ id: 3, slug: 'about-us', title: 'About', body: '<p>x</p>', status: 'published', language: 'en', seo, created_at: '', updated_at: '' })
	assert.equal(m.toCmsPage(page({ image: '/media/s1/about.jpg' })).metaImage, 'http://engine.test/media/s1/about.jpg')
	assert.equal(m.toCmsPage(page({ image: 'https://cdn.example/a.jpg' })).metaImage, 'https://cdn.example/a.jpg')
	assert.equal(m.toCmsPage(page({ title: 'T' })).metaImage, null)
	assert.equal(m.toCmsPage(page(undefined)).metaImage, null)
})

test('the shopper’s note is kept on the engine’s cart and read back off the order (D345)', async () => {
	freshBrowser()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const puts = []
	const kept = cart({ id: 'c1', note: '' })
	const fetch = async (url, init = {}) => {
		const path = new URL(String(url)).pathname
		const body = init.body ? JSON.parse(init.body) : {}
		if (init.method === 'PUT' && path === '/api/carts/c1/note') {
			puts.push(body)
			kept.note = body.note.trim()
			return Response.json({ data: kept })
		}
		if (path === '/api/carts/c1') return Response.json({ data: kept })
		return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
	}
	const note = 'Gift <script>x</script> 🎁 GSTIN 21ABCDE1234F1Z5'

	assert.deepEqual(await new m.CheckoutService(fetch).setNote({ cartId: 'c1', note: `  ${note}\n` }), { note })
	assert.deepEqual(puts.at(-1), { note }, 'sent trimmed')

	const bag = await new m.CartService(fetch).updateCart2({ cartId: 'c1', note: null })
	assert.deepEqual(puts.at(-1), { note: '' }, 'null clears it')
	assert.equal(bag.note, '')
	await new m.CartService(fetch).updateCart2({ cartId: 'c1', note: 'Near the temple' })
	assert.equal((await new m.CartService(fetch).getCartByCartId('c1')).note, 'Near the temple')
	const before = puts.length
	await new m.CartService(fetch).updateCart2({ cartId: 'c1', phone: '+919876543210' })
	assert.equal(puts.length, before, 'an address save without a note leaves it alone')

	const order = (over) =>
		m.toOrder({
			id: 1, number: 'GC-1', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR',
			subtotal: money(100, 'INR'), shipping: money(0, 'INR'), discount: money(0, 'INR'), tax: money(0, 'INR'),
			tax_inclusive: true, total: money(100, 'INR'), refunded: money(0, 'INR'), email: 'a@example.com',
			address: { line1: '1 Way', city: 'Pune', postal_code: '411001', country: 'IN' },
			line_items: null, fulfillments: null, created_at: '', updated_at: '', ...over,
		})
	assert.equal(order({ customer_note: note }).note, note, 'as typed: the page renders it as text')
	assert.equal(order({}).note, null, 'none, or an engine before D345')
})

test('a pre-order ships-from day reaches the variant, the bag line and the order line (D356)', () => {
	const v = m.toProduct(product({ variants: [variant({ ships_from: '2026-12-18' })] })).variants[0]
	assert.equal(v.shipsFrom, '2026-12-18')
	assert.equal(m.toProduct(product()).variants[0].shipsFrom, null, 'an engine before D356, or no date, is null')
	assert.equal(m.toCartLine(cartLine({ ships_from: '2026-12-18' })).shipsFrom, '2026-12-18')
	assert.equal(m.toCartLine(cartLine()).shipsFrom, null)
	const o = m.toOrder({
		id: 1, number: 'GC-000001', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod',
		currency: 'INR', subtotal: money(100, 'INR'), shipping: money(0, 'INR'), discount: money(0, 'INR'),
		tax: money(0, 'INR'), tax_inclusive: true, total: money(100, 'INR'), refunded: money(0, 'INR'),
		email: 'a@example.com', address: { name: 'A B', line1: '1', city: 'Pune', postal_code: '411001', country: 'IN' },
		line_items: [{ id: 5, sku: 'S', title: 'T', quantity: 1, shipped_quantity: 0, unit_price: money(100, 'INR'), total: money(100, 'INR'), ships_from: '2026-12-18' }],
		fulfillments: null, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
	})
	assert.equal(o.lineItems[0].shipsFrom, '2026-12-18')
})

// connect.sid carries the session token, so a storefront can check it with the engine
// (svelte-commerce's sign-in wall); signing out still clears it.
test('connect.sid holds the session token after sign-in, Secure only on https, and goes on sign-out', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const browser = (protocol) => {
		const local = {}
		const jar = new Map()
		const lines = []
		globalThis.window = {
			location: { origin: `${protocol}//storefront.test`, hostname: 'storefront.test', protocol },
			localStorage: {
				getItem: (k) => local[k] ?? null,
				setItem: (k, v) => void (local[k] = String(v)),
				removeItem: (k) => void delete local[k],
			},
		}
		globalThis.document = {
			get cookie() {
				return [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
			},
			set cookie(line) {
				lines.push(line)
				const [pair, ...attrs] = line.split(';')
				const at = pair.indexOf('=')
				const name = pair.slice(0, at).trim()
				if (attrs.some((a) => /expires=Thu, 01 Jan 1970/i.test(a))) jar.delete(name)
				else jar.set(name, pair.slice(at + 1).trim())
			},
		}
		return { local, jar, sidLine: () => lines.filter((l) => l.startsWith('connect.sid=')).at(-1) }
	}
	const engine = async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/x/identity/login')
			return Response.json({ data: { token: 'sess_A1', expires_at: '2099-01-01T00:00:00Z', record: { id: 9, email: 'ada@example.com', name: 'Ada' } } })
		if (path === '/x/identity/logout') return new Response(null, { status: 204 })
		return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
	}
	const users = () => new m.UserService(engine)
	try {
		const http = browser('http:')
		await users().login({ email: 'ada@example.com', password: 'pw' })
		assert.equal(http.jar.get('connect.sid'), 'sess_A1', 'the token, not a marker')
		assert.equal(http.local.gocommerce_token, 'sess_A1', 'localStorage still holds it')
		assert.match(http.sidLine(), /; path=\/;/)
		assert.match(http.sidLine(), /; samesite=lax/)
		assert.doesNotMatch(http.sidLine(), /secure/i, 'no Secure on http, or the browser drops the cookie')

		await users().logout()
		assert.ok(!http.jar.has('connect.sid'), 'signing out clears it')
		assert.ok(!http.jar.has('me'))
		assert.equal(http.local.gocommerce_token, undefined)

		const https = browser('https:')
		await users().login({ email: 'ada@example.com', password: 'pw' })
		assert.equal(https.jar.get('connect.sid'), 'sess_A1')
		assert.match(https.sidLine(), /; samesite=lax; secure$/)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

// ---------------------------------------------------------------- 0.57.2: reviews from phone accounts

test('a shopper signed in by phone, with no email, reviews with their session', async () => {
	const me = { userId: '9', email: '', phone: '+919876543210', firstName: '', lastName: '' }
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: { getItem: (k) => (k === 'gocommerce_token' ? 'sess_phone' : null), setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: `me=${encodeURIComponent(JSON.stringify(me))}` }
	try {
		let sent
		const svc = new m.ProductService(async (url, init) => {
			sent = { url, auth: init.headers.Authorization, body: JSON.parse(init.body) }
			return Response.json({ data: { status: 'pending', verified: true } }, { status: 201 })
		})
		await svc.addReview({ productId: '7', rating: 5, review: 'Lovely.' })
		assert.match(sent.url, /\/x\/reviews$/)
		assert.equal(sent.auth, 'Bearer sess_phone', 'the engine signs the review with the account')
		assert.equal(sent.body.email, '', 'no email is made up')

		// Signed out: asked to sign in, and nothing is sent.
		globalThis.window.localStorage.getItem = () => null
		globalThis.document.cookie = ''
		sent = undefined
		await assert.rejects(svc.addReview({ productId: '7', rating: 5, review: 'x' }), /sign in/)
		assert.equal(sent, undefined)
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

// ---------------------------------------------------------------- 0.57.3: pictures on a shipment

test("a shipment's items carry the picture of the order line they came from", () => {
	const o = m.toOrder({
		id: 3, number: 'GC-000003', status: 'shipped', payment_status: 'paid', payment_provider: 'cod', currency: 'INR',
		subtotal: money(60000, 'INR'), shipping: money(0, 'INR'), discount: money(0, 'INR'), tax: money(0, 'INR'),
		total: money(65000, 'INR'), refunded: money(0, 'INR'), email: 'a@example.com',
		address: { name: 'A Buyer', line1: '1 Way', city: 'Pune', postal_code: '411001', country: 'IN' },
		line_items: [
			{ id: 41, product_id: 9, variant_id: 90, sku: 'PICKLE-200', title: 'Mango pickle', quantity: 12, shipped_quantity: 12,
				unit_price: money(5000, 'INR'), total: money(60000, 'INR'), image_url: 'https://cdn.example/pickle.jpg' },
		],
		fulfillments: [
			{ id: 7, status: 'shipped', tracking: 'AWB1', lines: [{ order_line_id: 41, title: 'Mango pickle', quantity: 12 }], created_at: '' },
			{ id: 8, status: 'shipped', lines: [{ order_line_id: 999, title: 'Line since removed', quantity: 1 }], created_at: '' },
		],
		created_at: '2026-11-30T00:00:00Z', updated_at: '2026-11-30T00:00:00Z',
	})
	const [first, second] = o.fulfillments
	assert.equal(first.lineItems[0].thumbnail, o.lineItems[0].thumbnail, 'the same picture as Order Items')
	assert.match(first.lineItems[0].thumbnail, /pickle\.jpg$/)
	assert.equal(first.lineItems[0].img, first.lineItems[0].thumbnail)
	assert.equal(second.lineItems[0].thumbnail ?? null, null, 'a line the order no longer has leaves no picture, and nothing breaks')
})

test('a signed-in shopper keeps one bag across the website and the store’s app (D403)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	// The engine's account cart, as ext/identity keeps it: the first basket is the
	// account's, a later device's lines move into it and leave the device's.
	const server = { account: null, carts: {}, syncs: 0 }
	let made = 0
	const fetch = async (url, init = {}) => {
		const path = new URL(String(url)).pathname
		const body = init.body ? JSON.parse(init.body) : {}
		const id = path.split('/')[3]
		if (init.method === 'POST' && path === '/api/carts') {
			const cid = `cart${++made}`
			server.carts[cid] = { id: cid, status: 'open', currency: 'INR', line_items: [] }
			return Response.json({ data: server.carts[cid] }, { status: 201 })
		}
		if (path === '/x/identity/login') {
			const record = { id: 9, email: 'ada@example.com', name: 'Ada' }
			return Response.json({ data: { token: 'sess_1', expires_at: '2099-01-01T00:00:00Z', record } })
		}
		if (path === '/x/identity/logout') return Response.json({ data: null })
		if (path === '/x/identity/me/cart' && init.method === 'PUT') {
			server.syncs++
			const device = server.carts[body.cart_id]
			if (!server.account) server.account = device?.id ?? null
			else if (device && device.id !== server.account) {
				server.carts[server.account].line_items.push(...device.line_items)
				device.line_items = []
			}
			return Response.json({ data: server.account ? server.carts[server.account] : null })
		}
		if (path === '/x/identity/me/carts')
			return Response.json({ error: { code: 'forbidden', message: 'confirm your email first' } }, { status: 403 })
		if (path.endsWith('/email')) return Response.json({ data: server.carts[id] })
		if (path.endsWith('/line-items')) {
			server.carts[id].line_items.push(cartLine({ id: 100 + server.carts[id].line_items.length, variant_id: Number(body.variant_id) }))
			return Response.json({ data: server.carts[id] })
		}
		if (path.startsWith('/api/carts/') && server.carts[id]) return Response.json({ data: server.carts[id] })
		return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
	}
	const variants = (cart) => cart.lineItems.map((l) => String(l.variantId ?? l.variant_id ?? l.variant?.id)).sort()
	try {
		// The website: a shirt in a guest bag, then sign-in. That bag becomes the account's.
		freshBrowser()
		m.BaseService.accountCartSynced = false
		await new m.CartService(fetch).addToCart({ variantId: '97' })
		await new m.UserService(fetch).login({ email: 'ada@example.com', password: 'pw' })
		assert.equal(server.account, 'cart1')

		// The app (its own storage): a cap in its own bag, then sign-in. The app now
		// holds the account's bag, with both.
		freshBrowser()
		m.BaseService.accountCartSynced = false
		await new m.CartService(fetch).addToCart({ variantId: '98' })
		await new m.UserService(fetch).login({ email: 'ada@example.com', password: 'pw' })
		assert.equal(window.localStorage.getItem('cart_id'), 'cart1', 'the app keeps the account’s bag')
		const bag = await new m.CartService(fetch).getCartByCartId('cart1')
		assert.deepEqual(variants(bag), ['97', '98'])

		// A page load on the app syncs once more; nothing is added twice. The storefront's
		// cart store loads the bag by its stored id (getCartByCartId), not fetchCartData.
		m.BaseService.accountCartSynced = false
		const again = await new m.CartService(fetch).getCartByCartId(window.localStorage.getItem('cart_id'))
		assert.deepEqual(variants(again), ['97', '98'])
		const before = server.syncs
		await new m.CartService(fetch).fetchCartData()
		assert.equal(server.syncs, before, 'once a page')

		// A device already signed in, with its own bag from before (no sign-in this page):
		// loading the bag by its stored id brings it into the account's.
		freshBrowser()
		m.BaseService.accountCartSynced = false
		await new m.CartService(fetch).addToCart({ variantId: '99' }) // signed out here, so its own bag
		const own = window.localStorage.getItem('cart_id')
		window.localStorage.setItem('gocommerce_token', 'sess_1')
		m.BaseService.accountCartSynced = false
		const loaded = await new m.CartService(fetch).getCartByCartId(own)
		assert.equal(loaded.id, 'cart1', 'the account’s bag is what the page shows')
		assert.deepEqual(variants(loaded), ['97', '98', '99'])
		assert.equal(window.localStorage.getItem('cart_id'), 'cart1')

		// Signing out leaves the account's bag with the account, not on the device.
		await new m.UserService(fetch).logout()
		assert.equal(window.localStorage.getItem('cart_id'), null)
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.accountCartSynced = false
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('a shared location travels with the address, both halves or neither (D410)', () => {
	const base = { address_1: '12 Civil Lines', city: 'Lalitpur', zip: '284403', countryCode: 'IN' }
	const pinned = m.toEngineAddress({ ...base, lat: 24.653856, lng: 77.317637 })
	assert.equal(pinned.lat, 24.653856)
	assert.equal(pinned.lng, 77.317637)
	// Half a pin, or text from a form field, is no pin.
	assert.equal('lat' in m.toEngineAddress({ ...base, lat: 24.6 }), false)
	assert.equal('lat' in m.toEngineAddress({ ...base, lat: 'x', lng: 'y' }), false)
	// And back from the engine onto the form.
	const back = m.fromEngineAddress({ line1: '12 Civil Lines', city: 'Lalitpur', postal_code: '284403', country: 'IN', lat: 24.65, lng: 77.31 })
	assert.equal(back.lat, 24.65)
	assert.equal(back.lng, 77.31)
	assert.equal('lat' in m.fromEngineAddress({ line1: 'x', city: 'y', postal_code: '1', country: 'IN' }), false)
})

test('a saved address carries its pin both ways, and an edit without one sends none (D410)', () => {
	const form = { address_1: '21 Sample Street', city: 'Bhubaneswar', zip: '751001', countryCode: 'IN', label: 'Home' }
	const pinned = m.toIdentityAddress({ ...form, lat: 20.29606, lng: 85.8245 })
	assert.equal(pinned.lat, 20.29606)
	assert.equal(pinned.lng, 85.8245)
	assert.equal('lat' in m.toIdentityAddress(form), false)
	const back = m.fromIdentityAddress({ id: 7, label: 'Home', name: 'Asha', phone: '', line1: '21 Sample Street', line2: '', city: 'Bhubaneswar', state: '', postal_code: '751001', country: 'IN', is_default: true, lat: 20.29606, lng: 85.8245, created_at: '', updated_at: '' })
	assert.equal(back.lat, 20.29606)
	// Picked at checkout, the saved address takes its pin to the engine with it.
	assert.equal(m.toEngineAddress(back).lat, 20.29606)
})

test('BotPenguin is on only with the bot’s IDs, and nothing else ever reaches the page (D411)', () => {
	const of = (settings) => m.botPenguin(new Map(settings === undefined ? [] : [['botpenguin', { settings }]]))
	assert.deepEqual(of(undefined), { active: false })
	assert.deepEqual(of({ bot_id: '' }), { active: false })
	assert.deepEqual(of({ bot_id: '6ffd62fkb3013e15bc12ba60, 6ffd62fkb3013e15bc12ba60' }), {
		active: true,
		botId: '6ffd62fkb3013e15bc12ba60,6ffd62fkb3013e15bc12ba60',
	})
	assert.deepEqual(of({ bot_id: "6ffd62fkb3013e15bc12ba60';alert(1)//" }), { active: false })
	assert.deepEqual(of({ bot_id: '<script>' }), { active: false })
})

test('Freshchat is on only with its token and a freshchat.com host (D458)', () => {
	const of = (settings) => m.freshchat(new Map(settings === undefined ? [] : [['freshchat', { settings }]]))
	const token = '99198db8-ea46-4f69-a106-4fd0076835b4'
	assert.deepEqual(of(undefined), { active: false })
	assert.deepEqual(of({ token: '' }), { active: false })
	assert.deepEqual(of({ token: ` ${token} ` }), { active: true, token, host: 'https://wchat.freshchat.com' })
	assert.deepEqual(of({ token, host: 'Acme-123.in.freshchat.com/' }), { active: true, token, host: 'https://acme-123.in.freshchat.com' })
	assert.deepEqual(of({ token: `${token}";alert(1)//` }), { active: false })
	assert.deepEqual(of({ token, host: 'https://evil.example' }), { active: false })
	assert.deepEqual(of({ token, host: 'https://wchat.freshchat.com.evil.example' }), { active: false })
	assert.deepEqual(of({ token, host: 'http://wchat.freshchat.com' }), { active: false })
})

test('JivoChat is on only with its widget ID (D458)', () => {
	const of = (settings) => m.jivoChat(new Map(settings === undefined ? [] : [['jivochat', { settings }]]))
	assert.deepEqual(of(undefined), { active: false })
	assert.deepEqual(of({ widget_id: '' }), { active: false })
	assert.deepEqual(of({ widget_id: ' aBcD3fGh1J ' }), { active: true, widgetId: 'aBcD3fGh1J' })
	assert.deepEqual(of({ widget_id: 'aBcD3fGh1J/../x' }), { active: false })
	assert.deepEqual(of({ widget_id: '<script>' }), { active: false })
})

test('Tidio is on only with a well-formed public key', () => {
	const of = (settings) => m.tidio(new Map(settings === undefined ? [] : [['tidio', { settings }]]))
	const key = 'abcdefghijklmnopqrstuvwxyz012345'
	assert.deepEqual(of(undefined), { active: false })
	assert.deepEqual(of({ public_key: '' }), { active: false })
	assert.deepEqual(of({ public_key: ` ${key} ` }), { active: true, publicKey: key })
	assert.deepEqual(of({ public_key: `${key}.js?x=1` }), { active: false })
	assert.deepEqual(of({ public_key: '"><script>alert(1)</script>' }), { active: false })
})

test('tawk.to is on only with a property ID and a widget ID, "default" when the widget is empty', () => {
	const of = (settings) => m.tawkTo(new Map(settings === undefined ? [] : [['tawk-to', { settings }]]))
	const property = '5f1a2b3c4d5e6f7a8b9c0d1e'
	assert.deepEqual(of(undefined), { active: false })
	assert.deepEqual(of({ property_id: '' }), { active: false })
	assert.deepEqual(of({ property_id: property }), { active: true, propertyId: property, widgetId: 'default' })
	assert.deepEqual(of({ property_id: ` ${property} `, widget_id: '1abc2def3' }), { active: true, propertyId: property, widgetId: '1abc2def3' })
	assert.deepEqual(of({ property_id: property, widget_id: '../x' }), { active: false })
	assert.deepEqual(of({ property_id: 'not-a-property-id-at-all!', widget_id: 'default' }), { active: false })
})

test('Tidio and tawk.to reach the store record only while they are on', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: { tidio: { active: true }, tawkTo: { active: true } } }))
	let plugins = [
		{ key: 'tidio', title: 'Tidio', settings: { public_key: 'abcdefghijklmnopqrstuvwxyz012345' } },
		{ key: 'tawk-to', title: 'tawk.to', settings: { property_id: '5f1a2b3c4d5e6f7a8b9c0d1e', widget_id: 'default' } },
	]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	let store = await svc.getStoreByIdOrDomain()
	assert.deepEqual(store.plugins.tidio, { active: true, publicKey: 'abcdefghijklmnopqrstuvwxyz012345' })
	assert.deepEqual(store.plugins.tawkTo, { active: true, propertyId: '5f1a2b3c4d5e6f7a8b9c0d1e', widgetId: 'default' })

	// Off on the engine, each is off here, whatever the static record says.
	m.clearStoreCache()
	plugins = []
	store = await svc.getStoreByIdOrDomain()
	assert.deepEqual(store.plugins.tidio, { active: false })
	assert.deepEqual(store.plugins.tawkTo, { active: false })
})

test('Max chat is on with what the store set, and only plain text and real contacts reach the page (D419)', () => {
	const of = (settings) => m.maxChat(new Map(settings === undefined ? [] : [['max-chat', { settings }]]))
	assert.deepEqual(of(undefined), { active: false })
	assert.deepEqual(of({}), { active: true })
	assert.deepEqual(of({ welcome: '  Namaste,  ask me ', whatsapp: '+91 98765 43210', phone: '0674 2345678', email: 'hi@shop.example' }), {
		active: true,
		welcome: 'Namaste, ask me',
		whatsapp: '+91 98765 43210',
		phone: '0674 2345678',
		email: 'hi@shop.example',
	})
	assert.deepEqual(of({ welcome: '<img src=x onerror=alert(1)>', whatsapp: 'javascript:alert(1)', email: 'a@b' }), { active: true })
	assert.deepEqual(of({ bot: 'mx_abc123' }), { active: true, bot: 'mx_abc123' })
	assert.deepEqual(of({ bot: '' }), { active: true })
	assert.deepEqual(of({ bot: '"><script>' }), { active: true })
})

test('an order carries the store’s name for its payment method, and keeps the code (D415)', () => {
	const base = {
		id: 9, number: 'GC-000050', status: 'confirmed', payment_status: 'paid', payment_provider: 'cashfree', currency: 'INR',
		subtotal: { amount_minor: 1000, currency: 'INR' }, total: { amount_minor: 1000, currency: 'INR' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	}
	const named = m.toOrder({ ...base, payment_name: 'Online Payment – NEFT, Credit/Debit Cards and UPI' })
	assert.equal(named.paymentMethod, 'CASHFREE')
	assert.equal(named.paymentMethodName, 'Online Payment – NEFT, Credit/Debit Cards and UPI')
	assert.equal('paymentMethodName' in m.toOrder(base), false)
})

test('the shop’s "What’s New" asks the engine for the newest by name; its own order asks for none (D416)', async () => {
	const asked = []
	const fetch = async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR' } })
		if (u.pathname === '/api/plugins') return Response.json({ data: [] })
		asked.push(u)
		return Response.json({ data: [], meta: { total: 0, limit: 24, offset: 0, page: 1, total_pages: 1, facets: {} } })
	}
	m.BaseService.setCredentials({ apiUrl: 'http://newest.test', channel: undefined })
	const search = new m.SearchService(fetch)
	await search.searchWithUrl(new URL('http://storefront.test/search?sort=updatedAt:desc'))
	const whatsNew = asked.find((u) => u.pathname === '/api/products')
	assert.equal(whatsNew?.searchParams.get('sort'), 'newest')
	assert.equal(whatsNew?.searchParams.get('order'), 'desc')
	asked.length = 0
	await search.searchWithUrl(new URL('http://storefront.test/search?sort=-createdAt'))
	const usual = asked.find((u) => u.pathname === '/api/products')
	assert.ok(usual, 'the listing was asked')
	assert.equal(usual.searchParams.get('sort'), null, 'the store’s own order, whatever it chose')
})

// ---------------------------------------------------------------- order messages, seller ratings, download counts (D448, D452, D453)

function keptOrder(number, token) {
	const kept = { gocommerce_orders: JSON.stringify([{ number, token, cartId: '' }]) }
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
}
function forget() {
	delete globalThis.window
	delete globalThis.document
}

test("an order's messages are read with its key, files open through it, and nothing while off", async () => {
	keptOrder('GC-7', 'key-7')
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const threads = {
		enabled: true,
		threads: [
			{ vendor_id: null, name: 'Shop', messages: [{ id: 1, vendor_id: null, author: 'shopper', body: 'Where is it?', created_at: '2026-12-01T10:00:00Z',
				files: [{ id: 'k1', filename: 'box.jpg', content_type: 'image/jpeg', size_bytes: 1200 }] }] },
			{ vendor_id: 4, name: 'Seller A', messages: null },
		],
	}
	const answer = (plugins) => async (url) => {
		const u = new URL(url)
		if (u.pathname === '/api/plugins') return Response.json({ data: plugins })
		if (u.pathname === '/api/orders/GC-7/messages' && u.searchParams.get('token') === 'key-7') return Response.json({ data: threads })
		return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
	}
	try {
		m.clearStoreCache()
		const got = await new m.OrderService(answer([{ key: 'order-messages' }])).listMessages({ orderNo: 'GC-7' })
		assert.equal(got.length, 2)
		assert.deepEqual(got[1], { sellerId: '4', name: 'Seller A', messages: [] })
		const [msg] = got[0].messages
		assert.equal(got[0].sellerId, null)
		assert.deepEqual({ ...msg, files: undefined }, { id: '1', sellerId: null, author: 'shopper', body: 'Where is it?', files: undefined, createdAt: '2026-12-01T10:00:00Z' })
		assert.equal(msg.files[0].url, 'http://engine.test/api/orders/GC-7/messages/files/k1?token=key-7')
		assert.equal(msg.files[0].contentType, 'image/jpeg')

		m.clearStoreCache()
		assert.equal(await new m.OrderService(answer([])).listMessages({ orderNo: 'GC-7' }), null, 'plugin off: no section')
		m.clearStoreCache()
		const on = new m.OrderService(answer([{ key: 'order-messages' }]))
		assert.equal(await on.listMessages({ orderNo: 'GC-8' }), null, 'no key for this order in this browser')
	} finally {
		forget()
	}
})

test('a message goes as a multipart form with the key, the seller and its files; a refusal keeps its status', async () => {
	keptOrder('GC-7', 'key-7')
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	let sent
	try {
		const svc = new m.OrderService(async (url, init) => {
			sent = { path: new URL(url).pathname, method: init.method, form: init.body }
			if (init.body.get('body') === 'big') return Response.json({ error: { code: 'file_too_large', message: 'send at most 3 files of 5 MB' } }, { status: 413 })
			return Response.json({ data: { id: 5, vendor_id: 4, author: 'shopper', body: init.body.get('body'), created_at: '2026-12-02T00:00:00Z',
				files: [{ id: 'k9', filename: 'a.pdf', content_type: 'application/pdf', size_bytes: 10 }] } }, { status: 201 })
		})
		const file = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' })
		const msg = await svc.postMessage({ orderNo: 'GC-7', body: '  Hello  ', sellerId: '4', files: [file] })
		assert.equal(sent.path, '/api/orders/GC-7/messages')
		assert.equal(sent.method, 'POST')
		assert.equal(sent.form.get('token'), 'key-7')
		assert.equal(sent.form.get('body'), 'Hello')
		assert.equal(sent.form.get('vendor_id'), '4')
		assert.equal(sent.form.getAll('files')[0].name, 'a.pdf')
		assert.equal(msg.sellerId, '4')
		assert.equal(msg.files[0].url, 'http://engine.test/api/orders/GC-7/messages/files/k9?token=key-7')

		await svc.postMessage({ orderNo: 'GC-7', body: 'to the store' })
		assert.equal(sent.form.get('vendor_id'), null, "the store's own thread names no seller")

		await assert.rejects(svc.postMessage({ orderNo: 'GC-7', body: 'big', files: [file] }), (e) => e.status === 413)
		await assert.rejects(svc.postMessage({ orderNo: 'GC-9', body: 'x' }), /Open this order again/)
	} finally {
		forget()
	}
})

test("a seller's ratings are read by slug, and a store with them off answers null", async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const seen = []
	const on = new m.ReviewService(async (url) => {
		seen.push(url.replace('http://engine.test', ''))
		return Response.json({ data: { summary: { vendor_id: 4, count: 3, average: 4.3 }, meta: { total: 3 },
			ratings: [{ id: 2, name: 'Asha', rating: 5, comment: 'Packed with care', created_at: '2026-12-01T00:00:00Z' }, { id: 1, name: 'Ravi', rating: 4, created_at: '2026-11-30T00:00:00Z' }] } })
	})
	const got = await on.sellerRatings('seller-a')
	assert.deepEqual(seen, ['/x/reviews/sellers?vendor=seller-a&limit=5'])
	assert.equal(got.average, 4.3)
	assert.equal(got.count, 3)
	assert.deepEqual(got.ratings[1], { id: '1', name: 'Ravi', rating: 4, comment: '', createdAt: '2026-11-30T00:00:00Z' })

	const off = new m.ReviewService(async () => Response.json({ error: { code: 'not_found', message: 'seller ratings are not open on this store' } }, { status: 404 }))
	assert.equal(await off.sellerRatings('seller-a'), null)
	const down = new m.ReviewService(async () => Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 }))
	await assert.rejects(down.sellerRatings('seller-a'))
})

test("an order's sellers come with whether each can be rated, and a rating is sent once with the order's key", async () => {
	keptOrder('GC-7', 'key-7')
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const asked = []
	try {
		const svc = new m.ReviewService(async (url, init) => {
			const u = new URL(url)
			asked.push({ method: init.method, path: u.pathname, token: u.searchParams.get('token'), body: init.body && JSON.parse(init.body) })
			if (init.method === 'POST') {
				if (JSON.parse(init.body).vendor === 'rated') return Response.json({ error: { code: 'conflict', message: 'this order has already rated Rated' } }, { status: 409 })
				return Response.json({ data: { status: 'published' } }, { status: 201 })
			}
			return Response.json({ data: { delivered: true, sellers: [
				{ vendor_id: 4, slug: 'seller-a', name: 'Seller A', can_rate: true },
				{ vendor_id: 5, slug: 'rated', name: 'Rated', can_rate: false, rating: 5, comment: 'Lovely' },
			] } })
		})
		const got = await svc.orderSellers('GC-7')
		assert.equal(asked[0].path, '/x/reviews/sellers/orders/GC-7')
		assert.equal(asked[0].token, 'key-7')
		assert.deepEqual(got, { delivered: true, sellers: [
			{ id: '4', slug: 'seller-a', name: 'Seller A', canRate: true, rating: null, comment: '' },
			{ id: '5', slug: 'rated', name: 'Rated', canRate: false, rating: 5, comment: 'Lovely' },
		] })
		assert.equal(await svc.orderSellers('GC-9'), null, 'no key: nothing asked')

		assert.deepEqual(await svc.rateSeller({ orderNo: 'GC-7', vendor: 'seller-a', rating: 4, comment: ' Quick ' }), { status: 'published' })
		assert.deepEqual(asked.at(-1).body, { number: 'GC-7', token: 'key-7', vendor: 'seller-a', rating: 4, comment: 'Quick' })
		await assert.rejects(svc.rateSeller({ orderNo: 'GC-7', vendor: 'rated', rating: 5 }), (e) => e.status === 409)

		const off = new m.ReviewService(async () => Response.json({ error: { code: 'not_found', message: 'off' } }, { status: 404 }))
		assert.equal(await off.orderSellers('GC-7'), null)
	} finally {
		forget()
	}
})

test('a minimum order quantity crosses on the product and the basket line, 1 when there is none (D436)', () => {
	assert.equal(m.toProduct(product({ metadata: { min_quantity: 5 } })).minQuantity, 5)
	assert.equal(m.toProduct(product()).minQuantity, 1)
	assert.equal(m.toProduct(product({ metadata: { min_quantity: 'ten' } })).minQuantity, 1)
	const line = { id: 9, variant_id: 3, product_id: 2, sku: 'RAGI', title: 'Ragi', quantity: 5, unit_price: inr(100), total: inr(500), current_price: inr(100), in_stock: true, price_changed: false }
	const cart = (l) => m.toCart({ id: 'c', status: 'open', currency: 'INR', line_items: [l], created_at: '', updated_at: '' }, {})
	assert.equal(cart({ ...line, min_quantity: 5 }).lineItems[0].minQuantity, 5)
	assert.equal(cart(line).lineItems[0].minQuantity, 1)
})

test("a variant's own minimum crosses on the variant and the basket line, null when there is none (D592)", () => {
	const p = m.toProduct(product())
	assert.equal(p.variants[0].minQuantity, null)
	// 1 replaces the product's minimum, so it is kept apart from none.
	const single = m.toProduct(product({ variants: [{ ...product().variants[0], metadata: { min_quantity: 1 } }] }))
	assert.equal(single.variants[0].minQuantity, 1)
	const own = m.toProduct(product({ variants: [{ ...product().variants[0], metadata: { min_quantity: 2 } }] }))
	assert.equal(own.variants[0].minQuantity, 2)
	const line = { id: 9, variant_id: 3, product_id: 2, sku: 'SAF-6', title: 'Saffron', quantity: 2, unit_price: inr(100), total: inr(200), current_price: inr(100), in_stock: true, price_changed: false }
	const cart = (l) => m.toCart({ id: 'c', status: 'open', currency: 'INR', line_items: [l], created_at: '', updated_at: '' }, {})
	assert.equal(cart({ ...line, variant_min_quantity: 2 }).lineItems[0].variantMinQuantity, 2)
	assert.equal(cart({ ...line, variant_min_quantity: 1 }).lineItems[0].variantMinQuantity, 1)
	assert.equal(cart(line).lineItems[0].variantMinQuantity, null)
	assert.equal(cart({ ...line, variant_min_quantity: 'two' }).lineItems[0].variantMinQuantity, null)
})

test('order again and quick order post to the bag and map what would not go in (D484)', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const posts = []
		let gone = false
		const svc = new m.CartService(async (url, init) => {
			const path = new URL(String(url)).pathname
			if (init?.method === 'POST') posts.push([path, init.body && JSON.parse(init.body)])
			if (path === '/api/carts') return Response.json({ data: { id: 'cart2', status: 'open', currency: 'INR', line_items: [] } })
			if (gone && path.startsWith('/api/carts/cart1/'))
				return Response.json({ error: { code: 'cart_checked_out', message: 'this cart has already been checked out' } }, { status: 409 })
			if (path.endsWith('/reorder') || path.endsWith('/line-items/bulk')) {
				const id = path.split('/')[3]
				return Response.json({ data: {
					cart: { id, status: 'open', currency: 'INR', item_count: 2, subtotal: money(9800, 'INR'), line_items: [cartLine({ quantity: 2 })] },
					rejected: [
						{ sku: 'MUG', variant_id: 3, quantity: 4, reason: 'insufficient_stock', message: 'only 1 left in stock' },
						{ sku: 'NOPE', variant_id: null, quantity: 1, reason: 'not_found', message: 'no variant has SKU NOPE' },
					],
				} })
			}
			return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
		})

		const again = await svc.reorder({ orderNumber: ' 1042 ', token: 'tok_1' })
		assert.deepEqual(posts, [['/api/carts/cart1/reorder', { order_number: '1042', token: 'tok_1' }]])
		assert.equal(again.cart.lineItems[0].qty, 2)
		assert.deepEqual(again.rejected, [
			{ sku: 'MUG', variantId: '3', quantity: 4, reason: 'insufficient_stock', message: 'only 1 left in stock' },
			{ sku: 'NOPE', variantId: null, quantity: 1, reason: 'not_found', message: 'no variant has SKU NOPE' },
		])

		posts.length = 0
		await svc.addLines({ lines: [{ sku: ' MUG ', quantity: '4' }, { variantId: '11', quantity: 2 }] })
		assert.deepEqual(posts, [['/api/carts/cart1/line-items/bulk', { lines: [{ sku: 'MUG', quantity: 4 }, { variant_id: 11, quantity: 2 }] }]])

		// A checked-out bag: a new one is opened and the lines go there.
		posts.length = 0
		gone = true
		const fresh = await svc.addLines({ lines: [{ sku: 'MUG', quantity: 1 }] })
		assert.deepEqual(posts.map((p) => p[0]), ['/api/carts/cart1/line-items/bulk', '/api/carts', '/api/carts/cart2/line-items/bulk'])
		assert.equal(fresh.cart.id, 'cart2')
	})
})

test('order again without a token, and with none to be found, asks the shopper to open the order (D484)', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const svc = new m.CartService(async () => Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 }))
		await assert.rejects(svc.reorder({ orderNumber: '1042' }), (err) => err.status === 404 && /Open this order again/.test(err.message))
	})
})

test('the store record says when order again and quick order are on (D484)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let plugins = [{ key: 'quick-order', title: 'Order again and quick order', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.quickOrder, { active: true })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.quickOrder, { active: false })
})

test('a variant carries its boxes and cartons, and none while the switch is off (D485)', () => {
	const pack = { id: 5, name: 'Box of 12', units: 12, price: money(27000, 'INR'), own_price: true, sku: 'TEE-BOX', barcode: '8901063370128', available: 3, in_stock: true }
	const v = m.toVariant(variant({ packs: [pack, { ...pack, id: 6, name: 'Carton of 48', units: 48, price: money(120000, 'INR'), own_price: false, sku: undefined, barcode: undefined, available: 0, in_stock: false }] }), product(), false)
	assert.deepEqual(v.packs, [
		{ id: '5', name: 'Box of 12', units: 12, price: 270, ownPrice: true, sku: 'TEE-BOX', barcode: '8901063370128', available: 3, inStock: true, minQuantity: null, weightGrams: null, ownWeight: false, image: null },
		{ id: '6', name: 'Carton of 48', units: 48, price: 1200, ownPrice: false, sku: null, barcode: null, available: 0, inStock: false, minQuantity: null, weightGrams: null, ownWeight: false, image: null },
	])
	assert.deepEqual(m.toVariant(variant(), product(), false).packs, [])
})

test("a pack carries its weight and its own photo, null when it has none", () => {
	const pack = { id: 5, name: 'Box of 12', units: 12, price: money(27000, 'INR'), own_price: true, available: 3, in_stock: true }
	const packs = m.toVariant(
		variant({
			packs: [
				{ ...pack, weight_grams: 6400, own_weight: true, image: { media_id: 21, url: 'https://cdn.example/box.jpg', kind: 'image' } },
				{ ...pack, id: 6, units: 24, weight_grams: 12000 },
				{ ...pack, id: 7, units: 48, image: { media_id: 22, url: 'https://cdn.example/film.mp4', kind: 'video' } },
			],
		}),
		product(),
		false,
	).packs
	assert.deepEqual(
		packs.map((k) => [k.weightGrams, k.ownWeight, k.image]),
		[
			[6400, true, 'https://cdn.example/box.jpg'],
			[12000, false, null],
			// Only a picture: the engine sends none other, and an older one sends nothing.
			[null, false, null],
		],
	)
})

test("a pack carries its own minimum in packs, null when it has none or the engine is older", () => {
	const pack = { id: 5, name: 'Box of 12', units: 12, price: money(27000, 'INR'), own_price: true, available: 3, in_stock: true }
	const packs = m.toVariant(variant({ packs: [{ ...pack, min_quantity: 4 }, { ...pack, id: 6, min_quantity: 1 }, { ...pack, id: 7, min_quantity: null }, { ...pack, id: 8 }] }), product(), false).packs
	assert.deepEqual(packs.map((k) => k.minQuantity), [4, 1, null, null])
})

test("a pack line carries the pack's minimum; a single line and an older engine's say null", () => {
	assert.equal(m.toCartLine(cartLine({ quantity: 4, pack_id: 5, pack_units: 12, pack_min_quantity: 4 })).packMinQuantity, 4)
	assert.equal(m.toCartLine(cartLine({ quantity: 1, pack_id: 5, pack_units: 12, pack_min_quantity: 1 })).packMinQuantity, 1)
	assert.equal(m.toCartLine(cartLine({ quantity: 2, pack_id: 5, pack_units: 12 })).packMinQuantity, null)
	assert.equal(m.toCartLine(cartLine()).packMinQuantity, null)
})

test('a pack line in the bag and on the order says its pack and units; a single line says none (D485)', () => {
	const l = m.toCartLine(cartLine({ quantity: 2, pack_id: 5, pack_name: 'Box of 12', pack_units: 12 }))
	assert.deepEqual([l.qty, l.packId, l.packName, l.packUnits], [2, '5', 'Box of 12', 12])
	const single = m.toCartLine(cartLine())
	assert.deepEqual([single.packId, single.packName, single.packUnits], [null, null, null])

	const order = { id: 1, number: 'GC-5', status: 'confirmed', payment_status: 'pending', payment_provider: 'cod', currency: 'INR', subtotal: money(54000, 'INR'), shipping: money(0, 'INR'), discount: money(0, 'INR'), tax: money(0, 'INR'), tax_inclusive: true, total: money(54000, 'INR'), refunded: money(0, 'INR'), address: {}, created_at: '', updated_at: '',
		line_items: [
			{ id: 1, sku: 'TEE', title: 'Tee', quantity: 2, shipped_quantity: 0, unit_price: money(27000, 'INR'), total: money(54000, 'INR'), pack_name: 'Box of 12', pack_units: 12 },
			{ id: 2, sku: 'TEE', title: 'Tee', quantity: 1, shipped_quantity: 0, unit_price: money(2500, 'INR'), total: money(2500, 'INR') },
		] }
	const lines = m.toOrder(order).lineItems
	assert.deepEqual([lines[0].packName, lines[0].packUnits], ['Box of 12', 12])
	assert.deepEqual([lines[1].packName, lines[1].packUnits], [null, null])
})

test('adding a pack sends its id beside the variant, and a single add sends none (D485)', async () => {
	await withCart(async () => {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
		const posts = []
		const svc = new m.CartService(async (url, init) => {
			const path = new URL(String(url)).pathname
			if (init?.method === 'POST') posts.push([path, init.body && JSON.parse(init.body)])
			if (path === '/api/carts') return Response.json({ data: { id: 'cart1', status: 'open', currency: 'INR', line_items: [] } })
			return Response.json({ data: { id: 'cart1', status: 'open', currency: 'INR', line_items: [cartLine({ quantity: 2, pack_id: 5, pack_name: 'Box of 12', pack_units: 12 })] } })
		})
		const cart = await svc.addToCart({ variantId: '11', packId: '5', qty: 2 })
		assert.equal(cart.lineItems[0].packName, 'Box of 12')
		await svc.addToCart({ variantId: '11', qty: 1 })
		assert.deepEqual(posts.filter((p) => p[0].endsWith('/line-items')).map((p) => p[1]), [
			{ variant_id: 11, quantity: 2, pack_id: 5 },
			{ variant_id: 11, quantity: 1 },
		])
	})
})

test('the store record says when pack sizes are on (D485)', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let plugins = [{ key: 'pack-sizes', title: 'Pack sizes', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (path === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.packSizes, { active: true })
	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.packSizes, { active: false })
})

test('bookings: the slots of a product are read and the chosen one is held for its variant in the bag (D463)', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	const seen = []
	const svc = new m.CartService(async (url, init) => {
		const u = new URL(String(url))
		seen.push([init?.method ?? 'GET', u.pathname, init?.body ? JSON.parse(init.body) : null])
		if (u.pathname.endsWith('/slots')) return Response.json({ data: { bookable: true, minutes: 30, slots: [{ date: '2026-12-12', time: '10:00', left: 2 }] } })
		return Response.json({ data: { variant_id: 7, date: '2026-12-12', time: '10:00', minutes: 30, when: 'Sat 12 Dec 2026, 10:00–10:30' } })
	})
	const offer = await svc.bookingSlots(5)
	assert.deepEqual([offer.bookable, offer.slots[0].time], [true, '10:00'])
	const held = await svc.setLineBooking({ cartId: 'cart_b', variantId: '7', date: '2026-12-12', time: '10:00' })
	assert.equal(held.when, 'Sat 12 Dec 2026, 10:00–10:30')
	assert.deepEqual(seen, [
		['GET', '/x/bookings/products/5/slots', null],
		['PUT', '/x/bookings/carts/cart_b/bookings', { variant_id: 7, date: '2026-12-12', time: '10:00' }],
	])
})

test('an order says when Meta counts its Purchase on delivery, so the pixel stays quiet; otherwise it does not (D493)', () => {
	assert.equal(m.toOrder({ ...cashfreeOrder, meta_purchase_deferred: true }).metaPurchaseDeferred, true)
	assert.equal(m.toOrder(cashfreeOrder).metaPurchaseDeferred, false)
})

test('an order carries the coupon it earned for the next order, in rupees; one that earned none says null (D492)', () => {
	const o = m.toOrder({
		...cashfreeOrder,
		next_order_coupon: { discount_id: 3, code: 'THANKS-K7Q2', value_bp: 1000, min_order: inr(50000), expires_at: '2027-01-07T00:00:00Z', used: false, active: true },
	})
	assert.deepEqual(o.nextOrderCoupon, { code: 'THANKS-K7Q2', percent: 10, amount: null, minOrder: 500, expiresAt: '2027-01-07T00:00:00Z', used: false, active: true })
	const fixed = m.toOrder({ ...cashfreeOrder, next_order_coupon: { discount_id: 4, code: 'FLAT', amount: inr(15000), expires_at: '2027-01-07T00:00:00Z', used: true, active: false } })
	assert.deepEqual([fixed.nextOrderCoupon.percent, fixed.nextOrderCoupon.amount, fixed.nextOrderCoupon.minOrder, fixed.nextOrderCoupon.used, fixed.nextOrderCoupon.active], [null, 150, null, true, false])
	assert.equal(m.toOrder(cashfreeOrder).nextOrderCoupon, null)
})

test('an exchange at another price shows the difference, and paying it goes as the signed-in shopper and answers as checkout does (D489)', async () => {
	globalThis.window = {
		location: { origin: 'http://storefront.test' },
		localStorage: { getItem: () => 'tok', setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const base = { id: 6, kind: 'exchange', status: 'approved', lines: [], description: '', photos: [], pickup_status: '', created_at: '2026-12-01T10:00:00Z' }
	try {
		const due = m.toReplacementRequest({ ...base, pay_difference: inr(20000), difference_status: 'due', difference_due_by: '2026-12-08T10:00:00Z' })
		assert.deepEqual([due.payDifference, due.refundDifference, due.differenceStatus, due.differenceDueBy, due.itemReceivedAt], [200, null, 'due', '2026-12-08T10:00:00Z', null])
		const back = m.toReplacementRequest({ ...base, refund_difference: inr(5000), difference_status: 'refunded', item_received_at: '2026-12-05T10:00:00Z' })
		assert.deepEqual([back.payDifference, back.refundDifference, back.differenceStatus, back.itemReceivedAt], [null, 50, 'refunded', '2026-12-05T10:00:00Z'])
		const same = m.toReplacementRequest(base)
		assert.deepEqual([same.payDifference, same.refundDifference, same.differenceStatus, same.differenceDueBy], [null, null, null, null])

		let sent
		const svc = new m.OrderService(async (url, init) => {
			sent = { url, init }
			const order = { id: 9, number: 'GC-000090', status: 'pending', payment_status: 'pending', payment_provider: 'razorpay', currency: 'INR', total: inr(20000), address: {}, created_at: '', updated_at: '' }
			return Response.json({ data: { order, payment: { kind: 'client_action', provider: 'razorpay', reference: 'order_r1', client_data: { razorpay_order_id: 'order_r1' } } } }, { status: 201 })
		})
		const paid = await svc.payExchangeDifference({ orderNo: ' GC-000070 ', requestId: '6', paymentMethod: 'RAZORPAY' })
		assert.equal(sent.url, 'http://engine.test/x/identity/me/orders/GC-000070/replacements/6/pay')
		assert.equal(sent.init.method, 'POST')
		assert.equal(sent.init.headers.Authorization, 'Bearer tok')
		assert.deepEqual(JSON.parse(sent.init.body), { payment_method: 'razorpay' })
		assert.deepEqual([paid.orderNo, paid.order.total, paid.payment.kind, paid.payment.reference, paid.payment.clientData.razorpay_order_id], ['GC-000090', 200, 'client_action', 'order_r1', 'order_r1'])
	} finally {
		delete globalThis.window
		delete globalThis.document
		m.BaseService.setCredentials({ apiUrl: undefined })
	}
})

test('reward points: the balance and history are read, what the shopper asks to spend goes to the quote and checkout, and the order says what they paid (D454)', async () => {
	quoteBrowser({ ...shopper, points: 120 })
	const asked = []
	let placed
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (u.pathname === '/api/checkout/quote') {
			asked.push(JSON.parse(init.body))
			return Response.json({ data: { subtotal: inr(100000), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), points: { used: 100, amount: inr(10000) }, total: inr(90000) } })
		}
		if (u.pathname === '/api/checkout/cod') {
			placed = JSON.parse(init.body)
			const order = { ...cashfreeOrder, payment_provider: 'cod', total: inr(90000), points: inr(10000), points_used: 100, points_earned: { earned: 45, pending: true } }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const quote = await svc.getQuote({ method: 'COD' })
		assert.equal(asked[0].points, 120, 'the ask goes as made; the engine decides how many it takes')
		assert.deepEqual([quote.points, quote.total], [{ used: 100, amount: 100 }, 900])
		const res = await svc.checkout('cod')
		assert.equal(placed.points, 120)
		assert.deepEqual([res.order.pointsAmount, res.order.pointsUsed, res.order.pointsEarned], [100, 100, { points: 45, pending: true }])
		assert.deepEqual([m.toOrder(cashfreeOrder).pointsAmount, m.toOrder(cashfreeOrder).pointsEarned, m.toCheckoutQuote({ total: inr(100) }).points], [0, null, null], 'none spent reads as none')

		globalThis.window.localStorage.setItem('gocommerce_token', 'tok')
		let status = 200
		let enabled = true
		const users = new m.UserService(async (url, init) => {
			const u = new URL(String(url))
			assert.equal(u.pathname, '/x/identity/me/points')
			assert.deepEqual([u.searchParams.get('limit'), u.searchParams.get('offset')], ['20', '40'])
			assert.match(String(init.headers.Authorization), /^Bearer /)
			if (status === 404) return Response.json({ error: { code: 'not_found', message: 'no route for GET /x/identity/me/points' } }, { status: 404 })
			return Response.json({ data: { enabled, email: 'asha@example.com', balance: 250, pending: 45, value: inr(2500), total: 41, expires_at: '2027-06-01T00:00:00Z',
				entries: [{ id: 7, kind: 'earn', points: 45, pending: true, reason: '', order_id: 5, order_number: 'GC-5', created_at: '2026-12-01T00:00:00Z' }] } })
		})
		assert.deepEqual(await users.rewardPoints({ offset: 40 }), {
			on: true, balance: 250, pending: 45, value: 25, currency: 'INR', expiresAt: '2027-06-01T00:00:00Z', total: 41,
			entries: [{ id: '7', kind: 'earn', points: 45, pending: true, reason: '', orderNo: 'GC-5', createdAt: '2026-12-01T00:00:00Z' }],
		})
		enabled = false
		assert.equal((await users.rewardPoints({ offset: 40 })).on, false, 'the store has points off')
		status = 404
		assert.deepEqual(await users.rewardPoints({ offset: 40 }), { on: false, balance: 0, pending: 0, value: null, currency: '', expiresAt: null, total: 0, entries: [] })
	} finally {
		leaveBrowser()
	}
})

test('store credit: the balance is read, what the shopper asks to use goes to the quote and checkout, and the order says what it paid (D488)', async () => {
	quoteBrowser({ ...shopper, storeCredit: 250 })
	const asked = []
	let placed
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (u.pathname === '/api/checkout/quote') {
			asked.push(JSON.parse(init.body))
			return Response.json({ data: { subtotal: inr(100000), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: true, payment_fee: inr(0), store_credit: inr(25000), total: inr(75000) } })
		}
		if (u.pathname === '/api/checkout/cod') {
			placed = JSON.parse(init.body)
			const order = { ...cashfreeOrder, payment_provider: 'cod', total: inr(75000), store_credit: inr(25000), store_credit_returned: inr(0) }
			return Response.json({ data: { order, payment: { kind: 'none', provider: 'cod' } } })
		}
		return Response.json({ data: [] })
	})
	try {
		const quote = await svc.getQuote({ method: 'COD' })
		assert.equal(asked[0].store_credit_minor, 25000)
		assert.deepEqual([quote.storeCredit, quote.total], [250, 750])
		const res = await svc.checkout('cod')
		assert.equal(placed.store_credit_minor, 25000)
		assert.deepEqual([res.order.storeCreditAmount, res.order.storeCreditReturned], [250, 0])
		assert.deepEqual([m.toOrder(cashfreeOrder).storeCreditAmount, m.toCheckoutQuote({ total: inr(100) }).storeCredit], [0, null], 'none used reads as none')

		globalThis.window.localStorage.setItem('gocommerce_token', 'tok')
		let status = 200
		const users = new m.UserService(async (url, init) => {
			assert.equal(new URL(String(url)).pathname, '/x/identity/me/store-credit')
			assert.match(String(init.headers.Authorization), /^Bearer /)
			if (status === 404) return Response.json({ error: { code: 'not_found', message: 'store credit is off' } }, { status: 404 })
			return Response.json({ data: { email: 'asha@example.com', balance: inr(40000), entries: [{ id: 2, kind: 'refund', amount: inr(40000), reason: 'Refund on GC-5', order_id: 5, order_number: 'GC-5', created_at: '2026-12-01T00:00:00Z' }] } })
		})
		assert.deepEqual(await users.storeCredit(), {
			on: true, balance: 400, currency: 'INR',
			entries: [{ id: '2', kind: 'refund', amount: 400, reason: 'Refund on GC-5', orderNo: 'GC-5', createdAt: '2026-12-01T00:00:00Z' }],
		})
		status = 404
		assert.deepEqual(await users.storeCredit(), { on: false, balance: 0, currency: '', entries: [] })
	} finally {
		leaveBrowser()
	}
})

test('an order carries its proof of delivery: the code while it is on its way, and the rider’s photo (D472)', () => {
	m.BaseService.setCredentials({ apiUrl: 'https://engine.test', proxyPath: undefined })
	const o = m.toOrder({ ...cashfreeOrder, delivery_proof: { otp: '0427', photo_url: '/media/stores/s/abc.jpg' } })
	// The photo is the engine's, so it is fetched from the engine, not the storefront.
	assert.deepEqual(o.deliveryProof, { otp: '0427', photoUrl: 'https://engine.test/media/stores/s/abc.jpg', otpVerifiedAt: null })
	m.BaseService.setCredentials({ apiUrl: undefined })
	assert.equal(m.toOrder(cashfreeOrder).deliveryProof, null)
})

test('an order carries its booking line, token and all, and none when it books nothing (D583)', () => {
	const line = 'Consultation: Mon 15 Dec, 10:00-10:15, with Dr Rao, token 5'
	assert.equal(m.toOrder({ ...cashfreeOrder, metadata: { booking: line } }).booking, line)
	assert.equal(m.toOrder({ ...cashfreeOrder, metadata: { booking: 7 } }).booking, null)
	assert.equal(m.toOrder(cashfreeOrder).booking, null)
})

test('an order carries its steps in the store’s time zone, and a step with no time keeps none (D577)', () => {
	const o = m.toOrder({
		...cashfreeOrder,
		progress: {
			time_zone: 'Asia/Kolkata',
			steps: [
				{ key: 'placed', label: 'Order placed', done: true, at: '2026-12-14T10:00:00Z' },
				{ key: 'confirmed', label: 'Order confirmed', done: true },
				{ key: 'shipped', label: 'Shipped', done: true, current: true, at: '2026-12-14T12:00:00Z' },
				{ key: 'delivered', label: 'Delivered', done: false },
			],
		},
	})
	assert.equal(o.progress.timeZone, 'Asia/Kolkata')
	assert.deepEqual(o.progress.steps[1], { key: 'confirmed', label: 'Order confirmed', done: true, current: false, at: null })
	assert.equal(o.progress.steps[2].current, true)
	assert.equal(m.toOrder(cashfreeOrder).progress, null)
})

// The hello bar and news ticker reach the storefront on their own, with the store's words made
// safe for the {@html} slots they are drawn in.
test('helloBarOf: the message, linked and coloured, never markup of its own', () => {
	assert.deepEqual(m.helloBarOf(undefined), { active: false })
	assert.deepEqual(m.helloBarOf({ settings: { message: '  ' } }), { active: false })
	assert.deepEqual(m.helloBarOf({ settings: { message: 'Free delivery over ₹499', link: '/products', background: '#7c3aed' } }), {
		active: true,
		content: '<a href="/products">Free delivery over ₹499</a>',
		background: '#7c3aed',
	})
	const bad = m.helloBarOf({ settings: { message: '<img src=x onerror=alert(1)>', link: 'javascript:alert(1)', background: 'red;x' } })
	assert.equal(bad.content, '&lt;img src=x onerror=alert(1)&gt;')
	assert.equal(bad.background, null)
})

test('newsTickerOf: one notice per line, escaped', () => {
	assert.deepEqual(m.newsTickerOf(undefined), { active: false, items: [] })
	const t = m.newsTickerOf({ settings: { items: 'Sale today\r\n\n  New stock <b>in</b>  \n' } })
	assert.deepEqual(t.items, ['Sale today', 'New stock <b>in</b>'])
	assert.equal(t.html, 'Sale today · New stock &lt;b&gt;in&lt;/b&gt;')
})

// gocommerce.engine in package.json names the oldest engine release this
// version works with (scripts/engine-range.mjs). A storefront deploy and the
// live suite's release run read it, so it has to be there and parse.
test('package.json names the oldest engine it needs', async () => {
	const { engineRange, parseEngineRange } = await import('../scripts/engine-range.mjs')
	const range = engineRange()
	assert.match(range, /^>=\d+\.\d+\.\d+$/, 'gocommerce.engine reads ">=MAJOR.MINOR.PATCH"')
	const [major] = parseEngineRange(range)
	assert.ok(major >= 1, 'the engine has been 1.x since its first release')
	// Exported so a deploy check can resolve it from node_modules.
	const { createRequire } = await import('node:module')
	const pkg = createRequire(import.meta.url)('@misiki/gocommerce-connector/package.json')
	assert.equal(pkg.gocommerce.engine, range)
})

test('an engine version is held against the minimum', async () => {
	const { engineSatisfies, parseEngineRange } = await import('../scripts/engine-range.mjs')
	const range = '>=1.2.351'
	assert.equal(engineSatisfies('1.2.351', range), true)
	assert.equal(engineSatisfies('v1.2.351', range), true, 'a release tag reads like its version')
	assert.equal(engineSatisfies('1.2.400', range), true)
	assert.equal(engineSatisfies('1.3.0', range), true)
	assert.equal(engineSatisfies('2.0.0', range), true)
	assert.equal(engineSatisfies('1.2.350', range), false)
	assert.equal(engineSatisfies('1.1.999', range), false)
	assert.equal(engineSatisfies('0.9.0', range), false)
	assert.equal(engineSatisfies('master', range), false, 'a branch is not a version')
	assert.equal(engineSatisfies('', range), false)
	assert.throws(() => parseEngineRange('^1.2.0'), /gocommerce\.engine/)
	assert.throws(() => parseEngineRange(undefined), /gocommerce\.engine/)
})


// ------------------------------------------------------- the engine's newer gateways

const NEW_REDIRECTS = ['mollie', 'square', 'authorizenet', 'checkoutcom', 'mercadopago', 'xendit', 'easebuzz', 'tap', 'paytabs', 'klarna', 'afterpay', 'affirm', 'zip', 'tabby', 'tamara', 'simpl']

test('every hosted-page gateway the engine added is offered, under a code core sends to the redirect flow', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const methods = [{ code: 'cod', name: 'Cash on delivery' }, ...NEW_REDIRECTS.map((code) => ({ code, name: code })), { code: 'braintree', name: 'Braintree' }, { code: 'helcim', name: 'Helcim' }]
	const { data } = await new m.PaymentMethodService(async () => Response.json({ data: { methods, currency: 'USD' } })).list({})
	const byEngine = Object.fromEntries(data.map((x) => [x.engineCode, x]))
	assert.equal(byEngine.mollie.code, 'PAYPAL', 'the first still takes the storefront’s own PAYPAL flow')
	for (const code of NEW_REDIRECTS.slice(1)) {
		assert.ok(byEngine[code], `${code} is offered`)
		assert.equal(byEngine[code].redirects, true, `${code} goes to its hosted page`)
		assert.equal(byEngine[code].img, '/payment/card.svg')
	}
	assert.equal(byEngine.klarna.code, 'KLARNA_CHECKOUT', 'core’s KLARNA is its Stripe flow')
	assert.equal(byEngine.afterpay.code, 'AFTERPAY_CHECKOUT', 'core’s AFTERPAY is its Stripe flow')
	assert.equal(byEngine.tabby.code, 'TABBY')
	assert.ok(!byEngine.braintree && !byEngine.helcim, 'a card form on the page is no redirect')
})

test('the engine’s word on a method’s kind is believed over the connector’s list', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const methods = [
		{ code: 'cod', name: 'Cash on delivery', kind: 'none' },
		{ code: 'payu', name: 'PayU', kind: 'redirect' },
		{ code: 'newpay', name: 'Newpay', kind: 'redirect' },
		{ code: 'mollie', name: 'Mollie', kind: 'client_action' },
		{ code: 'braintree', name: 'Braintree', kind: 'client_action' },
		{ code: 'stripe', name: 'Stripe', kind: 'redirect' },
	]
	const { data } = await new m.PaymentMethodService(async () => Response.json({ data: { methods, currency: 'USD' } })).list({})
	assert.deepEqual(
		data.map((x) => [x.code, x.engineCode, x.redirects]),
		[
			['COD', 'cod', undefined],
			['PAYPAL', 'payu', undefined],
			['NEWPAY', 'newpay', true],
		],
		'a gateway the connector has never heard of needs no change here; one that answers in the page is not sent away',
	)
	assert.equal(m.storefrontCode('klarna'), 'KLARNA_CHECKOUT')
	assert.equal(m.engineCodeOf('KLARNA_CHECKOUT'), 'klarna')
	assert.equal(m.engineCodeOf('MOLLIE'), 'mollie')
	assert.equal(m.engineCodeOf('TAMARA_CHECKOUT'), 'tamara_checkout', 'only core’s own codes are renamed')
})

test('payment methods are asked for the cart and its address, every time, and the store’s list stands in for a cart the engine has not got', async () => {
	quoteBrowser(shopper)
	const asked = []
	let gone = false
	const engine = async (url) => {
		const u = new URL(String(url))
		asked.push(Object.fromEntries(u.searchParams))
		if (gone && u.searchParams.get('cart')) return Response.json({ error: { code: 'not_found', message: 'no such cart' } }, { status: 404 })
		return Response.json({ data: { methods: [{ code: 'cod', name: 'Cash on delivery' }, { code: 'afterpay', name: 'Afterpay' }], currency: 'INR' } })
	}
	try {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
		m.clearStoreCache()
		const svc = new m.PaymentMethodService(engine)
		await svc.list({})
		await svc.list({})
		const want = { cart: 'cart_q', country: 'IN', state: 'Maharashtra', postcode: '411001' }
		assert.deepEqual(asked, [want, want], 'not cached across carts or address changes')

		const checkout = new m.CheckoutService(engine)
		assert.deepEqual((await checkout.listMethods()).methods.map((x) => x.code), ['cod', 'afterpay'])
		assert.deepEqual(asked[2], want)

		gone = true
		asked.length = 0
		const { data } = await svc.list({})
		assert.deepEqual(asked, [want, {}], 'asked again without the cart')
		assert.deepEqual(data.map((x) => x.engineCode), ['cod', 'afterpay'])
	} finally {
		leaveBrowser()
	}
})

test('delivery rates name the city for a carrier’s live rate, and a renamed method is quoted by its engine code', async () => {
	quoteBrowser(shopper)
	const asked = []
	const quotes = []
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (u.pathname === '/api/checkout/rates') {
			asked.push(Object.fromEntries(u.searchParams))
			return Response.json({ data: { rates: [{ rate_id: -3, name: 'Courier', price: inr(9900) }], currency: 'INR' } })
		}
		if (u.pathname === '/api/checkout/quote') {
			quotes.push(JSON.parse(init.body))
			return Response.json({ data: { subtotal: inr(1000), shipping: inr(0), discount: null, tax: inr(0), tax_inclusive: false, payment_fee: inr(0), total: inr(1000) } })
		}
		return Response.json({ data: [] })
	})
	try {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
		const rates = await svc.getShippingRates({ cartId: 'cart_q' })
		assert.deepEqual(asked[0], { cart: 'cart_q', country: 'IN', state: 'Maharashtra', postcode: '411001', city: 'Pune' })
		assert.equal(rates.data[0].id, '-3', 'a live rate’s id is the engine’s, negative and all')

		await svc.getQuote({ method: 'KLARNA_CHECKOUT' })
		await svc.getQuote({ method: 'TABBY' })
		assert.deepEqual(quotes.map((q) => q.method), ['klarna', 'tabby'])
		assert.equal(quotes[0].postcode, '411001')
		assert.ok(!('city' in quotes[0]), 'the quote’s body takes no city: the engine refuses a field it does not know')
	} finally {
		leaveBrowser()
	}
})

test('the return page asks each new gateway about its payment by the checkout’s reference', async () => {
	const kept = {}
	const keep = (o) => (kept.gocommerce_orders = JSON.stringify([{ number: 'GC-1', token: 't', cartId: 'c', reference: 'ref/1', ...o }]))
	let search = ''
	globalThis.window = {
		location: { origin: 'http://storefront.test', hostname: 'storefront.test', get search() { return search } },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} },
	}
	globalThis.document = { cookie: '' }
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
	const order = {
		id: 1, number: 'GC-1', status: 'pending', currency: 'USD',
		subtotal: { amount_minor: 1000, currency: 'USD' }, total: { amount_minor: 1000, currency: 'USD' },
		email: 'a@example.com', lines: [], fulfillments: [], address: {}, created_at: '', updated_at: '',
	}
	const asks = async (provider) => {
		const seen = []
		const svc = new m.OrderService(async (url, init) => {
			if (init.method === 'POST') {
				seen.push(url.replace('http://engine.test', ''))
				return Response.json({ data: { order: 'GC-1', payment_status: 'pending' } })
			}
			return Response.json({ data: { ...order, payment_provider: provider, payment_status: 'pending' } })
		})
		await svc.getOrder('GC-1')
		return seen
	}
	const routes = {
		mollie: '/x/payments-mollie/payments/ref%2F1/verify',
		square: '/x/payments-square/orders/ref%2F1/verify',
		authorizenet: '/x/payments-authorizenet/payments/ref%2F1/verify',
		checkoutcom: '/x/payments-checkoutcom/sessions/ref%2F1/verify',
		mercadopago: '/x/payments-mercadopago/preferences/ref%2F1/verify',
		xendit: '/x/payments-xendit/invoices/ref%2F1/verify',
		tap: '/x/payments-tap/charges/ref%2F1/verify',
		tabby: '/x/payments-tabby/payments/ref%2F1/verify',
		tamara: '/x/payments-tamara/orders/ref%2F1/verify',
		simpl: '/x/payments-simpl/transactions/ref%2F1/verify',
		klarna: '/x/payments-klarna/sessions/ref%2F1/complete',
		afterpay: '/x/payments-afterpay/checkouts/ref%2F1/complete',
		affirm: '/x/payments-affirm/checkouts/ref%2F1/complete',
		zip: '/x/payments-zip/checkouts/ref%2F1/complete',
	}
	try {
		keep({})
		for (const [provider, route] of Object.entries(routes)) assert.deepEqual(await asks(provider), [route], provider)
		assert.deepEqual(await asks('easebuzz'), [], 'Easebuzz posts the shopper back to the engine, which checks it there')
		assert.deepEqual(await asks('paytabs'), [], 'and so does PayTabs')

		search = '?cart_id=c&orderToken=ref%2F1&status=CANCELLED'
		assert.deepEqual(await asks('afterpay'), ['/x/payments-afterpay/checkouts/ref%2F1/complete?status=CANCELLED'], 'a shopper who backed out is not captured')
		search = '?orderToken=other&status=CANCELLED'
		assert.deepEqual(await asks('afterpay'), [routes.afterpay], 'another checkout’s status is not passed on')

		keep({ provider: 'newpay', verify: '/x/payments-newpay/sessions/abc/verify?store=s1' })
		assert.deepEqual(await asks('newpay'), ['/x/payments-newpay/sessions/abc/verify?store=s1'], 'the route the engine named is followed')
		assert.deepEqual(await asks('mollie'), [routes.mollie], 'not once the order has moved to another gateway')
	} finally {
		delete globalThis.window
		delete globalThis.document
	}
})

test('a checkout keeps its gateway and the route the engine names, and a replay points the order at its latest payment', async () => {
	quoteBrowser(shopper)
	const order = { id: 9, number: 'GC-9', status: 'pending', payment_status: 'pending', payment_provider: 'mollie', currency: 'INR', total: inr(1000), address: {}, created_at: '', updated_at: '' }
	let answer
	const svc = new m.CheckoutService(async (url) => {
		const path = new URL(String(url)).pathname
		if (path === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (path === '/api/checkout/mollie') return Response.json({ data: answer })
		return Response.json({ data: [] })
	})
	try {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
		answer = { order: { ...order, access_token: 'tok' }, payment: { kind: 'redirect', provider: 'mollie', reference: 'tr_1', client_data: { url: 'https://mollie.test/1', verify_url: 'https://engine.test/x/payments-mollie/payments/tr_1/verify?store=s1' } } }
		const placed = await svc.checkout('mollie', { cartId: 'cart_q', returnUrl: 'https://shop.test/checkout/success?cart_id=cart_q' })
		assert.equal(placed.payment.redirectUrl, 'https://mollie.test/1')
		const kept = () => JSON.parse(globalThis.window.localStorage.getItem('gocommerce_orders'))[0]
		assert.deepEqual(kept(), { number: 'GC-9', token: 'tok', cartId: 'cart_q', reference: 'tr_1', provider: 'mollie', verify: '/x/payments-mollie/payments/tr_1/verify?store=s1' })

		answer = { order, payment: { kind: 'redirect', provider: 'mollie', reference: 'tr_2', client_data: { url: 'https://mollie.test/2' } } }
		await svc.checkout('mollie', { cartId: 'cart_q', returnUrl: 'https://shop.test/checkout/success?cart_id=cart_q' })
		assert.deepEqual(kept(), { number: 'GC-9', token: 'tok', cartId: 'cart_q', reference: 'tr_2', provider: 'mollie' }, 'the token stays; the payment is the new one')

		answer = { order: { ...order, number: 'GC-10', access_token: 't2' }, payment: { kind: 'redirect', provider: 'mollie', reference: 'tr_3', client_data: { url: 'https://evil.test/x', verify_url: 'https://evil.test/steal' } } }
		await svc.checkout('mollie', { cartId: 'cart_q' })
		assert.equal(kept().verify, undefined, 'only an engine module’s own route is kept')
	} finally {
		leaveBrowser()
	}
})

test('Braintree: checkout answers the Drop-in’s token, and the nonce is charged through the engine’s route', async () => {
	quoteBrowser(shopper)
	const charged = []
	let decline = false
	const svc = new m.CheckoutService(async (url, init) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/carts/cart_q') return quoteCart('asha@example.com')
		if (u.pathname === '/api/checkout/braintree') {
			return Response.json({
				data: {
					order: { id: 4, number: 'GC-4', access_token: 'tok', status: 'pending', payment_status: 'pending', payment_provider: 'braintree', currency: 'INR', total: inr(1000), address: {}, created_at: '', updated_at: '' },
					payment: { kind: 'client_action', provider: 'braintree', reference: 'bt_ref', client_data: { client_token: 'ctok', charge_url: 'https://engine.test/x/payments-braintree/charges/bt_ref?store=s1', mode: 'sandbox' } },
				},
			})
		}
		if (u.pathname.startsWith('/x/payments-braintree/charges/')) {
			charged.push({ path: u.pathname, body: JSON.parse(init.body), method: init.method })
			if (decline) return Response.json({ error: { code: 'payment_declined', message: 'Braintree did not take the payment: declined' } }, { status: 402 })
			return Response.json({ data: { order: 'GC-4', payment_status: 'paid' } })
		}
		return Response.json({ data: [] })
	})
	try {
		m.BaseService.setCredentials({ apiUrl: 'http://engine.test' })
		const bt = await svc.checkoutBraintree({ cartId: 'cart_q' })
		assert.deepEqual(bt, { order_no: 'GC-4', orderNo: 'GC-4', clientToken: 'ctok', reference: 'bt_ref', mode: 'sandbox' })
		assert.deepEqual(await svc.chargeBraintree({ reference: 'bt_ref', nonce: 'fake-nonce' }), { orderNo: 'GC-4', order_no: 'GC-4', paymentStatus: 'paid' })
		assert.deepEqual(charged[0], { path: '/x/payments-braintree/charges/bt_ref', body: { payment_method_nonce: 'fake-nonce' }, method: 'POST' })
		decline = true
		await assert.rejects(svc.chargeBraintree({ reference: 'bt_ref', nonce: 'n2' }), { status: 402, message: /declined/ })
		await assert.rejects(svc.chargeBraintree({ reference: 'bt_ref', nonce: '' }), { status: 400 })
		assert.equal(charged.length, 2, 'no charge is asked for without a nonce')
	} finally {
		leaveBrowser()
	}
})

test('a shopper downloads their own data and closes their own account, confirmed by password or code', async () => {
	quoteBrowser({})
	try {
		globalThis.window.localStorage.setItem('gocommerce_token', 'tok')
		const calls = []
		let answer = { data: { orders: 2, carts: 1, modules: ['identity'] } }
		let status = 200
		const users = new m.UserService(async (url, init) => {
			const path = new URL(String(url)).pathname
			calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, auth: String(init.headers.Authorization) })
			if (path === '/x/identity/me/export') return Response.json({ data: { account: { email: 'asha@example.com' }, orders: [], modules: {} } })
			if (path === '/x/identity/me/close/code') return Response.json({ data: { expires_in_minutes: 10, phone: '••••3210' } }, { status: 202 })
			return Response.json(answer, { status })
		})

		const data = await users.exportMyData()
		assert.equal(data.account.email, 'asha@example.com', 'the document is handed over as the engine wrote it')
		assert.deepEqual([calls[0].path, calls[0].method], ['/x/identity/me/export', 'GET'])
		assert.match(calls[0].auth, /^Bearer /)

		assert.deepEqual(await users.requestDeleteCode(), { expiresInMinutes: 10, codeLength: 4, phone: '••••3210' })
		assert.deepEqual([calls[1].path, calls[1].method], ['/x/identity/me/close/code', 'POST'])

		// A refusal keeps the session and says why, with the orders still to ship.
		status = 409
		answer = { error: { code: 'orders_open', message: 'Ship or cancel GC-7 first', details: { orders: ['GC-7'] } } }
		await assert.rejects(users.deleteUser({ password: 'pw' }), (err) => {
			assert.equal(err.name, 'GoCommerceError')
			assert.deepEqual([err.status, err.code, err.details?.orders], [409, 'orders_open', ['GC-7']])
			return true
		})
		assert.equal(globalThis.window.localStorage.getItem('gocommerce_token'), 'tok', 'a refused close keeps the session')

		// A wrong password or code is a 422: the shopper is still signed in and tries again.
		status = 422
		for (const [code, confirm] of [['wrong_password', { password: 'nope' }], ['invalid_code', { code: '0000' }]]) {
			answer = { error: { code, message: 'not right' } }
			await assert.rejects(users.deleteUser(confirm), (err) => {
				assert.deepEqual([err.name, err.status, err.code], ['GoCommerceError', 422, code])
				return true
			})
			assert.equal(globalThis.window.localStorage.getItem('gocommerce_token'), 'tok', `${code} keeps the session`)
		}

		// Nothing to confirm with is refused before any call, as is a bare id from another connector's habit.
		const before = calls.length
		for (const arg of [undefined, {}, { password: '', code: '  ' }, '42']) {
			await assert.rejects(users.deleteUser(arg), (err) => {
				assert.deepEqual([err.name, err.status, err.code], ['GoCommerceError', 400, 'validation'])
				return true
			})
		}
		assert.equal(calls.length, before, 'no request without a confirmation')
		assert.equal(globalThis.window.localStorage.getItem('gocommerce_token'), 'tok')

		status = 200
		answer = { data: { orders: 2, carts: 1, modules: ['identity'] } }
		assert.deepEqual(await users.deleteUser({ code: ' 1234 ' }), { ordersAnonymised: 2 })
		const close = calls.at(-1)
		assert.deepEqual([close.path, close.method, close.body], ['/x/identity/me/close', 'POST', { code: '1234' }])
		assert.equal(globalThis.window.localStorage.getItem('gocommerce_token'), null, 'closing ends the session here')

		assert.equal(m.toUser({ id: 1, email: '', email_verified: false, name: '', phone: '+91', has_password: false, created_at: '', updated_at: '' }).hasPassword, false)
		assert.equal(m.toUser({ id: 1, email: 'a@b', email_verified: true, name: '', phone: '', created_at: '', updated_at: '' }).hasPassword, true, 'an older engine reads as a password account')
	} finally {
		leaveBrowser()
	}
})

// A browser with a cookie jar that keeps what script may write, and localStorage, behind /backend.
function sessionBrowser(kept = {}) {
	const jar = new Map()
	globalThis.window = {
		location: { origin: 'https://shop.test', hostname: 'shop.test', protocol: 'https:' },
		localStorage: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => (kept[k] = String(v)), removeItem: (k) => delete kept[k] },
	}
	globalThis.document = {
		get cookie() {
			return [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
		},
		set cookie(line) {
			const [pair, ...attrs] = line.split(';')
			const at = pair.indexOf('=')
			const name = pair.slice(0, at).trim()
			if (attrs.some((a) => /expires=Thu, 01 Jan 1970/i.test(a))) jar.delete(name)
			else jar.set(name, pair.slice(at + 1).trim())
		},
	}
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: '/backend' })
	return { jar, kept }
}

function leaveSessionBrowser() {
	delete globalThis.window
	delete globalThis.document
	m.BaseService.setCredentials({ apiUrl: undefined, proxyPath: undefined })
}

const ada = { id: 9, email: 'ada@example.com', email_verified: true, name: 'Ada Lovelace', phone: '', created_at: '', updated_at: '' }
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString()

test('behind a proxy that keeps the session, the browser holds no token and asks the proxy to attach it', async () => {
	const { jar, kept } = sessionBrowser()
	const seen = []
	try {
		const svc = new m.UserService(async (url, init) => {
			const path = new URL(String(url)).pathname
			seen.push({ path, headers: init.headers })
			// The storefront's proxy set the HttpOnly cookie and emptied the token.
			if (path === '/backend/x/identity/login') return Response.json({ data: { token: '', expires_at: tomorrow(), record: ada } })
			if (path === '/backend/x/identity/me/cart') return Response.json({ data: { id: 'cart_1' } })
			if (path === '/backend/x/identity/logout') return new Response(null, { status: 204 })
			return Response.json({ data: ada })
		})
		const me = await svc.login({ email: 'ada@example.com', password: 'pw' })
		assert.equal(seen[0].headers[m.SESSION_HEADER], '0', 'the sign-in says the token may be kept by the proxy')
		assert.equal(me.userId, '9')
		assert.equal(kept.gocommerce_token, undefined, 'no token in localStorage')
		assert.equal(jar.has('connect.sid'), false, 'no session cookie written by script')
		assert.match(decodeURIComponent(jar.get('me')), /"userId":"9"/)
		assert.equal(m.signedIn(), true)

		await svc.getMe()
		const read = seen.find((s) => s.path === '/backend/x/identity/me')
		assert.equal(read.headers[m.SESSION_HEADER], '1')
		assert.equal(read.headers.Authorization, undefined)

		await svc.logout()
		assert.equal(seen.find((s) => s.path === '/backend/x/identity/logout').headers[m.SESSION_HEADER], '1')
		assert.equal(jar.has('me'), false)
		assert.equal(m.signedIn(), false)
		await assert.rejects(svc.getMe(), (err) => err.status === 401)
	} finally {
		leaveSessionBrowser()
	}
})

test('an answer that still carries the token keeps it in the browser, as before', async () => {
	const { jar, kept } = sessionBrowser()
	try {
		const svc = new m.UserService(async (url, init) => {
			const path = new URL(String(url)).pathname
			if (path === '/backend/x/identity/login') return Response.json({ data: { token: 'sess_7', expires_at: tomorrow(), record: ada } })
			if (path === '/backend/x/identity/me') {
				assert.equal(init.headers.Authorization, 'Bearer sess_7')
				assert.equal(init.headers[m.SESSION_HEADER], '0', 'the bearer goes as it is; the proxy attaches nothing')
			}
			return Response.json({ data: path.endsWith('/me/cart') ? { id: 'c' } : ada })
		})
		await svc.login({ email: 'ada@example.com', password: 'pw' })
		assert.equal(kept.gocommerce_token, 'sess_7')
		assert.equal(jar.get('connect.sid'), 'sess_7')
		await svc.getMe()
	} finally {
		leaveSessionBrowser()
	}
})

test('a session the engine refuses signs the browser out, kept by the proxy or not', async () => {
	const { jar } = sessionBrowser()
	jar.set('me', encodeURIComponent(JSON.stringify({ userId: '9', role: 'USER' })))
	try {
		const svc = new m.UserService(async () => Response.json({ error: { message: 'unauthorized', code: 'unauthorized' } }, { status: 401 }))
		assert.equal(m.signedIn(), true)
		await assert.rejects(svc.getMe(), (err) => err.status === 401)
		assert.equal(m.signedIn(), false)
		assert.equal(jar.has('me'), false)
	} finally {
		leaveSessionBrowser()
	}
})

test('a seller applies through the engine, and the password Litekart sent stays behind', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const seen = []
	const svc = new m.AuthService(async (url, init) => {
		seen.push({ url: String(url), method: init?.method, body: JSON.parse(init?.body ?? 'null') })
		return Response.json({ data: { received: true, name: 'Harbour Pottery', status: 'pending' } }, { status: 201 })
	})
	const out = await svc.joinAsVendor({
		firstName: 'Asha',
		lastName: 'Rao',
		businessName: ' Harbour Pottery ',
		email: 'asha@harbour.example',
		phone: '+91 98765 43210',
		about: 'Hand-thrown pottery',
		password: 'secret-password',
		role: 'vendor',
		origin: 'https://shop.example',
	})
	assert.deepEqual(out, { received: true, name: 'Harbour Pottery', status: 'pending' })
	assert.equal(seen.length, 1)
	assert.equal(seen[0].url, 'http://engine.test/api/vendors/applications')
	assert.equal(seen[0].method, 'POST')
	assert.deepEqual(seen[0].body, {
		name: 'Harbour Pottery',
		contact_name: 'Asha Rao',
		email: 'asha@harbour.example',
		phone: '+91 98765 43210',
		about: 'Hand-thrown pottery',
	})
	assert.ok(!JSON.stringify(seen[0].body).includes('secret-password'), 'no password leaves the browser')
})

test('a seller application says plainly when the store takes none, and passes the engine’s reasons on', async () => {
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test', proxyPath: undefined, baseDomain: undefined })
	const answer = { status: 404, body: { error: { code: 'not_found', message: 'no route for POST /api/vendors/applications' } } }
	const svc = new m.AuthService(async () => Response.json(answer.body, { status: answer.status }))
	const form = { contactName: 'Asha Rao', businessName: 'Harbour', email: 'asha@harbour.example', phone: '9876543210' }
	await assert.rejects(svc.joinAsVendor(form), (err) => err.status === 404 && /not taking seller applications/.test(err.message))

	answer.status = 400
	answer.body = { error: { code: 'validation', message: 'email is not a valid address' } }
	await assert.rejects(svc.joinAsVendor(form), (err) => err.status === 400 && /email is not a valid address/.test(err.message))

	answer.status = 429
	answer.body = { error: { code: 'rate_limited', message: 'too many applications from here; try again in 40 minutes' } }
	await assert.rejects(svc.joinAsVendor(form), (err) => err.status === 429 && /40 minutes/.test(err.message))
})

test('the join-as-vendor page opens with the marketplace plugin, before the store has a seller', async () => {
	m.clearStoreCache()
	m.BaseService.setCredentials({ apiUrl: 'http://engine.test/', proxyPath: undefined, baseDomain: undefined })
	m.setStaticStore(() => ({ id: 'from_config', name: 'Shop', plugins: {} }))
	let plugins = [{ key: 'marketplace', title: 'Other sellers (marketplace)', settings: {} }]
	const svc = new m.StoreService(async (url) => {
		const u = new URL(String(url))
		if (u.pathname === '/api/checkout') return Response.json({ data: { currency: 'INR', methods: [] } })
		if (u.pathname === '/api/plugins') return Response.json({ data: plugins })
		return Response.json({ data: [] })
	})
	const on = await svc.getStoreByIdOrDomain()
	assert.deepEqual(on.plugins.vendorApplications, { active: true })
	assert.deepEqual(on.plugins.marketplace, { active: false }, 'no seller yet, so no seller pages')

	m.clearStoreCache()
	plugins = []
	assert.deepEqual((await svc.getStoreByIdOrDomain()).plugins.vendorApplications, { active: false })
})
