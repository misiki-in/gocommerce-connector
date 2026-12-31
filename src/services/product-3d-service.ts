import type { Product3dAnchor, Product3dPicture, Product3dViews } from '../engine'
import { BaseService, mediaUrl } from './base.service'
import { StoreFacts } from './facts'

export type ProductViewPicture = { url: string; alt: string }

/** One way to turn the piece round: the merchant's own model file, or their own photos in turning order. */
export type ProductView = {
	/** The variant it shows, or null for every variant. */
	variantId: string | null
	kind: 'model' | 'spin'
	/** Only on a model view. */
	model: {
		url: string
		mime: string
		sizeBytes: number
		/** The piece's size in millimetres, when the file gives one. */
		sizeMm: { x: number; y: number; z: number } | null
		anchors: Product3dAnchor[]
	} | null
	/** Only on a spin, 8 to 72 of them. */
	frames: ProductViewPicture[]
	poster: ProductViewPicture | null
}

export type ProductViews = { productId: string; views: ProductView[] }

/**
 * A product's 3D model or 360° photos (ext/product-3d, T166). Every address goes
 * through the proxy path when one is set, so a model loads same-origin.
 */
export class Product3dService extends BaseService {
	private readonly facts = new StoreFacts(this._fetch)

	/** By product slug. Null when the store has the view off, the product has none, or on any failure. */
	bySlug(slug: string): Promise<ProductViews | null> {
		return this.read(`/x/product-3d/products/slug/${encodeURIComponent(slug)}`)
	}

	/** By product id, the same as `bySlug`. */
	byId(productId: string | number): Promise<ProductViews | null> {
		return this.read(`/x/product-3d/products/${encodeURIComponent(String(productId))}`)
	}

	private async read(path: string): Promise<ProductViews | null> {
		// The plugin list is kept a minute: a store with the view off is never asked about a product.
		const plugins = await this.facts.plugins().catch(() => null)
		if (plugins && !plugins.has('product-3d')) return null
		const v = await this.data<Product3dViews>(path).catch(() => null)
		if (!v || !Array.isArray(v.views)) return null
		const views = v.views.map(viewOf).filter((x): x is ProductView => x !== null)
		return views.length ? { productId: String(v.product_id), views } : null
	}
}

function viewOf(v: Product3dViews['views'][number]): ProductView | null {
	const base = { variantId: v.variant_id == null ? null : String(v.variant_id), poster: picture(v.poster) }
	if (v.kind === 'model' && v.model?.url) {
		const m = v.model
		return {
			...base,
			kind: 'model',
			model: {
				url: media(m.url),
				mime: m.mime,
				sizeBytes: m.size_bytes,
				sizeMm: m.size_mm ?? null,
				anchors: m.anchors ?? [],
			},
			frames: [],
		}
	}
	if (v.kind === 'spin') {
		const frames = (v.frames ?? []).map(picture).filter((f): f is ProductViewPicture => f !== null)
		if (frames.length) return { ...base, kind: 'spin', model: null, frames }
	}
	// A kind this connector does not know draws nothing rather than something half-understood.
	return null
}

const picture = (p: Product3dPicture | null | undefined): ProductViewPicture | null =>
	p?.url ? { url: media(p.url), alt: p.alt ?? '' } : null

const media = (url: string) => mediaUrl(url) ?? url

export const product3dService = new Product3dService()
