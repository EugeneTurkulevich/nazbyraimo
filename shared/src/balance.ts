/**
 * Облік спільних покупок у товаристві (`docs/ARCHITECTURE.md`, розділ 18): розподіл суми, граф боргів і автоматичний
 * взаємозалік. Чисті функції без доступу до бази: усе, що змінює гроші, спершу перевіряється тут.
 */

/** Борги між позиціями: `from>to` → сума в копійках (> 0). Пара зберігається в одному напрямку, тож взаємних боргів немає. */
export type Debts = Map<string, number>

export interface Edge {
  from: string
  to: string
  amount: number
}

export const edgeKey = (from: string, to: string): string => `${from}>${to}`

const parseEdgeKey = (key: string): [string, string] => {
  const at = key.indexOf('>')
  return [key.slice(0, at), key.slice(at + 1)]
}

export const debtBetween = (debts: Debts, from: string, to: string): number => debts.get(edgeKey(from, to)) ?? 0

/** Чистий борг пари: > 0 - `a` винен `b`, < 0 - `b` винен `a`. */
export const netBetween = (debts: Debts, a: string, b: string): number => debtBetween(debts, a, b) - debtBetween(debts, b, a)

function setDebt(debts: Debts, from: string, to: string, amount: number): void {
  if (amount > 0) debts.set(edgeKey(from, to), amount)
  else debts.delete(edgeKey(from, to))
}

/**
 * Додає борг `from → to`. Взаємний борг зараховується одразу (залишається різниця в одному напрямку).
 * Від'ємна сума зменшує борг `from → to` (і за потреби перевертає його).
 */
export function addDebt(debts: Debts, from: string, to: string, amount: number): void {
  if (!Number.isInteger(amount)) throw new Error('Сума боргу має бути цілою (копійки)')
  if (from === to || amount === 0) return
  if (amount < 0) {
    addDebt(debts, to, from, -amount)
    return
  }
  const reverse = debtBetween(debts, to, from)
  if (reverse >= amount) {
    setDebt(debts, to, from, reverse - amount)
    return
  }
  setDebt(debts, to, from, 0)
  setDebt(debts, from, to, debtBetween(debts, from, to) + amount - reverse)
}

export const edgesOf = (debts: Debts): Edge[] =>
  [...debts.entries()]
    .map(([key, amount]) => {
      const [from, to] = parseEdgeKey(key)
      return { from, to, amount }
    })
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0))

export function debtsFromEdges(edges: Edge[]): Debts {
  const debts: Debts = new Map()
  for (const edge of edges) addDebt(debts, edge.from, edge.to, edge.amount)
  return debts
}

/** Баланс кожної позиції: плюс - їй винні, мінус - вона винна. Незмінний при будь-якому взаємозаліку. */
export function balances(debts: Debts): Map<string, number> {
  const result = new Map<string, number>()
  for (const { from, to, amount } of edgesOf(debts)) {
    result.set(from, (result.get(from) ?? 0) - amount)
    result.set(to, (result.get(to) ?? 0) + amount)
  }
  return result
}

// ---------- Розподіл суми покупки ----------

/**
 * Порівну між вибраними: кожному `floor(сума / n)`, копійки, що не діляться, - платнику, якщо він серед вибраних
 * (рішення власника), інакше першим по одній копійці. `null`, якщо ділити нема на кого.
 */
export function splitEqual(total: number, keys: string[], payerKey: string): Record<string, number> | null {
  const unique = [...new Set(keys)]
  if (!Number.isInteger(total) || total <= 0 || unique.length === 0) return null
  const base = Math.floor(total / unique.length)
  const rest = total - base * unique.length
  const shares: Record<string, number> = {}
  for (const key of unique) shares[key] = base
  if (rest > 0) {
    if (unique.includes(payerKey)) shares[payerKey] = (shares[payerKey] ?? 0) + rest
    else for (let i = 0; i < rest; i++) shares[unique[i] as string] = (shares[unique[i] as string] ?? 0) + 1
  }
  return shares
}

/** Частки мають бути додатними цілими копійками й давати суму покупки. */
export function sharesValid(total: number, shares: Record<string, number>): boolean {
  const values = Object.values(shares)
  return values.length > 0 && values.every((v) => Number.isInteger(v) && v > 0) && values.reduce((sum, v) => sum + v, 0) === total
}

