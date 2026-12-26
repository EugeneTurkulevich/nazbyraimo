/**
 * Типи документів Firestore і проєкцій. Гроші - цілі числа в копійках.
 * Час - epoch у мілісекундах (число), щоб однаково працювати в Admin SDK і веб-SDK.
 * Опис полів: docs/ARCHITECTURE.md, розділи 4-8.
 */

// ---------- Видимість ----------

export type Level = 'public' | 'participants' | 'hidden'
/** Для кого побудована проєкція. */
export type ViewLevel = 'public' | 'participants'

export const VIS_KEYS = [
  'target',
  'period',
  'collected',
  'timeline',
  'contributors',
  'unpaid',
  'expensesTotal',
  'expensesList',
  'paymentSource',
  'plans',
] as const
export type VisKey = (typeof VIS_KEYS)[number]
export type Visibility = Record<VisKey, Level>

// ---------- Збір ----------

export type FundraiserStatus = 'active' | 'completed' | 'blocked' | 'deleted'

/** Видалення збору: збір лежить у кошику (`status: deleted`) до `purgeAt`, потім стирається остаточно. */
export interface FundraiserDeletion {
  at: number
  purgeAt: number
  /** Хто видалив: власник, адміністратор додатку чи автоприбирання порожніх зборів. */
  by: 'owner' | 'admin' | 'auto'
  level: 'empty' | 'trial' | 'serious'
  /** Причина (обов'язкова для адміністратора). */
  reason: string | null
  /** Статус, до якого повертається збір при відновленні. */
  prevStatus: 'active' | 'completed'
}
/**
 * - `fixed`: прогрес = усе зібране.
 * - `minus_expenses`: прогрес = зібране мінус витрати.
 * - `cover_expenses`: без цільової суми, потреба = витрати мінус зібране (докинути до нуля).
 * - `cover_reserve`: те саме, але ще й запас під плани: потреба = витрати + запас мінус зібране.
 */
export type TargetMode = 'fixed' | 'minus_expenses' | 'cover_expenses' | 'cover_reserve'
export type OnReach = 'autoclose' | 'continue'

export interface Target {
  /** null - збір без цільової суми. */
  amount: number | null
  mode: TargetMode
  onReach: OnReach
}

/** Період повторення: календарний місяць або кількість днів (рішення власника, `IDEAS.md` п. 16). */
export type PlanPeriod = { kind: 'month' } | { kind: 'days'; days: number }

/** Запланована витрата (`IDEAS.md` п. 17). Деталі: `docs/ARCHITECTURE.md`, розділ 13.3. */
export interface Plan {
  id: string
  description: string
  /** Копійки; фіксована сума - коли min = max. */
  amount: { min: number; max: number }
  /** from - відколи треба, to - до коли (epoch ms). */
  window: { from: number; to: number }
  repeat: { period: PlanPeriod; until: number | null } | null
  /** Скільки перших повторень закрито (виконано). */
  closed: number
}

/** Винятки для учасника в періодичному зборі (ключ - позиція словника). Заповнює сервер. */
export interface RecurringMember {
  /** Власна сума на період замість загальної. */
  amount?: number
  /** З якого періоду бере участь (за замовчуванням 0). Новий учасник за минулі періоди не платить. */
  since?: number
  /** До якого періоду включно бере участь. */
  until?: number
}

/**
 * Періодичний збір (`IDEAS.md` п. 16): кожен учасник вносить фіксовану суму за кожен період,
 * внески закривають найстаріші непогашені періоди (FIFO). Деталі: `docs/ARCHITECTURE.md`, розділ 13.2.
 */
export interface Recurring {
  period: PlanPeriod
  /** Початок першого періоду (epoch ms, за київським часом). */
  anchor: number
  /** Нових періодів не буде після цього моменту (період, що починається пізніше, не створюється). */
  until: number | null
  /** Сума на людину за замовчуванням: історія змін, перший запис має from = 0. */
  amounts: { from: number; amount: number }[]
  members: Record<string, RecurringMember>
}

