import { coverZone, shareHint } from '@zbyraika/shared'
import { Icon } from './Icon'
import { AnimatedMoney } from './Numbers'

interface CoverStatusProps {
  /** Баланс «на рахунку» (зібране мінус витрати), може бути від'ємним. */
  balance: number
  /** Запас під плани (0, коли його немає або читач не бачить планів: тоді рахуємо лише до нуля). */
  reserve: number
  /** Кількість позицій словника для орієнтира «по стільки з кожної»; null - орієнтира немає. */
  audienceSize: number | null
}

/**
 * Режими покриття витрат: скільки докинути, щоб вийти на нуль (чи до запасу під плани),
 * і необов'язковий орієнтир на позицію. Орієнтир - лише підказка, скільки внести, вирішує кожен сам.
 */
export function CoverStatus({ balance, reserve, audienceSize }: CoverStatusProps) {
  const target = reserve
  const need = Math.max(0, target - balance)
  const zone = coverZone(balance, target)
  const hint = audienceSize ? shareHint(need, audienceSize) : null

  return (
    <div className="hero-sub stack" style={{ gap: 6 }}>
      {zone === 'ok' ? (
        <span className="hero-chip" style={{ alignSelf: 'flex-start' }}>
          <Icon name="check" size={14} /> {target > 0 ? 'Запас під плани є' : 'Витрати покрито'}
        </span>
      ) : (
        <span className="hero-chip warn" style={{ alignSelf: 'flex-start' }}>
          <Icon name="alert" size={14} /> {zone === 'negative' ? 'Потрібно докинути' : 'Не вистачає до запасу'} <AnimatedMoney value={need} />
        </span>
      )}
      {target > 0 && (
        <span>
          Запас під плани: <AnimatedMoney value={target} />
        </span>
      )}
      {hint !== null && (
        <span>
          Орієнтир: ≈ <AnimatedMoney value={hint} /> з кожного. Скільки внести, вирішуєте самі.
        </span>
      )}
    </div>
  )
}