/** Борги покупки: кожен, хто не платник, винен платнику свою частку (частка платника боргу не створює). */
export function purchaseEdges(payerKey: string, shares: Record<string, number>): Edge[] {
  return Object.entries(shares)
    .filter(([key, amount]) => key !== payerKey && amount > 0)
    .map(([key, amount]) => ({ from: key, to: payerKey, amount }))
    .sort((a, b) => (a.from < b.from ? -1 : 1))
}

// ---------- Автоматичний взаємозалік ----------

/** Якийсь цикл серед боргів (список ребер у порядку обходу) або null. Порядок обходу детермінований. */
export function findCycle(debts: Debts): Edge[] | null {
  const out = new Map<string, string[]>()
  for (const { from, to } of edgesOf(debts)) {
    const list = out.get(from) ?? []
    list.push(to)
    out.set(from, list)
  }
  const done = new Set<string>()
  const onPath = new Map<string, number>()
  const path: string[] = []

  const visit = (node: string): string[] | null => {
    onPath.set(node, path.length)
    path.push(node)
    for (const next of out.get(node) ?? []) {
      const at = onPath.get(next)
      if (at !== undefined) return path.slice(at)
      if (done.has(next)) continue
      const found = visit(next)
      if (found) return found
    }
    path.pop()
    onPath.delete(node)
    done.add(node)
    return null
  }

  for (const start of [...out.keys()].sort()) {
    if (done.has(start)) continue
    const nodes = visit(start)
    if (nodes) return nodes.map((from, i) => ({ from, to: nodes[(i + 1) % nodes.length] as string, amount: debtBetween(debts, from, nodes[(i + 1) % nodes.length] as string) }))
  }
  return null
}

/**
 * Автоматично зводить борги: поки є цикл (у тому числі взаємний борг пари), усі його ребра зменшуються на найменший
 * борг у циклі. Баланс кожного лишається тим самим, змінюється лише набір пар. Ланцюжки (A → B → C) не скорочуються.
 * Змінює `debts` на місці й повертає, на скільки зменшено кожне ребро (для записів у реєстр).
 */
export function netCycles(debts: Debts): Edge[] {
  const reductions = new Map<string, number>()
  for (;;) {
    const cycle = findCycle(debts)
    if (!cycle) break
    const least = Math.min(...cycle.map((edge) => edge.amount))
    for (const edge of cycle) {
      setDebt(debts, edge.from, edge.to, edge.amount - least)
      reductions.set(edgeKey(edge.from, edge.to), (reductions.get(edgeKey(edge.from, edge.to)) ?? 0) + least)
    }
  }
  return edgesOf(new Map(reductions))
}

/**
 * Взаємозалік разом з обов'язками перед власниками зборів (розділ 18.5). `dues` - обов'язки учасників внести за збір
 * (ребра «учасник → власник збору»): вони не є боргами в реєстрі, але беруть участь у циклах нарівні з ними. Спершу
 * зменшується обов'язок (його покриває зарахування - внесок зі способом «з балансу»), потім борг. Змінює обидві мапи
 * на місці й повертає, на скільки зменшено реальні борги й обов'язки.
 */
export function netCyclesWithDues(debts: Debts, dues: Debts): { real: Edge[]; dues: Edge[] } {
  const total = (key: string) => (debts.get(key) ?? 0) + (dues.get(key) ?? 0)
  const graph: Debts = new Map()
  for (const key of new Set([...debts.keys(), ...dues.keys()])) graph.set(key, total(key))

  const real = new Map<string, number>()
  const covered = new Map<string, number>()
  for (;;) {
    const cycle = findCycle(graph)
    if (!cycle) break
    const least = Math.min(...cycle.map((edge) => edge.amount))
    for (const edge of cycle) {
      const key = edgeKey(edge.from, edge.to)
      const fromDues = Math.min(least, dues.get(key) ?? 0)
      const fromDebt = least - fromDues
      if (fromDues > 0) {
        setDebt(dues, edge.from, edge.to, (dues.get(key) ?? 0) - fromDues)
        covered.set(key, (covered.get(key) ?? 0) + fromDues)
      }
      if (fromDebt > 0) {
        setDebt(debts, edge.from, edge.to, (debts.get(key) ?? 0) - fromDebt)
        real.set(key, (real.get(key) ?? 0) + fromDebt)
      }
      setDebt(graph, edge.from, edge.to, edge.amount - least)
    }
  }
  return { real: edgesOf(real), dues: edgesOf(covered) }
}