export interface AudienceItem {
  key: string
  name: string
}

export type Audience =
  | { label: string; kind: 'range'; min: number; max: number }
  | { label: string; kind: 'list'; items: AudienceItem[] }

export interface JarConfig {
  jarId: string
  title: string
  /** Інтервал опитування, хвилин. За замовчуванням 30, мінімум 2. */
  pollMinutes: number
  /** З якого моменту імпортуємо транзакції (epoch ms). */
  since: number
  /** Остання помилка опитування (для підказки адміну), null - все гаразд. */
  error: 'token' | 'rate' | 'unknown' | null
  /** Ідентифікатор публічного посилання на банку (з monobank). Відсутній у банок, доданих раніше. */
  sendId?: string | null
  /** Кому показувати посилання на банку. За замовчуванням (і для банок без поля) - нікому. */
  show?: Level
}

export interface TelegramConfig {
  enabled: boolean
  chatId: string
  template: string
  onBank: boolean
  onManual: boolean
  /** Чи збережено токен бота (сам токен лише в secrets/{fid}). */
  hasToken: boolean
}

export interface Participant {
  key: string
  name: string
}

export interface KeySum {
  name: string
  /** Сума внесків, які показуємо поіменно. */
  shown: number
  /** Сума внесків «відомо, але не показувати». */
  hidden: number
}

export interface Totals {
  /** Загальна сума всіх врахованих платежів (гросс). */
  collected: number
  /** Загальна сума врахованих витрат. */
  spent: number
  paymentsCount: number
  expensesCount: number
  /** Сума без імені: «невідомо від кого» + «відомо, але не показувати». */
  anon: number
  byKey: Record<string, KeySum>
  /** YYYY-MM-DD (Europe/Kyiv) → сума платежів за день. */
  daily: Record<string, number>
  /** YYYY-MM-DD → сума витрат за день. */
  dailySpent: Record<string, number>
}

/** `offset` - зарахування з балансу товариства: гроші не рухались, борг власника збору перед учасником зменшився на ту саму суму. */
export type PaymentMethod = 'cash' | 'noncash' | 'jar' | 'offset'
export type PaymentState = 'confirmed' | 'unconfirmed' | 'rejected'
export type Donor = 'known' | 'unknown' | 'hidden'

export interface PaymentSummary {
  id: string
  at: number
  amount: number
  donor: Donor
  name: string | null
  method: PaymentMethod
}

export interface ExpenseEntry {
  id: string
  title: string
  description: string
  amount: number
  links: string[]
  at: number
  state: 'confirmed' | 'unconfirmed'
  /** Спільний збір товариства: хто заплатив (нік) і його позиція. */
  by?: string
  payerKey?: string
}

export interface FundraiserDoc {
  id: string
  ownerUid: string
  title: string
  description: string
  coverUrl: string | null
  status: FundraiserStatus
  startsAt: number
  deadlineAt: number | null
  completedAt: number | null
  target: Target
  audience: Audience | null
  methods: { cash: boolean; noncash: boolean; jars: JarConfig[] }
  visibility: Visibility
  /** Плани (відсутнє в зборів, створених до появи планів). */
  plans?: Plan[]
  /** Періодичність внесків; null або відсутнє - звичайний збір. */
  recurring?: Recurring | null
  telegram: TelegramConfig
  totals: Totals
  /** Кількість «нерозібраних» платежів і витрат з банки (бейдж для адміна). */
  pending: number
  recentPayments: PaymentSummary[]
  recentExpenses: ExpenseEntry[]
  /** Колекції, у які входить збір (для оновлення карток). */
  inCollections: string[]
  /** Товариство, на яке призначено збір: склад збору (`audience`) веде воно (розділ 17.3). */
  societyId?: string | null
  /**
   * Спільний збір товариства (розділ 21): збір покриття витрат на товаристві, де немає одного отримувача. Тут позиції
   * кожного (хто скільки витратив, яка його частка, кому й від кого передав). Відсутнє - звичайний збір.
   */
  shared?: SharedState | null
  /** Відбитки останніх записаних проєкцій, щоб не писати незмінене. */
  viewHashes: { public: string; participants: string }
  /** Заповнено, коли збір у кошику (`status: deleted`). */
  deletion?: FundraiserDeletion | null
  createdAt: number
  updatedAt: number
}

