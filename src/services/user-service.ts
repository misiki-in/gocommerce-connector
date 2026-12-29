import type { AccountErasure, AuthResponse, CloseCode, CodeSent, Customer, Order, PointsAccount, StoreCreditAccount } from '../engine'
import { GoCommerceError, NotSupportedError } from '../errors'
import { toOrder, toUser } from '../map'
import { toMajor } from '../money'
import { endSession, forgetCartId, placedOrder, startSession, updateMe } from '../browser'
import { StoreFacts } from './facts'
import { BaseService } from './base.service'

/**
 * Shopper accounts, through ext/identity.
 *
 * Guest checkout stays the engine's default (D22): an account is a place to
 * keep addresses and see past orders, never a requirement to buy. A store
 * built without `-identity` answers every call here with a 404, which arrives
 * as "Accounts are not available on this store" rather than as a route error.
 */
export class UserService extends BaseService {
	/**
	 * Email and password. The answer is the user object the storefront keeps in its `me` cookie.
	 * With `phone` and `phoneToken` from `verifyOtp({ askIfNew: true })`, the phone is added to
	 * the account as it signs in (D123).
	 */
	async login({
		email,
		password,
		phone,
		phoneToken,
	}: {
		email: string
		password: string
		phone?: string
		phoneToken?: string
		cartId?: string | null
	}) {
		const auth = await this.account<AuthResponse>('/x/identity/login', {
			method: 'POST',
			body: {
				email: String(email ?? '').trim(),
				password: String(password ?? ''),
				...(phoneToken ? { phone: String(phone ?? '').trim(), phone_token: phoneToken } : {}),
			},
		})
		return this.signedIn(auth)
	}

	async signup({
		email,
		password,
		firstName,
		lastName,
		phone,
	}: {
		email: string
		password: string
		firstName?: string
		lastName?: string
		phone?: string
		cartId?: string | null
		origin?: string
	}) {
		const name = [firstName, lastName].filter(Boolean).join(' ').trim()
		const auth = await this.account<AuthResponse>('/x/identity/register', {
			method: 'POST',
			body: {
				email: String(email ?? '').trim(),
				password: String(password ?? ''),
				...(name ? { name } : {}),
				...(phone ? { phone: String(phone) } : {}),
			},
		})
		const me = await this.signedIn(auth)
		// The engine sends no confirmation at signup, and every storefront then says a link was
		// sent: ask for it now. Best effort: the account exists and is signed in either way, and a
		// shop without email set up answers with an error the shopper should not see.
		if (auth?.record?.email) await this.requestEmailVerification().catch(() => undefined)
		return me
	}

	/** Signs out here and on the engine. The storefront assigns the answer to its user: `null`. */
	async logout() {
		await this.engine('/x/identity/logout', { method: 'POST', auth: true }).catch(() => undefined)
		endSession()
		forgetCartId()
		BaseService.accountCartSynced = false
		return null
	}

	async getMe() {
		return toUser(await this.account<Customer>('/x/identity/me', { auth: true }))
	}

	async updateProfile(user: { firstName?: string; lastName?: string; name?: string; email?: string; phone?: string }) {
		// The first and last name win over `name`: the profile form saves back the whole
		// user it loaded, whose `name` is still the old one, so preferring it threw the
		// shopper's edit away. `name` alone is for callers that send only a full name.
		const parts = [user.firstName, user.lastName].filter((v) => v !== undefined && v !== null)
		const name = parts.length ? parts.join(' ').replace(/\s+/g, ' ').trim() : user.name
		const c = await this.account<Customer>('/x/identity/me', {
			method: 'PATCH',
			auth: true,
			body: {
				...(name !== undefined ? { name } : {}),
				...(user.email ? { email: String(user.email).trim() } : {}),
				...(user.phone !== undefined && user.phone !== null ? { phone: String(user.phone) } : {}),
			},
		})
		updateMe(c)
		return toUser(c)
	}

	/**
	 * A password change ends every session the account had, this one included,
	 * and the engine answers a fresh one — which is kept, so the shopper stays
	 * signed in here and nowhere else.
	 */
	async changePassword({ old, oldPassword, password }: { old?: string; oldPassword?: string; password: string }) {
		const auth = await this.account<AuthResponse>('/x/identity/me/password', {
			method: 'PUT',
			auth: true,
			body: { current_password: String(old ?? oldPassword ?? ''), password: String(password ?? '') },
		})
		startSession(auth)
		return toUser(auth.record)
	}

