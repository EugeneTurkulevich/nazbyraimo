import { beforeEach, describe, expect, it } from 'vitest'
import type { FundraiserDoc, InboxDoc, MemberDoc, MembershipDoc, SocietyDoc, VoteDoc } from '@zbyraika/shared'
import type { Actor } from '../../src/core'
import { createFundraiser } from '../../src/fundraisers'
import { addSocietyNames, createSociety, createSocietyQr, joinSociety } from '../../src/societies'
import { cancelVote, castVote, createVote, createVoteFund, markVote } from '../../src/votes'
import { T0, clearDb, fundraiserInput, makeDeps, owner, read, readAll, readFundraiser, type TestDeps } from './helpers'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
}

const olya: Actor = { uid: 'olya', displayName: 'Оля' }
const ivan: Actor = { uid: 'ivan', displayName: 'Іван' }
const zina: Actor = { uid: 'zina', displayName: 'Зіна' }
const outsider: Actor = { uid: 'outsider', displayName: 'Стороння' }

const HOUR = 3_600_000
const inbox = (uid: string) => readAll<InboxDoc>(`users/${uid}/inbox`)

interface Group {
  sid: string
  A: string
  B: string
  C: string
  D: string
  /** Людина без акаунта (лише імʼя). */
  N: string
}

/** Власник (A), Оля (B), Іван (C), Зіна (D) - учасники; Нестор (N) - лише імʼя. */
async function group(): Promise<Group> {
  const { sid, key: A } = await createSociety(deps, owner, { title: 'Двір', nick: 'Власник' })
  const join = async (actor: Actor, nick: string) => {
    const qr = await createSocietyQr(deps, owner, { sid })
    return (await joinSociety(deps, actor, { token: qr.token, nick })).key
  }
  const B = await join(olya, 'Оля')
  const C = await join(ivan, 'Іван')
  const D = await join(zina, 'Зіна')
  await addSocietyNames(deps, owner, { sid, names: ['Нестор'] })
  const society = (await read<SocietyDoc>(`societies/${sid}`)) as SocietyDoc
  const N = society.slots.find((slot) => slot.nick === 'Нестор')?.key as string
  return { sid, A, B, C, D, N }
}

const propose = (g: Group, actor: Actor = owner, patch: Record<string, unknown> = {}) =>
  createVote(deps, actor, { hostId: g.sid, title: 'Пилосос', description: 'Спільний, для сходів', total: 1000, closesAt: T0 + HOUR, ...patch })

const vote = async (g: Group, vid: string) => (await read<VoteDoc>(`societies/${g.sid}/votes/${vid}`)) as VoteDoc
const ref = (g: Group, vid: string) => ({ hostId: g.sid, vid })

describe('створення голосування в товаристві', () => {
  it('склад - позиції, що не вийшли; голос автора «беру участь» автоматично; бачать автор і акаунти', async () => {
    const g = await group()
    const { vid } = await propose(g)
    const doc = await vote(g, vid)
    expect(doc).toMatchObject({
      title: 'Пилосос',
      description: 'Спільний, для сходів',
      total: 1000,
      closesAt: T0 + HOUR,
      authorUid: 'owner',
      authorKey: g.A,
      hostTitle: 'Двір',
      host: { kind: 'society', id: g.sid },
      state: 'open',
      fid: null,
      choices: { [g.A]: 'in' },
      marked: [],
    })
    expect(doc.voters.map((v) => [v.key, v.uid])).toEqual([
      [g.A, 'owner'],
      [g.B, 'olya'],
      [g.C, 'ivan'],
      [g.D, 'zina'],
      [g.N, null],
    ])
    expect([...doc.viewerUids].sort()).toEqual(['ivan', 'olya', 'owner', 'zina'])
  })

  it('кожен, хто голосує через акаунт, отримує сповіщення; автор - ні', async () => {
    const g = await group()
    const { vid } = await propose(g)
    for (const uid of ['olya', 'ivan', 'zina']) {
      expect(await inbox(uid)).toEqual([expect.objectContaining({ id: `vote-${vid}`, kind: 'vote.open', sid: g.sid, voteId: vid, title: 'Пилосос', fromNick: 'Власник', amount: 1000, closesAt: T0 + HOUR })])
    }
    expect(await inbox('owner')).toEqual([])
  })

  it('не учасник товариства створити голосування не може', async () => {
    const g = await group()
    await expectCode(propose(g, outsider), 'not-found')
  })

  it('час: щонайменше хвилина й не довше 60 днів; сума й назва обовʼязкові', async () => {
    const g = await group()
    await expectCode(propose(g, owner, { closesAt: T0 + 30_000 }), 'invalid-argument')
    await expectCode(propose(g, owner, { closesAt: T0 + 61 * 24 * HOUR }), 'invalid-argument')
    await expectCode(propose(g, owner, { total: 0 }), 'invalid-argument')
    await expectCode(propose(g, owner, { title: '  ' }), 'invalid-argument')
    await expectCode(createVote(deps, owner, { hostId: 'xyz', title: 'Т', total: 100, closesAt: T0 + HOUR }), 'invalid-argument')
    await propose(g, owner, { closesAt: T0 + 60_000 })
  })
})

