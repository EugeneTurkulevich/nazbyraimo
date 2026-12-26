import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, orderBy, query, setDoc, updateDoc, where } from 'firebase/firestore'

const FID = '0abcdefghijkl'
let env: RulesTestEnvironment

beforeAll(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':')
  env = await initializeTestEnvironment({
    projectId: 'demo-zbyraika',
    firestore: {
      rules: readFileSync(new URL('../../../firestore.rules', import.meta.url), 'utf8'),
      host,
      port: Number(port),
    },
  })
})

afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    const base = `fundraisers/${FID}`
    await setDoc(doc(db, base), { ownerUid: 'owner', title: 'Збір', createdAt: 1 })
    await setDoc(doc(db, `${base}/views/public`), { ownerUid: 'owner', level: 'public', title: 'Збір' })
    await setDoc(doc(db, `${base}/views/participants`), { ownerUid: 'owner', level: 'participants', title: 'Збір' })
    await setDoc(doc(db, `${base}/members/member`), { ownerUid: 'owner', uid: 'member' })
    await setDoc(doc(db, `${base}/members/other`), { ownerUid: 'owner', uid: 'other' })
    await setDoc(doc(db, `${base}/payments/p1`), { ownerUid: 'owner', amount: 100, paidAt: 1, state: 'confirmed' })
    await setDoc(doc(db, `${base}/expenses/e1`), { ownerUid: 'owner', amount: 10, spentAt: 1 })
    await setDoc(doc(db, `${base}/bankItems/b1`), { ownerUid: 'owner' })
    await setDoc(doc(db, `${base}/journal/j1`), { ownerUid: 'owner', at: 1 })
    await setDoc(doc(db, `${base}/private/state`), { token: 'secret' })
    await setDoc(doc(db, 'receipts/2abcdefghijkl'), { amount: 100, createdAt: 1 })
    await setDoc(doc(db, 'receiptLinks/2abcdefghijkl'), { fid: FID, pid: 'p1' })
    await setDoc(doc(db, 'secrets/' + FID), { telegram: 'enc' })
    await setDoc(doc(db, `activeJars/${FID}__jar1`), { token: 'enc' })
    await setDoc(doc(db, 'collections/1abcdefghijkl'), { ownerUid: 'owner', title: 'К', createdAt: 1 })
    await setDoc(doc(db, 'collections/1abcdefghijkl/views/public'), { ownerUid: 'owner', title: 'К' })
    await setDoc(doc(db, 'reports/r1'), { reporterUid: 'x', resolved: false, createdAt: 1 })
    await setDoc(doc(db, 'peopleLists/l1'), { ownerUid: 'owner', title: 'Колеги', people: [{ key: 'pa', name: 'Оля' }] })
    await setDoc(doc(db, 'collections/1abcdefghijkl/bankItems/jar1_t1'), { ownerUid: 'owner', amount: 1000, state: 'unallocated' })
    await setDoc(doc(db, 'contributions/c1'), { ownerUid: 'owner', state: 'confirmed', amount: 1000, parts: [] })
    await setDoc(doc(db, 'users/member'), { displayName: 'M', createdAt: 1, updatedAt: 1 })
    await setDoc(doc(db, 'users/member/memberships/' + FID), { fid: FID })
    await setDoc(doc(db, 'societies/3abcdefghijkl'), { title: 'Сусіди', memberUids: ['member', 'owner'], slots: [], createdAt: 1 })
    await setDoc(doc(db, 'users/member/societies/3abcdefghijkl'), { sid: '3abcdefghijkl', title: 'Сусіди' })
    await setDoc(doc(db, 'users/member/inbox/acc_1'), { kind: 'society.invite' })
    await setDoc(doc(db, 'societyInvites/tok1'), { sid: '3abcdefghijkl', kind: 'qr', expiresAt: 1 })
    for (const name of ['purchases', 'debts', 'ledger', 'settlements', 'votes']) {
      await setDoc(doc(db, `societies/3abcdefghijkl/${name}/x1`), { viewerUids: ['member'], keys: ['u1'], paidAt: 1, at: 1, createdAt: 1, state: 'pending' })
    }
    await setDoc(doc(db, `${base}/votes/v1`), { viewerUids: ['member'], closesAt: 1 })
    await setDoc(doc(db, 'adminActions/a1'), { targetUid: 'member', at: 1, action: 'user.block' })
  })
})

const anon = () => env.unauthenticatedContext().firestore()
const as = (uid: string, claims: Record<string, unknown> = {}) => env.authenticatedContext(uid, claims).firestore()

