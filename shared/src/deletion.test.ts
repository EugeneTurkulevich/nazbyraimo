import { describe, expect, it } from 'vitest'
import { DELETION, assessDeletion, daysUntilPurge, looksLikeTest } from './deletion'
import { makeFundraiser } from './fixtures'
import { buildCard, buildView } from './visibility'
import { emptyTotals } from './totals'

const none = { hasMembers: false, hasBankItems: false, hasBankPayments: false }
const withTotals = (patch: Partial<ReturnType<typeof emptyTotals>>, extra: Record<string, unknown> = {}) =>
  makeFundraiser({ totals: { ...emptyTotals(), ...patch }, ...extra })

describe('рівень збору для видалення', () => {
  it('порожній: жодних платежів, витрат, банок і учасників - 7 днів у кошику', () => {
    expect(assessDeletion(makeFundraiser({ totals: emptyTotals(), pending: 0 }), none)).toEqual({ level: 'empty', reasons: [], retentionDays: DELETION.retentionEmptyDays })
  })

  it('з пробними даними: є платежі чи витрати, але нічого серйозного - 30 днів', () => {
    const a = assessDeletion(withTotals({ paymentsCount: 3, collected: 30_000 }), none)
    expect(a).toMatchObject({ level: 'trial', reasons: [], retentionDays: DELETION.retentionDays })
    expect(assessDeletion(withTotals({ expensesCount: 1, spent: 1_000 }), none).level).toBe('trial')
  })

  it('підключена банка без операцій робить збір не порожнім, але не серйозним', () => {
    const f = withTotals({}, { methods: { cash: true, noncash: true, jars: [{ jarId: 'j', title: 'Б', pollMinutes: 30, since: 0, error: null }] } })
    expect(assessDeletion(f, none).level).toBe('trial')
  })

  it('нерозібране з банки теж не дає порожнього збору', () => {
    expect(assessDeletion(makeFundraiser({ totals: emptyTotals(), pending: 2 }), none).level).toBe('trial')
  })

  it('серйозний: межі платежів і суми строго «більше»', () => {
    expect(assessDeletion(withTotals({ paymentsCount: DELETION.seriousPayments }), none).level).toBe('trial')
    expect(assessDeletion(withTotals({ paymentsCount: DELETION.seriousPayments + 1 }), none)).toMatchObject({ level: 'serious', reasons: ['payments'] })
    expect(assessDeletion(withTotals({ paymentsCount: 1, collected: DELETION.seriousCollected }), none).level).toBe('trial')
    expect(assessDeletion(withTotals({ paymentsCount: 1, collected: DELETION.seriousCollected + 1 }), none)).toMatchObject({ level: 'serious', reasons: ['collected'] })
  })

  it('серйозний: чужі учасники й операції банки, з переліком причин', () => {
    expect(assessDeletion(withTotals({}), { ...none, hasMembers: true })).toMatchObject({ level: 'serious', reasons: ['members'] })
    expect(assessDeletion(withTotals({}), { ...none, hasBankItems: true }).reasons).toEqual(['bank'])
    expect(assessDeletion(withTotals({}), { ...none, hasBankPayments: true }).reasons).toEqual(['bank'])
    const all = assessDeletion(withTotals({ paymentsCount: 50, collected: 9_000_000 }), { hasMembers: true, hasBankItems: true, hasBankPayments: true })
    expect(all.reasons).toEqual(['payments', 'collected', 'members', 'bank'])
    expect(all.retentionDays).toBe(DELETION.retentionDays)
  })
})

describe('допоміжне', () => {
  it('daysUntilPurge округлює вгору', () => {
    expect(daysUntilPurge({ purgeAt: 10 * 86_400_000 }, 0)).toBe(10)
    expect(daysUntilPurge({ purgeAt: 86_400_000 + 1 }, 0)).toBe(2)
    expect(daysUntilPurge({ purgeAt: 0 }, 86_400_000)).toBeLessThanOrEqual(0)
  })

  it('looksLikeTest: мало платежів і грошей, немає банок, не заблокований і не видалений', () => {
    expect(looksLikeTest(withTotals({ paymentsCount: 2, collected: 20_000 }))).toBe(true)
    expect(looksLikeTest(withTotals({ paymentsCount: 20 }))).toBe(false)
    expect(looksLikeTest(withTotals({ collected: 9_000_000 }))).toBe(false)
    expect(looksLikeTest(withTotals({}, { status: 'blocked' }))).toBe(false)
    expect(looksLikeTest(withTotals({}, { status: 'deleted' }))).toBe(false)
  })
})

describe('збір у кошику не має публічного вмісту', () => {
  const deleted = makeFundraiser({ status: 'deleted', title: 'Секретна назва', description: 'Секретний опис' })

  it('проєкції лишають лише статус', () => {
    for (const level of ['public', 'participants'] as const) {
      const view = buildView(deleted, level, 1)
      expect(view.status).toBe('deleted')
      expect(JSON.stringify(view)).not.toContain('Секретн')
      expect(view.collected).toBeNull()
    }
  })

  it('картка колекції теж без вмісту', () => {
    expect(buildCard(deleted)).toEqual({ id: deleted.id, title: '', coverUrl: null, status: 'deleted', collected: null, target: null })
  })
})
