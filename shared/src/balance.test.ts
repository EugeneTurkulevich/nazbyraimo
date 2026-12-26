import { describe, expect, it } from 'vitest'
import { addDebt, balances, debtBetween, debtsFromEdges, edgesOf, findCycle, netBetween, netCycles, netCyclesWithDues, purchaseEdges, sharesValid, splitEqual, type Debts } from './balance'

const sum = (shares: Record<string, number>) => Object.values(shares).reduce((a, b) => a + b, 0)

describe('розподіл суми', () => {
  it('порівну: залишок копійок - платнику, якщо він серед вибраних', () => {
    expect(splitEqual(1000, ['a', 'b', 'c'], 'a')).toEqual({ a: 334, b: 333, c: 333 })
    expect(splitEqual(900, ['a', 'b', 'c'], 'b')).toEqual({ a: 300, b: 300, c: 300 })
    expect(splitEqual(1001, ['p', 'b'], 'p')).toEqual({ p: 501, b: 500 })
  })

  it('платник не серед вибраних: залишок по копійці перших', () => {
    const shares = splitEqual(1000, ['a', 'b', 'c'], 'p')
    expect(shares).toEqual({ a: 334, b: 333, c: 333 })
    expect(sum(shares ?? {})).toBe(1000)
    expect(splitEqual(1, ['a', 'b'], 'p')).toEqual({ a: 1, b: 0 })
  })

  it('нічого ділити: порожній список, нульова чи дробова сума', () => {
    expect(splitEqual(1000, [], 'a')).toBeNull()
    expect(splitEqual(0, ['a'], 'a')).toBeNull()
    expect(splitEqual(10.5, ['a'], 'a')).toBeNull()
  })

  it('однакові ключі враховуються раз', () => {
    expect(splitEqual(1000, ['a', 'a', 'b'], 'a')).toEqual({ a: 500, b: 500 })
  })

  it('перевірка часток: додатні цілі, сума збігається', () => {
    expect(sharesValid(1000, { a: 600, b: 400 })).toBe(true)
    expect(sharesValid(1000, { a: 600, b: 300 })).toBe(false)
    expect(sharesValid(1000, { a: 1000, b: 0 })).toBe(false)
    expect(sharesValid(1000, { a: 500.5, b: 499.5 })).toBe(false)
    expect(sharesValid(1000, {})).toBe(false)
  })

  it('борги покупки: усі, крім платника; частка платника боргу не створює', () => {
    expect(purchaseEdges('p', { p: 400, a: 300, b: 300 })).toEqual([
      { from: 'a', to: 'p', amount: 300 },
      { from: 'b', to: 'p', amount: 300 },
    ])
  })
})

describe('граф боргів', () => {
  it('взаємні борги зараховуються одразу: лишається різниця в одному напрямку', () => {
    const debts: Debts = new Map()
    addDebt(debts, 'a', 'b', 100)
    addDebt(debts, 'b', 'a', 30)
    expect(edgesOf(debts)).toEqual([{ from: 'a', to: 'b', amount: 70 }])
    addDebt(debts, 'b', 'a', 70)
    expect(debts.size).toBe(0)
    addDebt(debts, 'b', 'a', 50)
    expect(edgesOf(debts)).toEqual([{ from: 'b', to: 'a', amount: 50 }])
    expect(netBetween(debts, 'a', 'b')).toBe(-50)
  })

  it('від’ємна сума зменшує борг, а за межею - перевертає його', () => {
    const debts: Debts = new Map()
    addDebt(debts, 'a', 'b', 100)
    addDebt(debts, 'a', 'b', -40)
    expect(debtBetween(debts, 'a', 'b')).toBe(60)
    addDebt(debts, 'a', 'b', -100)
    expect(edgesOf(debts)).toEqual([{ from: 'b', to: 'a', amount: 40 }])
  })

  it('борг самому собі й нульова сума ігноруються; дробова - помилка', () => {
    const debts: Debts = new Map()
    addDebt(debts, 'a', 'a', 100)
    addDebt(debts, 'a', 'b', 0)
    expect(debts.size).toBe(0)
    expect(() => addDebt(debts, 'a', 'b', 1.5)).toThrow()
  })

  it('баланс: плюс - винні їй, мінус - вона винна', () => {
    const debts = debtsFromEdges([{ from: 'a', to: 'b', amount: 100 }, { from: 'c', to: 'b', amount: 50 }, { from: 'b', to: 'a', amount: 20 }])
    expect(Object.fromEntries(balances(debts))).toEqual({ a: -80, b: 130, c: -50 })
  })
})

