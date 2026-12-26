import { formatUah } from './money'
import type { FundraiserDeletion, FundraiserDoc } from './types'

/**
 * Правила видалення зборів (рішення власника, `IDEAS.md`, п. 24 і раунд 12). Рівень визначає сервер за
 * вмістом збору, а не вибирає користувач: порожній - видаляє власник одразу, «з пробними даними» - в кошик з
 * підтвердженням, «серйозний» - лише адміністратор додатку.
 */
export const DELETION = {
  /** Більше платежів, ніж це, - збір серйозний. */
  seriousPayments: 10,
  /** Підтверджено більше цієї суми (копійки) - збір серйозний. */
  seriousCollected: 500_000,
  /** Скільки днів порожній збір лежить у кошику, коли його видалив власник. */
  retentionEmptyDays: 7,
  /** Скільки днів у кошику всі інші збори (з пробними даними, видалені адміністратором чи автоприбиранням). */
  retentionDays: 30,
  /** Порожній збір без жодної активності стільки днів автоматично йде в кошик. */
  idleDays: 30,
} as const

export type DeletionLevel = FundraiserDeletion['level']

/** Що вважається ознакою «серйозного» збору, окрім платежів і суми. Збирає сервер. */
export interface DeletionFacts {
  /** Є учасники з чужих акаунтів (приєднались за чеком). */
  hasMembers: boolean
  /** З банки імпортовано хоч одну операцію. */
  hasBankItems: boolean
  /** Є платіж, що прийшов з банки (у тому числі розподілом з банки колекції). */
  hasBankPayments: boolean
}

export type SeriousReason = 'payments' | 'collected' | 'members' | 'bank'

export interface DeletionAssessment {
  level: DeletionLevel
  /** Чому збір серйозний (порожній для інших рівнів). */
  reasons: SeriousReason[]
  retentionDays: number
}

export const SERIOUS_REASON_TEXT: Record<SeriousReason, string> = {
  payments: `понад ${DELETION.seriousPayments} платежів`,
  collected: `зібрано понад ${formatUah(DELETION.seriousCollected)}`,
  members: 'є учасники з інших акаунтів',
  bank: 'є операції з банки',
}

type Assessable = Pick<FundraiserDoc, 'totals' | 'pending' | 'methods'>

/** Рівень збору для видалення. Порожній: жодних платежів, витрат, учасників, операцій банки й підключених банок. */
export function assessDeletion(f: Assessable, facts: DeletionFacts): DeletionAssessment {
  const reasons: SeriousReason[] = []
  if (f.totals.paymentsCount > DELETION.seriousPayments) reasons.push('payments')
  if (f.totals.collected > DELETION.seriousCollected) reasons.push('collected')
  if (facts.hasMembers) reasons.push('members')
  if (facts.hasBankItems || facts.hasBankPayments) reasons.push('bank')
  if (reasons.length > 0) return { level: 'serious', reasons, retentionDays: DELETION.retentionDays }

  const empty =
    f.totals.paymentsCount === 0 &&
    f.totals.expensesCount === 0 &&
    (f.pending ?? 0) === 0 &&
    f.methods.jars.length === 0
  return { level: empty ? 'empty' : 'trial', reasons: [], retentionDays: empty ? DELETION.retentionEmptyDays : DELETION.retentionDays }
}

export const SERIOUS_HINT = 'Видалення такого збору можливе лише через адміністратора додатку. Ви можете завершити збір.'

/** Скільки днів лишилось до остаточного стирання (0 і менше - вже час). */
export function daysUntilPurge(deletion: Pick<FundraiserDeletion, 'purgeAt'>, now: number): number {
  return Math.ceil((deletion.purgeAt - now) / 86_400_000)
}

/** Збір, схожий на пробний, для ручного розбору адміном: мало платежів і грошей, немає банок. Учасників не перевіряє. */
export function looksLikeTest(f: Assessable & Pick<FundraiserDoc, 'status'>): boolean {
  return (
    (f.status === 'active' || f.status === 'completed') &&
    f.totals.paymentsCount <= DELETION.seriousPayments &&
    f.totals.collected <= DELETION.seriousCollected &&
    f.methods.jars.length === 0
  )
}
