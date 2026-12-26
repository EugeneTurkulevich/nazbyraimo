import { describe, expect, it } from 'vitest'
import { applyExpense, applyPayment, emptyTotals, toPaymentSummary, upsertRecentPayment } from './totals'
import { makeFundraiser } from './fixtures'
import type { FundraiserDoc, FundraiserView, Level, Plan, Visibility } from './types'
import { VIS_KEYS } from './types'
import {
  DEFAULT_VISIBILITY,
  buildCard,
  buildCollectionView,
  buildView,
  buildViews,
  canSee,
  contentHash,
  normalizeVisibility,
} from './visibility'

const NOW = Date.UTC(2026, 9, 13)

function withData(overrides: Partial<FundraiserDoc> = {}): FundraiserDoc {
  let totals = emptyTotals()
  const payments = [
    { id: 'p1', amount: 30_000, donor: 'known' as const, participant: { key: '1', name: 'квартира 1' }, method: 'cash' as const },
    { id: 'p2', amount: 20_000, donor: 'hidden' as const, participant: { key: '2', name: 'квартира 2' }, method: 'noncash' as const },
    { id: 'p3', amount: 10_000, donor: 'unknown' as const, participant: null, method: 'jar' as const },
  ]
  let recentPayments: FundraiserDoc['recentPayments'] = []
  payments.forEach((p, i) => {
    const paidAt = Date.UTC(2026, 9, 5 + i)
    totals = applyPayment(totals, { ...p, state: 'confirmed', paidAt }, 1)
    recentPayments = upsertRecentPayment(recentPayments, toPaymentSummary({ ...p, paidAt }))
  })
  totals = applyExpense(totals, { amount: 15_000, state: 'confirmed', spentAt: Date.UTC(2026, 9, 9) }, 1)
  return makeFundraiser({
    totals,
    recentPayments,
    recentExpenses: [
      { id: 'e1', title: 'Матеріали', description: 'Цегла', amount: 15_000, links: ['https://example.com/c'], at: Date.UTC(2026, 9, 9), state: 'confirmed' },
    ],
    audience: { label: 'квартира', kind: 'list', items: [1, 2, 3, 4].map((n) => ({ key: String(n), name: `квартира ${n}` })) },
    ...overrides,
  })
}

describe('рівні видимості за замовчуванням', () => {
  const f = withData()
  const { public: pub, participants } = buildViews(f, NOW)

  it('публічно: ціль, строки, зібране', () => {
    expect(pub.target).toEqual({ amount: 100_000_00, mode: 'fixed' })
    expect(pub.period).not.toBeNull()
    expect(pub.collected).toBe(60_000)
  })

  it('публічно не видно динаміку, внески, витрати, «хто не здав»', () => {
    expect(pub.timeline).toBeNull()
    expect(pub.contributors).toBeNull()
    expect(pub.recent).toBeNull()
    expect(pub.expenses).toBeNull()
    expect(pub.spent).toBeNull()
    expect(pub.unpaid).toBeNull()
  })

  it('учасникам видно динаміку, внески та витрати', () => {
    expect(participants.timeline?.at(-1)?.c).toBe(60_000)
    expect(participants.contributors).toEqual([{ key: '1', name: 'квартира 1', sum: 30_000 }])
    expect(participants.spent).toBe(15_000)
    expect(participants.expenses).toHaveLength(1)
  })

  it('приховані донори не потрапляють у поіменні списки, а входять в «Анонімно»', () => {
    expect(participants.anonSum).toBe(30_000)
    const names = participants.recent?.map((r) => r.name)
    expect(names).toEqual([null, null, 'квартира 1'])
    expect(JSON.stringify(participants)).not.toContain('квартира 2')
  })
})