describe('публічні дані', () => {
  it('будь-хто читає публічну проєкцію збору й колекції та чек', async () => {
    await assertSucceeds(getDoc(doc(anon(), `fundraisers/${FID}/views/public`)))
    await assertSucceeds(getDoc(doc(anon(), 'collections/1abcdefghijkl/views/public')))
    await assertSucceeds(getDoc(doc(anon(), 'receipts/2abcdefghijkl')))
  })

  it('але не може перелічувати (list) їх', async () => {
    await assertFails(getDocs(collection(anon(), `fundraisers/${FID}/views`)))
    await assertFails(getDocs(collection(anon(), 'receipts')))
    await assertFails(getDocs(collection(anon(), 'fundraisers')))
  })
})

describe('проєкція для учасників', () => {
  const path = `fundraisers/${FID}/views/participants`

  it('закрита для анонімів і сторонніх', async () => {
    await assertFails(getDoc(doc(anon(), path)))
    await assertFails(getDoc(doc(as('stranger'), path)))
  })

  it('відкрита учаснику, власнику й суперадміну', async () => {
    await assertSucceeds(getDoc(doc(as('member'), path)))
    await assertSucceeds(getDoc(doc(as('owner'), path)))
    await assertSucceeds(getDoc(doc(as('root', { admin: true }), path)))
  })

  it('після відкликання (members-документ видалено) доступ зникає', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await deleteDoc(doc(ctx.firestore(), `fundraisers/${FID}/members/member`))
    })
    await assertFails(getDoc(doc(as('member'), path)))
  })
})

describe('адмін-дані збору', () => {
  it('читає лише власник (і суперадмін)', async () => {
    await assertSucceeds(getDoc(doc(as('owner'), `fundraisers/${FID}`)))
    await assertSucceeds(getDoc(doc(as('root', { admin: true }), `fundraisers/${FID}`)))
    await assertFails(getDoc(doc(as('member'), `fundraisers/${FID}`)))
    await assertFails(getDoc(doc(anon(), `fundraisers/${FID}`)))
  })

  it.each(['payments/p1', 'expenses/e1', 'bankItems/b1', 'journal/j1'])('%s: лише власник', async (sub) => {
    await assertSucceeds(getDoc(doc(as('owner'), `fundraisers/${FID}/${sub}`)))
    await assertFails(getDoc(doc(as('member'), `fundraisers/${FID}/${sub}`)))
    await assertFails(getDoc(doc(anon(), `fundraisers/${FID}/${sub}`)))
  })

  it('список власника працює лише з where(ownerUid == uid)', async () => {
    const db = as('owner')
    await assertSucceeds(getDocs(query(collection(db, 'fundraisers'), where('ownerUid', '==', 'owner'))))
    await assertFails(getDocs(collection(db, 'fundraisers')))
    await assertFails(getDocs(query(collection(db, 'fundraisers'), where('ownerUid', '==', 'someone-else'))))
    await assertSucceeds(getDocs(query(collection(db, `fundraisers/${FID}/payments`), where('ownerUid', '==', 'owner'))))
    await assertFails(getDocs(collection(db, `fundraisers/${FID}/payments`)))
  })

  it('учасник бачить лише свій members-документ', async () => {
    await assertSucceeds(getDoc(doc(as('member'), `fundraisers/${FID}/members/member`)))
    await assertFails(getDoc(doc(as('member'), `fundraisers/${FID}/members/other`)))
    await assertFails(getDocs(collection(as('member'), `fundraisers/${FID}/members`)))
  })
})

describe('серверні колекції закриті для всіх клієнтів', () => {
  it.each([
    `fundraisers/${FID}/private/state`,
    'receiptLinks/2abcdefghijkl',
    `secrets/${FID}`,
    `activeJars/${FID}__jar1`,
  ])('%s', async (path) => {
    await assertFails(getDoc(doc(as('owner'), path)))
    await assertFails(getDoc(doc(as('root', { admin: true }), path)))
    await assertFails(getDoc(doc(anon(), path)))
  })
})

