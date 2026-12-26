import type { Donor, FundraiserStatus, JournalAction, Level, PaymentMethod, VisKey } from '@zbyraika/shared'

/** Спільні рядки інтерфейсу. Тексти, що стосуються одного екрана, живуть у самих компонентах. */

export const APP_NAME = 'Збирайка'

export const VIS_LABELS: Record<VisKey, { title: string; description: string }> = {
  target: { title: 'Цільова сума', description: 'Скільки збираємо' },
  period: { title: 'Строки збору', description: 'Дата початку й дедлайн' },
  collected: { title: 'Скільки зібрано', description: 'Загальна сума і відсоток до цілі' },
  timeline: { title: 'Динаміка за датами', description: 'Графік від початку збору до сьогодні' },
  contributors: { title: 'Хто скільки вніс', description: 'Учасники із сумами (з урахуванням анонімності) і стрічка внесків' },
  unpaid: { title: 'Хто ще не здав', description: 'Лише для зборів зі списком учасників' },
  expensesTotal: { title: 'Сума витрат', description: 'Скільки вже витрачено' },
  expensesList: { title: 'Список витрат', description: 'На що витрачено, з описами й посиланнями' },
  paymentSource: { title: 'Тип платежу', description: 'Готівка, безготівка чи банка у стрічці внесків' },
  plans: { title: 'Плани', description: 'Заплановані витрати: опис, суми й дати' },
}

export const VIS_ORDER: VisKey[] = ['target', 'period', 'collected', 'timeline', 'contributors', 'unpaid', 'expensesTotal', 'expensesList', 'paymentSource', 'plans']

export const LEVEL_LABELS: Record<Level, string> = {
  public: 'Усім',
  participants: 'Учасникам',
  hidden: 'Нікому',
}

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Готівка',
  noncash: 'Безготівка',
  jar: 'Банка',
  offset: 'Зарахування з балансу',
}

export const DONOR_LABELS: Record<Donor, string> = {
  known: 'Вказати',
  unknown: 'Невідомо від кого',
  hidden: 'Відомо, але не показувати',
}

export const STATUS_LABELS: Record<FundraiserStatus, string> = {
  active: 'Триває',
  completed: 'Завершено',
  blocked: 'Заблоковано',
  deleted: 'У кошику',
}

export const JOURNAL_ICONS: Partial<Record<JournalAction, string>> = {
  'payment.add': 'Платіж',
  'payment.update': 'Платіж',
  'payment.reject': 'Платіж',
  'expense.add': 'Витрата',
  'expense.update': 'Витрата',
  'expense.reject': 'Витрата',
  'bank.import': 'Банка',
  'jar.add': 'Банка',
  'jar.remove': 'Банка',
  'jar.error': 'Банка',
  'member.join': 'Учасники',
  'member.revoke': 'Учасники',
  'member.leave': 'Учасники',
  'member.assign': 'Учасники',
}

export const VERIFY_HINT = 'Підтвердіть email: ми надіслали лист із посиланням. Без цього не можна створювати збори.'
