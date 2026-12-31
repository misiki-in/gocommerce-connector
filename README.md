# @misiki/gocommerce-connector

[Svelte Commerce](https://github.com/itswadesh/svelte-commerce) on a
[GoCommerce](https://github.com/itswadesh/gocommerce) engine.

The storefront talks to every backend through a connector: a package that maps
one platform's API onto a shared surface of some forty services (`product`,
`cart`, `checkout`, `order`, `user`, `address`, …). This is GoCommerce's. It
covers the engine's public API and the storefront modules it ships — accounts,
reviews, wishlists, content pages, menus, FAQ, contact and search — and says
plainly where the two do not meet.

## Install

```bash
bun remove @misiki/litekart-connector @misiki/vendure-connector
bun add @misiki/gocommerce-connector
```

The storefront runs on whichever `@misiki/*-connector` is installed. If you keep
another one installed, set `PUBLIC_CONNECTOR=@misiki/gocommerce-connector`.

```bash
# .env
PUBLIC_GOCOMMERCE_API_URL=https://api.shop.example    # the engine
PUBLIC_GOCOMMERCE_PROXY_PATH=/gocommerce              # see "The browser and CORS"
# PUBLIC_GOCOMMERCE_CHANNEL=web                       # a sales channel, if the store has several
# PUBLIC_GOCOMMERCE_STORE=acme                        # under `gocommerce platform`, on a shared API host
# PUBLIC_GOCOMMERCE_BASE_DOMAIN=shopnx.in             # or every store: acme.shopnx.in is store `acme`
# PUBLIC_GOCOMMERCE_LANGUAGE=fr                       # ask for this language (?lang=) on every read
```

**Leave `PUBLIC_LITEKART_API_URL` unset.** The storefront rewrites every
server-side request whose path starts with `/api` to that host, and the
engine's routes start with `/api` too.

### The engine

This version needs the engine release named in `package.json`'s
`gocommerce.engine` (`">=1.2.351"` today), or newer. npm does not check it, so
check it before deploying a storefront: `node scripts/engine-range.mjs v1.2.351`
exits 1 when that engine is too old. 1.2.351 is the first release after
v1.2.350; the returns-only, legal-name and per-variant quantity-pricing fields
this version reads are on the engine's master but not in v1.2.350.

Start it with the modules the storefront has screens for. The flags go before
`serve`; the engine ignores any that come after it.

```bash
gocommerce -identity -wishlist -reviews -cms -faq -menus serve
```

Each is optional. Without `-identity` there is no sign-in (guest checkout
always works); without `-reviews` products show no stars; and so on. Add
`-meilisearch` (with `MEILI_HOST` and keys), `-algolia` or `-typesense` for
typo-tolerant search once a store switches that plugin on,
`-newsletter` and `-contact` for the signup box and contact form,
`-whatsapp` for WhatsApp order updates, and `-b2b` for
business buyers (see "Beyond the storefront's screens").

### The browser and CORS

The engine sends CORS headers only to the origins listed in
`GOCOMMERCE_CORS_ORIGINS` (comma-separated, or `*` for any). Unset, a browser on
the storefront's origin cannot read a response from the engine's. Server-side
rendering is unaffected; it is the bag, sign-in and checkout — which run in the
browser — that need a route.

The simplest is to list the storefront's origin when starting the engine,
`GOCOMMERCE_CORS_ORIGINS=https://shop.example`, and leave
`PUBLIC_GOCOMMERCE_PROXY_PATH` unset. The browser then calls
`PUBLIC_GOCOMMERCE_API_URL` directly, so that has to be an address the
shopper's browser can reach.

Or proxy a path on the storefront's own origin to the engine and name it in
`PUBLIC_GOCOMMERCE_PROXY_PATH`. The browser then calls
`https://shop.example/gocommerce/api/carts`, and the server keeps calling
`PUBLIC_GOCOMMERCE_API_URL` directly. With Caddy:

```caddyfile
shop.example {
	handle_path /gocommerce/* {
		reverse_proxy engine:8080
	}
	reverse_proxy storefront:3000
}
```

or nginx:

```nginx
location /gocommerce/ { proxy_pass http://engine:8080/; }
location /            { proxy_pass http://storefront:3000; }
```

Serving the storefront and the engine from one origin works too; then leave the
proxy path unset and point the API URL at that origin.

### One storefront for every store

Under `gocommerce platform` a storefront can sell for one store, named in
`PUBLIC_GOCOMMERCE_STORE`, or for all of them. Set `PUBLIC_GOCOMMERCE_BASE_DOMAIN`
to the domain the engine hands out subdomains of and point every
`<slug>.<base domain>` at the one deployment: a request for `acme.shopnx.in` is
sent to the engine with `X-Store: acme`, by the same rule the engine applies to
its own host (one label, case-insensitive, a port ignored). A host outside the
base domain falls back to `PUBLIC_GOCOMMERCE_STORE`; without one it is sent as
it is, `X-Store: chillish.in`, which the engine answers when a store has added
and verified that domain. Point a store's own domain at this deployment and it
shows that store.

The browser knows its own host. The server does not, so tell the connector where
to read it, once, from `src/hooks.server.ts`:

```ts
import { getRequestEvent } from '$app/server'
import { setRequestHost } from '@misiki/gocommerce-connector'

setRequestHost(() => getRequestEvent().url.hostname)
```

Each store renders with the name, email and phone its owner set in the panel
(`GET /api/store`); the static record's values stand only where the owner left
one empty. Store-level facts (name, plugins, currency, menus) are cached per
store, so two stores on one process never see each other's. A host under the base domain that names
a store the engine does not have makes `getStoreByIdOrDomain` throw a
`GoCommerceError` with status 404 and "store not found" in its message, which
Svelte Commerce renders as its own "Store not found" page. An engine that is
down stays best-effort: the storefront renders from its static record.

## What maps to what

| Storefront | Engine |
| --- | --- |
| product page, listings, search | `/api/products`, `/api/products/slug/{slug}` (an id or SKU also works) |
| category pages and tree | `/api/categories`, `/api/categories/{slug}` — a category sells its descendants |
| the filter rail's categories | the counts from `/api/products?facets=1`, each with its ancestors from `/api/categories?flat=1`, in tree order and with its `depth`. A parent counts its whole subtree |
| collections | `/api/collections`, `/api/collections/{slug}` |
| featured / trending shelves | the collection with slug `featured` / `trending`; newest products when there is none |
| product page extras | on the product from `/api/products/slug/{slug}` (D134): `highlights`, `freeGift` and `sections` (named sections such as Ingredients, each `{title, text}`, GoCommerce D534), `manufactured` and `expires` (a month as `08/2026`, or null when blank, GoCommerce D542; the lead variant's own pair when it has one, and each variant carries its own or else the product's, D551) from the product's own metadata, `soldAtLeast` when the shop shows sold counts (null otherwise, never zero), and the product's videos after its pictures in `images` (and alone in `videos`), so the gallery plays them; each variant's `images` likewise holds its colour's uploaded videos among its pictures in the merchant's order, `videos` lists them, and its `thumbnail` is always a picture |
| size chart | `sizeChart` on the product from `/api/products/slug/{slug}` (D329): `{ unit: 'in' \| 'cm', columns, rows: [{ size, values }] }`, the product's own or else its category's, every row padded to the columns; null when there is none |
| bag | `/api/carts…`, `/api/carts/{token}/discount`. When the engine answers an add with `cart_not_found` or `cart_checked_out`, the line goes to a fresh cart. An older engine without those codes is read by its words |
| quantity pricing (D566) | `quantityPrices` on the product from `/api/products/slug/{slug}`: `[{ from, to, price }]`, the price per unit from `from` units up to `to` (null on the last), in major units; empty when the product has none or its store is not on Pro. The bag's lines are priced by the engine, so a line's `price` is already the slab its quantity reaches |
| quantity pricing on chosen variants (D608) | `quantityPriced` on each of a product's variants: true when the product's `quantityPrices` price it, false when the merchant left it out, so it keeps its own price at any quantity. The engine prices the bag line either way; this tells the product page when to show the table. Needs an engine with D608; older ones read as true |
| chat plugin settings | every saved `max-chat` setting, `bot` included when set, reaches the storefront |
| a variant's own minimum (D592) | `minQuantity` on each of a product's variants and `variantMinQuantity` on each bag line: the fewest of that one variant an order may carry, counted over its units alone, or `null` when there is none. Set, it replaces the product's `minQuantity` for that variant, so 1 sells it singly; a pack size's own minimum (`packMinQuantity`) replaces it in turn. Adding fewer tops the line up to it, and checkout refuses a line set below it with `below_minimum_quantity`. Needs an engine with D592 |
| a pack's own minimum | `minQuantity` on each of a variant's `packs` and `packMinQuantity` on each bag line bought by the pack: the fewest packs an order may carry, or null when the pack has none. Unlike the product's, 1 is a real minimum here: the nearest one set (pack, then variant, then product) replaces the others. Needs an engine with pack minimums; an older one sends neither, so both read as null and the variant's and product's minimums apply as before |
| a pack's weight and photo | `weightGrams` on each of a variant's `packs`: one pack's weight in grams, the figure the engine prices shipping on, its own when `ownWeight` and otherwise units times the variant's, or null when neither is known; and `image`, the product picture to show when the shopper picks that pack, or null to leave the gallery as it is. An engine from before them sends neither, which reads as null |
| a weight in its own unit (D592) | `weight` and `weightUnit` on a product and each of its variants are the weight as the merchant entered it: `500` `ml`, `1.5` `L`, `2` `kg`, read off the engine's rendered `weight`. Before 0.113.0 they were always grams with `g`, so a bottle saved in millilitres or litres showed in grams. An engine that sends no unit still gives grams |
| minimum as a mix (D554) | `minQuantityMixed` on the product (and on each bag line) when the store sells the minimum across variants in any mix. `cartService.addMix({ lines: [{ variantId, qty }] })` adds them all in one call, all or none; a mix short of the minimum is refused with `below_minimum_quantity` |
| Complete the set (add-ons) | `/api/add-ons?product_id=` — `productService.listAddOns({ product })`, each at the price ticking it adds (`price`) beside its own (`regularPrice`); `cartService.addAddOn({ addOnId })` after the product is in the bag. The engine keeps the offer price only while the product is in the bag, one for each |
| 3D and 360° view (T166) | `/x/product-3d/products/slug/{slug}` — `product3dService.bySlug(slug)`, or `/x/product-3d/products/{id}` — `product3dService.byId(productId)`: `{ productId, views }`, each view `{ variantId, kind, model, frames, poster }`. `variantId` is a string, or null for a view of every variant. A `model` view carries `model: { url, mime, sizeBytes, sizeMm, anchors }` (`sizeMm` null and `anchors` empty when the file gives none) and no frames; a `spin` carries its 8 to 72 `frames` (`{ url, alt }`, in turning order) and `model: null`. Every address goes through the proxy path. Null while ext/product-3d is off (read from `/api/plugins`, so no request is made per product), for a product with no view (the engine's 404), and on any failure; a view of a kind this connector does not know is left out |
| product customizer (D162) | `/x/customizer/products/{id}` — `customizerService.setup(productId)`: the product's design editor (mockup, overlay, print area and print size, tools, fonts, stickers, smallest sharp photo, consent line), with every picture through the proxy path so a canvas that draws it can still be exported. Null while ext/customizer is off (read from `/api/plugins`, so no request is made per product), for a product that cannot be designed, and on any failure. `/x/customizer/uploads` — `customizerService.upload(file)`: a photo, preview or print file, sent as the multipart field `file`; a refusal (413, 415, 422, 429, 501) is thrown with the engine's message. `/x/customizer/designs` — `customizerService.saveDesign({ productId, variantId, previewUploadId, printUploadId, document })`, with the version 1 document sent as the engine keeps it on the order. `cartService.addToCart({ variantId, designId })` puts the design in the bag on a line of its own; cart and order lines carry `designId` and `designPreview`, both null on a line sold as it is, and an `orderService.buyAgain()` line carries its `designId` and its product's `designable`. Every product, in a listing and a search hit too, carries `designable`: true when it is sold only made to a design (open the editor, offer no quick add), false for a plain product (skip `setup`), and undefined when the engine does not say, from an older engine or a search index built before GoCommerce #215 (ask `setup`). For a plain line of a designable product, `cartService.addToCart` throws a `GoCommerceError` with `code` `design_required` and status 409, and a bag that is still open stays as it was. **Second shape (D630, 0.133.0):** `setup` also says `version`, `mode` (`print`, or `engrave`: words at `positions`, each with its photo, box, `maxLines`, `maxChars`, fonts, ink, `charge` and 3D `anchor`), `required` (false: sold plain too) and `sides` (each with its mockup, `variantMockups`, overlay, print area, `printSize` with `bleedMm` and `safeMm`, `printPx` and `charge`), plus `templates` and fonts with their `subsets` and `source`; a setup of the first shape reads as one side, `front`, and the first side's `mockup`, `printArea` and `printSize` are still there (null on an engraving). `upload(file, name, { dpi })` uploads a print file. `saveDesign({ productId, variantId, document, prints, previews })` saves a version 2 design, its files named by side, and answers its `charge`. `cartService.addAddOn({ addOnId, designId })` (or `addToCart` with both) adds an add-on made to a design saved for the add-on's own product. A product carries `customizable` (designable alone from an older engine), a cart line `designCharge`, and an order line `designKind`, `designSides`, `engravings` and `designCharge` |
| files with the order (D444) | `/x/order-files/asks?products=` — `orderFileService.asks(productIds)`: what checkout asks for the whole order (`order`, null for nothing) and which of these products ask for a file of their own (label, required, `accept`: `images_pdf`, `images` or `pdf`), and `maxBytes`. Nothing while ext/order-files is off (read from `/api/plugins`). `orderFileInputAccept(accept)` is the file input's `accept` attribute. `/x/order-files/carts/{token}/files` — `orderFileService.upload({ lineId, file })` for a bag line, or without `lineId` for the whole order (a second replaces the first; a refusal is a `GoCommerceError` with the engine's sentence), `list()` and `remove({ id })`. A required file missing refuses the checkout with the engine's sentence naming it. `orderService.getOrder()` carries `files`, each with `url` (opens it) and `downloadUrl`, links that hold the order's key like `invoiceLink`; null from a store without the module |
| You may also like | `/api/cross-sells?product_id=` — `productService.listCrossSells({ product })`, curated only; the bag's `/api/carts/{token}/cross-sells` — `cartService.listCrossSells()`, which includes the collection the shop chose for every basket (D134), falling back to the first item's related products |
| the bag's offers and free delivery | `/api/carts/{token}/offers` — `cartService.getOffers()` and the coupon drawer's `couponService.listCoupons()`: only the codes the shop chose to show; `/api/carts/{token}/free-shipping` — `cartService.getFreeShipping()`, from the store's own rates, null when it cannot say |
| gift cards (D250) | `PUT`/`DELETE /api/carts/{token}/gift-card` — `cartService.applyGiftCard({ code })` and `removeGiftCard()`; the bag's `giftCard` is `{ last4, balance }`, the checkout quote's `giftCard` is `{ last4, amount }` and its `total` is what is left to pay. An order has `giftCardAmount` (what cards paid; it came to `total` plus this) and `giftCards`, the cards it bought, each with its `code` and `balance` |
| delivery options | `/api/checkout/rates` |
| payment methods | `/api/checkout` — cash on delivery, Razorpay, Cashfree on a rupee store, and the hosted-page gateways (see below) |
| place order | `POST /api/checkout/{code}` with an `Idempotency-Key` |
| order lookup | `/api/orders/{number}?token=` (guest), `/x/identity/me/orders` (account) |
| Pay by UPI (D277) | `checkoutService.checkout('upi')` places it; an unpaid order's `upi` is `{ url, qrSvg, vpa, payee }`, the upi:// link and its QR code; `POST /api/orders/{number}/upi-reference` — `orderService.submitUpiReference({ orderNo, reference })` records the 12-digit UPI reference as the order's `paymentReference` |
| Replacement requests (D335) | A signed-in shopper's own order carries `replacement: { openUntil, photoRequired, replacementOnly, maxPhotos, requests }` in a store that takes them, `openUntil` null once the window has closed; `POST /x/identity/me/orders/{number}/replacements` — `orderService.requestReplacement({ orderNo, lines: [{ lineId, qty }], description, photos })` sends the request as a multipart form. With `replacementOnly` false, `kind: 'return'` asks for a return instead; each request's `returned` turns true once the store has recorded the goods back (D355, an engine with `return_id`), and any refund stays the store's to make. Where the store takes exchanges (D383), `exchange` maps each `lineItems[].id` to `[{ variantId, label }]`, the same-price, in-stock sizes or colours; `kind: 'exchange'` with `variantId` on each line asks for one, and the request's lines carry `exchangeLabel` |
| Part-paid cash on delivery (D297) | listed as `COD_PARTIAL` with `advance`, `minTotal` (twice the advance) and `refundNote`; `checkoutService.getQuote({ method: 'COD_PARTIAL' })` adds `partialCod: { payNow, payOnDelivery, refundNote }` or throws 422 `partial_cod_unavailable`; `checkoutService.checkoutCodPartial({ cartId, origin })` answers `gateway` (`razorpay` or `cashfree`) and that gateway's modal data for the advance; an order's `partialCod` adds `gateway`, `advancePaid` and `advancePaidAt`, and `paymentStatus` stays pending while the cash is due. kitcommerce-core's PaymentModule does not dispatch `COD_PARTIAL`, so the storefront places it at its own call site |
| sign-in, sign-up, profile, password reset | `/x/identity/*`; the session token is kept in localStorage and, from 0.57.1, in the `connect.sid` cookie too (Path=/, SameSite=Lax, Secure on https), so a storefront's server can check it with `GET /x/identity/me`. Sessions from 0.57.0 and earlier hold the marker `gocommerce` there, which svelte-commerce swaps for the token; that path stays for compatibility and can go in a later release |
| address book | `/x/identity/me/addresses`, with its `label` (Home, Work, Other) |
| PIN code autofill | `/api/postcodes/IN/{pin}` — `addressService.lookupPostcode({ country, postcode })`: city and state, or null when the engine has no directory or the PIN is unknown (D134) |
| PIN code delivery check (D286) | `/api/shipping/check?postcode=&country=` — `addressService.checkDelivery({ postcode, country? })`: `{ postcode, country, city, state, deliverable, unknownPostcode, minDays, maxDays }`; the country defaults to the store's; days are null when no rate states them; throws on a failure |
| One-page checkout (D328) | the store record's `plugins.onePageCheckout.active` is true exactly when the store switched on the engine's `one-page-checkout` plugin; the static record cannot turn it on |
| wishlist | `/x/wishlist` |
| reviews | `/x/reviews`; from 0.57.2 a review is sent with the shopper's session, so an account opened with a phone code, which has no email, can review (engine with gocommerce#630) |
| Seller ratings (D452) | `/x/reviews/sellers?vendor=` � `reviewService.sellerRatings(slug)`: `{ average, count, ratings: [{ name, rating, comment, createdAt }] }`, null when the store has them off (404). `/x/reviews/sellers/orders/{number}` � `reviewService.orderSellers(number, token?)`: `{ delivered, sellers: [{ id, slug, name, canRate, rating, comment }] }`. `POST /x/reviews/sellers` � `reviewService.rateSeller({ orderNo, vendor, rating, comment })`, once per seller per delivered order. The token defaults to the order's key this browser holds or the account's |
| Order messages (D448) | `/api/orders/{number}/messages` � `orderService.listMessages({ orderNo })`: the store's thread, then one per seller (`sellerId`), each message `{ author, body, files: [{ filename, contentType, size, url }], createdAt }`; null while `order-messages` is off or the order's key is not here. `orderService.postMessage({ orderNo, body, sellerId, files })` sends a multipart form; refusals keep the engine's status (409 off, 413 too large, 415 wrong kind, 429 too many). `orderService.messageFileUrl(number, key, token)` opens an attachment |
| home page pictures | `/x/banners?page=home`, on `pageService.getOne('home')` as `desktopBanners`, `mobileBanners` and `sections` |
| reward points (D454) | `/x/identity/me/points` — `userService.rewardPoints({ limit, offset })`: the signed-in shopper's spendable `balance`, the `pending` points waiting on their orders' return window, the balance's `value` at the store's rate (null while points cannot be spent), `expiresAt` (null when they do not lapse) and a page of history; `on` is false while the store has points off. `cartService.updateCart2({ points })` asks to spend that many at checkout: the quote and the order send them as `points`, and the engine spends no more than the balance or the store's share of the order and refuses fewer than its minimum. The quote's `points` is `{ used, amount }`, null when none; an order carries `pointsAmount`, `pointsUsed` and `pointsEarned` (`{ points, pending }` or null). The store record's `plugins.rewardPoints.active` says whether to offer them |
| invoices | `/x/invoices/{number}`: `invoiceLink` on an order once one is issued |
| video showcases | `/x/showcases` — `showcaseService.list()` for a product, a collection or the home page, and `recordView()` |
| Google reviews | `/x/google-reviews/place` — `googleReviewService.place()`: the store's Google rating, rating count and up to five Google reviews with their authors' names, photos and profile links, read live on every call because Google's terms forbid keeping them (call it when the section is in view; each call is billed to the store's Google key). Null while ext/google-reviews or its `show_place` switch is off, when the place has no ratings, when the day's lookups are spent (429) or Google refuses (502). `/x/google-reviews/survey/{number}` — `googleReviewService.survey(number)`: Google Customer Reviews' opt-in fields, built by the engine from an order placed in this browser, read with its access token; null for any other order or while `customer_reviews` is off |
| content pages (`/p/…`, legal pages) | `/x/cms/pages` |
| FAQ | `/x/faq` |
| composed home page | `/x/layouts/home` (`?preview=` for a draft) — `layoutService.getHomeLayout()`, null when the store has none; carries `themeSettings` and each collection list's `collections` |
| product and collection templates | `/x/layouts/product`, `/x/layouts/collection` (`?preview=` for a draft) — `layoutService.getProductLayout()` and `getCollectionLayout()`, the sections the shop arranged around the page's core (`main-product`, `main-collection`); null when none is published, and the page draws as before |
| header and footer | `/x/layouts/header`, `/x/layouts/footer` (`?preview=` for a draft) — `layoutService.getHeader()` and `getFooter()`: the announcement strip and header menu, the footer's columns menu, words, newsletter switch, social links and copyright line, with the named menu read live from `/x/navigation/menus/{handle}`; null when none is published or on any failure, and the storefront keeps its own. The store's `header` and `footer` menus (`menuService.engineMenus()`, the store record's `menu`) are the ones those name |
| theme settings | `/x/layouts/theme` (`?preview=` for a draft) — `layoutService.getThemeSettings()`, the store's colours, fonts and rounding for every page; null when there are none |
| menus | `/x/navigation/menus/{header,footer}`, laid over `store.menu`; any menu by handle |
| product specs table | the product's category attribute answers |
| attribute filters (`?attributes.color=Red`) | `/api/products?attr=color:Red` |
| newsletter box | `/x/newsletter/subscribe` |
| note for the order at checkout (D345) | `PUT /api/carts/{token}/note` — `checkoutService.setNote({ cartId, note })` answers `{ note }` as the engine kept it (trimmed; `''` clears it), or `cartService.updateCart2({ ..., note })` with the address. The engine refuses more than 500 characters with 400. The bag's `note` reads it back, and an order's `note` is the copy checkout made (`customer_note`), null when none; render both as text. Needs an engine with D345 |
| an order's booking (D583) | an order's `booking`: its booked time slot as one line, with the person and the token number when the store gives them, e.g. `Consultation: Mon 15 Dec, 10:00-10:15, with Dr Rao, token 5`. Null when the order books nothing |
| the store's blog (D586) | `blogService.list({ page })` reads `GET /x/cms/posts`, newest first, and `blogService.getOne(slug)` reads `GET /x/cms/posts/{slug}`; each post is a CMS page with `imageUrl` and `thumbnail` set to its cover (the post's SEO picture) and `createdAt` its publication date. Both answer 404 while the store has the blog off, and `store.plugins.blog.active` says which. Needs an engine with D586 |
| an order's steps (D577) | an order's `progress`, on a single order (not a list): `{ timeZone, steps: [{ key, label, done, current, at }] }`. The steps are placed, confirmed, packing, then ready_for_pickup and delivered ("Picked up") for an order collected from the shop, or shipped, out_for_delivery and delivered; a cancelled, returned or refunded order ends on that instead. `at` is an ISO time, null for a step done only because a later one is; print it in `timeZone`, the store's. Null from an engine before D577 |
| a restaurant's table (D573) | `cartService.updateCart2({ ..., table })` keeps the table a diner's QR code named (trimmed, at most 40 characters; `''` or null clears it), and every checkout of that cart sends it as `metadata.table`, card gateways included. Nothing about the amount changes. The table lives in this browser only, like the address |
| the shopper's cookie choice | Every checkout, whichever method, sends the choice the storefront's banner saved under `localStorage.user_consent` (`{ ad_storage, analytics_storage }`, each `"granted"` or `"denied"`) as `metadata.consent`; the engine keeps Meta's browser block (`metadata.meta_capi`) and sends a Conversions API purchase only under `ad_storage: "granted"`. No choice, or one that cannot be read, sends no `consent`. A retry of a failed attempt sends the first attempt's answer with its browser block |
| pre-order ship date (D356) | the engine's `ships_from`, mapped to `shipsFrom` (`YYYY-MM-DD`, or null) on a product's variants, a bag line and an order line. The variant and bag line carry it only while the day is ahead; the order line keeps the day the shopper was sold with. It is the merchant's stated date: show it as "Ships from <date>", never as an arrival date. Null from an engine before D356 |
| WhatsApp order updates at checkout | `/x/notify-whatsapp/consent` — `whatsappService.consentOffer()`: `{ enabled, marketing }`, whether to show the order-updates box and the offers-and-reminders box; both false when ext/notify-whatsapp is not in the engine or does not answer, so checkout never waits on it. `whatsappService.setConsent({ cartId, phone, orderUpdates, marketing })` (PUT) records both answers for the phone, an unticked box as `false`; with `marketing` the engine keeps the phone on the bag for basket reminders. It throws the engine's 400 (`validation_failed`) when the phone is not a WhatsApp number for the store's country |
| contact form, product enquiries | `/x/contact/messages`, with the form's hidden `website` honeypot passed on so the engine drops what a bot filled in |
| search words, type-ahead, sorted or price-ranged listings (a search plugin on) | `/x/meilisearch/search`, `/x/algolia/search` or `/x/typesense/search` (GoCommerce #1359), the first of those three the store has on, in that order: Meilisearch first, as the established one, then Algolia, then Typesense. All three take the same parameters and filter and answer the same hits. With none on, or the one chosen down, failing or answering `unavailable` (Algolia does for a sorted search, which it serves only with replicas), the engine's own listing answers |
| store record | the storefront's own config, with the engine's currency, menus and module switches over it; the store's own logo, dark logo and icon (`logo_url`, `logo_dark_url`, `icon_url` from `/api/store`, D148) replace `logo`, `logoDark` and `favicon` when it has them; for the contact page (D156), the address once the store shows it (as `address: { street, city, state, pincode, country }`), `mapLocation` and `openingHours` when set, `businessCountry` (the store's ISO country, for the phone's country code), the `whatsapp-chat` plugin's number as `plugins.whatsappChatButton`, and Google Customer Reviews (ext/google-reviews) as `plugins.googleReviewsOptIn` (`active` while the survey is on), `plugins.googleStoreWidget` (`{ active, position: 'RIGHT_BOTTOM' \| 'LEFT_BOTTOM' }`, off without the survey), the `criteo` plugin's account as `plugins.criteo: { active, accountId }` (the engine decides, never the static record), `plugins.umami: { active, scriptUrl, websiteId }`, `plugins.plausible: { active, domain, scriptUrl }` (plausible.io's script unless the store set its own) (engine only; each off while a field it needs is empty), `plugins.headerScripts: { active, html, thankYouHtml }` while the store's `header-scripts` plugin is on with either field filled (GoCommerce D527; engine only), and the `emi-note` plugin as `plugins.emiNote: { active, noCostMonths, minPrice }` (engine only; `minPrice` in minor units; either number is left out unless the store set a usable one) |
| where and whether to be indexed | `storefront_url` and `noindex` from `/api/store` (GoCommerce D535): the store record's `storefrontUrl`, the address its canonical, og:url, sitemap and robots.txt links are built on (absent when the engine has none, and the storefront keeps the address it was opened at), and `noindex`, true while the store has no product on sale |
| store closed, or behind a password (D170) | `store-close` in `/api/plugins`: the store record's `closed` is `{ message, password }` while it is on, `password` saying whether the store has one (never what it is), and absent while the store is open, whatever the static record says and even when the rest of the record fails. When the plugin list itself cannot be read, the last answer stands; with none yet, the store reads as open. Through `POST /api/store/password`, `storeService.unlockStore(password, { clientAddress })` trims what was typed and answers `{ outcome: 'unlocked', pass: { token, expiresAt } }`, or an `outcome` of `wrong`, `throttled` (the engine allows 20 tries an hour), `open` (the store takes no password now) or `unavailable`, and never throws. It sends `clientAddress`, the shopper's, as `X-Forwarded-For` when it is one IP address, so shoppers behind one storefront do not share those tries; the engine believes it only from a server in its `GOCOMMERCE_TRUSTED_PROXIES`. `storeService.checkStorePass(token)` checks a pass without spending a try: the pass, or null when it is wrong, expired or ended by a new password, and it throws the `GoCommerceError` when the engine cannot answer |
| resized product pictures | `/images/{store}/cdn-cgi/image/width=…/…` — the store record's `plugins.imageCdn` is turned on with provider `cloudflare` and the engine's `images_path` (from `/api/store`, D139) after `PUBLIC_GOCOMMERCE_API_URL`, so the storefront's srcset asks the engine for each width; an engine without it leaves the static record's setting |

