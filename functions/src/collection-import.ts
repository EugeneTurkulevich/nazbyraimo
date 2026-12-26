import { logger } from 'firebase-functions/logger'
import type { CollectionBankItemDoc, CollectionDoc, JarConfig } from '@zbyraika/shared'
import { LIMITS } from './config'
import { collectionRef, writeCollection, type Deps } from './core'
import type { ActiveJarDoc, MonoTx } from './bank'

/**
 * Імпортує операції банки колекції як «нерозібране»: окремий документ на операцію, без платежів у зборах.
 * Розподіл між зборами робить власник (`bankAllocate`). Повертає, скільки нових операцій записано.
 */
export async function importCollectionItems(
  deps: Deps,
  jar: ActiveJarDoc,
  items: MonoTx[],
): Promise<{ imported: number; incomeAmounts: number[] }> {
  const cid = jar.cid
  if (!cid) return { imported: 0, incomeAmounts: [] }
  const sorted = [...items].sort((a, b) => a.time - b.time)
  let imported = 0
  const incomeAmounts: number[] = []

  for (let offset = 0; offset < sorted.length; offset += LIMITS.bankItemsPerTransaction) {
    const chunk = sorted.slice(offset, offset + LIMITS.bankItemsPerTransaction)
    const result = await deps.db.runTransaction(async (tx) => {
      const cSnap = await tx.get(collectionRef(deps.db, cid))
      if (!cSnap.exists) return { count: 0, incomes: [] as number[] }
      const c = cSnap.data() as CollectionDoc
      const refs = chunk.map((t) => deps.db.doc(`collections/${cid}/bankItems/${jar.jarId}_${t.id}`))
      const existing = await tx.getAll(...refs)

      const now = deps.now()
      const incomes: number[] = []
      let count = 0
      chunk.forEach((t, i) => {
        const ref = refs[i]
        if (!ref || existing[i]?.exists) return
        if (!Number.isFinite(t.amount) || t.amount === 0 || !Number.isFinite(t.time)) return
        const item: CollectionBankItemDoc = {
          id: `${jar.jarId}_${t.id}`,
          ownerUid: c.ownerUid,
          cid,
          jarId: jar.jarId,
          txId: t.id,
          amount: t.amount,
          time: t.time * 1000,
          description: t.description,
          comment: t.comment ?? '',
          state: 'unallocated',
          allocation: null,
          createdAt: now,
          updatedAt: now,
        }
        tx.set(ref, item)
        if (t.amount > 0) incomes.push(t.amount)
        count++
      })
      if (count > 0) writeCollection(tx, deps, { ...c, pending: (c.pending ?? 0) + count })
      return { count, incomes }
    })
    imported += result.count
    incomeAmounts.push(...result.incomes)
  }
  return { imported, incomeAmounts }
}

/** Позначає помилку банки колекції в її налаштуваннях (щоб власник побачив причину). */
export async function flagCollectionJarError(deps: Deps, jar: ActiveJarDoc, error: JarConfig['error']): Promise<void> {
  const cid = jar.cid
  if (!cid) return
  try {
    await deps.db.runTransaction(async (tx) => {
      const snap = await tx.get(collectionRef(deps.db, cid))
      if (!snap.exists) return
      const c = snap.data() as CollectionDoc
      const jars = (c.jars ?? []).map((j) => (j.jarId === jar.jarId ? { ...j, error } : j))
      if (jars.every((j, i) => j.error === (c.jars ?? [])[i]?.error)) return
      writeCollection(tx, deps, { ...c, jars })
    })
  } catch (e) {
    logger.error('flagCollectionJarError failed', { cid, error: String(e) })
  }
}
