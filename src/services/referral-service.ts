import { GoCommerceError } from '../errors'
import { BaseService } from './base.service'

type EngineMine = {
	on: boolean
	code?: string
	link?: string
	invites: number
	monthly_cap: number
	rewards: { status: 'pending' | 'rewarded' | 'capped' | 'void'; code?: string; used: boolean; rewarded_at?: string; created_at: string }[]
}

/**
 * Refer a friend (engine D468): the signed-in shopper's own code and link, how many friends have
 * ordered with it, and the rewards those orders earned. `on` is false while the store has the
 * programme off, and on a build without ext/referrals.
 */
export class ReferralService extends BaseService {
	async mine() {
		let r: EngineMine
		try {
			r = await this.data<EngineMine>('/x/referrals/me', { auth: true })
		} catch (err) {
			if (err instanceof GoCommerceError && err.status === 404) return { on: false, code: '', link: '', invites: 0, monthlyCap: 0, rewards: [] }
			throw err
		}
		return {
			on: !!r.on,
			code: r.code ?? '',
			link: r.link ?? '',
			invites: r.invites ?? 0,
			monthlyCap: r.monthly_cap ?? 0,
			rewards: (r.rewards ?? []).map((x) => ({
				status: x.status,
				code: x.code ?? '',
				used: !!x.used,
				rewardedAt: x.rewarded_at ?? null,
				createdAt: x.created_at,
			})),
		}
	}
}

export const referralService = new ReferralService()