describe('голосування учасників', () => {
  it('голос можна змінювати до закриття; сповіщення зникає після першого голосу', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    expect((await vote(g, vid)).choices[g.B]).toBe('in')
    expect(await inbox('olya')).toEqual([])
    await castVote(deps, olya, { ...ref(g, vid), choice: 'out' })
    expect((await vote(g, vid)).choices[g.B]).toBe('out')
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    expect((await vote(g, vid)).choices[g.B]).toBe('in')
    // Чужі сповіщення не зачеплено.
    expect(await inbox('ivan')).toHaveLength(1)
  })

  it('автор бере участь автоматично й змінити голос не може', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await expectCode(castVote(deps, owner, { ...ref(g, vid), choice: 'out' }), 'failed-precondition')
    expect((await vote(g, vid)).choices[g.A]).toBe('in')
  })

  it('стороння людина не бачить і не голосує', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await expectCode(castVote(deps, outsider, { ...ref(g, vid), choice: 'in' }), 'not-found')
  })

  it('після закриття (час минув) голосувати не можна, відсутні голоси лишаються «не беру участі»', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    deps.clock.t = T0 + HOUR
    await expectCode(castVote(deps, ivan, { ...ref(g, vid), choice: 'in' }), 'failed-precondition')
    await expectCode(castVote(deps, olya, { ...ref(g, vid), choice: 'out' }), 'failed-precondition')
    expect((await vote(g, vid)).choices).toEqual({ [g.A]: 'in', [g.B]: 'in' })
  })

  it('неіснуюче голосування й чужий код', async () => {
    const g = await group()
    await expectCode(castVote(deps, olya, { hostId: g.sid, vid: 'AbCdEfGhIjKlMnOpQrSt', choice: 'in' }), 'not-found')
    await expectCode(castVote(deps, olya, { hostId: g.sid, vid: '../../etc/passwd', choice: 'in' }), 'invalid-argument')
  })
})

describe('відмітка автором за людину без акаунта', () => {
  it('автор відмічає лише тих, хто без акаунта, і лише до закриття', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await markVote(deps, owner, { ...ref(g, vid), key: g.N, choice: 'in' })
    expect(await vote(g, vid)).toMatchObject({ choices: { [g.A]: 'in', [g.N]: 'in' }, marked: [g.N] })
    // Відмітку можна змінити.
    await markVote(deps, owner, { ...ref(g, vid), key: g.N, choice: 'out' })
    expect((await vote(g, vid)).choices[g.N]).toBe('out')
    // Людина з акаунтом голосує сама.
    await expectCode(markVote(deps, owner, { ...ref(g, vid), key: g.B, choice: 'in' }), 'failed-precondition')
    await expectCode(markVote(deps, owner, { ...ref(g, vid), key: 'nobody', choice: 'in' }), 'not-found')
    deps.clock.t = T0 + HOUR
    await expectCode(markVote(deps, owner, { ...ref(g, vid), key: g.N, choice: 'in' }), 'failed-precondition')
  })

  it('не автор відмічати не може', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await expectCode(markVote(deps, olya, { ...ref(g, vid), key: g.N, choice: 'in' }), 'permission-denied')
    await expectCode(markVote(deps, outsider, { ...ref(g, vid), key: g.N, choice: 'in' }), 'not-found')
  })
})