describe('збережені списки людей', () => {
  it('читає лише власник; сторонні, суперадмін і анонім - ні', async () => {
    await assertSucceeds(getDoc(doc(as('owner'), 'peopleLists/l1')))
    await assertFails(getDoc(doc(as('member'), 'peopleLists/l1')))
    await assertFails(getDoc(doc(as('root', { admin: true }), 'peopleLists/l1')))
    await assertFails(getDoc(doc(anon(), 'peopleLists/l1')))
  })

  it('список власника працює лише з where(ownerUid == uid)', async () => {
    await assertSucceeds(getDocs(query(collection(as('owner'), 'peopleLists'), where('ownerUid', '==', 'owner'))))
    await assertFails(getDocs(collection(as('owner'), 'peopleLists')))
  })

  it('клієнтський запис заборонений навіть власнику', async () => {
    const db = as('owner')
    await assertFails(setDoc(doc(db, 'peopleLists/l2'), { ownerUid: 'owner', title: 'Х', people: [] }))
    await assertFails(updateDoc(doc(db, 'peopleLists/l1'), { title: 'Хак' }))
    await assertFails(deleteDoc(doc(db, 'peopleLists/l1')))
  })
})

describe('внески на кілька зборів', () => {
  it('читає лише власник; сторонні, суперадмін і анонім - ні', async () => {
    await assertSucceeds(getDoc(doc(as('owner'), 'contributions/c1')))
    await assertFails(getDoc(doc(as('member'), 'contributions/c1')))
    await assertFails(getDoc(doc(as('root', { admin: true }), 'contributions/c1')))
    await assertFails(getDoc(doc(anon(), 'contributions/c1')))
  })

  it('список власника працює лише з where(ownerUid == uid); клієнтський запис заборонений', async () => {
    await assertSucceeds(getDocs(query(collection(as('owner'), 'contributions'), where('ownerUid', '==', 'owner'))))
    await assertFails(getDocs(collection(as('owner'), 'contributions')))
    const db = as('owner')
    await assertFails(setDoc(doc(db, 'contributions/c2'), { ownerUid: 'owner', amount: 1 }))
    await assertFails(updateDoc(doc(db, 'contributions/c1'), { state: 'rejected' }))
    await assertFails(deleteDoc(doc(db, 'contributions/c1')))
  })

  it('чек-звʼязок (receiptLinks) закритий для всіх клієнтів', async () => {
    await assertFails(getDoc(doc(as('owner'), 'receiptLinks/2abcdefghijkl')))
  })
})

describe('операції банки колекції', () => {
  it('читає лише власник колекції; сторонні, суперадмін і анонім - ні', async () => {
    await assertSucceeds(getDoc(doc(as('owner'), 'collections/1abcdefghijkl/bankItems/jar1_t1')))
    await assertFails(getDoc(doc(as('member'), 'collections/1abcdefghijkl/bankItems/jar1_t1')))
    await assertFails(getDoc(doc(as('root', { admin: true }), 'collections/1abcdefghijkl/bankItems/jar1_t1')))
    await assertFails(getDoc(doc(anon(), 'collections/1abcdefghijkl/bankItems/jar1_t1')))
  })

  it('список власника працює лише з where(ownerUid == uid); клієнтський запис заборонений', async () => {
    await assertSucceeds(getDocs(query(collection(as('owner'), 'collections/1abcdefghijkl/bankItems'), where('ownerUid', '==', 'owner'))))
    await assertFails(getDocs(collection(as('owner'), 'collections/1abcdefghijkl/bankItems')))
    await assertFails(updateDoc(doc(as('owner'), 'collections/1abcdefghijkl/bankItems/jar1_t1'), { state: 'allocated' }))
    await assertFails(deleteDoc(doc(as('owner'), 'collections/1abcdefghijkl/bankItems/jar1_t1')))
  })

  it('черга опитування (activeJars) закрита для всіх клієнтів, зокрема для банок колекції', async () => {
    await assertFails(getDoc(doc(as('owner'), 'activeJars/1abcdefghijkl__jar1')))
  })
})

describe('адмін-список зборів для розбору пробних', () => {
  const stale = (db: ReturnType<typeof as>) => query(collection(db, 'fundraisers'), where('updatedAt', '<', 9_999_999_999_999), orderBy('updatedAt'))

  it('суперадмін читає збори за будь-яким запитом, звичайний користувач - ні (лише власні з where ownerUid)', async () => {
    await assertSucceeds(getDocs(stale(as('root', { admin: true }))))
    await assertFails(getDocs(stale(as('member'))))
    await assertFails(getDocs(stale(anon())))
  })
})

describe('колекція зборів і скарги', () => {
  it('адмін-документ колекції - власнику', async () => {
    await assertSucceeds(getDoc(doc(as('owner'), 'collections/1abcdefghijkl')))
    await assertFails(getDoc(doc(as('member'), 'collections/1abcdefghijkl')))
  })

  it('скарги читає лише суперадмін', async () => {
    await assertSucceeds(getDoc(doc(as('root', { admin: true }), 'reports/r1')))
    await assertFails(getDoc(doc(as('owner'), 'reports/r1')))
    await assertFails(getDoc(doc(anon(), 'reports/r1')))
  })

  it('claim admin=false не дає прав', async () => {
    await assertFails(getDoc(doc(as('x', { admin: false }), 'reports/r1')))
  })
})