// ---------- Підколекції збору ----------

export interface PaymentDoc {
  id: string
  ownerUid: string
  amount: number
  method: PaymentMethod
  state: PaymentState
  donor: Donor
  participant: Participant | null
  note: string
  bankItemId: string | null
  receiptCode: string | null
  /** Внесок на кілька зборів, частиною якого є платіж (відхиляється лише цілим внеском). */
  contributionId?: string | null
  paidAt: number
  createdAt: number
  updatedAt: number
}

export interface ExpenseDoc {
  id: string
  ownerUid: string
  title: string
  description: string
  amount: number
  links: string[]
  state: 'confirmed' | 'unconfirmed' | 'rejected'
  bankItemId: string | null
  /** Знаття з банки колекції, розподілене між зборами (скасовується лише разом з розподілом). */
  collectionItem?: { cid: string; itemId: string } | null
  spentAt: number
  createdAt: number
  updatedAt: number
}

/** Сира транзакція банки; незмінна. Стан живе на платежі/витраті. */
export interface BankItemDoc {
  id: string
  ownerUid: string
  jarId: string
  txId: string
  /** Копійки зі знаком: > 0 поповнення, < 0 зняття. */
  amount: number
  time: number
  description: string
  comment: string
  paymentId: string | null
  expenseId: string | null
  createdAt: number
}

export interface MemberDoc {
  uid: string
  ownerUid: string
  displayName: string
  participant: Participant | null
  joinedAt: number
  viaPaymentId: string | null
  /** Учасник потрапив у збір через товариство (доступ зникає, коли він виходить із товариства). */
  viaSociety?: string | null
}

export type JournalAction =
  | 'fundraiser.create'
  | 'fundraiser.update'
  | 'fundraiser.status'
  | 'fundraiser.recompute'
  | 'payment.add'
  | 'payment.update'
  | 'payment.reject'
  | 'expense.add'
  | 'expense.update'
  | 'expense.reject'
  | 'jar.add'
  | 'jar.remove'
  | 'jar.show'
  | 'participant.terms'
  | 'jar.error'
  | 'bank.import'
  | 'member.join'
  | 'member.revoke'
  | 'member.leave'
  | 'fundraiser.delete'
  | 'fundraiser.restore'
  | 'member.assign'
  | 'fundraiser.society'
  | 'telegram.update'
  | 'admin.block'

export interface JournalDoc {
  id: string
  ownerUid: string
  at: number
  actorUid: string
  action: JournalAction
  targetId: string | null
  /** Короткий людський опис («Платіж 150,00 ₴ відхилено»). */
  summary: string
  /** Структуровані деталі (до/після), без секретів. */
  details: Record<string, unknown>
}

// ---------- Проєкції (те, що бачать читачі) ----------

export interface RecentPayment {
  at: number
  amount: number
  name: string | null
  method: PaymentMethod | null
}

/** Дані для таблиці «людина × період»: розклад і внесені суми. Клітинки будує клієнт функцією `buildLedger`. */
export interface PeriodicView extends Pick<Recurring, 'period' | 'anchor' | 'until' | 'amounts'> {
  /** Діапазон: внесок бажаний, а не обов'язковий (боргів немає). */
  voluntary: boolean
  /** Кількість позицій словника (для «N з M беруть участь»). */
  size: number
  /** Виняткові умови лише для людей у рядках. */
  members: Record<string, RecurringMember>
  /** Список - усі позиції; діапазон - лише ті, хто вже вносив. `credit` - внесене сумарно. */
  rows: { key: string; name: string; credit: number }[]
}

