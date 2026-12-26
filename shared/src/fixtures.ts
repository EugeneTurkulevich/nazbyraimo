import { emptyTotals } from './totals'
import type { FundraiserDoc } from './types'
import { DEFAULT_VISIBILITY } from './visibility'

/** Фікстури для тестів (не входять у публічний експорт пакета). */
export function makeFundraiser(overrides: Partial<FundraiserDoc> = {}): FundraiserDoc {
  return {
    id: '0abcdefghijkl',
    ownerUid: 'owner-1',
    title: 'Ремонт даху',
    description: 'Збираємо на ремонт',
    coverUrl: 'https://example.com/cover.jpg',
    status: 'active',
    startsAt: Date.UTC(2026, 9, 1),
    deadlineAt: Date.UTC(2026, 10, 1),
    completedAt: null,
    target: { amount: 100_000_00, mode: 'fixed', onReach: 'continue' },
    audience: null,
    methods: { cash: true, noncash: true, jars: [] },
    visibility: { ...DEFAULT_VISIBILITY },
    telegram: { enabled: false, chatId: '', template: '', onBank: true, onManual: true, hasToken: false },
    totals: emptyTotals(),
    pending: 0,
    recentPayments: [],
    recentExpenses: [],
    inCollections: [],
    viewHashes: { public: '', participants: '' },
    createdAt: Date.UTC(2026, 9, 1),
    updatedAt: Date.UTC(2026, 9, 1),
    ...overrides,
  }
}