describe('жодне приховане поле не витікає (усі комбінації рівнів)', () => {
  const levels: Level[] = ['public', 'participants', 'hidden']
  const base = withData()
  const plan = { id: 'p1', description: 'Шини', amount: { min: 10_000, max: 20_000 }, window: { from: 0, to: NOW * 2 }, repeat: null, closed: 0 }
  const fixtures = [
    { ...base, plans: [plan] },
    // режим покриття з потребою та планами: зібрано 600, витрачено 900, є словник на 4 позиції
    {
      ...base,
      plans: [plan],
      recurring: { period: { kind: 'month' as const }, anchor: 0, until: null, amounts: [{ from: 0, amount: 10_000 }], members: { '1': { since: 2 } } },
      target: { amount: null, mode: 'cover_reserve' as const, onReach: 'continue' as const },
      totals: { ...base.totals, spent: 90_000 },
    },
  ]

  const fieldOf: Record<(typeof VIS_KEYS)[number], (v: FundraiserView) => unknown[]> = {
    target: (v) => [v.target],
    period: (v) => [v.period],
    collected: (v) => [v.collected, v.audienceSize],
    timeline: (v) => [v.timeline],
    contributors: (v) => [v.contributors, v.anonSum, v.recent, v.periodic],
    unpaid: (v) => [v.unpaid],
    expensesTotal: (v) => [v.spent],
    expensesList: (v) => [v.expenses],
    paymentSource: (v) => (v.recent ?? []).map((r) => r.method),
    plans: (v) => [v.plans],
  }

  it('перебір усіх 3^10 комбінацій по 2 читачах', () => {
    const total = levels.length ** VIS_KEYS.length
    for (const f0 of fixtures) for (let n = 0; n < total; n++) {
      const raw = {} as Visibility
      let rest = n
      for (const key of VIS_KEYS) {
        raw[key] = levels[rest % levels.length]!
        rest = Math.floor(rest / levels.length)
      }
      const effective = normalizeVisibility(raw)
      const f = { ...f0, visibility: raw }
      for (const viewer of ['public', 'participants'] as const) {
        const view = buildView(f, viewer, NOW)
        for (const key of VIS_KEYS) {
          if (canSee(effective[key], viewer)) continue
          for (const value of fieldOf[key](view)) {
            // Для paymentSource значення method мають бути null, якщо рівень не дозволяє.
            expect(value === null || value === undefined, `${key}/${viewer}`).toBe(true)
          }
        }
      }
    }
  }, 60_000)
})

describe('normalizeVisibility', () => {
  it('похідне не може бути видимішим за джерело', () => {
    const v = normalizeVisibility({ collected: 'hidden', timeline: 'public', contributors: 'public', expensesTotal: 'hidden', expensesList: 'public' })
    expect(v.timeline).toBe('hidden')
    expect(v.contributors).toBe('hidden')
    expect(v.expensesList).toBe('hidden')
    expect(v.paymentSource).toBe('hidden')
  })

  it('підставляє дефолти', () => {
    expect(normalizeVisibility({})).toEqual(DEFAULT_VISIBILITY)
    expect(normalizeVisibility(undefined)).toEqual(DEFAULT_VISIBILITY)
  })

  it('collected=participants обмежує timeline до participants', () => {
    expect(normalizeVisibility({ collected: 'participants', timeline: 'public' }).timeline).toBe('participants')
  })
})

describe('режим minus_expenses', () => {
  it('collected у проєкції - це «на рахунку» (зібране мінус витрати), без розкриття витрат', () => {
    const f = withData({ target: { amount: 100_000_00, mode: 'minus_expenses', onReach: 'continue' } })
    const pub = buildView(f, 'public', NOW)
    expect(pub.collected).toBe(45_000)
    expect(pub.spent).toBeNull()
  })

  it('від’ємний баланс обрізається до нуля', () => {
    const f = withData({ totals: { ...emptyTotals(), collected: 1_000, spent: 5_000 }, target: { amount: 10_000, mode: 'minus_expenses', onReach: 'continue' } })
    expect(buildView(f, 'public', NOW).collected).toBe(0)
  })
})