describe('клієнтський запис заборонений скрізь, крім власного профілю', () => {
  it('власник не може писати в збір, платежі, проєкції', async () => {
    const db = as('owner')
    await assertFails(setDoc(doc(db, `fundraisers/${FID}`), { ownerUid: 'owner', title: 'Хак' }))
    await assertFails(updateDoc(doc(db, `fundraisers/${FID}`), { title: 'Хак' }))
    await assertFails(setDoc(doc(db, `fundraisers/${FID}/payments/p2`), { ownerUid: 'owner', amount: 1 }))
    await assertFails(updateDoc(doc(db, `fundraisers/${FID}/views/public`), { title: 'Хак' }))
    await assertFails(deleteDoc(doc(db, `fundraisers/${FID}/journal/j1`)))
    await assertFails(setDoc(doc(db, 'receipts/2zzzzzzzzzzzz'), { amount: 999999 }))
  })

  it('суперадмін теж не пише напряму', async () => {
    await assertFails(updateDoc(doc(as('root', { admin: true }), `fundraisers/${FID}`), { title: 'Хак' }))
  })

  it('профіль: можна створити/оновити власний з дозволеними полями', async () => {
    const db = as('newbie')
    await assertSucceeds(setDoc(doc(db, 'users/newbie'), { displayName: 'Іван', createdAt: 5, updatedAt: 5 }))
    await assertSucceeds(updateDoc(doc(db, 'users/newbie'), { displayName: 'Іван П.', updatedAt: 6 }))
  })

  it('профіль: чужий, зайві поля, зміна createdAt, видалення - відмова', async () => {
    const db = as('newbie')
    await assertFails(setDoc(doc(db, 'users/someone'), { displayName: 'X', createdAt: 1, updatedAt: 1 }))
    await assertFails(setDoc(doc(db, 'users/newbie'), { displayName: 'X', createdAt: 1, updatedAt: 1, admin: true }))
    await assertSucceeds(setDoc(doc(db, 'users/newbie'), { displayName: 'X', createdAt: 1, updatedAt: 1 }))
    await assertFails(updateDoc(doc(db, 'users/newbie'), { createdAt: 2 }))
    await assertFails(deleteDoc(doc(db, 'users/newbie')))
    await assertFails(setDoc(doc(db, 'users/newbie'), { displayName: 'x'.repeat(81), createdAt: 1, updatedAt: 1 }))
  })

  it('memberships: користувач читає свої, але не пише', async () => {
    await assertSucceeds(getDocs(collection(as('member'), 'users/member/memberships')))
    await assertFails(getDocs(collection(as('other'), 'users/member/memberships')))
    await assertFails(setDoc(doc(as('member'), 'users/member/memberships/0zzzzzzzzzzzz'), { fid: 'x' }))
  })

  it('профіль: нік веде лише сервер', async () => {
    const db = as('newbie')
    await assertFails(setDoc(doc(db, 'users/newbie'), { displayName: 'X', nick: 'Нік', createdAt: 1, updatedAt: 1 }))
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/withnick'), { displayName: 'W', nick: 'Нік', createdAt: 1, updatedAt: 1 })
    })
    const own = as('withnick')
    await assertSucceeds(updateDoc(doc(own, 'users/withnick'), { displayName: 'W2', updatedAt: 2 }))
    await assertFails(updateDoc(doc(own, 'users/withnick'), { nick: 'Інший', updatedAt: 3 }))
    await assertSucceeds(getDoc(doc(own, 'users/withnick')))
  })

  it('товариство читають лише учасники, пишуть лише функції', async () => {
    const path = 'societies/3abcdefghijkl'
    await assertSucceeds(getDoc(doc(as('member'), path)))
    await assertSucceeds(getDoc(doc(as('owner'), path)))
    await assertFails(getDoc(doc(as('other'), path)))
    await assertFails(getDoc(doc(anon(), path)))
    await assertSucceeds(getDocs(query(collection(as('member'), 'societies'), where('memberUids', 'array-contains', 'member'))))
    await assertFails(getDocs(query(collection(as('other'), 'societies'), where('memberUids', 'array-contains', 'member'))))
    await assertFails(getDocs(collection(as('member'), 'societies')))
    await assertFails(updateDoc(doc(as('member'), path), { title: 'Хак' }))
    await assertFails(setDoc(doc(as('member'), 'societies/3zzzzzzzzzzzz'), { memberUids: ['member'] }))
    await assertFails(deleteDoc(doc(as('member'), path)))
  })

  it('мої товариства й вхідний ящик: лише власник, без запису', async () => {
    await assertSucceeds(getDocs(collection(as('member'), 'users/member/societies')))
    await assertFails(getDocs(collection(as('other'), 'users/member/societies')))
    await assertSucceeds(getDocs(collection(as('member'), 'users/member/inbox')))
    await assertFails(getDocs(collection(as('other'), 'users/member/inbox')))
    await assertFails(setDoc(doc(as('member'), 'users/member/societies/3zzzzzzzzzzzz'), { sid: 'x' }))
    await assertFails(deleteDoc(doc(as('member'), 'users/member/inbox/acc_1')))
  })

  it('запрошення в товариства закриті повністю', async () => {
    await assertFails(getDoc(doc(as('member'), 'societyInvites/tok1')))
    await assertFails(getDoc(doc(as('owner'), 'societyInvites/tok1')))
    await assertFails(getDocs(collection(as('member'), 'societyInvites')))
    await assertFails(setDoc(doc(as('member'), 'societyInvites/tok2'), { sid: 'x' }))
  })

  it('покупки, борги, реєстр, запити повернення й голосування: лише ті, кого стосується запис; пишуть лише функції', async () => {
    for (const name of ['purchases', 'debts', 'ledger', 'settlements', 'votes']) {
      const path = `societies/3abcdefghijkl/${name}`
      await assertSucceeds(getDoc(doc(as('member'), `${path}/x1`)))
      // Учасник товариства, якого запис не стосується, його не бачить.
      await assertFails(getDoc(doc(as('owner'), `${path}/x1`)))
      await assertFails(getDoc(doc(as('other'), `${path}/x1`)))
      await assertFails(getDoc(doc(anon(), `${path}/x1`)))
      await assertSucceeds(getDocs(query(collection(as('member'), path), where('viewerUids', 'array-contains', 'member'))))
      await assertFails(getDocs(collection(as('member'), path)))
      await assertFails(getDocs(query(collection(as('owner'), path), where('viewerUids', 'array-contains', 'member'))))
      await assertFails(updateDoc(doc(as('member'), `${path}/x1`), { viewerUids: ['member', 'owner'] }))
      await assertFails(setDoc(doc(as('member'), `${path}/x2`), { viewerUids: ['member'] }))
      await assertFails(deleteDoc(doc(as('member'), `${path}/x1`)))
    }
    // Інші підколекції товариства закриті.
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'societies/3abcdefghijkl/secret/x1'), { viewerUids: ['member'] })
    })
    await assertFails(getDoc(doc(as('member'), 'societies/3abcdefghijkl/secret/x1')))
  })

  it('голосування у зборі зі списком: автор і ті, хто голосує через акаунт; пишуть лише функції', async () => {
    const path = `fundraisers/${FID}/votes`
    // Звичайний учасник збору без запису у viewerUids голосування не бачить; той, хто в списку, бачить.
    await assertSucceeds(getDoc(doc(as('member'), `${path}/v1`)))
    await assertFails(getDoc(doc(as('owner'), `${path}/v1`)))
    await assertFails(getDoc(doc(as('other'), `${path}/v1`)))
    await assertFails(getDoc(doc(anon(), `${path}/v1`)))
    await assertSucceeds(getDocs(query(collection(as('member'), path), where('viewerUids', 'array-contains', 'member'), orderBy('closesAt', 'desc'))))
    await assertFails(getDocs(collection(as('member'), path)))
    await assertFails(updateDoc(doc(as('member'), `${path}/v1`), { choices: { x: 'in' } }))
    await assertFails(setDoc(doc(as('member'), `${path}/v2`), { viewerUids: ['member'] }))
    await assertFails(deleteDoc(doc(as('member'), `${path}/v1`)))
  })

  it('журнал керування користувачами закритий для всіх клієнтів, навіть із правами адміна', async () => {
    for (const ctx of [anon(), as('member'), as('owner'), as('root', { admin: true })]) {
      await assertFails(getDoc(doc(ctx, 'adminActions/a1')))
      await assertFails(getDocs(collection(ctx, 'adminActions')))
      await assertFails(getDocs(query(collection(ctx, 'adminActions'), where('targetUid', '==', 'member'))))
      await assertFails(setDoc(doc(ctx, 'adminActions/a2'), { targetUid: 'member' }))
    }
  })
})