describe('скасування', () => {
  it('автор скасовує: голосувати більше не можна, сповіщення зникають; не автор не може', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await expectCode(cancelVote(deps, olya, ref(g, vid)), 'permission-denied')
    await cancelVote(deps, owner, ref(g, vid))
    expect((await vote(g, vid)).state).toBe('cancelled')
    for (const uid of ['olya', 'ivan', 'zina']) expect(await inbox(uid)).toEqual([])
    await expectCode(castVote(deps, olya, { ...ref(g, vid), choice: 'in' }), 'failed-precondition')
    await expectCode(markVote(deps, owner, { ...ref(g, vid), key: g.N, choice: 'in' }), 'failed-precondition')
    deps.clock.t = T0 + HOUR
    await expectCode(createVoteFund(deps, owner, ref(g, vid)), 'failed-precondition')
    // Повторне скасування нічого не ламає.
    await cancelVote(deps, owner, ref(g, vid))
  })
})

describe('збір за результатами', () => {
  const closed = (g: Group) => {
    deps.clock.t = T0 + HOUR
    return g
  }

  it('поки голосування триває, збір не створюється', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    await expectCode(createVoteFund(deps, owner, ref(g, vid)), 'failed-precondition')
    expect(await readAll('fundraisers')).toEqual([])
  })

  it('учасники стають списком збору, сума ділиться порівну, залишок копійок лишається автору', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    await castVote(deps, ivan, { ...ref(g, vid), choice: 'in' })
    await castVote(deps, zina, { ...ref(g, vid), choice: 'out' })
    // Нестор без акаунта: автор відмітив, що він бере участь.
    await markVote(deps, owner, { ...ref(g, vid), key: g.N, choice: 'in' })
    closed(g)
    const result = await createVoteFund(deps, owner, ref(g, vid))
    expect(result.created).toBe(true)

    const f = (await readFundraiser(result.fid)) as FundraiserDoc
    expect(f).toMatchObject({ ownerUid: 'owner', title: 'Пилосос', status: 'active' })
    // 1000 коп. між чотирма учасниками (автор, Оля, Іван, Нестор): по 250, платять троє.
    expect(f.target).toEqual({ amount: 750, mode: 'fixed', onReach: 'continue' })
    expect(f.audience).toEqual({
      kind: 'list',
      label: 'учасник',
      items: [
        { key: g.B, name: 'Оля' },
        { key: g.C, name: 'Іван' },
        { key: g.N, name: 'Нестор' },
      ],
    })
    expect(f.description).toContain('Спільний, для сходів')
    expect(f.description).toContain('учасників 4')
    expect((await vote(g, vid)).fid).toBe(result.fid)

    // Доступ одразу мають лише ті, хто платить і має акаунт; Зіна відмовилась, Нестор без акаунта.
    const members = await readAll<MemberDoc>(`fundraisers/${result.fid}/members`)
    expect(members.map((m) => m.uid).sort()).toEqual(['ivan', 'olya'])
    expect(members.find((m) => m.uid === 'olya')).toMatchObject({ ownerUid: 'owner', displayName: 'Оля', participant: { key: g.B, name: 'Оля' }, viaPaymentId: null })
    expect(await read<MembershipDoc>(`users/olya/memberships/${result.fid}`)).toMatchObject({ fid: result.fid, source: 'joined', participant: { key: g.B, name: 'Оля' } })
    expect(await read(`users/zina/memberships/${result.fid}`)).toBeUndefined()
    expect(await read(`users/owner/memberships/${result.fid}`)).toBeUndefined()
  })

  it('залишок копійок: 1000 між трьома - по 333, автору 334', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    await castVote(deps, ivan, { ...ref(g, vid), choice: 'in' })
    closed(g)
    const { fid } = await createVoteFund(deps, owner, ref(g, vid))
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.target.amount).toBe(666)
    expect(f.description).toContain('3,33')
    expect(f.description).toContain('3,34')
  })

  it('мовчазні вважаються «не беру участі»', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    closed(g)
    const { fid } = await createVoteFund(deps, owner, ref(g, vid))
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.audience).toMatchObject({ items: [{ key: g.B, name: 'Оля' }] })
    expect(f.target.amount).toBe(500)
  })

  it('ніхто, крім автора, не погодився: збір не створюється, голосування просто закривається', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'out' })
    closed(g)
    await expectCode(createVoteFund(deps, owner, ref(g, vid)), 'failed-precondition')
    expect(await readAll('fundraisers')).toEqual([])
    expect((await vote(g, vid)).fid).toBeNull()
  })

  it('сума менша за кількість учасників: збір неможливий', async () => {
    const g = await group()
    const { vid } = await propose(g, owner, { total: 2 })
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    await castVote(deps, ivan, { ...ref(g, vid), choice: 'in' })
    closed(g)
    await expectCode(createVoteFund(deps, owner, ref(g, vid)), 'failed-precondition')
  })

  it('створює лише автор', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    closed(g)
    await expectCode(createVoteFund(deps, olya, ref(g, vid)), 'permission-denied')
    await expectCode(createVoteFund(deps, outsider, ref(g, vid)), 'not-found')
  })

  it('повторний виклик повертає той самий збір і не створює другого', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    closed(g)
    const first = await createVoteFund(deps, owner, ref(g, vid))
    const again = await createVoteFund(deps, owner, ref(g, vid))
    expect(again).toEqual({ fid: first.fid, created: false })
    expect(await readAll('fundraisers')).toHaveLength(1)
    await expectCode(cancelVote(deps, owner, ref(g, vid)), 'failed-precondition')
  })

  it('склад збору фіксований: нові люди товариства до нього не потрапляють, збір не привʼязаний до товариства', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    closed(g)
    const { fid } = await createVoteFund(deps, owner, ref(g, vid))
    await addSocietyNames(deps, owner, { sid: g.sid, names: ['Пізній'] })
    const society = (await read<SocietyDoc>(`societies/${g.sid}`)) as SocietyDoc
    expect(society.attachments).toEqual([])
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.societyId ?? null).toBeNull()
    expect(f.audience).toMatchObject({ items: [{ key: g.B, name: 'Оля' }] })
  })

  it('журнал збору згадує голосування', async () => {
    const g = await group()
    const { vid } = await propose(g)
    await castVote(deps, olya, { ...ref(g, vid), choice: 'in' })
    closed(g)
    const { fid } = await createVoteFund(deps, owner, ref(g, vid))
    const journal = await readAll<{ action: string; summary: string }>(`fundraisers/${fid}/journal`)
    expect(journal).toEqual([expect.objectContaining({ action: 'fundraiser.create', summary: expect.stringContaining('за результатами голосування') })])
  })
})