describe('автоматичний взаємозалік', () => {
  it('цикл A → B → C → A: усі три борги зменшуються на найменший (приклад власника)', () => {
    const debts = debtsFromEdges([{ from: 'a', to: 'b', amount: 100 }, { from: 'b', to: 'c', amount: 100 }, { from: 'c', to: 'a', amount: 100 }])
    const reductions = netCycles(debts)
    expect(debts.size).toBe(0)
    expect(reductions).toEqual([
      { from: 'a', to: 'b', amount: 100 },
      { from: 'b', to: 'c', amount: 100 },
      { from: 'c', to: 'a', amount: 100 },
    ])
  })

  it('різні суми: ребра зменшуються на мінімум, залишок лишається', () => {
    const debts = debtsFromEdges([{ from: 'a', to: 'b', amount: 100 }, { from: 'b', to: 'c', amount: 50 }, { from: 'c', to: 'a', amount: 70 }])
    const before = balances(debts)
    netCycles(debts)
    expect(edgesOf(debts)).toEqual([
      { from: 'a', to: 'b', amount: 50 },
      { from: 'c', to: 'a', amount: 20 },
    ])
    expect(Object.fromEntries(balances(debts))).toEqual(Object.fromEntries(before))
  })

  it('ланцюжок A → B → C не скорочується в A → C', () => {
    const debts = debtsFromEdges([{ from: 'a', to: 'b', amount: 100 }, { from: 'b', to: 'c', amount: 100 }])
    expect(netCycles(debts)).toEqual([])
    expect(edgesOf(debts)).toEqual([{ from: 'a', to: 'b', amount: 100 }, { from: 'b', to: 'c', amount: 100 }])
  })

  it('довгий цикл і додаткові ребра: цикл зникає, решта лишається', () => {
    const debts = debtsFromEdges([
      { from: 'a', to: 'b', amount: 30 },
      { from: 'b', to: 'c', amount: 30 },
      { from: 'c', to: 'd', amount: 30 },
      { from: 'd', to: 'a', amount: 30 },
      { from: 'a', to: 'e', amount: 15 },
    ])
    netCycles(debts)
    expect(edgesOf(debts)).toEqual([{ from: 'a', to: 'e', amount: 15 }])
  })

  it('без циклів нічого не змінюється', () => {
    const debts = debtsFromEdges([{ from: 'a', to: 'b', amount: 10 }, { from: 'a', to: 'c', amount: 10 }, { from: 'b', to: 'c', amount: 10 }])
    expect(findCycle(debts)).toBeNull()
    expect(netCycles(debts)).toEqual([])
  })

  it('випадкові графи: баланс незмінний, циклів і взаємних пар немає, суми цілі', () => {
    let seed = 12345
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    for (let round = 0; round < 200; round++) {
      const people = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].slice(0, 3 + random(5))
      const debts: Debts = new Map()
      for (let i = 0; i < 4 + random(25); i++) {
        const from = people[random(people.length)] as string
        const to = people[random(people.length)] as string
        addDebt(debts, from, to, 1 + random(500))
      }
      const before = balances(debts)
      netCycles(debts)
      const after = balances(debts)
      for (const person of people) expect(after.get(person) ?? 0).toBe(before.get(person) ?? 0)
      expect(findCycle(debts)).toBeNull()
      for (const { from, to, amount } of edgesOf(debts)) {
        expect(Number.isInteger(amount) && amount > 0).toBe(true)
        expect(debtBetween(debts, to, from)).toBe(0)
      }
    }
  })
})