export interface FundraiserView {
  id: string
  ownerUid: string
  level: ViewLevel
  status: FundraiserStatus
  title: string
  description: string
  coverUrl: string | null
  audienceLabel: string | null
  period: { startsAt: number; deadlineAt: number | null; completedAt: number | null } | null
  target: { amount: number | null; mode: TargetMode } | null
  /**
   * Сума, що йде в прогрес: гросс (fixed) або «на рахунку» (minus_expenses, cover_expenses).
   * Для cover_expenses може бути від'ємною: тоді потрібно докинути стільки, на скільки вона нижча за нуль.
   */
  collected: number | null
  /** Лише режими покриття витрат і тільки разом із «зібране»: кількість позицій словника, для орієнтира «по стільки з кожної». */
  audienceSize: number | null
  /** Плани (рівень `plans`). Запас і потребу з них рахує клієнт, бо вони залежать від поточного часу. */
  plans: Plan[] | null
  /** Внески по періодах (рівень `contributors`). Клітинки й борги клієнт рахує сам: вони залежать від часу. */
  periodic: PeriodicView | null
  spent: number | null
  timeline: { d: string; c: number }[] | null
  contributors: { key: string; name: string; sum: number }[] | null
  anonSum: number | null
  recent: RecentPayment[] | null
  unpaid: Participant[] | null
  expenses: ExpenseEntry[] | null
  /** Посилання на поповнення банок, які власник дозволив показувати цьому читачеві (лише активний збір). */
  jars: { title: string; url: string }[] | null
  /** Спільний збір товариства: позиції кожного (лише для учасників, розділ 21). */
  shared?: SharedView | null
  /** Публічна проєкція спільного збору порожня: його бачать лише учасники товариства. */
  membersOnly?: true
  updatedAt: number
}

export interface CollectionCard {
  id: string
  title: string
  coverUrl: string | null
  status: FundraiserStatus
  /** Тільки якщо збір показує `collected` публічно. */
  collected: number | null
  /** Тільки якщо збір показує `target` публічно. */
  target: number | null
}

export interface CollectionDoc {
  id: string
  ownerUid: string
  title: string
  description: string
  coverUrl: string | null
  showCombinedSum: boolean
  fundraiserIds: string[]
  /** Денормалізовані картки (оновлюються при зміні збору). */
  cards: Record<string, CollectionCard>
  /** Банки колекції: їх операції розподіляються між зборами колекції (лише власні збори). */
  jars?: JarConfig[]
  /** Скільки операцій банок колекції ще не розподілено. */
  pending?: number
  viewHash: string
  createdAt: number
  updatedAt: number
}

export interface CollectionView {
  id: string
  ownerUid: string
  title: string
  description: string
  coverUrl: string | null
  /** null, якщо власник не вмикав спільну суму. */
  combinedSum: number | null
  /** Скільки зборів увійшло у спільну суму (ті, що показують `collected` публічно). */
  combinedCount: number
  cards: CollectionCard[]
  /** Посилання на банки колекції, які власник вирішив показувати всім. */
  jars?: { title: string; url: string }[]
  updatedAt: number
}

/** Операція банки колекції (`collections/{cid}/bankItems/{id}`): «нерозібране», доки її не розподілено між зборами. */
export interface CollectionBankItemDoc {
  id: string
  ownerUid: string
  cid: string
  jarId: string
  txId: string
  /** Копійки зі знаком: > 0 поповнення (розподіляється як внесок), < 0 зняття (як витрати). */
  amount: number
  time: number
  description: string
  comment: string
  state: 'unallocated' | 'allocated' | 'dismissed'
  allocation:
    | { kind: 'contribution'; contributionId: string }
    | { kind: 'expenses'; parts: { fid: string; eid: string; amount: number }[] }
    | null
  createdAt: number
  updatedAt: number
}

