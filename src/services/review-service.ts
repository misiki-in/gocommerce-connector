import type { OrderSeller, ReviewPage, SellerRatingPage } from '../engine'
import { GoCommerceError } from '../errors'
import { toOrderSeller, toRating } from '../map'
import { BaseService } from './base.service'

/**
 * Product reviews (ext/reviews). Approved reviews only, newest first. The
 * product page gets them with the product; this is the paged form, and
 * `productService.addReview` writes one.
 */
export class ReviewService extends BaseService {
	async fetchReviews({
		productId,
		currentPage = 1,
		page,
		limit = 20,
	}: { productId?: string; currentPage?: number; page?: number; limit?: number; search?: string; sort?: string } = {}) {
		// A vendor's "all my reviews" page has no product to ask about.
		if (!productId) return { data: [], count: 0, pageSize: limit, noOfPage: 0, page: 1 }
		const p = Math.max(1, Number(page ?? currentPage) || 1)
		const res = await this.data<ReviewPage>('/x/reviews', { query: { product_id: productId, page: p, limit } })
		const total = res.meta?.total ?? res.summary?.count ?? 0
		return {
			data: (res.reviews ?? []).map(toRating),
			count: total,
			pageSize: limit,
			noOfPage: Math.max(1, Math.ceil(total / limit)),
			page: p,
			summary: res.summary ?? null,
		}
	}

	async allReviews(args: { productId?: string; page?: number } = {}) {
		return this.fetchReviews(args)
	}

	/**
	 * A seller's ratings from buyers (D452): average, count and the newest published comments.
	 * Null when the store has seller ratings off (the engine answers 404) or the seller is unknown,
	 * so the seller page shows nothing rather than "no ratings yet".
	 */
	async sellerRatings(slug: string, { limit = 5 }: { limit?: number } = {}) {
		const res = await this.data<SellerRatingPage>('/x/reviews/sellers', { query: { vendor: slug, limit } }).catch(
			(err) => {
				if (err instanceof GoCommerceError && err.status === 404) return null
				throw err
			},
		)
		if (!res) return null
		return {
			average: res.summary.average,
			count: res.summary.count,
			ratings: (res.ratings ?? []).map((r) => ({
				id: String(r.id),
				name: r.name,
				rating: r.rating,
				comment: r.comment ?? '',
				createdAt: r.created_at,
			})),
		}
	}

	/**
	 * The sellers on an order and whether each can be rated now: delivered, a real sale, and not
	 * rated yet. Null when seller ratings are off or the order cannot be opened. `token` defaults to
	 * the order's key this browser holds, or the signed-in account's.
	 */
	async orderSellers(number: string, token?: string) {
		const key = token ?? (await this.orderToken(number).catch(() => undefined))
		if (!key) return null
		const res = await this.data<{ delivered: boolean; sellers: OrderSeller[] | null }>(
			`/x/reviews/sellers/orders/${encodeURIComponent(number)}`,
			{ query: { token: key } },
		).catch(() => null)
		if (!res) return null
		return { delivered: res.delivered, sellers: (res.sellers ?? []).map(toOrderSeller) }
	}

	/**
	 * Rates one seller on a delivered order, once (1 to 5 stars, a comment of up to 500
	 * characters). A refusal is a GoCommerceError with the engine's sentence: 409 already rated or
	 * not delivered yet, 429 too many tries.
	 */
	async rateSeller({
		orderNo,
		token,
		vendor,
		rating,
		comment = '',
	}: {
		orderNo: string
		token?: string
		vendor: string
		rating: number
		comment?: string
	}) {
		const number = orderNo.trim()
		const key = token ?? (await this.orderToken(number))
		if (!key) throw new GoCommerceError('Open this order again to rate the seller.', 404, 'not_found')
		return this.data<{ status: string }>('/x/reviews/sellers', {
			method: 'POST',
			body: { number, token: key, vendor, rating, comment: comment.trim() },
		})
	}
}

export const reviewService = new ReviewService()
