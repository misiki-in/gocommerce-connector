import { BaseService } from './base.service'

/**
 * The signup box and its unsubscribe link (ext/newsletter). Subscribing twice
 * is not an error, and unsubscribing answers the same whether or not the token
 * matched, so neither call tells a stranger whether an address is on the list.
 */
export class NewsletterService extends BaseService {
	async subscribe({ email, name, source }: { email: string; name?: string; source?: string }) {
		return this.data<{ status: 'subscribed' }>('/x/newsletter/subscribe', {
			method: 'POST',
			body: { email: String(email ?? '').trim(), ...(name ? { name } : {}), ...(source ? { source } : {}) },
		})
	}

	/**
	 * The signup popup (engine D467): what the store's popup asks for (`popup_ask`: an email, a
	 * phone, or nothing), and the welcome code back. The contact joins the list only with
	 * `consent`, the box the shopper ticked. `website` is the honeypot.
	 */
	async popup({ email, phone, consent, website }: { email?: string; phone?: string; consent?: boolean; website?: string }) {
		return this.data<{ subscribed: boolean; code?: string }>('/x/newsletter/popup', {
			method: 'POST',
			body: {
				...(email ? { email: String(email).trim() } : {}),
				...(phone ? { phone: String(phone).trim() } : {}),
				consent: !!consent,
				...(website ? { website } : {}),
			},
		})
	}

	/** The token from the unsubscribe link in a newsletter email. */
	async unsubscribe(token: string) {
		return this.data<{ status: 'unsubscribed' }>('/x/newsletter/unsubscribe', {
			method: 'POST',
			body: { token: String(token ?? '') },
		})
	}
}

export const newsletterService = new NewsletterService()