// ---------- Чеки, профіль, скарги ----------

export interface ReceiptPublicDoc {
  amount: number
  createdAt: number
}

export interface ReceiptLinkDoc {
  fid: string
  pid: string
  /** Чек внеску на кілька зборів: усі частини (код відкриває участь в усіх цих зборах). */
  parts?: { fid: string; pid: string }[]
  contributionId?: string
  createdAt: number
}

/** Частина внеску на кілька зборів: звичайний платіж свого збору. */
export interface ContributionPart {
  fid: string
  pid: string
  amount: number
  /** Назва збору на момент внесення (для показу без додаткових читань). */
  title: string
}

/**
 * Внесок на кілька зборів (`contributions/{id}`): одна подія («людина віддала 1000 ₴»), розкладена
 * на платежі в зборах адміна. Читає власник, пише лише сервер. Деталі: `docs/ARCHITECTURE.md`, розділ 14.2.
 */
export interface ContributionDoc {
  id: string
  ownerUid: string
  state: 'confirmed' | 'rejected'
  /** Сума всього внеску = сума частин. */
  amount: number
  method: PaymentMethod
  donor: Donor
  /** Імʼя людини на момент внесення (знімок), якщо вона відома. */
  name: string | null
  paidAt: number
  note: string
  receiptCode: string
  parts: ContributionPart[]
  /** Звідки внесок: уведений вручну чи розподіл операції банки колекції (за замовчуванням вручну). */
  source?: { type: 'manual' } | { type: 'bank'; cid: string; itemId: string }
  createdAt: number
  updatedAt: number
}


/** Людина зі збереженого списку адміна. `key` однаковий у всіх зборах, куди список застосовано. */
export interface PersonEntry {
  key: string
  name: string
}

/** Збережений список людей адміна (`peopleLists/{id}`): читає власник, пише лише сервер. */
export interface PeopleListDoc {
  id: string
  ownerUid: string
  title: string
  people: PersonEntry[]
  createdAt: number
  updatedAt: number
}

export interface UserDoc {
  displayName: string
  createdAt: number
  updatedAt: number
}

export interface MembershipDoc {
  fid: string
  title: string
  coverUrl: string | null
  participant: Participant | null
  /** Коли збір потрапив у список (приєднання за чеком чи ручна відмітка). */
  joinedAt: number
  /**
   * `joined` - приєднались за чеком (доступ до даних для учасників); `manual` - власна відмітка в списку
   * «Де я учасник»: нічого не відкриває й не видна власнику збору; `society` - учасник товариства, на яке
   * призначено збір (доступ автоматичний, див. `viaSociety`). Записи без поля - `joined`.
   */
  source?: 'joined' | 'manual' | 'society'
  viaSociety?: string
}

export interface ReportDoc {
  id: string
  reporterUid: string
  targetId: string
  reason: string
  createdAt: number
  resolved: boolean
}

// ---------- Товариства (`docs/ARCHITECTURE.md`, розділ 17) ----------

/**
 * Позиція в товаристві: `named` - лише імʼя (людина ще не підтвердила участь), `member` - акаунт підтвердив участь,
 * `left` - вийшов (позиція лишається для історії: збори, борги). Ключ стабільний назавжди.
 */
export interface SocietySlot {
  key: string
  /** Нік у товаристві (унікальний серед позицій без `left`). */
  nick: string
  status: 'named' | 'member' | 'left'
  uid: string | null
  /** Ключ позиції того, хто додав чи привів людину (ланцюжок запрошень). */
  addedBy: string | null
  addedAt: number
  joinedAt: number | null
  /** Чи є ще не прийняте запрошення для цієї позиції (посилання чи email). */
  invited?: boolean
  /** Маска email, на який надіслано запрошення (`i***@gmail.com`); сам email не зберігається. */
  emailMask?: string
  /**
   * «Моє підтвердження не треба» (на прийом, розділ 18.7): повернення боргу цій людині враховуються одразу, без її
   * підтвердження. Особисте налаштування кожного: вимикає захист лише власних надходжень.
   */
  autoAccept?: boolean
}

