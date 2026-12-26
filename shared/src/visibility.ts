import { audienceItems, audienceSize } from './audience'
import { jarLink } from './jars'
import { buildSharedView } from './shared-fund'
import { buildTimeline, isCoverMode, progressAmount } from './progress'
import type {
  CollectionCard,
  CollectionDoc,
  CollectionView,
  FundraiserDoc,
  FundraiserView,
  Level,
  PeriodicView,
  ViewLevel,
  VisKey,
  Visibility,
} from './types'
import { VIS_KEYS } from './types'

/**
 * Розумні дефолти: публічно - ціль, строки, зібране; учасникам - динаміка, внески
 * й витрати; приховано - «хто не здав» і позначка джерела платежу.
 */
export const DEFAULT_VISIBILITY: Visibility = {
  target: 'public',
  period: 'public',
  collected: 'public',
  timeline: 'participants',
  contributors: 'participants',
  unpaid: 'hidden',
  expensesTotal: 'participants',
  expensesList: 'participants',
  paymentSource: 'hidden',
  plans: 'participants',
}

const RANK: Record<Level, number> = { hidden: 0, participants: 1, public: 2 }
const BY_RANK: Level[] = ['hidden', 'participants', 'public']

/** Похідні дані не можуть бути видимішими за джерело (інакше їх можна вирахувати). */
const DEPENDS_ON: Partial<Record<VisKey, VisKey>> = {
  timeline: 'collected',
  contributors: 'collected',
  expensesList: 'expensesTotal',
  paymentSource: 'contributors',
}

export function normalizeVisibility(input: Partial<Visibility> | undefined): Visibility {
  const merged: Visibility = { ...DEFAULT_VISIBILITY }
  if (input) for (const key of VIS_KEYS) merged[key] = input[key] ?? merged[key]
  // Порядок VIS_KEYS гарантує, що джерело обробляється раніше за похідне.
  const ordered: VisKey[] = ['collected', 'expensesTotal', 'timeline', 'contributors', 'expensesList', 'paymentSource', 'target', 'period', 'unpaid', 'plans']
  for (const key of ordered) {
    const source = DEPENDS_ON[key]
    if (source) merged[key] = BY_RANK[Math.min(RANK[merged[key]], RANK[merged[source]])] ?? 'hidden'
  }
  return merged
}

/** Чи бачить читач `viewer` поле з рівнем `level`. */
export function canSee(level: Level, viewer: ViewLevel): boolean {
  return level === 'public' || (level === 'participants' && viewer === 'participants')
}

/**
 * Дані для таблиці внесків по періодах. Береться лише `shown` (приховані внески не привʼязуються до
 * імені; у періодичних зборах їх узагалі не приймають). Діапазон: лише ті, хто вже вносив.
 */
function buildPeriodicView(f: FundraiserDoc): PeriodicView | null {
  const { recurring, audience } = f
  if (!recurring || !audience) return null
  const voluntary = audience.kind === 'range'
  const rows = voluntary
    ? Object.entries(f.totals.byKey)
        .filter(([, entry]) => entry.shown > 0)
        .map(([key, entry]) => ({ key, name: entry.name, credit: entry.shown }))
        .sort((a, b) => Number(a.key) - Number(b.key))
    : audienceItems(audience).map((item) => ({ key: item.key, name: item.name, credit: f.totals.byKey[item.key]?.shown ?? 0 }))
  const keys = new Set(rows.map((row) => row.key))
  const members = Object.fromEntries(Object.entries(recurring.members).filter(([key]) => keys.has(key)))
  return {
    period: recurring.period,
    anchor: recurring.anchor,
    until: recurring.until,
    amounts: recurring.amounts,
    voluntary,
    size: audienceSize(audience),
    members,
    rows,
  }
}

type ViewBase = Pick<FundraiserView, 'id' | 'ownerUid' | 'level' | 'status' | 'updatedAt'>

/** Порожня проєкція: лише ідентифікатор і статус. */
function blankView(base: ViewBase): FundraiserView {
  return {
    ...base,
    title: '',
    description: '',
    coverUrl: null,
    audienceLabel: null,
    period: null,
    target: null,
    collected: null,
    audienceSize: null,
    plans: null,
    periodic: null,
    spent: null,
    timeline: null,
    contributors: null,
    anonSum: null,
    recent: null,
    unpaid: null,
    expenses: null,
    jars: null,
  }
}

