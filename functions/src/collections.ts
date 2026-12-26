import type { Transaction } from 'firebase-admin/firestore'
import {
  buildCard,
  collectionCreateSchema,
  collectionMembersSchema,
  collectionUpdateSchema,
  isId,
  type CollectionDoc,
  type FundraiserDoc,
} from '@zbyraika/shared'
import { LIMITS } from './config'
import {
  assertId,
  collectionRef,
  fail,
  fundraiserRef,
  parse,
  rateLimit,
  writeCollection,
  type Actor,
  type Deps,
} from './core'
import { assertNotShared } from './shared-fund'

export async function loadOwnedCollection(
  tx: Transaction,
  deps: Deps,
  cid: string,
  actor: Actor,
): Promise<CollectionDoc> {
  assertId(cid, 'collection')
  const snap = await tx.get(collectionRef(deps.db, cid))
  if (!snap.exists) throw fail('not-found', 'Колекцію не знайдено')
  const c = snap.data() as CollectionDoc
  if (c.ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваша колекція')
  return c
}

export async function createCollection(deps: Deps, actor: Actor, raw: unknown): Promise<{ cid: string }> {
  const input = parse(collectionCreateSchema, raw)
  await rateLimit(deps, actor.uid, 'collectionCreate', 30, 3_600_000)
  const now = deps.now()
  const cid = deps.id('collection')
  const c: CollectionDoc = {
    id: cid,
    ownerUid: actor.uid,
    title: input.title,
    description: input.description ?? '',
    coverUrl: input.coverUrl ?? null,
    showCombinedSum: input.showCombinedSum ?? false,
    fundraiserIds: [],
    cards: {},
    viewHash: '',
    createdAt: now,
    updatedAt: now,
  }
  await deps.db.runTransaction(async (tx) => {
    if ((await tx.get(collectionRef(deps.db, cid))).exists) throw fail('aborted', 'Спробуйте ще раз')
    writeCollection(tx, deps, c)
  })
  return { cid }
}

export async function updateCollection(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { cid, patch } = parse(collectionUpdateSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const c = await loadOwnedCollection(tx, deps, cid, actor)
    writeCollection(tx, deps, {
      ...c,
      title: patch.title ?? c.title,
      description: patch.description ?? c.description,
      coverUrl: patch.coverUrl !== undefined ? patch.coverUrl : c.coverUrl,
      showCombinedSum: patch.showCombinedSum ?? c.showCombinedSum,
    })
  })
  return { ok: true }
}

/**
 * Додає/прибирає збори. Додати можна будь-який незаблокований збір (за його кодом),
 * згода власника збору не потрібна. Картка містить лише те, що збір показує публічно.
 */
export async function setCollectionMembers(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<{ added: string[]; removed: string[] }> {
  const input = parse(collectionMembersSchema, raw)
  const add = [...new Set(input.add)]
  const remove = [...new Set(input.remove)]
  if (add.length > LIMITS.addToCollectionPerCall) {
    throw fail('invalid-argument', `За один раз можна додати не більше ${LIMITS.addToCollectionPerCall} зборів`)
  }
  for (const id of [...add, ...remove]) {
    if (!isId(id, 'fundraiser')) throw fail('invalid-argument', `Некоректний код збору: ${id}`)
  }

  const added: string[] = []
  const removed: string[] = []
  await deps.db.runTransaction(async (tx) => {
    added.length = 0
    removed.length = 0
    const c = await loadOwnedCollection(tx, deps, input.cid, actor)
    const ids = [...new Set([...add, ...remove])]
    const snaps = ids.length > 0 ? await tx.getAll(...ids.map((id) => fundraiserRef(deps.db, id))) : []
    const byId = new Map<string, FundraiserDoc>()
    snaps.forEach((snap, i) => {
      const id = ids[i]
      if (id && snap.exists) byId.set(id, snap.data() as FundraiserDoc)
    })

    const fundraiserIds = [...c.fundraiserIds]
    const cards = { ...c.cards }

    for (const id of remove) {
      const idx = fundraiserIds.indexOf(id)
      if (idx === -1) continue
      fundraiserIds.splice(idx, 1)
      delete cards[id]
      removed.push(id)
      const f = byId.get(id)
      if (f) tx.update(fundraiserRef(deps.db, id), { inCollections: f.inCollections.filter((x) => x !== c.id) })
    }

    for (const id of add) {
      if (fundraiserIds.includes(id)) continue
      const f = byId.get(id)
      if (!f) throw fail('not-found', `Збір ${id} не знайдено`)
      if (f.status === 'blocked' || f.status === 'deleted') throw fail('failed-precondition', `Збір ${id} недоступний`)
      assertNotShared(f, 'не входить у колекції: його бачать лише учасники товариства')
      // Колекція з банкою розподіляє її між зборами, тож чужі збори в ній неприпустимі.
      if ((c.jars ?? []).length > 0 && f.ownerUid !== c.ownerUid) {
        throw fail('failed-precondition', 'До колекції з банкою можна додавати лише власні збори')
      }
      if (fundraiserIds.length >= LIMITS.collectionMembers) {
        throw fail('failed-precondition', `У колекції не більше ${LIMITS.collectionMembers} зборів`)
      }
      if (f.inCollections.length >= LIMITS.collectionsPerFundraiser) {
        throw fail('failed-precondition', `Збір ${id} уже входить у максимальну кількість колекцій`)
      }
      fundraiserIds.push(id)
      cards[id] = buildCard(f)
      added.push(id)
      tx.update(fundraiserRef(deps.db, id), { inCollections: [...f.inCollections, c.id] })
    }

    writeCollection(tx, deps, { ...c, fundraiserIds, cards })
  })
  return { added, removed }
}