describe('голосування у зборі зі списком', () => {
  async function listFund() {
    const { fid } = await createFundraiser(
      deps,
      owner,
      fundraiserInput({ audience: { kind: 'list', label: 'квартира', items: [{ name: 'Кв. 1' }, { name: 'Кв. 2' }, { name: 'Кв. 3' }] } }),
    )
    const f = (await readFundraiser(fid)) as FundraiserDoc
    const items = f.audience?.kind === 'list' ? f.audience.items : []
    // Оля вже приєдналась до збору й привʼязана до першої позиції.
    await deps.db.doc(`fundraisers/${fid}/members/olya`).set({
      uid: 'olya',
      ownerUid: 'owner',
      displayName: 'Оля',
      participant: { key: items[0]?.key, name: 'Кв. 1' },
      joinedAt: T0,
      viaPaymentId: null,
    })
    // Іван приєднався, але ще не привʼязаний до позиції: голосує організатор за нього вручну.
    await deps.db.doc(`fundraisers/${fid}/members/ivan`).set({ uid: 'ivan', ownerUid: 'owner', displayName: 'Іван', participant: null, joinedAt: T0, viaPaymentId: null })
    return { fid, items }
  }
  const proposeFund = (fid: string, patch: Record<string, unknown> = {}) =>
    createVote(deps, owner, { hostId: fid, title: 'Лавки', total: 3000, closesAt: T0 + HOUR, ...patch })
  const fundVote = async (fid: string, vid: string) => (await read<VoteDoc>(`fundraisers/${fid}/votes/${vid}`)) as VoteDoc

  it('склад - організатор і люди зі списку; акаунт мають лише приєднані й привʼязані', async () => {
    const { fid, items } = await listFund()
    await deps.db.doc('users/owner').set({ nick: 'Староста' }, { merge: true })
    const { vid } = await proposeFund(fid)
    const doc = await fundVote(fid, vid)
    expect(doc).toMatchObject({ host: { kind: 'fundraiser', id: fid }, hostTitle: 'Ремонт даху', authorKey: 'own', choices: { own: 'in' } })
    expect(doc.voters).toEqual([
      { key: 'own', name: 'Староста', uid: 'owner' },
      { key: items[0]?.key, name: 'Кв. 1', uid: 'olya' },
      { key: items[1]?.key, name: 'Кв. 2', uid: null },
      { key: items[2]?.key, name: 'Кв. 3', uid: null },
    ])
    expect([...doc.viewerUids].sort()).toEqual(['olya', 'owner'])
    expect(await inbox('olya')).toEqual([expect.objectContaining({ kind: 'vote.open', sid: fid, voteId: vid })])
    expect(await inbox('ivan')).toEqual([])
  })

  it('голосують приєднані; решту відмічає організатор; збір створюється на тих, хто погодився (без організатора)', async () => {
    const { fid, items } = await listFund()
    const { vid } = await proposeFund(fid)
    await castVote(deps, olya, { hostId: fid, vid, choice: 'in' })
    await markVote(deps, owner, { hostId: fid, vid, key: items[1]?.key as string, choice: 'in' })
    // Ivan не привʼязаний до позиції, тож він не серед тих, хто голосує.
    await expectCode(castVote(deps, ivan, { hostId: fid, vid, choice: 'in' }), 'not-found')
    deps.clock.t = T0 + HOUR
    const made = await createVoteFund(deps, owner, { hostId: fid, vid })
    const f = (await readFundraiser(made.fid)) as FundraiserDoc
    // 3000 між трьома (організатор, Кв. 1, Кв. 2): по 1000, збирають 2000.
    expect(f.target.amount).toBe(2000)
    expect(f.audience).toMatchObject({ items: [{ key: items[0]?.key, name: 'Кв. 1' }, { key: items[1]?.key, name: 'Кв. 2' }] })
    expect((await readAll<MemberDoc>(`fundraisers/${made.fid}/members`)).map((m) => m.uid)).toEqual(['olya'])
    expect((await fundVote(fid, vid)).fid).toBe(made.fid)
  })

  it('лише збір зі списком і лише його власник', async () => {
    const { fid } = await listFund()
    await expectCode(createVote(deps, olya, { hostId: fid, title: 'Лавки', total: 3000, closesAt: T0 + HOUR }), 'permission-denied')
    const plain = await createFundraiser(deps, owner, fundraiserInput())
    await expectCode(createVote(deps, owner, { hostId: plain.fid, title: 'Лавки', total: 3000, closesAt: T0 + HOUR }), 'failed-precondition')
    const range = await createFundraiser(deps, owner, fundraiserInput({ audience: { kind: 'range', label: 'квартира', min: 1, max: 5 } }))
    await expectCode(createVote(deps, owner, { hostId: range.fid, title: 'Лавки', total: 3000, closesAt: T0 + HOUR }), 'failed-precondition')
  })
})
