import { beforeEach, describe, expect, it } from 'vitest'
import type { FundraiserDoc, JournalDoc, ReportDoc } from '@zbyraika/shared'
import { createFundraiser } from '../../src/fundraisers'
import { addPayment } from '../../src/payments'
import { addJar, pollDueJars } from '../../src/bank'
import { setTelegram, testTelegram } from '../../src/telegram'
import { blockFundraiser, blockUser, resolveReport, submitReport } from '../../src/moderation'
import { setFundraiserStatus } from '../../src/fundraisers'
import {
  T0,
  clearDb,
  fundraiserInput,
  makeDeps,
  owner,
  read,
  readAll,
  readFundraiser,
  readView,
  stranger,
  superAdmin,
  type TestDeps,
} from './helpers'

const BOT_TOKEN = '123456:ABC-secret-bot-token'
const nowSec = Math.floor(T0 / 1000)
let deps: TestDeps
let sent: { url: string; body: { chat_id: string; text: string } }[]
let telegramOk = true

function setupDeps(statement: unknown[] = []) {
  sent = []
  telegramOk = true
  deps = makeDeps({
    'api.telegram.org': (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) })
      return telegramOk ? { ok: true } : new Response(JSON.stringify({ ok: false, description: 'chat not found' }), { status: 400 })
    },
    '/personal/client-info': () => ({ jars: [{ id: 'jar1', title: 'Банка', currencyCode: 980 }] }),
    '/personal/statement/': () => statement,
  })
}

beforeEach(async () => {
  await clearDb()
  setupDeps()
})

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const tgInput = (fid: string, extra: Record<string, unknown> = {}) => ({
  fid,
  enabled: true,
  chatId: '-1001234',
  template: 'Внесок {amount}. Зібрано {collected} з {target} ({percent})',
  onBank: true,
  onManual: true,
  botToken: BOT_TOKEN,
  ...extra,
})

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
}

describe('Telegram', () => {
  it('токен бота зберігається зашифрованим і не потрапляє ні в документ збору, ні в журнал', async () => {
    const fid = await create()
    expect(await setTelegram(deps, owner, tgInput(fid))).toEqual({ hasToken: true })
    const secret = await read<{ telegramTokenEnc: string }>(`secrets/${fid}`)
    expect(secret?.telegramTokenEnc).toMatch(/^v1\./)
    expect(JSON.stringify(secret)).not.toContain(BOT_TOKEN)

    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.telegram).toMatchObject({ enabled: true, chatId: '-1001234', hasToken: true })
    const everything = JSON.stringify([f, await readView(fid, 'public'), await readView(fid, 'participants'), await readAll(`fundraisers/${fid}/journal`)])
    expect(everything).not.toContain(BOT_TOKEN)
  })

  it('ручний платіж: повідомлення з сумою, зібраним і ціллю, без персональних даних', async () => {
    const fid = await create({ target: { amount: 1_000_000, mode: 'fixed', onReach: 'continue' } })
    await setTelegram(deps, owner, tgInput(fid))
    await addPayment(deps, owner, { fid, amount: 250_000, method: 'cash', donor: 'known', participantName: 'Іван Петренко', note: 'приватна нотатка' })

    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toContain(`/bot${BOT_TOKEN}/sendMessage`)
    const text = sent[0]?.body.text ?? ''
    expect(sent[0]?.body.chat_id).toBe('-1001234')
    expect(text.replace(/\s/g, ' ')).toContain('2 500')
    expect(text.replace(/\s/g, ' ')).toContain('10 000')
    expect(text).toContain('25%')
    expect(text).not.toContain('Іван')
    expect(text).not.toContain('приватна нотатка')
  })

  it('невідома підстановка (наприклад {name}) відхиляється', async () => {
    const fid = await create()
    await expectCode(setTelegram(deps, owner, tgInput(fid, { template: 'Від {name}: {amount}' })), 'invalid-argument')
  })

  it('події: onManual=false глушить ручні платежі; без токена вмикати не можна', async () => {
    const fid = await create()
    await expectCode(setTelegram(deps, owner, tgInput(fid, { botToken: undefined })), 'invalid-argument')
    await setTelegram(deps, owner, tgInput(fid, { onManual: false }))
    await addPayment(deps, owner, { fid, amount: 100, method: 'cash' })
    expect(sent).toHaveLength(0)
  })

  it('токен лишається, якщо його не передали повторно', async () => {
    const fid = await create()
    await setTelegram(deps, owner, tgInput(fid))
    await setTelegram(deps, owner, tgInput(fid, { botToken: undefined, chatId: '-1009999' }))
    await addPayment(deps, owner, { fid, amount: 100, method: 'cash' })
    expect(sent[0]?.body.chat_id).toBe('-1009999')
    expect(sent[0]?.url).toContain(BOT_TOKEN)
  })

  it('збій Telegram не ламає платіж', async () => {
    const fid = await create()
    await setTelegram(deps, owner, tgInput(fid))
    telegramOk = false
    await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(5_000)
  })

  it('поповнення з банки: до 5 окремих повідомлень і один підсумок', async () => {
    const statement = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, time: nowSec + 10 + i, description: `Від ${i}`, amount: 10_000 }))
    setupDeps(statement)
    const fid = await create()
    await setTelegram(deps, owner, tgInput(fid))
    await addJar(deps, owner, { fid, token: 'mono-token-1234567890', jarId: 'jar1', mode: 'fromNow' })
    deps.clock.t += 3 * 60_000
    await pollDueJars(deps)
    expect(sent).toHaveLength(6)
    expect(sent[5]?.body.text).toContain('Ще 2 поповнень')
  })

  it('onBank=false: імпорт з банки мовчить', async () => {
    setupDeps([{ id: 't1', time: nowSec + 10, description: 'Від', amount: 10_000 }])
    const fid = await create()
    await setTelegram(deps, owner, tgInput(fid, { onBank: false }))
    await addJar(deps, owner, { fid, token: 'mono-token-1234567890', jarId: 'jar1', mode: 'fromNow' })
    deps.clock.t += 3 * 60_000
    await pollDueJars(deps)
    expect(sent).toHaveLength(0)
  })

  it('тестове повідомлення', async () => {
    const fid = await create()
    await expectCode(testTelegram(deps, owner, { fid }), 'failed-precondition')
    await setTelegram(deps, owner, tgInput(fid))
    expect(await testTelegram(deps, owner, { fid })).toEqual({ ok: true })
    expect(sent.at(-1)?.body.text.startsWith('Тест:')).toBe(true)
    await expectCode(testTelegram(deps, stranger, { fid }), 'permission-denied')
    telegramOk = false
    expect(await testTelegram(deps, owner, { fid })).toEqual({ ok: false, description: 'chat not found' })
  })
})

