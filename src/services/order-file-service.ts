import type { OrderFileAsksResponse, OrderFileRecord } from '../engine'
import { storedCartId } from '../browser'
import { BaseService } from './base.service'
import { StoreFacts } from './facts'

/** What a file may be: pictures, a PDF, or either. */
export type OrderFileAccept = 'images_pdf' | 'images' | 'pdf'

/** A product that asks the shopper for a file, such as a prescription (D444). */
export type OrderFileAsk = { productId: string; label: string; required: boolean; accept: OrderFileAccept }

export type OrderFileAsks = {
	/** What checkout asks for the whole order, or null for nothing. */
	order: { label: string; required: boolean } | null
	products: OrderFileAsk[]
	/** The largest file taken, in bytes. */
	maxBytes: number
}

/** A file the shopper sent, without its bytes. */
export type OrderFile = {
	id: string
	/** The basket line it is for, while on a basket; null for the whole order. */
	lineId: string | null
	/** The order line it is for, once on an order; null for the whole order. */
	orderLineId: string | null
	label: string
	filename: string
	contentType: string
	size: number
	createdAt: string
}

const NONE: OrderFileAsks = { order: null, products: [], maxBytes: 10 << 20 }

/** The `accept` attribute for a file input taking what `accept` allows. */
export function orderFileInputAccept(accept: OrderFileAccept = 'images_pdf'): string {
	if (accept === 'images') return 'image/*'
	if (accept === 'pdf') return 'application/pdf,.pdf'
	return 'image/*,application/pdf,.pdf'
}

export function toOrderFile(f: OrderFileRecord): OrderFile {
	return {
		id: String(f.id),
		lineId: f.line_id != null ? String(f.line_id) : null,
		orderLineId: f.order_line_id != null ? String(f.order_line_id) : null,
		label: f.label,
		filename: f.filename,
		contentType: f.content_type,
		size: f.size_bytes,
		createdAt: f.created_at,
	}
}

/**
 * Files a store asks shoppers to send with an order (ext/order-files, D444): a product's, kept with
 * its basket line, and one for the whole order at checkout. They are private: once the order is
 * placed only the store's team and the shopper (through `getOrder`'s `files`) can open them.
 */
export class OrderFileService extends BaseService {
	private readonly facts = new StoreFacts(this._fetch)

	/** What the store asks for, for these products. Nothing from a store with the feature off, or on any failure. */
	async asks(productIds: (string | number)[] = []): Promise<OrderFileAsks> {
		if (!(await this.facts.pluginOn('order-files'))) return NONE
		const res = await this.data<OrderFileAsksResponse>('/x/order-files/asks', {
			query: { products: productIds.map(String).join(',') },
		}).catch(() => null)
		if (!res) return NONE
		return {
			order: res.order,
			products: (res.products ?? []).map((a) => ({
				productId: String(a.product_id),
				label: a.label,
				required: a.required,
				accept: a.accept,
			})),
			maxBytes: res.max_bytes,
		}
	}

	/** The files on the basket so far. */
	async list({ cartId }: { cartId?: string | null } = {}): Promise<OrderFile[]> {
		const id = cartId || storedCartId()
		if (!id) return []
		const res = await this.data<{ files: OrderFileRecord[] }>(`/x/order-files/carts/${encodeURIComponent(id)}/files`)
		return (res.files ?? []).map(toOrderFile)
	}

	/**
	 * Sends a file for a basket line (`lineId`) or for the whole order (no `lineId`). A second
	 * replaces the first. A refusal (too large, not a picture or a PDF) is a GoCommerceError with the
	 * engine's sentence, worth showing as it is.
	 */
	async upload({ cartId, lineId, file, filename }: { cartId?: string | null; lineId?: string | null; file: Blob; filename?: string }) {
		const id = cartId || storedCartId()
		const body = new FormData()
		if (lineId) body.append('line_id', String(lineId))
		body.append('file', file, filename ?? (file as File).name)
		const f = await this.data<OrderFileRecord>(`/x/order-files/carts/${encodeURIComponent(id ?? '')}/files`, {
			method: 'POST',
			body,
		})
		return toOrderFile(f)
	}

	async remove({ cartId, id }: { cartId?: string | null; id: string }) {
		const cart = cartId || storedCartId()
		await this.engine(`/x/order-files/carts/${encodeURIComponent(cart ?? '')}/files/${encodeURIComponent(id)}`, {
			method: 'DELETE',
		})
	}
}

export const orderFileService = new OrderFileService()