	/**
	 * Mails the signed-in shopper a link to confirm their address. The engine
	 * sends none at signup, and a confirmed address is what customer-group
	 * prices are keyed on. 409 once confirmed; 429 within a minute of the last.
	 */
	async requestEmailVerification() {
		return this.account<{ accepted: boolean }>('/x/identity/me/email-verification', { method: 'POST', auth: true })
	}

	/** Extends the session another thirty days. The token stays the same. */
	async refreshSession() {
		return startSession(await this.account<AuthResponse>('/x/identity/refresh', { method: 'POST', auth: true }))
	}

	/**
	 * Files a guest order under the signed-in account, so it appears in their
	 * order history. The order's access token is the proof of ownership: pass
	 * it, or leave it out for an order placed from this browser, whose token was
	 * kept at checkout.
	 *
	 * Never done automatically at sign-in. On a shared computer that would file
	 * one person's orders — address and all — under whoever signed in next.
	 */
	async claimOrder({ number, token }: { number: string; token?: string }) {
		const proof = token ?? placedOrder(number)?.token
		if (!proof) {
			throw new GoCommerceError(
				'This order was not placed from this browser; enter the code from its confirmation.',
				400,
			)
		}
		const order = await this.account<Order>('/x/identity/me/orders', {
			method: 'POST',
			auth: true,
			body: { number: String(number), token: proof },
		})
		return toOrder(order)
	}

	/**
	 * The signed-in shopper's reward points (D454): what they can spend now, what waits on a return
	 * window, the balance's value at the store's rate (null while points cannot be spent), when it
	 * lapses if nothing moves (null when it does not), and a page of history, newest first. Points are
	 * kept against a confirmed email; an unconfirmed account reads none. `on` is false while the store
	 * has points off, or on an engine without them. Spend them at checkout with
	 * `cartService.updateCart2({ points })`.
	 */
	async rewardPoints({ limit = 20, offset = 0 }: { limit?: number; offset?: number } = {}) {
		let r: PointsAccount
		try {
			r = await this.account<PointsAccount>(`/x/identity/me/points?limit=${limit}&offset=${offset}`, { auth: true })
		} catch (err) {
			if (err instanceof GoCommerceError && err.status === 404)
				return { on: false, balance: 0, pending: 0, value: null, currency: '', expiresAt: null, total: 0, entries: [] }
			throw err
		}
		return {
			on: r.enabled === true,
			balance: r.balance ?? 0,
			pending: r.pending ?? 0,
			value: r.value ? toMajor(r.value) : null,
			currency: r.value?.currency ?? '',
			expiresAt: r.expires_at ?? null,
			total: r.total ?? 0,
			entries: (r.entries ?? []).map((e) => ({
				id: String(e.id),
				kind: e.kind,
				points: e.points,
				pending: e.pending,
				reason: e.reason,
				orderNo: e.order_number || null,
				createdAt: e.created_at,
			})),
		}
	}

	/**
	 * The signed-in shopper's store credit (D488): the balance and its history, newest first. Credit
	 * is kept against a confirmed email; an unconfirmed account reads a zero balance. `on` is false
	 * while the store has store credit off. Spend it at checkout with `cartService.updateCart2({ storeCredit })`.
	 */
	async storeCredit() {
		let r: StoreCreditAccount
		try {
			r = await this.account<StoreCreditAccount>('/x/identity/me/store-credit', { auth: true })
		} catch (err) {
			if (err instanceof GoCommerceError && err.status === 404) return { on: false, balance: 0, currency: '', entries: [] }
			throw err
		}
		return {
			on: true,
			balance: toMajor(r.balance),
			currency: r.balance?.currency ?? '',
			entries: (r.entries ?? []).map((e) => ({
				id: String(e.id),
				kind: e.kind,
				amount: toMajor(e.amount),
				reason: e.reason,
				orderNo: e.order_number || null,
				createdAt: e.created_at,
			})),
		}
	}

	/**
	 * Everything the store keeps about the signed-in shopper, as one JSON document: the account,
	 * its addresses, its orders with their lines, reward points, store credit, and each module's
	 * own part under `modules` (newsletter, WhatsApp consent, wishlists, reviews). Handed over as
	 * the engine wrote it, snake_case and money in minor units, because it is a download for the
	 * shopper to keep, not something a page draws. Five an hour per account; 429 past that.
	 */
	async exportMyData() {
		return this.account<Record<string, unknown>>('/x/identity/me/export', { auth: true })
	}

	/**
	 * Texts a code to confirm closing an account that has no password (one opened with a phone,
	 * `user.hasPassword` false). `phone` is the number it went to, all but the last four masked.
	 */
	async requestDeleteCode() {
		const r = await this.account<CloseCode>('/x/identity/me/close/code', { method: 'POST', auth: true })
		return { expiresInMinutes: r.expires_in_minutes, codeLength: r.code_length ?? 4, phone: r.phone }
	}