Blogs, banners, reels, chat, warranties, deals and uploads have no engine
equivalent. Their lists answer empty and anything that would write or open one
record throws `NotSupportedError`, naming the service and the method — a silent
success would tell a shopper their message was sent when nothing left the
browser.

## Beyond the storefront's screens

Every shopper-facing route the engine serves is reachable through this package —
CI fails when the engine gains one that is not (`scripts/route-coverage.mjs`). The
routes Svelte Commerce has no screen for are reached through services named for
what they do. These answer the engine's own shapes — numeric ids, money as
`{ amount_minor, currency }` — where the family's services answer Litekart's.

| Service | Covers |
| --- | --- |
| `b2bService` (ext/b2b) | the company, roles and credit (`me`); members and roles; invitations; a quick order by SKU (`addLines`) and a repeat order (`reorder`); checkout on account with a PO number and partial lines, or an approval request; approve, reject, withdraw; quotes requested, read, accepted, declined; the public dealer form (`submitLead`) and a dealer's leads |
| `checkoutService.checkout(code)` | any payment method the engine has switched on, answering a client secret, a redirect URL or nothing to do; `listMethods()` names them all |
| `variantService` | a product's variants, one variant, and the marketplace's offers on it |
| `newsletterService` | subscribe and unsubscribe |
| `userService` | `requestEmailVerification()`, `refreshSession()`, and `claimOrder({ number })` — files a guest order under the account, explicitly: never at sign-in, where a shared computer would file one person's orders under the next |
| `userService` | `exportMyData()` — the shopper's own data as one JSON document; `deleteUser({ password })`, or `requestDeleteCode()` then `deleteUser({ code })` for an account without a password (`user.hasPassword`) — closes the account with the store's erasure, orders kept anonymised; 409 `orders_open` while an order is still to ship |
| `menuService` | `listMenus()` and `getMenu(handle)` beyond the header and footer |
| `wishlistService` | `setEmail()` for back-in-stock mail |