export interface SocietyDoc {
  id: string
  title: string
  /** Акаунти-учасники (для правил: читає лише той, чий uid тут). */
  memberUids: string[]
  slots: SocietySlot[]
  /** Збори, призначені на товариство (етап 2). */
  attachments: { kind: 'fundraiser'; id: string }[]
  createdAt: number
  updatedAt: number
}

/** `users/{uid}/societies/{sid}`: короткий запис для списку «мої товариства». */
export interface SocietyListItem {
  sid: string
  title: string
  key: string
  nick: string
  joinedAt: number
}

/** `societyInvites/{token або id}`: серверне запрошення в товариство. */
export interface SocietyInviteDoc {
  id: string
  sid: string
  kind: 'qr' | 'slot' | 'account' | 'email' | 'settle'
  /** Позиція, яку займе запрошений (для `slot` і `email`). */
  key: string | null
  targetUid: string | null
  emailHash: string | null
  emailMask: string | null
  /** null - без строку (запрошення на конкретну позицію). */
  expiresAt: number | null
  createdByUid: string
  createdByKey: string
  createdAt: number
}

/**
 * `users/{uid}/inbox/{id}`: спільна черга дій для користувача: запрошення в товариство, запити підтвердити повернення
 * боргу й вимкнути підтвердження в товаристві.
 */
export interface InboxDoc {
  id: string
  kind: 'society.invite' | 'society.settlement' | 'vote.open'
  /** Товариство; для `vote.open` - господар голосування (товариство або збір зі списком). */
  sid: string
  title: string
  fromNick: string
  /** Запрошення, яке це сповіщення представляє (`societyInvites/{inviteId}`). */
  inviteId?: string
  /** Запит на підтвердження повернення (`societies/{sid}/settlements/{settlementId}`) і його сума. */
  settlementId?: string
  amount?: number
  /** Повернення вже враховано автоматично (підтвердження вимкнено): це лише сповіщення. */
  settled?: boolean
  /** Голосування (`vote.open`): його код і час закриття (після нього сповіщення неактуальне). */
  voteId?: string
  closesAt?: number
  createdAt: number
}

/** Відповідь `societyJoinPreview`: що бачить людина, відкривши запрошення, ще не будучи учасником. */
export interface SocietyPreview {
  kind: SocietyInviteDoc['kind']
  title: string
  fromNick: string
  /** Акаунт уже учасник: сторінка просто відкриває товариство. */
  sid: string | null
  /** Нік за замовчуванням (нік профілю). */
  suggestedNick: string
  /** Позиція, призначена цьому запрошенню (посилання, email). */
  slot: { key: string; nick: string } | null
  /** Ще не підтверджені імена, з яких можна вибрати «це я». */
  pending: { key: string; nick: string }[]
}

/** Пропозиція підтвердити участь у товаристві за кодом чека: «Ви - «нік» у товаристві «назва»». */
export interface SocietyOffer {
  sid: string
  title: string
  /** Імʼя, під яким людину внесено до складу. */
  nick: string
  key: string
}

// ---------- Покупки й баланс (розділ 18) ----------

/** Зріз покупки до зміни: історія змін зберігається в самій покупці. */
export interface PurchaseRevision {
  at: number
  byUid: string
  title: string
  total: number
  shares: Record<string, number>
  paidAt: number
}

