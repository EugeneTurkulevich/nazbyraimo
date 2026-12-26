import { DAY } from './time'
import type { AdminUserFundraiser, AdminUserRow } from './types'

/**
 * Користувачі в супер-адмінці (`docs/ARCHITECTURE.md`, розділ 20): чисті функції зведення, пошуку й сортування списку.
 * Сервер віддає порцію акаунтів, а підсумки й вибірку рахує екран без додаткових читань.
 */

/** Остання ознака життя акаунта: оновлення сесії, вхід, інакше реєстрація. */
export const lastActivityAt = (user: Pick<AdminUserRow, 'lastSeenAt' | 'lastSignInAt' | 'createdAt'>): number | null =>
  Math.max(user.lastSeenAt ?? 0, user.lastSignInAt ?? 0, user.createdAt ?? 0) || null

export interface UsersSummary {
  total: number
  verified: number
  disabled: number
  admins: number
  /** Зареєструвались за останні 7 і 30 діб. */
  new7: number
  new30: number
  /** Користувались застосунком за останні 7 і 30 діб. */
  active7: number
  active30: number
}

export function summarizeUsers(users: AdminUserRow[], now: number): UsersSummary {
  const within = (at: number | null, days: number) => at !== null && now - at <= days * DAY
  return {
    total: users.length,
    verified: users.filter((u) => u.emailVerified).length,
    disabled: users.filter((u) => u.disabled).length,
    admins: users.filter((u) => u.admin).length,
    new7: users.filter((u) => within(u.createdAt, 7)).length,
    new30: users.filter((u) => within(u.createdAt, 30)).length,
    active7: users.filter((u) => within(lastActivityAt(u), 7)).length,
    active30: users.filter((u) => within(lastActivityAt(u), 30)).length,
  }
}

export type UserFilter = 'all' | 'disabled' | 'unverified' | 'admins'

/** Пошук за email, імʼям чи UID (без урахування регістру) і швидкий фільтр. */
export function filterUsers(users: AdminUserRow[], text: string, filter: UserFilter = 'all'): AdminUserRow[] {
  const needle = text.trim().toLocaleLowerCase('uk')
  return users.filter((user) => {
    if (filter === 'disabled' && !user.disabled) return false
    if (filter === 'unverified' && user.emailVerified) return false
    if (filter === 'admins' && !user.admin) return false
    if (!needle) return true
    return [user.email, user.displayName, user.uid].some((field) => field?.toLocaleLowerCase('uk').includes(needle))
  })
}

export type UserSort = 'new' | 'active'

/** Нові спершу або за останньою активністю; без дати - в кінець. Не змінює вхід. */
export function sortUsers(users: AdminUserRow[], by: UserSort): AdminUserRow[] {
  const key = (user: AdminUserRow) => (by === 'new' ? user.createdAt : lastActivityAt(user)) ?? 0
  return [...users].sort((a, b) => key(b) - key(a) || a.uid.localeCompare(b.uid))
}

/** Назви лічильників обмежень (`rateLimits/{uid}`) для показу «дій за добу». */
export const ACTION_LABELS: Record<string, string> = {
  fundraiserCreate: 'Створено зборів',
  collectionCreate: 'Створено колекцій',
  peopleListSave: 'Збережено списків людей',
  membershipAdd: 'Додано відміток «Де я учасник»',
  claimFail: 'Невдалих кодів з чека',
  report: 'Скарг',
  jarList: 'Запитів списку банок monobank',
  telegramTest: 'Перевірок Telegram',
  societyCreate: 'Створено товариств',
  societyJoin: 'Вступів до товариств',
  societyJoinFail: 'Невдалих вступів',
  societyInvite: 'Запрошень у товариства',
  societyInviteEmail: 'Запрошень за email',
  societyQr: 'QR для вступу',
  societySync: 'Синхронізацій запрошень',
  societyNet: 'Взаємозаліків',
  purchase: 'Покупок',
  settle: 'Повернень боргів',
  settleQr: 'QR повернень',
  voteCreate: 'Створено голосувань',
  voteCast: 'Голосів',
  voteMark: 'Відміток автора',
}

/** Скільки подій кожного виду було за останнє вікно (за замовчуванням добу); нулі відкидаються. */
export function recentActions(buckets: Record<string, unknown> | null | undefined, now: number, windowMs: number = DAY): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [name, value] of Object.entries(buckets ?? {})) {
    if (!Array.isArray(value)) continue
    const count = value.filter((at) => typeof at === 'number' && now - at < windowMs && at <= now).length
    if (count > 0) out[name] = count
  }
  return out
}

export interface FundraiserSums {
  collected: number
  spent: number
  payments: number
  expenses: number
  pending: number
}

/** Підсумок за зборами власника (без заблокованих і видалених у «зібрано» не виключаємо: це статистика використання). */
export function sumFundraisers(list: Pick<AdminUserFundraiser, 'collected' | 'spent' | 'paymentsCount' | 'expensesCount' | 'pending'>[]): FundraiserSums {
  return list.reduce<FundraiserSums>(
    (sum, f) => ({
      collected: sum.collected + f.collected,
      spent: sum.spent + f.spent,
      payments: sum.payments + f.paymentsCount,
      expenses: sum.expenses + f.expensesCount,
      pending: sum.pending + f.pending,
    }),
    { collected: 0, spent: 0, payments: 0, expenses: 0, pending: 0 },
  )
}