The admin API is deliberately not here. It takes an operator's token, and a
storefront package runs in every shopper's browser.

```ts
import { b2bService } from '@misiki/gocommerce-connector'

const { role, credit } = await b2bService.me()
const { cart, rejected } = await b2bService.addLines({ lines: [{ sku: 'TEE-M', quantity: 24 }] })
const placed = await b2bService.checkout({ poNumber: 'PO-1042' })
if (placed.kind === 'approval') console.log('waiting for an approver', placed.approval.id)
```

## Two things this package is careful about

**Money.** The engine speaks minor units and a currency code and never a
formatted string. The storefront wants `price: 19.99`. The conversion happens in
`money.ts` and nowhere else, and it is per currency: the yen has no decimals and
the dinar has three, so ¥2,500 stays 2500 rather than becoming 25.

**Nothing is invented.** There is no popularity score, so "most popular" sorts
nothing rather than sorting by a made-up number. No compare-at price means `mrp`
equals the price, not 0 — which would render as a 100% discount. Counts and page
totals are the engine's own.

## Where the two do not meet yet

Each of these is a real gap, listed so nobody has to find it in production.

- **The order-success page shows no details.** The storefront looks the order up
  on the server with only the number and cart id from the URL. A guest's order is
  readable only with the access token checkout returned, which lives in the
  browser that placed it, so the server answers "not available yet". The bag
  still empties, and the order is readable from that browser and, for a
  signed-in shopper, under My orders. Using the cart token in the URL as a
  credential would have fixed the page and made that URL — which lands in
  history and referrers — a key to the shopper's address.
