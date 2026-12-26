import { z } from 'zod'
import { MAX_AUDIENCE_ITEMS } from './audience'
import { MAX_AMOUNT } from './money'
import { MAX_PLANS } from './plans'
import { MAX_TEMPLATE_LENGTH, findUnknownPlaceholders } from './telegram'
import { VIS_KEYS } from './types'

/** Схеми входу callable-функцій. Ті самі правила застосовує фронтенд у формах. */

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:'
    } catch {
      return false
    }
  }, 'Потрібне посилання, що починається з https://')

const amount = z.int().min(1, 'Сума має бути більшою за нуль').max(MAX_AMOUNT)
const text = (max: number) => z.string().trim().max(max)
const name = (max: number) => z.string().trim().min(1, 'Обовʼязкове поле').max(max)

export const levelSchema = z.enum(['public', 'participants', 'hidden'])
export const visibilitySchema = z
  .object(Object.fromEntries(VIS_KEYS.map((key) => [key, levelSchema])) as Record<(typeof VIS_KEYS)[number], typeof levelSchema>)
  .partial()

export const targetSchema = z
  .object({
    amount: amount.nullable(),
    mode: z.enum(['fixed', 'minus_expenses', 'cover_expenses', 'cover_reserve']),
    onReach: z.enum(['autoclose', 'continue']),
  })
  .refine((t) => (t.mode !== 'cover_expenses' && t.mode !== 'cover_reserve') || t.amount === null, {
    message: 'У режимі покриття витрат цільова сума не задається',
    path: ['amount'],
  })

const audienceLabel = name(40)

export const audienceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('range'),
      label: audienceLabel,
      min: z.int().min(1).max(100000),
      max: z.int().min(1).max(100000),
    })
    .refine((a) => a.max >= a.min, 'Кінець діапазону менший за початок')
    .refine((a) => a.max - a.min + 1 <= MAX_AUDIENCE_ITEMS, `Не більше ${MAX_AUDIENCE_ITEMS} позицій`),
  z.object({
    kind: z.literal('list'),
    label: audienceLabel,
    items: z
      .array(z.object({ key: z.string().max(24).optional(), name: name(80) }))
      .min(1)
      .max(MAX_AUDIENCE_ITEMS),
  }),
])

const period = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('month') }),
  z.object({ kind: z.literal('days'), days: z.int().min(1).max(366) }),
])

/** Плани приходять цілим масивом; `id` нового плану призначає сервер. */
export const planSchema = z
  .object({
    id: z.string().max(40).optional(),
    description: name(200),
    amount: z
      .object({ min: amount, max: amount })
      .refine((a) => a.max >= a.min, 'Верхня межа суми менша за нижню'),
    window: z.object({ from: z.int().min(0), to: z.int().min(0) }),
    repeat: z.object({ period, until: z.int().min(0).nullable() }).nullable().default(null),
    closed: z.int().min(0).max(100000).default(0),
  })
  .refine((p) => p.window.to >= p.window.from, { message: 'Кінець вікна раніше за початок', path: ['window'] })
  .refine((p) => p.repeat === null || p.repeat.until === null || p.repeat.until >= p.window.from, {
    message: 'Повторення закінчуються раніше за початок плану',
    path: ['repeat'],
  })

export const plansSchema = z.array(planSchema).max(MAX_PLANS, `Не більше ${MAX_PLANS} планів`)

/**
 * Налаштування періодичності. Виняткові умови учасників (`members`) клієнт не передає: їх веде сервер
 * (новий учасник платить з поточного періоду, першу появу в діапазоні, власна сума й вихід - окремою дією).
 */
export const recurringSchema = z
  .object({
    period,
    anchor: z.int().min(0),
    until: z.int().min(0).nullable().default(null),
    amounts: z
      .array(z.object({ from: z.int().min(0).max(100000), amount }))
      .min(1)
      .max(50),
  })
  .refine((r) => r.amounts[0]?.from === 0, { message: 'Перша сума має діяти з початку (from = 0)', path: ['amounts'] })
  .refine((r) => r.amounts.every((a, i) => i === 0 || a.from > (r.amounts[i - 1]?.from ?? 0)), {
    message: 'Зміни суми мають іти за зростанням періоду',
    path: ['amounts'],
  })
  .refine((r) => r.until === null || r.until >= r.anchor, { message: 'Кінець розкладу раніше за початок', path: ['until'] })

export const participantTermsSchema = z.object({
  fid: z.string(),
  key: z.string().max(24),
  /** Власна сума на період; null - загальна. */
  amount: amount.nullable(),
  /** Остання дата, у яку учасник ще бере участь (визначає останній період); null - без обмеження. */
  until: z.int().min(0).nullable(),
})