describe('режими покриття витрат', () => {
  // зібрано 600, витрачено 900 -> баланс -300; словник на 4 позиції
  const cover = (mode: 'cover_expenses' | 'cover_reserve', overrides: Partial<FundraiserDoc> = {}) => {
    const base = withData()
    return withData({
      target: { amount: null, mode, onReach: 'continue' },
      totals: { ...base.totals, spent: 90_000 },
      ...overrides,
    })
  }

  it('collected - це від’ємний баланс «на рахунку», він не обрізається (обидва режими)', () => {
    expect(buildView(cover('cover_expenses'), 'public', NOW).collected).toBe(-30_000)
    expect(buildView(cover('cover_reserve'), 'public', NOW).collected).toBe(-30_000)
  })

  it('проєкція несе розмір словника для орієнтира частки, а не готову суму', () => {
    expect(buildView(cover('cover_expenses'), 'public', NOW).audienceSize).toBe(4)
    expect(buildView(cover('cover_expenses', { audience: null }), 'public', NOW).audienceSize).toBeNull()
    expect(buildView(cover('cover_expenses', { audience: { label: 'квартира', kind: 'range', min: 1, max: 120 } }), 'public', NOW).audienceSize).toBe(120)
  })

  it('для інших режимів розміру словника немає', () => {
    expect(buildView(withData(), 'public', NOW).audienceSize).toBeNull()
  })

  it('розмір словника не видно, коли «зібране» приховане від читача', () => {
    const f = cover('cover_expenses', { visibility: { ...DEFAULT_VISIBILITY, collected: 'participants' } })
    expect(buildView(f, 'public', NOW).audienceSize).toBeNull()
    expect(buildView(f, 'participants', NOW).audienceSize).toBe(4)
  })
})

describe('анонімні внески в зборах зі списком чи діапазоном', () => {
  const anonymous = applyPayment(emptyTotals(), { amount: 10_000, state: 'confirmed', donor: 'unknown', participant: null, paidAt: Date.UTC(2026, 9, 5) }, 1)
  const recurring = { period: { kind: 'month' as const }, anchor: 0, until: null, amounts: [{ from: 0, amount: 10_000 }], members: {} }
  const open = { ...DEFAULT_VISIBILITY, unpaid: 'participants' as const }

  it('список: сума змінюється, «Анонімно» видно, але ніхто не зникає зі списку «хто не здав» і не отримує кредиту', () => {
    const f = withData({ totals: anonymous, recentPayments: [], recurring, visibility: open })
    const view = buildView(f, 'participants', NOW)
    expect(view.collected).toBe(10_000)
    expect(view.anonSum).toBe(10_000)
    expect(view.contributors).toEqual([])
    expect(view.unpaid?.map((p) => p.key)).toEqual(['1', '2', '3', '4'])
    expect(view.periodic?.rows.map((row) => row.credit)).toEqual([0, 0, 0, 0])
  })

  it('діапазон: сума змінюється, у таблиці періодів нікого немає (анонімні не мають позиції)', () => {
    const f = withData({ totals: anonymous, recentPayments: [], recurring, audience: { label: 'квартира', kind: 'range', min: 1, max: 4 } })
    const view = buildView(f, 'participants', NOW)
    expect(view.collected).toBe(10_000)
    expect(view.anonSum).toBe(10_000)
    expect(view.periodic?.rows).toEqual([])
  })

  it('у стрічці внесків анонімний платіж з’являється без імені', () => {
    const f = withData({
      totals: anonymous,
      recentPayments: upsertRecentPayment([], toPaymentSummary({ id: 'a', amount: 10_000, donor: 'unknown', participant: null, method: 'cash', paidAt: Date.UTC(2026, 9, 5) })),
    })
    expect(buildView(f, 'participants', NOW).recent?.map((r) => r.name)).toEqual([null])
  })
})