/** `societies/{sid}/purchases/{id}`: бачать лише платник і ті, на кого поділено (`viewerUids`). */
export interface PurchaseDoc {
  id: string
  sid: string
  title: string
  payerKey: string
  /** Загальна сума, копійки. */
  total: number
  /** Частка кожної позиції (разом із часткою платника, якщо вона є). */
  shares: Record<string, number>
  /** Усі позиції покупки (платник і ті, на кого поділено): для звʼязку з акаунтами, що з'являються пізніше. */
  keys: string[]
  /** Акаунти, яким дозволено читати (правила Firestore). */
  viewerUids: string[]
  paidAt: number
  state: 'active' | 'cancelled'
  /** Витрата спільного збору товариства (розділ 21): збір, до якого вона належить. */
  fid?: string | null
  /** Попередні редакції, найстаріша першою. */
  history: PurchaseRevision[]
  createdByUid: string
  createdAt: number
  updatedAt: number
}

/** `societies/{sid}/debts/{lo}__{hi}`: чистий борг пари; `net` > 0 - `lo` винен `hi`, < 0 - `hi` винен `lo`. */
export interface DebtDoc {
  id: string
  sid: string
  lo: string
  hi: string
  net: number
  keys: string[]
  viewerUids: string[]
  updatedAt: number
}

export type LedgerKind = 'purchase' | 'purchase.edit' | 'purchase.cancel' | 'settlement' | 'netting' | 'offset'

/**
 * `societies/{sid}/ledger/{id}`: незмінний запис про зміну боргу однієї пари. Бачать лише ці двоє, тож у записах
 * взаємозаліку третіх осіб не видно.
 */
export interface LedgerDoc {
  id: string
  sid: string
  kind: LedgerKind
  /** Борг `from` → `to` змінився на `amount` (з мінусом - зменшився). */
  from: string
  to: string
  amount: number
  title: string
  ref: string | null
  at: number
  keys: string[]
  viewerUids: string[]
}

export type SettlementState = 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'expired'

/** `societies/{sid}/settlements/{id}`: повернення боргу `from` → `to` (фіксація, гроші рухаються поза застосунком). */
export interface SettlementDoc {
  id: string
  sid: string
  from: string
  to: string
  amount: number
  state: SettlementState
  /** `creditor` - кредитор відмітив «отримав»; `debtor` - боржник «повернув»; `qr` - за QR, який показав боржник. */
  via: 'creditor' | 'debtor' | 'qr'
  createdByUid: string
  /** Передача грошей у межах спільного збору товариства (розділ 21): збір, до якого вона належить. */
  fid?: string | null
  /** Хто може підтвердити: акаунт кредитора (для позиції без акаунта - той, хто її додав). */
  responsibleUid: string | null
  keys: string[]
  viewerUids: string[]
  expiresAt: number | null
  createdAt: number
  resolvedAt: number | null
}

/** Відповідь `settlePreview`: що бачить кредитор, відсканувавши QR. */
export interface SettlementPreview {
  id: string
  sid: string
  societyTitle: string
  fromNick: string
  amount: number
  expiresAt: number | null
}

// ---------- Голосування + збір (розділ 19) ----------

export type VoteChoice = 'in' | 'out'

/** Той, хто голосує. Склад фіксується в момент створення голосування. `uid: null` - людина без акаунта (її відмічає автор). */
export interface VoteVoter {
  key: string
  name: string
  uid: string | null
}

/**
 * `societies/{sid}/votes/{id}` або `fundraisers/{fid}/votes/{id}`: пропозиція «така-то сума за таке-то», голоси
 * учасників і підсумок. Голоси відкриті для всіх, хто бачить голосування (`viewerUids`). Закриття за часом обчислюється
 * (`voteStatus`), тож жодного планувальника не потрібно. Збір створює автор одним кліком після закриття.
 */