const fundraiserFields = {
  title: name(120),
  description: text(4000),
  coverUrl: httpsUrl.nullable(),
  startsAt: z.int().min(0),
  deadlineAt: z.int().min(0).nullable(),
  target: targetSchema,
  audience: audienceSchema.nullable(),
  methods: z.object({ cash: z.boolean(), noncash: z.boolean() }),
  visibility: visibilitySchema,
  plans: plansSchema,
  recurring: recurringSchema.nullable(),
}

export const fundraiserCreateSchema = z
  .object({
    ...fundraiserFields,
    description: fundraiserFields.description.default(''),
    coverUrl: fundraiserFields.coverUrl.default(null),
    startsAt: fundraiserFields.startsAt.optional(),
    deadlineAt: fundraiserFields.deadlineAt.default(null),
    audience: fundraiserFields.audience.default(null),
    methods: fundraiserFields.methods.default({ cash: true, noncash: true }),
    visibility: fundraiserFields.visibility.optional(),
    plans: fundraiserFields.plans.default([]),
    recurring: fundraiserFields.recurring.default(null),
    /** Призначити збір на товариство: склад збору береться зі складу товариства. */
    societyId: z.string().optional(),
  })
  .refine((v) => v.deadlineAt === null || v.startsAt === undefined || v.deadlineAt > v.startsAt, {
    message: 'Дедлайн має бути пізніше за початок',
    path: ['deadlineAt'],
  })
  .refine((v) => v.recurring === null || v.audience !== null || v.societyId !== undefined, {
    message: 'Періодичний збір потребує списку або діапазону учасників',
    path: ['recurring'],
  })

export const fundraiserUpdateSchema = z.object({
  fid: z.string(),
  patch: z.object(fundraiserFields).partial(),
})

export const paymentInputSchema = z.object({
  fid: z.string(),
  amount,
  method: z.enum(['cash', 'noncash']),
  donor: z.enum(['known', 'unknown', 'hidden']).default('unknown'),
  /** Ключ позиції словника (зі словником). */
  participantKey: z.string().max(24).nullable().optional(),
  /** Довільне імʼя (без словника). */
  participantName: text(80).nullable().optional(),
  note: text(500).default(''),
  paidAt: z.int().min(0).optional(),
  /** Підтвердження, що це не перший внесок від цього учасника (інакше сервер перепитає). */
  confirmRepeat: z.boolean().optional(),
})

export const paymentUpdateSchema = z.object({
  fid: z.string(),
  pid: z.string(),
  /** Підтвердження привʼязки до учасника, який уже вносив (інакше сервер перепитає). */
  confirmRepeat: z.boolean().optional(),
  patch: z
    .object({
      donor: z.enum(['known', 'unknown', 'hidden']),
      participantKey: z.string().max(24).nullable(),
      participantName: text(80).nullable(),
      note: text(500),
      /** Підтвердити платіж із банки («нерозібране» → підтверджене). */
      confirm: z.boolean(),
    })
    .partial(),
})

export const paymentRejectSchema = z.object({ fid: z.string(), pid: z.string() })

/** Скільки зборів може охоплювати один внесок. */
export const MAX_CONTRIBUTION_PARTS = 10

export const contributionPartSchema = z.object({
  fid: z.string(),
  amount,
  /** Позиція словника цього збору (зі словником). */
  participantKey: z.string().max(24).nullable().optional(),
  /** Довільне імʼя (без словника). */
  participantName: text(80).nullable().optional(),
})

/** Внесок на кілька зборів: суму всього внеску визначає сума частин. */
export const contributionAddSchema = z.object({
  method: z.enum(['cash', 'noncash']),
  donor: z.enum(['known', 'unknown', 'hidden']).default('unknown'),
  parts: z
    .array(contributionPartSchema)
    .min(2, 'Розподіл потребує щонайменше двох зборів')
    .max(MAX_CONTRIBUTION_PARTS, `Не більше ${MAX_CONTRIBUTION_PARTS} зборів в одному внеску`)
    .refine((parts) => new Set(parts.map((p) => p.fid)).size === parts.length, 'Кожен збір може бути в розподілі лише раз'),
  note: text(500).default(''),
  paidAt: z.int().min(0).optional(),
  /** Підтвердження, що в когось із учасників уже є внесок (інакше сервер перепитає). */
  confirmRepeat: z.boolean().optional(),
})

export const contributionRejectSchema = z.object({ id: z.string().max(40) })