describe('таблиця внесків по періодах', () => {
  const recurring = {
    period: { kind: 'month' as const },
    anchor: 0,
    until: null,
    amounts: [{ from: 0, amount: 10_000 }],
    members: { '1': { since: 2 }, '4': { amount: 5_000 } },
  }

  it('без періодичності таблиці немає', () => {
    expect(buildView(withData(), 'participants', NOW).periodic).toBeNull()
  })

  it('список: усі позиції з внесеним; видима там, де видно внески (за замовчуванням учасникам)', () => {
    const f = withData({ recurring })
    expect(buildView(f, 'public', NOW).periodic).toBeNull()
    const view = buildView(f, 'participants', NOW).periodic
    expect(view).toMatchObject({ voluntary: false, size: 4, anchor: 0, until: null })
    expect(view?.rows).toEqual([
      { key: '1', name: 'квартира 1', credit: 30_000 },
      { key: '2', name: 'квартира 2', credit: 0 }, // приховані внески не привʼязуються до імені
      { key: '3', name: 'квартира 3', credit: 0 },
      { key: '4', name: 'квартира 4', credit: 0 },
    ])
    expect(view?.members).toEqual(recurring.members)
  })

  it('рівень «внески» керує й таблицею: «усім» відкриває публічно, «нікому» ховає', () => {
    expect(buildView(withData({ recurring, visibility: { ...DEFAULT_VISIBILITY, collected: 'public', contributors: 'public' } }), 'public', NOW).periodic).not.toBeNull()
    expect(buildView(withData({ recurring, visibility: { ...DEFAULT_VISIBILITY, contributors: 'hidden' } }), 'participants', NOW).periodic).toBeNull()
  })

  it('діапазон: лише ті, хто вже вносив, і лише їхні виняткові умови', () => {
    const f = withData({ recurring, audience: { label: 'квартира', kind: 'range', min: 1, max: 4 } })
    const view = buildView(f, 'participants', NOW).periodic
    expect(view).toMatchObject({ voluntary: true, size: 4 })
    expect(view?.rows).toEqual([{ key: '1', name: 'квартира 1', credit: 30_000 }])
    expect(view?.members).toEqual({ '1': { since: 2 } })
  })

  it('без словника чи для заблокованого збору таблиці немає', () => {
    expect(buildView(withData({ recurring, audience: null }), 'participants', NOW).periodic).toBeNull()
    expect(buildView(withData({ recurring, status: 'blocked' }), 'participants', NOW).periodic).toBeNull()
  })
})

describe('плани у проєкції', () => {
  const plan = (overrides: Partial<Plan> = {}): Plan => ({
    id: 'p1',
    description: 'Шини',
    amount: { min: 10_000, max: 20_000 },
    window: { from: NOW, to: NOW + 10 * 86_400_000 },
    repeat: null,
    closed: 0,
    ...overrides,
  })

  it('за замовчуванням плани бачать учасники, публічно їх немає', () => {
    const f = withData({ plans: [plan()] })
    expect(buildView(f, 'public', NOW).plans).toBeNull()
    expect(buildView(f, 'participants', NOW).plans).toEqual([plan()])
  })

  it('рівень «усім» відкриває плани всім, «нікому» - нікому', () => {
    expect(buildView(withData({ plans: [plan()], visibility: { ...DEFAULT_VISIBILITY, plans: 'public' } }), 'public', NOW).plans).toHaveLength(1)
    expect(buildView(withData({ plans: [plan()], visibility: { ...DEFAULT_VISIBILITY, plans: 'hidden' } }), 'participants', NOW).plans).toBeNull()
  })

  it('без планів (і для зборів без поля) - null', () => {
    expect(buildView(withData({ plans: [] }), 'participants', NOW).plans).toBeNull()
    expect(buildView(withData(), 'participants', NOW).plans).toBeNull()
  })

  it('заблокований збір планів не показує', () => {
    expect(buildView(withData({ status: 'blocked', plans: [plan()] }), 'participants', NOW).plans).toBeNull()
  })
})

