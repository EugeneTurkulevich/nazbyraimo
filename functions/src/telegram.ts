import { logger } from 'firebase-functions/logger'
import {
  DEFAULT_TEMPLATE,
  formatUah,
  renderTemplate,
  telegramSchema,
  telegramVars,
  type FundraiserDoc,
} from '@zbyraika/shared'
import { decryptSecret, encryptSecret } from './crypto'
import { fail, loadOwnedFundraiser, parse, rateLimit, writeFundraiser, writeJournal, type Actor, type Deps } from './core'

const MAX_INDIVIDUAL_MESSAGES = 5

export interface SendResult {
  ok: boolean
  description?: string
}

/** Надсилає повідомлення. Токен ніколи не потрапляє в логи. */
export async function sendTelegramMessage(deps: Deps, token: string, chatId: string, text: string): Promise<SendResult> {
  try {
    const res = await deps.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string }
    if (res.ok && body.ok) return { ok: true }
    return { ok: false, description: body.description ?? `HTTP ${res.status}` }
  } catch (error) {
    return { ok: false, description: error instanceof Error ? error.name : 'network error' }
  }
}

async function loadToken(deps: Deps, fid: string): Promise<string | null> {
  const snap = await deps.db.doc(`secrets/${fid}`).get()
  const enc = (snap.data() as { telegramTokenEnc?: string } | undefined)?.telegramTokenEnc
  if (!enc) return null
  try {
    return decryptSecret(enc, deps.encKey())
  } catch {
    logger.error('telegram token decrypt failed', { fid })
    return null
  }
}

export async function setTelegram(deps: Deps, actor: Actor, raw: unknown): Promise<{ hasToken: boolean }> {
  const input = parse(telegramSchema, raw)
  if (input.enabled && input.chatId === '') throw fail('invalid-argument', 'Вкажіть ID групи')
  let hasToken = false
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, input.fid, actor)
    hasToken = f.telegram.hasToken || input.botToken !== undefined
    if (input.enabled && !hasToken) throw fail('invalid-argument', 'Вкажіть токен бота')
    if (input.botToken !== undefined) {
      tx.set(
        deps.db.doc(`secrets/${f.id}`),
        { telegramTokenEnc: encryptSecret(input.botToken, deps.encKey()), updatedAt: deps.now() },
        { merge: true },
      )
    }
    writeJournal(tx, deps, f, actor.uid, 'telegram.update', f.id, input.enabled ? 'Сповіщення Telegram увімкнено' : 'Сповіщення Telegram вимкнено', {
      onBank: input.onBank,
      onManual: input.onManual,
      tokenChanged: input.botToken !== undefined,
    })
    writeFundraiser(tx, deps, {
      ...f,
      telegram: {
        enabled: input.enabled,
        chatId: input.chatId,
        template: input.template,
        onBank: input.onBank,
        onManual: input.onManual,
        hasToken,
      },
    })
  })
  return { hasToken }
}

export async function testTelegram(deps: Deps, actor: Actor, raw: { fid: string }): Promise<SendResult> {
  await rateLimit(deps, actor.uid, 'telegramTest', 10, 3_600_000)
  const snap = await deps.db.doc(`fundraisers/${raw.fid}`).get()
  const f = snap.data() as FundraiserDoc | undefined
  if (!f) throw fail('not-found', 'Збір не знайдено')
  if (f.ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваш збір')
  if (!f.telegram.chatId) throw fail('failed-precondition', 'Спершу збережіть налаштування Telegram')
  const token = await loadToken(deps, f.id)
  if (!token) throw fail('failed-precondition', 'Токен бота не збережено')
  const text = renderTemplate(f.telegram.template || DEFAULT_TEMPLATE, telegramVars(f, 10_000))
  return sendTelegramMessage(deps, token, f.telegram.chatId, `Тест: ${text}`)
}

/**
 * Повідомляє в Telegram про нові поповнення. Best-effort: збій не повинен ламати операцію.
 * До 5 окремих повідомлень, решта - одним підсумком (ліміти Telegram на групу).
 */
export async function notifyPayments(
  deps: Deps,
  f: FundraiserDoc,
  amounts: number[],
  source: 'bank' | 'manual',
): Promise<void> {
  try {
    const cfg = f.telegram
    if (!cfg.enabled || !cfg.chatId || amounts.length === 0) return
    if (source === 'bank' ? !cfg.onBank : !cfg.onManual) return
    const token = await loadToken(deps, f.id)
    if (!token) return
    const template = cfg.template || DEFAULT_TEMPLATE
    for (const amount of amounts.slice(0, MAX_INDIVIDUAL_MESSAGES)) {
      const result = await sendTelegramMessage(deps, token, cfg.chatId, renderTemplate(template, telegramVars(f, amount)))
      if (!result.ok) {
        logger.warn('telegram send failed', { fid: f.id, description: result.description })
        return
      }
    }
    const rest = amounts.slice(MAX_INDIVIDUAL_MESSAGES)
    if (rest.length > 0) {
      const sum = rest.reduce((a, b) => a + b, 0)
      await sendTelegramMessage(deps, token, cfg.chatId, `Ще ${rest.length} поповнень на суму ${formatUah(sum)}`)
    }
  } catch (error) {
    logger.error('notifyPayments failed', { fid: f.id, error: String(error) })
  }
}
