import { formatUah, percentOf } from './money'
import { progressAmount } from './progress'
import type { FundraiserDoc } from './types'

/**
 * У шаблоні Telegram дозволені лише ці плейсхолдери й довільний текст.
 * Жодних персональних даних: імен, квартир, відділів.
 */
export const TEMPLATE_VARS = ['amount', 'target', 'collected', 'percent', 'remaining', 'title'] as const
export type TemplateVar = (typeof TEMPLATE_VARS)[number]

export const DEFAULT_TEMPLATE = 'Нове поповнення: {amount}. Зібрано {collected} з {target} ({percent}).'
export const MAX_TEMPLATE_LENGTH = 500

const PLACEHOLDER = /\{([^{}]*)\}/g

/** Імена плейсхолдерів, яких немає у списку дозволених. */
export function findUnknownPlaceholders(template: string): string[] {
  const unknown = new Set<string>()
  for (const match of template.matchAll(PLACEHOLDER)) {
    const name = match[1] ?? ''
    if (!(TEMPLATE_VARS as readonly string[]).includes(name)) unknown.add(name)
  }
  return [...unknown]
}

export function renderTemplate(template: string, vars: Partial<Record<TemplateVar, string>>): string {
  return template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = (vars as Record<string, string | undefined>)[name]
    return value ?? whole
  })
}

/** Значення плейсхолдерів для події «нове поповнення». */
export function telegramVars(
  f: Pick<FundraiserDoc, 'title' | 'target' | 'totals'>,
  amount: number,
): Record<TemplateVar, string> {
  const collected = Math.max(0, progressAmount(f))
  const target = f.target.amount
  const percent = percentOf(collected, target)
  return {
    amount: formatUah(amount),
    collected: formatUah(collected),
    target: target === null ? 'без цілі' : formatUah(target),
    percent: percent === null ? '-' : `${Math.round(percent)}%`,
    remaining: target === null ? '-' : formatUah(Math.max(0, target - collected)),
    title: f.title,
  }
}