describe('посилання на банки', () => {
  const jar = (overrides: Partial<FundraiserDoc['methods']['jars'][number]> = {}) => ({
    jarId: 'j1',
    title: 'На ремонт',
    pollMinutes: 30,
    since: 0,
    error: null,
    sendId: 'SEND1',
    show: 'public' as const,
    ...overrides,
  })
  const withJars = (jars: ReturnType<typeof jar>[], status: FundraiserDoc['status'] = 'active') => {
    const base = withData({ status })
    return { ...base, methods: { ...base.methods, jars } }
  }

  it('за замовчуванням (і для банок без поля show) посилання не видно', () => {
    expect(buildView(withJars([jar({ show: undefined })]), 'public', NOW).jars).toBeNull()
    expect(buildView(withJars([jar({ show: 'hidden' })]), 'participants', NOW).jars).toBeNull()
  })

  it('«усім» видно всім, «учасникам» - лише учасникам', () => {
    const link = [{ title: 'На ремонт', url: 'https://send.monobank.ua/SEND1' }]
    expect(buildView(withJars([jar()]), 'public', NOW).jars).toEqual(link)
    expect(buildView(withJars([jar({ show: 'participants' })]), 'public', NOW).jars).toBeNull()
    expect(buildView(withJars([jar({ show: 'participants' })]), 'participants', NOW).jars).toEqual(link)
  })

  it('без sendId посилання немає навіть за show=public', () => {
    expect(buildView(withJars([jar({ sendId: null })]), 'public', NOW).jars).toBeNull()
    expect(buildView(withJars([jar({ sendId: undefined })]), 'public', NOW).jars).toBeNull()
  })

  it('завершений чи заблокований збір посилань не показує', () => {
    expect(buildView(withJars([jar()], 'completed'), 'public', NOW).jars).toBeNull()
    expect(buildView(withJars([jar()], 'blocked'), 'public', NOW).jars).toBeNull()
  })

  it('кілька банок: показуються лише дозволені', () => {
    const view = buildView(withJars([jar(), jar({ jarId: 'j2', title: 'Друга', sendId: 'S2', show: 'hidden' })]), 'public', NOW)
    expect(view.jars?.map((j) => j.title)).toEqual(['На ремонт'])
  })
})

describe('«хто не здав»', () => {
  it('показує тих, хто нічого не вніс (приховані платники вважаються сплаченими)', () => {
    const f = withData({ visibility: { ...DEFAULT_VISIBILITY, unpaid: 'participants' } })
    const view = buildView(f, 'participants', NOW)
    expect(view.unpaid?.map((p) => p.key)).toEqual(['3', '4'])
    expect(buildView(f, 'public', NOW).unpaid).toBeNull()
  })

  it('для діапазону списку немає: внесок бажаний, але не обов’язковий', () => {
    const f = withData({
      audience: { label: 'квартира', kind: 'range', min: 1, max: 4 },
      visibility: { ...DEFAULT_VISIBILITY, unpaid: 'public' },
    })
    expect(buildView(f, 'public', NOW).unpaid).toBeNull()
  })

  it('без словника список порожній', () => {
    const f = withData({ audience: null, visibility: { ...DEFAULT_VISIBILITY, unpaid: 'public' } })
    expect(buildView(f, 'public', NOW).unpaid).toBeNull()
  })
})

describe('заблокований збір', () => {
  it('проєкція не містить вмісту', () => {
    const view = buildView(withData({ status: 'blocked' }), 'participants', NOW)
    expect(view.status).toBe('blocked')
    expect(view.title).toBe('')
    expect(view.description).toBe('')
    expect(view.coverUrl).toBeNull()
    expect(view.collected).toBeNull()
    expect(view.contributors).toBeNull()
  })
})

describe('contentHash', () => {
  it('ігнорує updatedAt і реагує на зміну змісту', () => {
    const f = withData()
    const a = buildView(f, 'public', 1)
    const b = buildView(f, 'public', 2)
    expect(contentHash(a)).toBe(contentHash(b))
    expect(contentHash(buildView({ ...f, title: 'Інша назва' }, 'public', 1))).not.toBe(contentHash(a))
  })
})