export const expenseInputSchema = z.object({
  fid: z.string(),
  title: name(120),
  description: text(2000).default(''),
  amount,
  links: z.array(httpsUrl).max(20).default([]),
  spentAt: z.int().min(0).optional(),
})

export const expenseUpdateSchema = z.object({
  fid: z.string(),
  eid: z.string(),
  patch: z
    .object({
      title: name(120),
      description: text(2000),
      links: z.array(httpsUrl).max(20),
      confirm: z.boolean(),
    })
    .partial(),
})

export const expenseRejectSchema = z.object({ fid: z.string(), eid: z.string() })

export const telegramSchema = z.object({
  fid: z.string(),
  enabled: z.boolean(),
  chatId: z.string().trim().max(64),
  template: z
    .string()
    .trim()
    .min(1)
    .max(MAX_TEMPLATE_LENGTH)
    .refine((t) => findUnknownPlaceholders(t).length === 0, 'У шаблоні є невідомі підстановки'),
  onBank: z.boolean(),
  onManual: z.boolean(),
  /** Новий токен бота; якщо не передано, лишається попередній. */
  botToken: z.string().trim().min(10).max(200).optional(),
})

export const collectionFieldsSchema = z.object({
  title: name(120),
  description: text(4000),
  coverUrl: httpsUrl.nullable(),
  showCombinedSum: z.boolean(),
})

export const collectionCreateSchema = collectionFieldsSchema.partial({
  description: true,
  coverUrl: true,
  showCombinedSum: true,
})

export const collectionUpdateSchema = z.object({
  cid: z.string(),
  patch: collectionFieldsSchema.partial(),
})

export const collectionMembersSchema = z.object({
  cid: z.string(),
  add: z.array(z.string()).max(50).default([]),
  remove: z.array(z.string()).max(50).default([]),
})

/** Збереження списку людей: нові люди без `key` отримують його від сервера, наявні зберігають свій. */
export const peopleListSaveSchema = z.object({
  /** Наявний список (оновлення); без нього створюється новий. */
  id: z.string().max(40).optional(),
  title: name(80),
  people: z.array(z.object({ key: z.string().max(24).optional(), name: name(80) })).max(MAX_AUDIENCE_ITEMS),
})

export const peopleListDeleteSchema = z.object({ id: z.string().max(40) })

export const jarListSchema = z.object({ token: z.string().trim().min(10).max(200) })

export const jarAddSchema = z.object({
  fid: z.string(),
  token: z.string().trim().min(10).max(200),
  jarId: z.string().min(1).max(100),
  mode: z.enum(['fromNow', 'withHistory']),
  pollMinutes: z.int().min(2).max(1440).default(30),
})

export const jarRemoveSchema = z.object({ fid: z.string(), jarId: z.string().min(1).max(100) })
export const jarShowSchema = z.object({ fid: z.string(), jarId: z.string().min(1).max(100), show: levelSchema })

// ---------- Банка колекції ----------

export const collectionJarAddSchema = jarAddSchema.omit({ fid: true }).extend({ cid: z.string() })
export const collectionJarRemoveSchema = z.object({ cid: z.string(), jarId: z.string().min(1).max(100) })
/** У колекції немає рівня «учасникам»: посилання на банку або видно всім, або нікому. */
export const collectionJarShowSchema = z.object({ cid: z.string(), jarId: z.string().min(1).max(100), show: z.enum(['hidden', 'public']) })

/** Розподіл операції банки колекції між зборами: поповнення стає внеском, зняття - витратами. */
export const bankAllocateSchema = z.object({
  cid: z.string(),
  itemId: z.string().min(1).max(300),
  parts: z
    .array(contributionPartSchema)
    .min(1, 'Оберіть хоча б один збір')
    .max(MAX_CONTRIBUTION_PARTS, `Не більше ${MAX_CONTRIBUTION_PARTS} зборів в одному розподілі`)
    .refine((parts) => new Set(parts.map((p) => p.fid)).size === parts.length, 'Кожен збір може бути в розподілі лише раз'),
  donor: z.enum(['known', 'unknown', 'hidden']).default('unknown'),
  note: text(500).default(''),
  confirmRepeat: z.boolean().optional(),
})

/** Операція не наша: прибрати з «нерозібраного» (або повернути назад). */
export const bankItemDismissSchema = z.object({ cid: z.string(), itemId: z.string().min(1).max(300), dismissed: z.boolean() })
/** Скасувати розподіл: операція знову «нерозібране». */
export const bankItemUndoSchema = z.object({ cid: z.string(), itemId: z.string().min(1).max(300) })

export const receiptClaimSchema = z.object({ code: z.string() })

