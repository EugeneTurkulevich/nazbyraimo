import { beforeEach, describe, expect, it } from 'vitest'
import type { PeopleListDoc } from '@zbyraika/shared'
import { deletePeopleList, savePeopleList } from '../../src/people'
import { clearDb, makeDeps, owner, read, stranger, type TestDeps } from './helpers'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

const code = (error: unknown) => (error as { code?: string }).code

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect(code(error)).toBe(expected)
}

const load = async (id: string) => (await read<PeopleListDoc>(`peopleLists/${id}`)) as PeopleListDoc

describe('списки людей', () => {
  it('створює список: кожна людина отримує унікальний ключ', async () => {
    const { id } = await savePeopleList(deps, owner, { title: 'Колеги', people: [{ name: 'Оля' }, { name: 'Іван' }, { name: 'Оля' }] })
    const list = await load(id)
    expect(list).toMatchObject({ ownerUid: owner.uid, title: 'Колеги' })
    expect(list.people.map((p) => p.name)).toEqual(['Оля', 'Іван', 'Оля'])
    expect(new Set(list.people.map((p) => p.key)).size).toBe(3)
    expect(list.people.every((p) => /^p[a-z0-9]{12}$/.test(p.key))).toBe(true)
  })

  it('оновлення зберігає ключі наявних людей, у тому числі після перейменування', async () => {
    const { id } = await savePeopleList(deps, owner, { title: 'Колеги', people: [{ name: 'Оля' }, { name: 'Іван' }] })
    const before = await load(id)
    const [olya, ivan] = before.people
    await savePeopleList(deps, owner, {
      id,
      title: 'Команда',
      people: [{ key: olya?.key, name: 'Олена' }, { key: ivan?.key, name: 'Іван' }, { name: 'Марта' }],
    })
    const after = await load(id)
    expect(after.title).toBe('Команда')
    expect(after.people.map((p) => p.name)).toEqual(['Олена', 'Іван', 'Марта'])
    expect(after.people[0]?.key).toBe(olya?.key)
    expect(after.people[1]?.key).toBe(ivan?.key)
    expect(after.createdAt).toBe(before.createdAt)
  })

  it('підроблений чи повторений ключ замінюється новим', async () => {
    const { id } = await savePeopleList(deps, owner, { title: 'Колеги', people: [{ name: 'Оля' }] })
    const olya = (await load(id)).people[0]!
    await savePeopleList(deps, owner, {
      id,
      title: 'Колеги',
      people: [{ key: olya.key, name: 'Оля' }, { key: olya.key, name: 'Двійник' }, { key: 'forged', name: 'Хтось' }],
    })
    const people = (await load(id)).people
    expect(people[0]?.key).toBe(olya.key)
    expect(people[1]?.key).not.toBe(olya.key)
    expect(people[2]?.key).not.toBe('forged')
    expect(new Set(people.map((p) => p.key)).size).toBe(3)
  })

  it('чужий список не змінити й не видалити, неіснуючий - not-found', async () => {
    const { id } = await savePeopleList(deps, owner, { title: 'Колеги', people: [] })
    await expectCode(savePeopleList(deps, stranger, { id, title: 'Хак', people: [] }), 'permission-denied')
    await expectCode(deletePeopleList(deps, stranger, { id }), 'permission-denied')
    await expectCode(savePeopleList(deps, owner, { id: 'nope', title: 'X', people: [] }), 'not-found')
    await expectCode(deletePeopleList(deps, owner, { id: 'nope' }), 'not-found')
  })

  it('видалення прибирає список', async () => {
    const { id } = await savePeopleList(deps, owner, { title: 'Колеги', people: [{ name: 'Оля' }] })
    await deletePeopleList(deps, owner, { id })
    expect(await read<PeopleListDoc>(`peopleLists/${id}`)).toBeUndefined()
  })

  it('не більше 20 списків на адміна, а в інших адмінів - свої 20', async () => {
    for (let i = 0; i < 20; i++) await savePeopleList(deps, owner, { title: `Список ${i}`, people: [] })
    await expectCode(savePeopleList(deps, owner, { title: 'Зайвий', people: [] }), 'failed-precondition')
    await savePeopleList(deps, stranger, { title: 'Свій', people: [] })
  })

  it('некоректні дані відхиляються', async () => {
    await expectCode(savePeopleList(deps, owner, { title: '  ', people: [] }), 'invalid-argument')
    await expectCode(savePeopleList(deps, owner, { title: 'X', people: [{ name: ' ' }] }), 'invalid-argument')
  })
})