- **A missing product is a 503, not a 404.** The storefront decides by the status
  of a request to exactly `/api/products/<slug>`; the engine's slug route is
  `/api/products/slug/<slug>`, and `/api/products/<slug>` answers 400 for a
  non-numeric id.
- **Payment.** The storefront drives a fixed list of gateway flows. Cash on delivery and Razorpay's
  modal match engine gateways directly, and so does Cashfree's on a rupee store,
  under a neutral card icon. The storefront's redirect flow (which it
  reaches by the code `PAYPAL`) carries the store's first hosted-page gateway —
  PayPal, Adyen, Paddle, Lemon Squeezy, Creem, Hyperswitch, RevenueCat, Paystack, Flutterwave, PayU, CCAvenue, Instamojo, Paytm, Clover, PhonePe (rupee stores only),
  Mollie, Square, Authorize.Net, Checkout.com, Mercado Pago, Xendit, Easebuzz, Tap, PayTabs,
  Klarna, Afterpay, Affirm, Zip, Tabby, Tamara or Simpl — under that
  gateway's own name and a neutral card icon. Any further one gets its own code and
  `redirects: true`, which needs `@misiki/kitcommerce-core` 0.1.60 or later to reach
  its page; Klarna and Afterpay are `KLARNA_CHECKOUT` and `AFTERPAY_CHECKOUT`, since core sends
  its own `KLARNA` and `AFTERPAY` to Stripe. An engine that names a method's `kind` in
  `GET /api/checkout` is believed over that list, so a new hosted-page gateway needs no release
  here. In the browser the methods are asked for the shopper's cart and address, uncached, so an
  engine that knows a gateway's limits leaves out one the basket cannot use. GoCommerce's Stripe
  and Braintree are forms on the storefront's own page (`checkoutBraintree` answers the Drop-in's
  client token, `chargeBraintree` charges the nonce), which a storefront mounts itself. Every method left off is
  reported once in the console, and every one is reachable through
  `checkoutService.checkout(code)` for a storefront that drives its own payment
  UI. Payment is confirmed by the gateway's webhook to the engine; the order
  shows `paymentStatus` once it lands. Reading a Paystack, Flutterwave, Cashfree, PhonePe, PayPal,
  Mollie, Square, Authorize.Net, Checkout.com, Mercado Pago, Xendit, Tap, Tabby, Tamara or Simpl
  order this browser placed also asks the gateway while it is unpaid, since their
  webhooks are set up by hand and can be missing; for Klarna, Afterpay, Affirm and Zip the same
  read completes the payment the shopper approved. The route is the engine's `verify_url` when
  its checkout names one, else the package's own, by the checkout's reference.