/** Збір, який користувач додає у свій список «Де я учасник» (або прибирає з нього). */
export const membershipSchema = z.object({ fid: z.string() })

/** Видалення збору: власник підтверджує назвою (для збору з пробними даними), адміністратор вказує причину. */
export const fundraiserDeleteSchema = z.object({
  fid: z.string(),
  confirmTitle: z.string().max(200).optional(),
  reason: z.string().trim().max(300).optional(),
})
export const fundraiserFidSchema = z.object({ fid: z.string() })

export const memberSchema = z.object({ fid: z.string(), uid: z.string().min(1).max(128) })

export const memberAssignSchema = z.object({
  fid: z.string(),
  uid: z.string().min(1).max(128),
  participantKey: z.string().max(24).nullable().optional(),
  participantName: text(80).nullable().optional(),
})

export const reportSchema = z.object({
  targetId: z.string(),
  reason: z.string().trim().min(5, 'Опишіть причину').max(1000),
})

export type PeopleListSaveInput = z.infer<typeof peopleListSaveSchema>
export type ContributionAddInput = z.infer<typeof contributionAddSchema>
export type PlansInput = z.infer<typeof plansSchema>
export type RecurringInput = z.infer<typeof recurringSchema>
export type ParticipantTermsInput = z.infer<typeof participantTermsSchema>
export type FundraiserCreateInput = z.infer<typeof fundraiserCreateSchema>
export type FundraiserUpdateInput = z.infer<typeof fundraiserUpdateSchema>
export type PaymentInput = z.infer<typeof paymentInputSchema>
export type PaymentUpdateInput = z.infer<typeof paymentUpdateSchema>
export type ExpenseInput = z.infer<typeof expenseInputSchema>
export type ExpenseUpdateInput = z.infer<typeof expenseUpdateSchema>
export type TelegramInput = z.infer<typeof telegramSchema>
export type CollectionCreateInput = z.infer<typeof collectionCreateSchema>
export type CollectionUpdateInput = z.infer<typeof collectionUpdateSchema>
export type JarAddInput = z.infer<typeof jarAddSchema>
export type JarShowInput = z.infer<typeof jarShowSchema>
export type CollectionJarAddInput = z.infer<typeof collectionJarAddSchema>
export type BankAllocateInput = z.infer<typeof bankAllocateSchema>

// ---------- Товариства ----------

/** Скільки позицій у товаристві й скільки товариств в акаунта (рішення власника). */
export const MAX_SOCIETY_SLOTS = 200
export const MAX_SOCIETIES_PER_USER = 20
/** Скільки зборів можна призначити на одне товариство (обмежує кількість записів однієї транзакції). */
export const MAX_SOCIETY_FUNDS = 20
/** Скільки хвилин діє QR-запрошення. */
export const SOCIETY_QR_MINUTES = 10

const nick = z.string().trim().min(1, 'Вкажіть нік').max(40, 'Нік не довший за 40 символів')

export const profileNickSchema = z.object({ nick })

export const societyCreateSchema = z.object({
  title: name(80),
  /** Власний нік творця в товаристві (за замовчуванням нік профілю). */
  nick: nick.optional(),
  /** Імена, внесені вручну (людей, що ще не підтвердили участь). */
  names: z.array(nick).max(MAX_SOCIETY_SLOTS - 1).default([]),
})

export const societyIdSchema = z.object({ sid: z.string() })
export const societyAttachSchema = z.object({ sid: z.string(), fid: z.string() })
export const societyDetachSchema = z.object({ fid: z.string() })
export const societyRenameSchema = z.object({ sid: z.string(), title: name(80) })
export const societyNickSchema = z.object({ sid: z.string(), nick })
export const societyAddNamesSchema = z.object({ sid: z.string(), names: z.array(nick).min(1).max(50) })
export const societySlotSchema = z.object({ sid: z.string(), key: z.string().max(24) })

export const societyJoinPreviewSchema = z.object({ token: z.string().min(10).max(80) })
export const societyJoinSchema = z.object({
  token: z.string().min(10).max(80),
  /** Нік у товаристві (за замовчуванням нік профілю). */
  nick: nick.optional(),
  /** «Це я»: ще не підтверджена позиція, яку займає людина (інакше нова позиція). */
  claimKey: z.string().max(24).nullable().optional(),
})

/** Запросити наявних користувачів: з учасників моїх зборів чи з моїх інших товариств (сервер перевіряє право). */
export const societyInviteAccountsSchema = z.object({
  sid: z.string(),
  targets: z
    .array(
      z.union([
        z.object({ from: z.literal('fundraiser'), fid: z.string(), uid: z.string().min(1).max(128) }),
        z.object({ from: z.literal('society'), sid: z.string(), key: z.string().max(24) }),
      ]),
    )
    .min(1)
    .max(20),
})
export const societyInviteEmailSchema = z.object({ sid: z.string(), email: z.string().trim().toLowerCase().email('Некоректний email').max(200), nick })