	/**
	 * Closes the signed-in shopper's account with the store's own erasure: the account, its
	 * addresses and baskets go, and every order stays for the store's accounts without the name,
	 * email, phone or street address. Confirmed with `password`, or `code` from
	 * `requestDeleteCode()` for an account without one. The session ends here too.
	 *
	 * Refusals arrive as a GoCommerceError the page can show: 409 `orders_open` while an order is
	 * still to be shipped (`details.orders` lists them), 409 `email_unverified` until the email is
	 * confirmed, 422 `wrong_password` or `invalid_code`, 429 after too many tries.
	 */
	async deleteUser({ password, code }: { password?: string; code?: string } = {}) {
		// Said here rather than by the engine's 400: a page that forgot the confirmation, or an old
		// caller passing the user id the way other connectors' deleteUser(id) takes it, learns why.
		if (typeof password !== 'string' || !password) {
			if (typeof code !== 'string' || !code.trim()) {
				throw new GoCommerceError('Enter your password, or the code we texted you, to close your account.', 400, 'validation')
			}
		}
		const r = await this.account<AccountErasure>('/x/identity/me/close', {
			method: 'POST',
			auth: true,
			body: {
				...(password ? { password: String(password) } : {}),
				...(code ? { code: String(code).trim() } : {}),
			},
		})
		endSession()
		forgetCartId()
		BaseService.accountCartSynced = false
		return { ordersAnonymised: r.orders ?? 0 }
	}

	async checkEmail(): Promise<never> {
		throw new NotSupportedError('UserService', 'checkEmail', 'the engine does not say which addresses have accounts')
	}

	/**
	 * A seller's application to sell on this store. The engine keeps it as a
	 * pending vendor for the owner to approve, and answers 404 while the store's
	 * marketplace is off. No account is made: a `password`, which Litekart's form
	 * sent, is not passed on, and the owner opens the seller's login on approval.
	 */
	async joinAsVendor({
		businessName,
		contactName,
		firstName,
		lastName,
		email,
		phone,
		about,
	}: {
		businessName: string
		contactName?: string
		firstName?: string
		lastName?: string
		email: string
		phone: string
		about?: string
		password?: string
		role?: string
		origin?: string
	}): Promise<{ received: boolean; name: string; status: string }> {
		const contact = String(contactName ?? [firstName, lastName].filter(Boolean).join(' ')).trim()
		try {
			return await this.data<{ received: boolean; name: string; status: string }>('/api/vendors/applications', {
				method: 'POST',
				body: {
					name: String(businessName ?? '').trim(),
					contact_name: contact,
					email: String(email ?? '').trim(),
					phone: String(phone ?? '').trim(),
					...(about?.trim() ? { about: about.trim() } : {}),
				},
			})
		} catch (err) {
			// An engine from before the route, or a store with the marketplace off.
			if (err instanceof GoCommerceError && err.status === 404) {
				throw new GoCommerceError('This store is not taking seller applications.', 404, 'not_found')
			}
			throw err
		}
	}

	protected async signedIn(auth: AuthResponse) {
		const me = startSession(auth)
		await this.syncAccountCart()
		return me
	}

	/** An identity call, with a 404 from a build without the module said in words. */
	protected async account<T>(path: string, req: Parameters<BaseService['engine']>[1] = {}): Promise<T> {
		try {
			return await this.data<T>(path, req)
		} catch (err) {
			if (err instanceof GoCommerceError && err.status === 404 && /no route/i.test(err.message)) {
				throw new GoCommerceError('Accounts are not available on this store.', 404, 'not_found')
			}
			if (err instanceof GoCommerceError && err.status === 401 && req.auth) endSession()
			throw err
		}
	}
}

/**
 * Password resets, email confirmation, and phone sign-in. A store signs its
 * customers in one way (D116), read from `loginMethod`; the engine refuses
 * the other.
 */
export class AuthService extends UserService {
	private readonly facts = new StoreFacts(this._fetch)

	/**
	 * How this store signs customers in: `email_password` or `phone_otp`.
	 * A store whose accounts module says nothing signs in by email.
	 */
	async loginMethod(): Promise<'email_password' | 'phone_otp' | 'email_or_phone'> {
		try {
			const method = (await this.facts.plugins()).get('identity')?.settings?.login_method
			return method === 'phone_otp' || method === 'email_or_phone' ? method : 'email_password'
		} catch {
			return 'email_password'
		}
	}

	async forgotPassword({ email }: { email: string; referrer?: string }) {
		return this.account<{ accepted: boolean }>('/x/identity/password-reset', {
			method: 'POST',
			body: { email: String(email ?? '').trim() },
		})
	}

