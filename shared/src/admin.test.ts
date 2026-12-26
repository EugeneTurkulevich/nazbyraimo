import { describe, expect, it } from 'vitest'
import { DAY, HOUR } from './time'
import type { AdminUserRow } from './types'
import { ACTION_LABELS, filterUsers, lastActivityAt, recentActions, sortUsers, sumFundraisers, summarizeUsers } from './admin'

const NOW = Date.UTC(2026, 9, 15, 12, 0, 0)

const user = (uid: string, patch: Partial<AdminUserRow> = {}): AdminUserRow => ({
  uid,
  email: `${uid}@example.com`,
  emailVerified: true,
  displayName: null,
  providers: ['password'],
  disabled: false,
  admin: false,
  createdAt: NOW - 100 * DAY,
  lastSignInAt: null,
  lastSeenAt: null,
  ...patch,
})

describe('остання активність', () => {
  it('береться найновіша з оновлення сесії, входу й реєстрації', () => {
    expect(lastActivityAt(user('a', { createdAt: 1_000, lastSignInAt: 5_000, lastSeenAt: 3_000 }))).toBe(5_000)
    expect(lastActivityAt(user('a', { createdAt: 1_000, lastSignInAt: 2_000, lastSeenAt: 9_000 }))).toBe(9_000)
    expect(lastActivityAt(user('a', { createdAt: 1_000, lastSignInAt: null, lastSeenAt: null }))).toBe(1_000)
  })

  it('без жодної дати - null', () => {
    expect(lastActivityAt(user('a', { createdAt: null }))).toBeNull()
  })
})

describe('зведення користувачів', () => {
  it('рахує нових і активних за 7 та 30 діб, підтверджених, заблокованих, адмінів', () => {
    const users = [
      user('new-today', { createdAt: NOW - HOUR, lastSeenAt: NOW - HOUR }),
      user('new-20d', { createdAt: NOW - 20 * DAY, lastSignInAt: NOW - 10 * DAY }),
      user('old-active', { lastSeenAt: NOW - 2 * DAY }),
      user('old-quiet', { lastSignInAt: NOW - 60 * DAY }),
      user('blocked', { disabled: true, emailVerified: false }),
      user('boss', { admin: true }),
    ]
    expect(summarizeUsers(users, NOW)).toEqual({ total: 6, verified: 5, disabled: 1, admins: 1, new7: 1, new30: 2, active7: 2, active30: 3 })
  })

  it('порожній список - нулі', () => {
    expect(summarizeUsers([], NOW)).toEqual({ total: 0, verified: 0, disabled: 0, admins: 0, new7: 0, new30: 0, active7: 0, active30: 0 })
  })
})

describe('пошук і фільтри', () => {
  const users = [
    user('u1', { email: 'Olena@Example.com', displayName: 'Олена Коваль' }),
    user('u2', { email: 'taras@example.com', displayName: 'Тарас', emailVerified: false }),
    user('u3', { email: null, displayName: null, disabled: true }),
    user('boss', { email: 'boss@example.com', admin: true }),
  ]

  it('шукає за email, імʼям і UID без урахування регістру', () => {
    expect(filterUsers(users, 'OLENA').map((u) => u.uid)).toEqual(['u1'])
    expect(filterUsers(users, 'коваль').map((u) => u.uid)).toEqual(['u1'])
    expect(filterUsers(users, 'u3').map((u) => u.uid)).toEqual(['u3'])
    expect(filterUsers(users, '  ').length).toBe(4)
    expect(filterUsers(users, 'немає такого')).toEqual([])
  })

  it('швидкі фільтри: заблоковані, без підтвердження, адміни', () => {
    expect(filterUsers(users, '', 'disabled').map((u) => u.uid)).toEqual(['u3'])
    expect(filterUsers(users, '', 'unverified').map((u) => u.uid)).toEqual(['u2'])
    expect(filterUsers(users, '', 'admins').map((u) => u.uid)).toEqual(['boss'])
    expect(filterUsers(users, 'example', 'admins').map((u) => u.uid)).toEqual(['boss'])
  })
})

describe('сортування', () => {
  const users = [user('a', { createdAt: 1_000, lastSeenAt: 9_000 }), user('b', { createdAt: 5_000 }), user('c', { createdAt: null })]

  it('нові спершу; без дати в кінці', () => {
    expect(sortUsers(users, 'new').map((u) => u.uid)).toEqual(['b', 'a', 'c'])
  })

  it('за активністю', () => {
    expect(sortUsers(users, 'active').map((u) => u.uid)).toEqual(['a', 'b', 'c'])
  })

  it('не змінює вхідний масив', () => {
    const copy = users.map((u) => u.uid)
    sortUsers(users, 'new')
    expect(users.map((u) => u.uid)).toEqual(copy)
  })
})

describe('дії за добу', () => {
  it('рахує події у вікні, відкидає старі, майбутні й нулі', () => {
    const result = recentActions(
      {
        purchase: [NOW - HOUR, NOW - 2 * HOUR, NOW - 26 * HOUR],
        voteCast: [NOW - 30 * HOUR],
        report: [NOW + HOUR],
        junk: 'not-an-array',
        settle: [NOW - 5, 'x'],
      },
      NOW,
    )
    expect(result).toEqual({ purchase: 2, settle: 1 })
  })

  it('немає даних - порожньо', () => {
    expect(recentActions(undefined, NOW)).toEqual({})
    expect(recentActions(null, NOW)).toEqual({})
  })

  it('кожен вид лічильника має підпис українською', () => {
    for (const key of ['purchase', 'voteCreate', 'voteCast', 'societyJoin', 'fundraiserCreate']) expect(ACTION_LABELS[key]).toBeTruthy()
  })
})

describe('підсумок за зборами', () => {
  it('додає суми, кількості й нерозібране', () => {
    const sum = sumFundraisers([
      { collected: 1_000, spent: 200, paymentsCount: 3, expensesCount: 1, pending: 0 },
      { collected: 500, spent: 0, paymentsCount: 2, expensesCount: 0, pending: 4 },
    ])
    expect(sum).toEqual({ collected: 1_500, spent: 200, payments: 5, expenses: 1, pending: 4 })
    expect(sumFundraisers([])).toEqual({ collected: 0, spent: 0, payments: 0, expenses: 0, pending: 0 })
  })
})