export interface VoteDoc {
  id: string
  host: { kind: 'society' | 'fundraiser'; id: string }
  hostTitle: string
  title: string
  description: string
  /** Загальна сума, копійки. */
  total: number
  /** Коли голосування закривається (epoch мс). */
  closesAt: number
  authorUid: string
  /** Позиція автора серед тих, хто голосує; його голос завжди «беру участь». */
  authorKey: string
  voters: VoteVoter[]
  /** Явні голоси за ключем позиції. Немає запису = «не беру участі». */
  choices: Record<string, VoteChoice>
  /** Ключі, чий голос виставив автор вручну (люди без акаунта). */
  marked: string[]
  /** Акаунти, яким дозволено читати (правила Firestore). */
  viewerUids: string[]
  state: 'open' | 'cancelled'
  /** Збір, створений за результатами. */
  fid: string | null
  createdAt: number
  updatedAt: number
}

// ---------- Користувачі в супер-адмінці (розділ 20) ----------

/** Рядок списку користувачів: дані акаунта з Firebase Authentication. */
export interface AdminUserRow {
  uid: string
  email: string | null
  emailVerified: boolean
  displayName: string | null
  providers: string[]
  disabled: boolean
  /** Має права адміністратора додатку (claim `admin`). */
  admin: boolean
  createdAt: number | null
  lastSignInAt: number | null
  /** Останнє оновлення сесії - найточніша ознака, що людина користується застосунком. */
  lastSeenAt: number | null
}

/** Відповідь `adminUsersList`: порція користувачів і (лише для першої) загальні лічильники платформи. */
export interface AdminUsersPage {
  users: AdminUserRow[]
  nextPageToken: string | null
  platform: { fundraisers: number; collections: number; societies: number } | null
}

/** Лічильники одного користувача для рядка списку. */
export interface AdminUserCounts {
  uid: string
  fundraisers: number
  societies: number
  memberships: number
}

export interface AdminUserFundraiser {
  id: string
  title: string
  status: FundraiserStatus
  collected: number
  spent: number
  paymentsCount: number
  expensesCount: number
  pending: number
  societyId: string | null
  createdAt: number
  updatedAt: number
}

export type AdminAction = 'user.block' | 'user.unblock' | 'user.signout'

/** `adminActions/{id}`: журнал керування користувачами. Лише сервер. */
export interface AdminActionDoc {
  id: string
  at: number
  actorUid: string
  actorName: string
  action: AdminAction
  targetUid: string
  details: Record<string, unknown>
}

/** Відповідь `adminUserDetail`: акаунт, статистика використання, збори й історія керування. */
export interface AdminUserDetail {
  user: AdminUserRow
  nick: string | null
  /** Кількість створених сутностей. Склад товариств і збори, де людина учасник, адміністратор не бачить: лише число. */
  counts: { fundraisers: number; collections: number; contributions: number; peopleLists: number; societies: number; memberships: number; reportsFiled: number }
  /** Останні збори власника (до 100). */
  fundraisers: AdminUserFundraiser[]
  /** Дії за останню добу за лічильниками обмежень: ключ - вид дії. */
  actions: Record<string, number>
  log: AdminActionDoc[]
}

// ---------- Спільний збір товариства (розділ 21) ----------

/** Позиція людини у спільному зборі: скільки витратила, яка її частка витрат, скільки передала й отримала. */
export interface SharedEntry {
  name: string
  spent: number
  share: number
  sent: number
  received: number
}

export interface SharedState {
  /** За ключем позиції товариства. */
  positions: Record<string, SharedEntry>
  /** Скільки діючих витрат і врахованих передач грошей. */
  expenses: number
  transfers: number
}

export interface SharedRow {
  key: string
  name: string
  spent: number
  share: number
  /** > 0 - групі винні цій людині, < 0 - вона ще має передати. */
  balance: number
}

/** Що бачать учасники спільного збору: позиції всіх і скільки ще треба передати, щоб усі розрахувались. */
export interface SharedView {
  sid: string
  rows: SharedRow[]
  need: number
  expenses: number
  transfers: number
}