	/** The token arrives in the link the engine emailed (`GOCOMMERCE_IDENTITY_RESET_URL`). */
	async resetPassword({ token, password }: { userId?: string; token: string; password: string }) {
		const auth = await this.account<AuthResponse>('/x/identity/password-reset/confirm', {
			method: 'POST',
			body: { token: String(token ?? ''), password: String(password ?? '') },
		})
		return startSession(auth)
	}

	/** Answers `{ errorCode, message }` on failure rather than throwing: that is how the page reads it. */
	async verifyEmail(_email: string | undefined, token: string) {
		try {
			const c = await this.account<Customer>('/x/identity/email-verification/confirm', {
				method: 'POST',
				body: { token: String(token ?? '') },
			})
			return { ...toUser(c), message: 'Your email address is confirmed.' }
		} catch (err) {
			return { errorCode: (err as GoCommerceError).code ?? 'invalid_token', message: (err as Error).message }
		}
	}

	/**
	 * Texts a sign-in code to `phone`, which needs its country code; `codeLength` says how many
	 * digits it has (six, or four from an engine before the change). `domain`, the page's
	 * host and in the browser read from it, lets the engine end the text "@domain #code" when the
	 * host is the store's own, which Chrome on Android reads to fill the code in (D124).
	 */
	async getOtp({ phone, domain }: { phone: string; domain?: string }) {
		const site = domain ?? (typeof window !== 'undefined' ? window.location?.hostname : undefined)
		const res = await this.account<CodeSent>('/x/identity/otp', {
			method: 'POST',
			body: { phone: String(phone ?? '').trim(), ...(site ? { domain: site } : {}) },
		})
		return { expiresInMinutes: res?.expires_in_minutes ?? 10, codeLength: res?.code_length ?? 4 }
	}

	/**
	 * Signs in the account on `phone` with the code it was sent, opening one the first time.
	 * With `askIfNew`, on a store that signs in either way, a phone with no account opens none:
	 * the answer is `{ newPhone: true, phoneToken }`, and the storefront asks "Already have an
	 * account?" — `login` with the token adds the phone to it, `openPhoneAccount` opens a new one (D123).
	 */
	async verifyOtp({ phone, otp, askIfNew }: { phone: string; otp: string; askIfNew?: boolean }) {
		const res = await this.account<AuthResponse | { new_phone: true; phone_token: string }>('/x/identity/otp/verify', {
			method: 'POST',
			body: {
				phone: String(phone ?? '').trim(),
				code: String(otp ?? '').trim(),
				...(askIfNew ? { ask_if_new: true } : {}),
			},
		})
		if ('new_phone' in res && res.new_phone) return { newPhone: true as const, phoneToken: res.phone_token }
		return this.signedIn(res as AuthResponse)
	}

	/** Opens a new account on a phone `verifyOtp({ askIfNew: true })` proved, and signs it in (D123). */
	async openPhoneAccount({ phone, phoneToken }: { phone: string; phoneToken: string }) {
		const auth = await this.account<AuthResponse>('/x/identity/otp/new-account', {
			method: 'POST',
			body: { phone: String(phone ?? '').trim(), phone_token: phoneToken },
		})
		return this.signedIn(auth)
	}

	async joinAsAdmin(): Promise<never> {
		throw new NotSupportedError('AuthService', 'joinAsAdmin', 'operators are invited from the admin panel')
	}
}

/** The `/my/profile` form: the same account, read and saved. */
export class ProfileService extends UserService {
	async getOne() {
		return this.getMe()
	}

	async save(profile: { firstName?: string; lastName?: string; email?: string; phone?: string }) {
		return this.updateProfile(profile)
	}

	/** Texts a code to a phone the signed-in shopper wants to add (D118). */
	async requestPhoneLink({ phone }: { phone: string }) {
		const res = await this.account<CodeSent>('/x/identity/me/phone', {
			method: 'POST',
			auth: true,
			body: { phone: String(phone ?? '').trim() },
		})
		return { expiresInMinutes: res?.expires_in_minutes ?? 10, codeLength: res?.code_length ?? 4 }
	}

	/** Adds the phone with its code; from then on it signs in to this account too. */
	async verifyPhoneLink({ phone, otp }: { phone: string; otp: string }) {
		const c = await this.account<Customer>('/x/identity/me/phone/verify', {
			method: 'POST',
			auth: true,
			body: { phone: String(phone ?? '').trim(), code: String(otp ?? '').trim() },
		})
		updateMe(c)
		return toUser(c)
	}
}

export const userService = new UserService()
export const authService = new AuthService()
export const profileService = new ProfileService()