- **Filters on an older engine.** Listing filters and their counts (tags,
  vendor, product type, category attributes, price) need an engine that counts
  them (`GET /api/products?facets=1`, D130). Against an older one the filter
  rail is empty and a category page's attribute filters are not applied.
- **Category counts in a large shop.** The engine counts a listing's products
  in at most 100 categories, the ones with the most products. The connector adds
  those counts up to each parent, so in a shop with more categories a parent's
  count misses the products of the categories the engine left out.
- **Tax in the bag.** The engine's cart carries no tax or total; tax is computed
  when the order is placed. The bag shows subtotal − discount + delivery, and the
  order shows the real figures.
- **Phone sign-in by code, account deletion, guest order lookup by email and
  code** are not engine features and throw.

## State kept in the browser

The engine holds a cart's lines and email; the address, phone, delivery choice
and coupon are sent with the checkout request, so they are kept in the
shopper's `localStorage` until then. So is each order's access token, and the
wishlist token.

The account session token is not kept by the browser when the storefront's
server proxies the engine (`PUBLIC_GOCOMMERCE_PROXY_PATH`) and keeps the
session itself. The engine's identity module is bearer-only, so such a proxy
takes the token out of every sign-in answer, sets it as an HttpOnly cookie, and
attaches it as `Authorization: Bearer` to each request that carries the
`X-Session-Cookie: 1` header this connector sends in place of the token. Every
other browser call through the proxy says `X-Session-Cookie: 0`, which is how
the proxy knows this connector can do without the token at all. The
browser keeps only the `me` cookie, which names the shopper and holds no
credential. A sign-in answer that still carries the token (no proxy, or one
that keeps nothing) is kept in `localStorage` as before. Nothing about a shopper is ever held in module scope: the
storefront renders some services from a server singleton shared by every
request.

