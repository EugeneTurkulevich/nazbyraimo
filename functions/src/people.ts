import { MAX_PEOPLE_LISTS, peopleListDeleteSchema, peopleListSaveSchema, type PeopleListDoc, type PersonEntry } from '@zbyraika/shared'
import { fail, parse, rateLimit, type Actor, type Deps } from './core'

/** Ключ нової людини: `p` + 12 випадкових символів (≤ 24, не збігається з ключами `i<n>` ручних позицій). */
const newPersonKey = (deps: Deps): string => `p${deps.id('fundraiser').slice(1)}`

/**
 * Створює або оновлює збережений список людей адміна. Людям, що вже були у списку, ключі
 * зберігаються (перейменування не ламає ідентичність у зборах); нові - отримують ключ від
 * сервера, а ключі, яких у списку не було, ігноруються (щоб не підробити чужий ключ).
 */
export async function savePeopleList(deps: Deps, actor: Actor, raw: unknown): Promise<{ id: string }> {
  const input = parse(peopleListSaveSchema, raw)
  await rateLimit(deps, actor.uid, 'peopleListSave', 60, 3_600_000)
  const id = input.id ?? deps.db.collection('peopleLists').doc().id

  await deps.db.runTransaction(async (tx) => {
    const ref = deps.db.doc(`peopleLists/${id}`)
    const snap = await tx.get(ref)
    let previous: PeopleListDoc | null = null
    if (snap.exists) {
      previous = snap.data() as PeopleListDoc
      if (previous.ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваш список')
    } else {
      if (input.id) throw fail('not-found', 'Список не знайдено')
      const mine = await tx.get(deps.db.collection('peopleLists').where('ownerUid', '==', actor.uid).limit(MAX_PEOPLE_LISTS))
      if (mine.size >= MAX_PEOPLE_LISTS) throw fail('failed-precondition', `Не більше ${MAX_PEOPLE_LISTS} списків людей`)
    }

    const known = new Set(previous?.people.map((person) => person.key) ?? [])
    const used = new Set<string>()
    const people: PersonEntry[] = input.people.map((person) => {
      let key = person.key
      if (!key || !known.has(key) || used.has(key)) key = newPersonKey(deps)
      used.add(key)
      return { key, name: person.name }
    })

    const now = deps.now()
    const doc: PeopleListDoc = {
      id,
      ownerUid: actor.uid,
      title: input.title,
      people,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    }
    tx.set(ref, doc)
  })
  return { id }
}

/** Видаляє список. Збори, до яких його застосовано, зберігають власні копії позицій. */
export async function deletePeopleList(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { id } = parse(peopleListDeleteSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const ref = deps.db.doc(`peopleLists/${id}`)
    const snap = await tx.get(ref)
    if (!snap.exists) throw fail('not-found', 'Список не знайдено')
    if ((snap.data() as PeopleListDoc).ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваш список')
    tx.delete(ref)
  })
  return { ok: true }
}