describe('модерація', () => {
  it('скарга: лише на збір чи колекцію, 5 на добу', async () => {
    const fid = await create()
    const { rid } = await submitReport(deps, stranger, { targetId: fid, reason: 'Схоже на шахрайство' })
    expect(await read<ReportDoc>(`reports/${rid}`)).toMatchObject({ targetId: fid, reporterUid: 'stranger', resolved: false })
    await expectCode(submitReport(deps, stranger, { targetId: 'abc', reason: 'Схоже на шахрайство' }), 'invalid-argument')
    await expectCode(submitReport(deps, stranger, { targetId: fid, reason: 'х' }), 'invalid-argument')
    for (let i = 0; i < 4; i++) await submitReport(deps, stranger, { targetId: fid, reason: `Скарга номер ${i}` })
    await expectCode(submitReport(deps, stranger, { targetId: fid, reason: 'Ще одна скарга' }), 'resource-exhausted')
  })

  it('розгляд скарги - лише суперадмін', async () => {
    const fid = await create()
    const { rid } = await submitReport(deps, stranger, { targetId: fid, reason: 'Порушення правил' })
    await expectCode(resolveReport(deps, owner, { rid }), 'permission-denied')
    await resolveReport(deps, superAdmin, { rid })
    expect((await read<ReportDoc>(`reports/${rid}`))?.resolved).toBe(true)
  })

  it('блокування збору ховає вміст, зупиняє платежі й відновлюється з тим самим статусом', async () => {
    const fid = await create()
    await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash' })
    await expectCode(blockFundraiser(deps, owner, { fid, blocked: true }), 'permission-denied')

    await blockFundraiser(deps, superAdmin, { fid, blocked: true, reason: 'Шахрайство' })
    const pub = await readView(fid, 'public')
    expect(pub).toMatchObject({ status: 'blocked', title: '', description: '', coverUrl: null, collected: null })
    expect(JSON.stringify(await readView(fid, 'participants'))).not.toContain('Ремонт даху')
    await expectCode(addPayment(deps, owner, { fid, amount: 100, method: 'cash' }), 'failed-precondition')
    const journal = await readAll<JournalDoc>(`fundraisers/${fid}/journal`)
    expect(journal.find((j) => j.action === 'admin.block')?.details).toEqual({ reason: 'Шахрайство' })

    await blockFundraiser(deps, superAdmin, { fid, blocked: false })
    expect(await readView(fid, 'public')).toMatchObject({ status: 'active', title: 'Ремонт даху', collected: 10_000 })
  })

  it('розблокування повертає попередній статус «завершено»', async () => {
    const fid = await create()
    await setFundraiserStatus(deps, owner, { fid, status: 'completed' })
    await blockFundraiser(deps, superAdmin, { fid, blocked: true })
    await blockFundraiser(deps, superAdmin, { fid, blocked: false })
    expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('completed')
  })

  it('блокування акаунта: вимикає вхід, відкликає сесії й блокує його збори', async () => {
    const f1 = await create()
    const f2 = await create()
    await expectCode(blockUser(deps, owner, { uid: 'owner', blocked: true }), 'permission-denied')
    const result = await blockUser(deps, superAdmin, { uid: 'owner', blocked: true })
    expect(result.affectedFundraisers).toBe(2)
    expect(deps.authMock.updateUser).toHaveBeenCalledWith('owner', { disabled: true })
    expect(deps.authMock.revokeRefreshTokens).toHaveBeenCalledWith('owner')
    for (const fid of [f1, f2]) expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('blocked')

    // Розблокування акаунта за замовчуванням не знімає блок зі зборів (деякі могли бути заблоковані окремо).
    await blockUser(deps, superAdmin, { uid: 'owner', blocked: false })
    expect(deps.authMock.updateUser).toHaveBeenLastCalledWith('owner', { disabled: false })
    for (const fid of [f1, f2]) expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('blocked')

    await blockUser(deps, superAdmin, { uid: 'owner', blocked: false, blockFundraisers: true })
    for (const fid of [f1, f2]) expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('active')
  })
})