/** Підтвердження участі за кодом чека: нік за замовчуванням - імʼя, під яким людину внесено до складу. */
export const societyReceiptConfirmSchema = z.object({ code: z.string().min(1).max(40), nick: nick.optional() })

export const societyInboxAcceptSchema = z.object({ id: z.string().max(80), nick: nick.optional() })
export const societyInboxDeclineSchema = z.object({ id: z.string().max(80) })

export type SocietyCreateInput = z.infer<typeof societyCreateSchema>
export type SocietyInviteAccountsInput = z.infer<typeof societyInviteAccountsSchema>

// ---------- Покупки й баланс ----------

const shareKey = z.string().min(1).max(24)
export const purchaseSplitSchema = z.union([
  z.object({ mode: z.literal('equal'), keys: z.array(shareKey).min(1).max(MAX_SOCIETY_SLOTS) }),
  z.object({ mode: z.literal('amounts'), shares: z.array(z.object({ key: shareKey, amount })).min(1).max(MAX_SOCIETY_SLOTS) }),
])
export const purchaseInputSchema = z.object({
  sid: z.string(),
  title: name(120),
  total: amount,
  paidAt: z.number().int().optional(),
  split: purchaseSplitSchema,
  /** Витрата спільного збору товариства (розділ 21): збір, до якого вона належить. */
  fid: z.string().max(40).optional(),
  /** Хто заплатив (лише для витрат спільного збору): за замовчуванням той, хто вносить; можна внести й за когось. */
  payerKey: shareKey.optional(),
})
export const purchaseUpdateSchema = purchaseInputSchema.extend({ pid: z.string() })
export const purchaseCancelSchema = z.object({ sid: z.string(), pid: z.string() })
/** `fid` - передача грошей у межах спільного збору товариства (розділ 21): сума не обмежена боргом (внесок наперед). */
export const settleReceivedSchema = z.object({ sid: z.string(), from: shareKey, amount, fid: z.string().max(40).optional() })
export const settlePaidSchema = z.object({ sid: z.string(), to: shareKey, amount, fid: z.string().max(40).optional() })
export const settleResolveSchema = z.object({ sid: z.string(), id: z.string().max(40) })
export const settleTokenSchema = z.object({ token: z.string().min(10).max(80) })
/** «Моє підтвердження не треба»: особисте налаштування прийому повернень. */
export const acceptSettingSchema = z.object({ sid: z.string(), autoAccept: z.boolean() })

export type PurchaseInput = z.infer<typeof purchaseInputSchema>

// ---------- Голосування + збір (розділ 19) ----------

/** Скільки триває голосування: не менше хвилини й не більше 60 днів від створення. */
export const VOTE_MIN_MS = 60_000
export const VOTE_MAX_MS = 60 * 24 * 3_600_000
/** Скільки людей може голосувати: стільки ж, як у товаристві (обмежує кількість записів однієї транзакції). */
export const MAX_VOTE_VOTERS = MAX_SOCIETY_SLOTS

const voteChoice = z.enum(['in', 'out'])
/** Господар голосування - товариство (`3…`) або збір зі списком (`0…`); вид визначається за кодом. */
export const voteCreateSchema = z.object({
  hostId: z.string().max(40),
  title: name(120),
  description: text(1000).default(''),
  total: amount,
  closesAt: z.int().min(0),
})
/** Код голосування - звичайний ідентифікатор документа Firestore (20 символів), інакше шлях можна підмінити. */
export const voteRefSchema = z.object({ hostId: z.string().max(40), vid: z.string().regex(/^[A-Za-z0-9]{20}$/, 'Некоректний код голосування') })
export const voteCastSchema = voteRefSchema.extend({ choice: voteChoice })
export const voteMarkSchema = voteRefSchema.extend({ key: z.string().min(1).max(24), choice: voteChoice })

export type VoteCreateInput = z.infer<typeof voteCreateSchema>

// ---------- Користувачі в супер-адмінці (розділ 20) ----------

export const adminUsersListSchema = z.object({ pageToken: z.string().max(4000).optional() })
export const adminUidSchema = z.object({ uid: z.string().min(1).max(128) })
/** Лічильники рахуються лише для того, що видно на екрані (до 25 рядків за раз). */
export const adminUsersStatsSchema = z.object({ uids: z.array(z.string().min(1).max(128)).min(1).max(25) })
