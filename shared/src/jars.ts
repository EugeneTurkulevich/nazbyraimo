/** Основа публічного посилання на поповнення банки monobank; решта - `sendId` з monobank API. */
export const MONOBANK_SEND_BASE = 'https://send.monobank.ua/'

/** Посилання, за яким будь-хто може поповнити банку. Формат задано власником: `https://send.monobank.ua/{sendId}`. */
export function jarLink(sendId: string): string {
  return `${MONOBANK_SEND_BASE}${encodeURIComponent(sendId)}`
}