export function buildView(f: FundraiserDoc, viewer: ViewLevel, now: number): FundraiserView {
  const base = {
    id: f.id,
    ownerUid: f.ownerUid,
    level: viewer,
    status: f.status,
    updatedAt: now,
  }

  // Заблокований чи видалений (кошик) збір не має публічного вмісту: лише статус, щоб сторінка пояснила причину.
  if (f.status === 'blocked' || f.status === 'deleted') return blankView(base)

  // Спільний збір бачать лише учасники товариства: публічна проєкція порожня (розділ 21).
  if (f.shared && viewer === 'public') return { ...blankView(base), membersOnly: true }

  const vis = normalizeVisibility(f.visibility)
  const see = (key: VisKey) => canSee(vis[key], viewer)

  const contributorsVisible = see('contributors')
  const contributors = contributorsVisible
    ? Object.entries(f.totals.byKey)
        .filter(([, entry]) => entry.shown > 0)
        .map(([key, entry]) => ({ key, name: entry.name, sum: entry.shown }))
        .sort((a, b) => b.sum - a.sum)
    : null

  // «Хто не здав» має сенс лише для списку, де внесок обов'язковий; у діапазоні він лише бажаний.
  let unpaid: FundraiserView['unpaid'] = null
  if (see('unpaid') && f.audience?.kind === 'list') {
    unpaid = audienceItems(f.audience)
      .filter((item) => {
        const entry = f.totals.byKey[item.key]
        return !entry || entry.shown + entry.hidden <= 0
      })
      .map((item) => ({ key: item.key, name: item.name }))
  }

  const plans = f.plans ?? []

  // Посилання на банки лише для активного збору (після завершення опитування банок зупиняється,
  // тож поповнення вже ніхто б не побачив) і лише тим, кому власник дозволив.
  const jars =
    f.status === 'active'
      ? f.methods.jars.flatMap((jar) =>
          jar.sendId && canSee(jar.show ?? 'hidden', viewer) ? [{ title: jar.title, url: jarLink(jar.sendId) }] : [],
        )
      : []

  return {
    ...base,
    title: f.title,
    description: f.description,
    coverUrl: f.coverUrl,
    audienceLabel: f.audience ? f.audience.label : null,
    period: see('period')
      ? { startsAt: f.startsAt, deadlineAt: f.deadlineAt, completedAt: f.completedAt }
      : null,
    target: see('target') ? { amount: f.target.amount, mode: f.target.mode } : null,
    // У режимах покриття від'ємний баланс і є головним числом («потрібно докинути»), тому не обрізається.
    collected: see('collected') ? (isCoverMode(f.target.mode) ? progressAmount(f) : Math.max(0, progressAmount(f))) : null,
    // Потреба й запас залежать від поточного часу, тож їх рахує клієнт; ми віддаємо лише вихідні дані.
    audienceSize: see('collected') && isCoverMode(f.target.mode) && f.audience ? audienceSize(f.audience) : null,
    plans: see('plans') && plans.length > 0 ? plans : null,
    periodic: contributorsVisible ? buildPeriodicView(f) : null,
    spent: see('expensesTotal') ? f.totals.spent : null,
    timeline: see('timeline') ? buildTimeline(f.totals, f.target.mode) : null,
    contributors,
    anonSum: contributorsVisible ? f.totals.anon : null,
    recent: contributorsVisible
      ? f.recentPayments.map((p) => ({
          at: p.at,
          amount: p.amount,
          name: p.donor === 'known' ? p.name : null,
          method: see('paymentSource') ? p.method : null,
        }))
      : null,
    unpaid,
    expenses: see('expensesList') ? f.recentExpenses : null,
    jars: jars.length > 0 ? jars : null,
    // Лише в спільних зборах (інакше поля немає, щоб не міняти проєкції звичайних зборів).
    ...(f.shared ? { shared: buildSharedView(f) } : {}),
  }
}

export function buildViews(
  f: FundraiserDoc,
  now: number,
): { public: FundraiserView; participants: FundraiserView } {
  return { public: buildView(f, 'public', now), participants: buildView(f, 'participants', now) }
}

/** Відбиток змісту (без `updatedAt`), щоб не переписувати незмінену проєкцію. */
export function contentHash(value: unknown): string {
  const text = JSON.stringify(value, (key, v: unknown) => (key === 'updatedAt' ? undefined : v))
  // cyrb53
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + '.' + text.length.toString(36)
}

// ---------- Колекції ----------

/** Картка збору для колекції: тільки те, що збір показує публічно. */
export function buildCard(f: FundraiserDoc): CollectionCard {
  // Спільний збір товариства - лише для учасників, у публічних колекціях його немає.
  if (f.status === 'blocked' || f.status === 'deleted' || f.shared) {
    return { id: f.id, title: '', coverUrl: null, status: f.status, collected: null, target: null }
  }
  const vis = normalizeVisibility(f.visibility)
  return {
    id: f.id,
    title: f.title,
    coverUrl: f.coverUrl,
    status: f.status,
    collected: vis.collected === 'public' ? Math.max(0, progressAmount(f)) : null,
    target: vis.target === 'public' ? f.target.amount : null,
  }
}

export function buildCollectionView(c: CollectionDoc, now: number): CollectionView {
  const cards = c.fundraiserIds
    .map((id) => c.cards[id])
    .filter((card): card is CollectionCard => card !== undefined && card.status !== 'blocked' && card.status !== 'deleted')
  let combinedSum: number | null = null
  let combinedCount = 0
  if (c.showCombinedSum) {
    combinedSum = 0
    for (const card of cards) {
      if (card.collected !== null) {
        combinedSum += card.collected
        combinedCount++
      }
    }
  }
  return {
    id: c.id,
    ownerUid: c.ownerUid,
    title: c.title,
    description: c.description,
    coverUrl: c.coverUrl,
    combinedSum,
    combinedCount,
    cards,
    // Лише банки, посилання на які власник вирішив показати; решта (і сама наявність банки) приховані.
    jars: (c.jars ?? []).flatMap((jar) => (jar.show === 'public' && jar.sendId ? [{ title: jar.title, url: jarLink(jar.sendId) }] : [])),
    updatedAt: now,
  }
}
