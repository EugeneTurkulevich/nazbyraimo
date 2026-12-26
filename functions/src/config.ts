/** Регіон функцій. Має збігатися з VITE_FUNCTIONS_REGION у web/.env. */
export const REGION = 'europe-west1'

export const IS_EMULATOR = process.env.FUNCTIONS_EMULATOR === 'true'

/** Обмеження, що захищають від зловживань і від неочікуваних витрат. */
export const LIMITS = {
  /** Максимум одночасних інстансів на функцію (запобіжник рахунку). */
  maxInstances: 10,
  jarsPerFundraiser: 5,
  jarsPerCollection: 5,
  /** Ручних відміток у списку «Де я учасник» на акаунт. */
  manualMemberships: 100,
  collectionMembers: 50,
  collectionsPerFundraiser: 20,
  addToCollectionPerCall: 20,
  /** Невдалі спроби привʼязати код: не більше N за годину на акаунт. */
  claimFailuresPerHour: 10,
  reportsPerDay: 5,
  jarListPerHour: 10,
  /** Транзакцій банки в одній Firestore-транзакції. */
  bankItemsPerTransaction: 100,
  /** Скільки джерел опитуємо за один тик планувальника. */
  pollBatch: 100,
  pollConcurrency: 5,
} as const

/** Інтервал опитування банки за замовчуванням і мінімум, хвилин. */
export const POLL_DEFAULT_MINUTES = 30
export const POLL_MIN_MINUTES = 2

/** Значення nextPollAt для призупинених банок (не потрапляють у вибірку). */
export const PAUSED_AT = 8_000_000_000_000_000