## Development

```bash
npm install
npm run typecheck
npm test                 # builds, then runs both suites
```

`test/unit.test.mjs` covers the translation with no engine. The live suites,
`test/live.test.mjs` and `test/live-more.test.mjs`, run the connector against a
real one, seeding what they need through the admin API under names unique to
the run:

```bash
gocommerce -admin-token dev-token -identity -wishlist -reviews -cms -faq -menus -newsletter -contact -b2b serve
GOCOMMERCE_URL=http://127.0.0.1:8080 GOCOMMERCE_ADMIN_TOKEN=dev-token \
GOCOMMERCE_TEST_DB=postgres://…/the-stores-database npm test
```

`GOCOMMERCE_TEST_DB` lets the b2b suite mark its test accounts' emails
confirmed — the engine confirms one only from a link it mails — and without it
those tests skip. Use a throwaway store. The suites skip, loudly, when there is
no engine. CI runs them against GoCommerce's `master` and its latest release on every push and nightly,
along with the route-coverage check.

## Releasing

Bump `version` in `package.json`, and raise `gocommerce.engine` to the first
engine release that has every route and field the new version reads, then push
it to `main`. CI's live suite runs against the engine's master and against its
latest release; the release run fails when that release is older than
`gocommerce.engine`. The Publish workflow
sees a version npm does not have yet, builds, tests, publishes it with
provenance, and creates the matching `v<version>` tag and GitHub release. It
needs an `NPM_TOKEN` secret in the repository's `npm-publish` environment, able
to publish under `@misiki`.

## License

MIT