describe('взаємозалік з обовʼязками перед власниками зборів', () => {
  const mapOf = (edges: { from: string; to: string; amount: number }[]): Debts => new Map(edges.map((e) => [`${e.from}>${e.to}`, e.amount]))

  it('цикл через обовʼязок: покритий обовʼязок і зменшений борг', () => {
    // m винна власниці o внесок 100 (обовʼязок); o винна x 100; x винен m 100: цикл m → o → x → m.
    const debts = debtsFromEdges([{ from: 'o', to: 'x', amount: 100 }, { from: 'x', to: 'm', amount: 100 }])
    const dues = mapOf([{ from: 'm', to: 'o', amount: 100 }])
    const result = netCyclesWithDues(debts, dues)
    expect(result.dues).toEqual([{ from: 'm', to: 'o', amount: 100 }])
    expect(result.real).toEqual([{ from: 'o', to: 'x', amount: 100 }, { from: 'x', to: 'm', amount: 100 }])
    expect(debts.size).toBe(0)
    expect(dues.size).toBe(0)
  })

  it('пара: власниця збору винна учасниці, учасниця має внести - зараховується мінімум', () => {
    const debts = debtsFromEdges([{ from: 'o', to: 'm', amount: 60 }])
    const dues = mapOf([{ from: 'm', to: 'o', amount: 100 }])
    const result = netCyclesWithDues(debts, dues)
    expect(result.dues).toEqual([{ from: 'm', to: 'o', amount: 60 }])
    expect(result.real).toEqual([{ from: 'o', to: 'm', amount: 60 }])
    expect(edgesOf(debts)).toEqual([])
    expect(edgesOf(dues)).toEqual([{ from: 'm', to: 'o', amount: 40 }])
  })

  it('на одному ребрі і борг, і обовʼязок: спершу покривається обовʼязок', () => {
    // m → o: борг 30 + обовʼязок 50 (разом 80); цикл m → o → x → m обмежений ребрами по 40.
    const debts = debtsFromEdges([{ from: 'm', to: 'o', amount: 30 }, { from: 'o', to: 'x', amount: 40 }, { from: 'x', to: 'm', amount: 40 }])
    const dues = mapOf([{ from: 'm', to: 'o', amount: 50 }])
    const result = netCyclesWithDues(debts, dues)
    expect(result.dues).toEqual([{ from: 'm', to: 'o', amount: 40 }])
    expect(result.real).toEqual([{ from: 'o', to: 'x', amount: 40 }, { from: 'x', to: 'm', amount: 40 }])
    expect(edgesOf(dues)).toEqual([{ from: 'm', to: 'o', amount: 10 }])
    expect(edgesOf(debts)).toEqual([{ from: 'm', to: 'o', amount: 30 }])
  })

  it('без циклів нічого не змінюється; обовʼязки без зустрічних боргів лишаються', () => {
    const debts = debtsFromEdges([{ from: 'a', to: 'b', amount: 10 }])
    const dues = mapOf([{ from: 'm', to: 'o', amount: 100 }])
    expect(netCyclesWithDues(debts, dues)).toEqual({ real: [], dues: [] })
    expect(edgesOf(dues)).toEqual([{ from: 'm', to: 'o', amount: 100 }])
  })

  it('баланс (борги + обовʼязки) не змінюється', () => {
    const debts = debtsFromEdges([{ from: 'o', to: 'x', amount: 70 }, { from: 'x', to: 'm', amount: 90 }, { from: 'o', to: 'k', amount: 5 }])
    const dues = mapOf([{ from: 'm', to: 'o', amount: 100 }])
    const sumOf = () => {
      const total = balances(debts)
      for (const [key, amount] of dues) {
        const [from, to] = key.split('>') as [string, string]
        total.set(from, (total.get(from) ?? 0) - amount)
        total.set(to, (total.get(to) ?? 0) + amount)
      }
      return Object.fromEntries([...total].sort())
    }
    const before = sumOf()
    netCyclesWithDues(debts, dues)
    expect(sumOf()).toEqual(before)
  })
})
