// Наскрізна перевірка на емуляторах Auth + Functions + Firestore:
//   npm run smoke
// Реєструє користувачів, викликає callable-функції по HTTP з ID-токеном і читає дані
// через REST Firestore так, як це робив би клієнт (з токеном і без).

import { execFileSync } from 'node:child_process'
import { PROJECT, call, readDoc, signIn, signUp } from './lib/emulator.mjs'

let failures = 0
function check(name, condition, details = '') {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${condition ? '' : ` ${details}`}`)
  if (!condition) failures++
}

const ownerSignup = await signUp(`owner-${Date.now()}@example.com`)
const owner = ownerSignup.idToken
const ownerUid = ownerSignup.localId
const unverified = (await signUp(`new-${Date.now()}@example.com`, { verified: false })).idToken
const readerEmail = `reader-${Date.now()}@example.com`
const readerSignup = await signUp(readerEmail)
const reader = readerSignup.idToken
const readerUid = readerSignup.localId

const input = { title: 'Збір для перевірки', target: { amount: 1_000_00, mode: 'fixed', onReach: 'continue' }, audience: { kind: 'range', label: 'квартира', min: 1, max: 20 } }

// Без входу - відмова.
const anon = await call('fundraiserCreate', input, null)
check('виклик без входу відхиляється', anon.error?.status === 'UNAUTHENTICATED', JSON.stringify(anon))

// Непідтверджений email не може створювати збір.
const notVerified = await call('fundraiserCreate', input, unverified)
check('непідтверджений email не створює збір', notVerified.error?.status === 'FAILED_PRECONDITION', JSON.stringify(notVerified))

// Створення збору.
const created = await call('fundraiserCreate', input, owner)
const fid = created.result?.fid
check('збір створено', typeof fid === 'string' && /^0[a-z0-9]{12}$/.test(fid), JSON.stringify(created))

// Платіж і чек.
const payment = await call('paymentAdd', { fid, amount: 25_000, method: 'cash', donor: 'known', participantKey: '7' }, owner)
const code = payment.result?.receiptCode
check('платіж додано, чек виданий', /^2[a-z0-9]{12}$/.test(code ?? ''), JSON.stringify(payment))

// Чужий користувач не може змінювати збір.
const foreign = await call('paymentAdd', { fid, amount: 100, method: 'cash' }, reader)
check('чужий збір: PERMISSION_DENIED', foreign.error?.status === 'PERMISSION_DENIED', JSON.stringify(foreign))

// Читання через Firestore REST так, як це бачить клієнт.
const publicView = await readDoc(`fundraisers/${fid}/views/public`, null)
check('публічну проєкцію читає будь-хто', publicView.status === 200, JSON.stringify(publicView.body).slice(0, 200))
check('публічна проєкція містить зібране', publicView.body.fields?.collected?.integerValue === '25000')
check('публічна проєкція без внесків', publicView.body.fields?.contributors?.nullValue === null)

const participantsAnon = await readDoc(`fundraisers/${fid}/views/participants`, null)
check('проєкція учасників закрита для анонімів', participantsAnon.status === 403 || participantsAnon.status === 401, String(participantsAnon.status))
const participantsReader = await readDoc(`fundraisers/${fid}/views/participants`, reader)
check('проєкція учасників закрита для сторонніх', participantsReader.status === 403, String(participantsReader.status))
const adminDocForeign = await readDoc(`fundraisers/${fid}`, reader)
check('адмін-документ закритий для сторонніх', adminDocForeign.status === 403, String(adminDocForeign.status))
const adminDocOwner = await readDoc(`fundraisers/${fid}`, owner)
check('адмін-документ відкритий власнику', adminDocOwner.status === 200, String(adminDocOwner.status))
const receipt = await readDoc(`receipts/${code}`, null)
check('чек публічний і містить лише суму', receipt.status === 200 && receipt.body.fields?.amount?.integerValue === '25000' && !receipt.body.fields?.fid)
const link = await readDoc(`receiptLinks/${code}`, owner)
check('звʼязок чека зі збором недоступний клієнтам', link.status === 403, String(link.status))

// Привʼязка за кодом: після цього проєкція учасників відкривається.
const claim = await call('receiptClaim', { code }, reader)
check('код привʼязує акаунт до збору', claim.result?.fid === fid && claim.result?.joined === true, JSON.stringify(claim))
const participantsMember = await readDoc(`fundraisers/${fid}/views/participants`, reader)
check('учасник бачить проєкцію учасників', participantsMember.status === 200, String(participantsMember.status))
check('там видно внески', JSON.stringify(participantsMember.body).includes('квартира 7'))

// Помилки валідації мають зрозумілі статуси.
const bad = await call('paymentAdd', { fid, amount: -5, method: 'cash' }, owner)
check('некоректна сума: INVALID_ARGUMENT', bad.error?.status === 'INVALID_ARGUMENT', JSON.stringify(bad))

// Товариства й баланс: права читання, вступ за QR, покупка, повернення за QR.
const outsider = (await signUp(`outsider-${Date.now()}@example.com`)).idToken
const notVerifiedSociety = await call('societyCreate', { title: 'Х' }, unverified)
check('непідтверджений email не створює товариство', notVerifiedSociety.error?.status === 'FAILED_PRECONDITION', JSON.stringify(notVerifiedSociety))
const society = await call('societyCreate', { title: 'Будинок', nick: 'Власник' }, owner)
const sid = society.result?.sid
const ownerKey = society.result?.key
check('товариство створено (код 3…)', /^3[a-z0-9]{12}$/.test(sid ?? ''), JSON.stringify(society))
check('чужий не бачить товариство й не показує QR', (await readDoc(`societies/${sid}`, outsider)).status === 403 && (await call('societyQr', { sid }, outsider)).error?.status === 'NOT_FOUND')
const qr = await call('societyQr', { sid }, owner)
check('QR-токен видано на 10 хвилин', typeof qr.result?.token === 'string' && qr.result.expiresAt - Date.now() < 11 * 60_000, JSON.stringify(qr))
check('запрошення клієнтам недоступні', (await readDoc(`societyInvites/${qr.result?.token}`, owner)).status === 403)
const joined = await call('societyJoin', { token: qr.result?.token, nick: 'Читач' }, reader)
const readerKey = joined.result?.key
check('вступ за QR', Boolean(readerKey) && joined.result?.already === false, JSON.stringify(joined))
check('учасник читає товариство, сторонній - ні', (await readDoc(`societies/${sid}`, reader)).status === 200 && (await readDoc(`societies/${sid}`, outsider)).status === 403)

const bought = await call('purchaseAdd', { sid, title: 'Лампочки', total: 1000, split: { mode: 'equal', keys: [ownerKey, readerKey] } }, owner)
check('покупку додано', Boolean(bought.result?.pid), JSON.stringify(bought))
const pair = [ownerKey, readerKey].sort().join('__')
check('борг пари бачать лише двоє', (await readDoc(`societies/${sid}/debts/${pair}`, reader)).status === 200 && (await readDoc(`societies/${sid}/debts/${pair}`, outsider)).status === 403)
check('покупку бачить боржник, сторонній - ні', (await readDoc(`societies/${sid}/purchases/${bought.result?.pid}`, reader)).status === 200 && (await readDoc(`societies/${sid}/purchases/${bought.result?.pid}`, outsider)).status === 403)

const settlement = await call('settleCreateQr', { sid, to: ownerKey, amount: 200 }, reader)
const preview = await call('settleShowPreview', { token: settlement.result?.token }, owner)
check('кредитор бачить «хто передає й скільки»', preview.result?.amount === 200 && preview.result?.fromNick === 'Читач', JSON.stringify(preview))
check('боржник не може підтвердити сам', (await call('settleApproveQr', { token: settlement.result?.token }, reader)).error?.status === 'PERMISSION_DENIED')
const confirmed = await call('settleApproveQr', { token: settlement.result?.token }, owner)
check('повернення за QR підтверджено', confirmed.result?.sid === sid, JSON.stringify(confirmed))
const debtDoc = await readDoc(`societies/${sid}/debts/${pair}`, reader)
check('борг зменшився до 300 ₴', Object.values(debtDoc.body.fields?.net ?? {}).some((v) => Math.abs(Number(v)) === 300), JSON.stringify(debtDoc.body.fields?.net))
check('токен повернення не годиться для вступу', (await call('societyJoin', { token: settlement.result?.token, nick: 'Хтось' }, outsider)).error?.status === 'NOT_FOUND')

// Голосування + збір: права читання, голос, відмітка, відмова створити збір до закриття, скасування.
const proposal = await call('voteCreate', { hostId: sid, title: 'Пилосос', total: 9000, closesAt: Date.now() + 3_600_000 }, owner)
const vid = proposal.result?.vid
check('голосування створено', typeof vid === 'string' && vid.length === 20, JSON.stringify(proposal))
check('голосування бачать автор і учасник, сторонній - ні', (await readDoc(`societies/${sid}/votes/${vid}`, owner)).status === 200 && (await readDoc(`societies/${sid}/votes/${vid}`, reader)).status === 200 && (await readDoc(`societies/${sid}/votes/${vid}`, outsider)).status === 403)
check('сторонній не голосує', (await call('voteCast', { hostId: sid, vid, choice: 'in' }, outsider)).error?.status === 'NOT_FOUND')
check('автор не змінює свій голос', (await call('voteCast', { hostId: sid, vid, choice: 'out' }, owner)).error?.status === 'FAILED_PRECONDITION')
const cast = await call('voteCast', { hostId: sid, vid, choice: 'in' }, reader)
check('учасник голосує «беру участь»', cast.result?.choice === 'in', JSON.stringify(cast))
const voteDoc = await readDoc(`societies/${sid}/votes/${vid}`, reader)
check('голоси відкриті: видно голос автора й учасника', voteDoc.body.fields?.choices?.mapValue?.fields?.[ownerKey]?.stringValue === 'in' && voteDoc.body.fields?.choices?.mapValue?.fields?.[readerKey]?.stringValue === 'in', JSON.stringify(voteDoc.body.fields?.choices))
check('збір до закриття не створюється', (await call('voteFundCreate', { hostId: sid, vid }, owner)).error?.status === 'FAILED_PRECONDITION')
check('скасувати може лише автор', (await call('voteCancel', { hostId: sid, vid }, reader)).error?.status === 'PERMISSION_DENIED' && (await call('voteCancel', { hostId: sid, vid }, owner)).result?.ok === true)

// Спільний збір товариства (покриття витрат на товаристві): витрати з платником, внески з отримувачем, лише для учасників.
const sharedCreated = await call('fundraiserCreate', { title: 'На бензин', target: { amount: null, mode: 'cover_expenses', onReach: 'continue' }, societyId: sid }, owner)
const sfid = sharedCreated.result?.fid
check('спільний збір створено на товаристві', /^0[a-z0-9]{12}$/.test(sfid ?? ''), JSON.stringify(sharedCreated))
const sharedDoc = await readDoc(`fundraisers/${sfid}`, owner)
check('збір покриття витрат на товаристві став спільним', sharedDoc.body.fields?.shared?.mapValue !== undefined, JSON.stringify(sharedDoc.body.fields?.shared))
const exp1 = await call('purchaseAdd', { sid, fid: sfid, title: 'Заправив власник', total: 100_000, split: { mode: 'equal', keys: [ownerKey, readerKey] } }, owner)
const exp2 = await call('purchaseAdd', { sid, fid: sfid, title: 'Заправив читач (вніс власник)', total: 40_000, payerKey: readerKey, split: { mode: 'equal', keys: [ownerKey, readerKey] } }, owner)
check('витрати додано: власник за себе й за іншого', Boolean(exp1.result?.pid) && Boolean(exp2.result?.pid), JSON.stringify([exp1, exp2]))
const sharedView = await readDoc(`fundraisers/${sfid}/views/participants`, reader)
check('учасник бачить позиції: потреба 300 ₴', sharedView.status === 200 && sharedView.body.fields?.shared?.mapValue?.fields?.need?.integerValue === '30000', JSON.stringify(sharedView.body.fields?.shared))
check('публічна проєкція спільного збору порожня', (await readDoc(`fundraisers/${sfid}/views/public`, null)).body.fields?.membersOnly?.booleanValue === true)
check('сторонній не бачить проєкцію для учасників', (await readDoc(`fundraisers/${sfid}/views/participants`, outsider)).status === 403)
check('внески власнику у спільний збір закриті', (await call('paymentAdd', { fid: sfid, amount: 1000, method: 'cash' }, owner)).error?.status === 'FAILED_PRECONDITION')
check('витрата власника старим шляхом закрита', (await call('expenseAdd', { fid: sfid, title: 'x', amount: 1000 }, owner)).error?.status === 'FAILED_PRECONDITION')
const give = await call('settleMarkPaid', { sid, to: ownerKey, amount: 30_000, fid: sfid }, reader)
check('передача грошей з отримувачем чекає підтвердження', give.result?.applied === false && Boolean(give.result?.id), JSON.stringify(give))
check('отримувач підтверджує передачу', (await call('settleApprove', { sid, id: give.result?.id }, owner)).result?.ok === true)
const settledView = await readDoc(`fundraisers/${sfid}/views/participants`, reader)
check('після передачі потреба нуль, передача врахована', settledView.body.fields?.shared?.mapValue?.fields?.need?.integerValue === '0' && settledView.body.fields?.shared?.mapValue?.fields?.transfers?.integerValue === '1', JSON.stringify(settledView.body.fields?.shared))

// Права суперадміна: без claim - відмова, після `npm run admin:grant` - доступ.
const missing = '0zzzzzzzzzzzz'
const beforeGrant = await call('adminBlockFundraiser', { fid: missing, blocked: true }, reader)
check('без прав адміна блокування відхиляється', beforeGrant.error?.status === 'PERMISSION_DENIED', JSON.stringify(beforeGrant))
execFileSync('node', ['scripts/grant-admin.mjs', readerEmail, '--project', PROJECT], { stdio: 'pipe' })
const adminToken = await signIn(readerEmail)
const afterGrant = await call('adminBlockFundraiser', { fid: missing, blocked: true }, adminToken)
check('після видачі прав адмін проходить перевірку прав (збір не знайдено)', afterGrant.error?.status === 'NOT_FOUND', JSON.stringify(afterGrant))
// Користувачі в супер-адмінці: список, лічильники, картка, завершення сесій, захист від самоблокування.
const userList = await call('adminUserList', {}, adminToken)
check('адмін бачить список користувачів з правами й лічильниками платформи', userList.result?.users?.some((u) => u.uid === ownerUid && u.admin === false) === true && userList.result.users.some((u) => u.uid === readerUid && u.admin === true) && userList.result.platform?.fundraisers >= 1, JSON.stringify(userList).slice(0, 300))
check('звичайний користувач списку не бачить', (await call('adminUserList', {}, owner)).error?.status === 'PERMISSION_DENIED')
const userCounts = await call('adminUserCounts', { uids: [ownerUid] }, adminToken)
check('лічильники рядка: два збори власника (звичайний і спільний)', userCounts.result?.counts?.[0]?.fundraisers === 2, JSON.stringify(userCounts))
const userDetail = await call('adminUserDetail', { uid: ownerUid }, adminToken)
check('картка користувача: збір із внеском 250 ₴ у статистиці', userDetail.result?.fundraisers?.find((f) => f.title === 'Збір для перевірки')?.collected === 25_000 && userDetail.result.counts.fundraisers === 2 && userDetail.result.counts.societies === 1, JSON.stringify(userDetail).slice(0, 400))
check('адмін не блокує сам себе', (await call('adminBlockUser', { uid: readerUid, blocked: true }, adminToken)).error?.status === 'FAILED_PRECONDITION')
check('вихід з усіх пристроїв лишає слід в історії', (await call('adminUserSignOut', { uid: ownerUid }, adminToken)).result?.ok === true && (await call('adminUserDetail', { uid: ownerUid }, adminToken)).result?.log?.[0]?.action === 'user.signout')
check('журнал керування клієнтам недоступний', (await readDoc('adminActions/any', adminToken)).status === 403)
execFileSync('node', ['scripts/grant-admin.mjs', readerEmail, '--revoke', '--project', PROJECT], { stdio: 'pipe' })
const afterRevoke = await call('adminBlockFundraiser', { fid: missing, blocked: true }, await signIn(readerEmail))
check('після відкликання прав - знову відмова', afterRevoke.error?.status === 'PERMISSION_DENIED', JSON.stringify(afterRevoke))

console.log(failures === 0 ? '\nУсі перевірки пройшли' : `\nПровалено перевірок: ${failures}`)
process.exit(failures === 0 ? 0 : 1)
