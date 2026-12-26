import { useMemo } from 'react'
import { forecast, formatUah, type ForecastInput } from '@zbyraika/shared'
import { formatDate } from '../lib/format'
import { Banner, Chip } from './Feedback'

/** Прогноз «чи вистачить грошей на плани» за внесками за періодами. Лише підказка, без жодних обов'язків. */
export function ForecastCard(input: ForecastInput) {
  const { schedule, participants, plans, balance, now } = input
  const result = useMemo(() => forecast({ schedule, participants, plans, balance, now }), [schedule, participants, plans, balance, now])
  if (plans.length === 0 || participants.length === 0) return null

  return (
    <section className="card stack">
      <h2>Прогноз за планами</h2>
      {result.shortfall === 0 ? (
        <>
          <Chip tone="success" icon="check">
            За планами грошей вистачає
          </Chip>
          <p className="muted small">Враховано очікувані внески за періодами та заплановані витрати (за верхніми межами сум).</p>
        </>
      ) : (
        <>
          <Banner tone="warning" icon="alert">
            Може не вистачити <strong className="num">{formatUah(result.shortfall)}</strong>
            {result.firstShortfallAt !== null ? `, уже до ${formatDate(result.firstShortfallAt)}` : ''}
          </Banner>
          {result.suggestedExtra !== null && (
            <p>
              Щоб вистачило, достатньо докинути ≈ <strong className="num">{formatUah(result.suggestedExtra)}</strong> з кожного за кожен період. Це орієнтир, а не обов’язок.
            </p>
          )}
          <p className="muted small">Внески за період вважаємо отриманими до його завершення, прострочені борги не враховуємо.</p>
        </>
      )}
    </section>
  )
}