describe('колекція', () => {
  it('спільна сума враховує лише збори, що публічно показують зібране', () => {
    const open = withData({ id: '0aaaaaaaaaaaa' })
    const closed = withData({ id: '0bbbbbbbbbbbb', visibility: { ...DEFAULT_VISIBILITY, collected: 'participants' } })
    const cards = { [open.id]: buildCard(open), [closed.id]: buildCard(closed) }
    const view = buildCollectionView(
      {
        id: '1ccccccccccccc'.slice(0, 13),
        ownerUid: 'u',
        title: 'Колекція',
        description: '',
        coverUrl: null,
        showCombinedSum: true,
        fundraiserIds: [open.id, closed.id],
        cards,
        viewHash: '',
        createdAt: 0,
        updatedAt: 0,
      },
      NOW,
    )
    expect(view.combinedSum).toBe(60_000)
    expect(view.combinedCount).toBe(1)
    expect(view.cards).toHaveLength(2)
    expect(view.cards.find((c) => c.id === closed.id)?.collected).toBeNull()
  })

  it('без showCombinedSum спільної суми немає', () => {
    const f = withData()
    const view = buildCollectionView(
      { id: '1ccccccccccc', ownerUid: 'u', title: 'K', description: '', coverUrl: null, showCombinedSum: false, fundraiserIds: [f.id], cards: { [f.id]: buildCard(f) }, viewHash: '', createdAt: 0, updatedAt: 0 },
      NOW,
    )
    expect(view.combinedSum).toBeNull()
  })

  describe('банки колекції в публічній проєкції', () => {
    const jar = (jarId: string, show: 'hidden' | 'participants' | 'public' | undefined, sendId: string | null = 'SEND') => ({
      jarId,
      title: `Банка ${show ?? 'без рівня'}`,
      pollMinutes: 30,
      since: 0,
      error: null,
      sendId,
      show,
    })
    const viewWith = (jars: ReturnType<typeof jar>[], pending = 7) =>
      buildCollectionView(
        { id: '1ccccccccccc', ownerUid: 'u', title: 'K', description: '', coverUrl: null, showCombinedSum: false, fundraiserIds: [], cards: {}, jars, pending, viewHash: '', createdAt: 0, updatedAt: 0 },
        NOW,
      )

    it('показує лише банки з рівнем «усім» і відомим посиланням', () => {
      const view = viewWith([jar('a', 'public'), jar('b', 'hidden'), jar('c', undefined), jar('d', 'participants'), jar('e', 'public', null)])
      expect(view.jars).toEqual([{ title: 'Банка public', url: 'https://send.monobank.ua/SEND' }])
    })

    it('не віддає ні ідентифікаторів банок, ні налаштувань опитування, ні кількості нерозібраного', () => {
      const text = JSON.stringify(viewWith([jar('secret-jar-id', 'public'), jar('hidden-jar-id', 'hidden')]))
      expect(text).not.toContain('secret-jar-id')
      expect(text).not.toContain('hidden-jar-id')
      expect(text).not.toContain('pollMinutes')
      expect(text).not.toContain('pending')
    })

    it('колекція без банок (і старі документи без поля) дає порожній перелік', () => {
      expect(viewWith([]).jars).toEqual([])
      const legacy = { id: '1ccccccccccc', ownerUid: 'u', title: 'K', description: '', coverUrl: null, showCombinedSum: false, fundraiserIds: [], cards: {}, viewHash: '', createdAt: 0, updatedAt: 0 }
      expect(buildCollectionView(legacy, NOW).jars).toEqual([])
    })
  })

  it('заблоковані збори не показуються в колекції', () => {
    const f = withData({ status: 'blocked' })
    const view = buildCollectionView(
      { id: '1ccccccccccc', ownerUid: 'u', title: 'K', description: '', coverUrl: null, showCombinedSum: true, fundraiserIds: [f.id], cards: { [f.id]: buildCard(f) }, viewHash: '', createdAt: 0, updatedAt: 0 },
      NOW,
    )
    expect(view.cards).toHaveLength(0)
  })
})
