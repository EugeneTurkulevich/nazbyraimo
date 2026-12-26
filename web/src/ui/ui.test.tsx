import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmButton } from './Button'
import { MoneyField, Segmented, Switch } from './Inputs'
import { AnimatedNumber } from './Numbers'
import { useState } from 'react'

afterEach(cleanup)

function reduceMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: reduce && query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  })
}

// Примітка: motion запамʼятовує prefers-reduced-motion один раз на модуль,
// тому перевірка зі зменшеним рухом лежить в окремому файлі (numbers.reduced.test.tsx).
describe('AnimatedNumber', () => {
  it('інакше докручує від 0 до значення', async () => {
    reduceMotion(false)
    const { container } = render(<AnimatedNumber value={120} duration={0.3} />)
    const node = container.querySelector('span') as HTMLSpanElement
    expect(node.textContent).toBe('0')
    await waitFor(() => expect(node.textContent).toBe('120'), { timeout: 3000 })
  })

  it('при зміні значення докручує до нового', async () => {
    reduceMotion(false)
    const { container, rerender } = render(<AnimatedNumber value={10} duration={0.2} />)
    const node = container.querySelector('span') as HTMLSpanElement
    await waitFor(() => expect(node.textContent).toBe('10'), { timeout: 3000 })
    rerender(<AnimatedNumber value={50} duration={0.2} />)
    await waitFor(() => expect(node.textContent).toBe('50'), { timeout: 3000 })
  })
})

describe('ConfirmButton', () => {
  it('виконує дію лише з другого дотику', () => {
    reduceMotion(true)
    const onConfirm = vi.fn()
    render(<ConfirmButton label="Видалити" onConfirm={onConfirm} />)
    fireEvent.click(screen.getByRole('button', { name: 'Видалити' }))
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Точно/ }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('через 3 секунди «розряджається»', () => {
    reduceMotion(true)
    vi.useFakeTimers()
    try {
      const onConfirm = vi.fn()
      render(<ConfirmButton label="Видалити" onConfirm={onConfirm} />)
      fireEvent.click(screen.getByRole('button', { name: 'Видалити' }))
      expect(screen.getByRole('button', { name: /Точно/ })).toBeTruthy()
      act(() => {
        vi.advanceTimersByTime(3100)
      })
      expect(screen.getByRole('button', { name: 'Видалити' })).toBeTruthy()
      expect(onConfirm).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Segmented і Switch', () => {
  it('Segmented викликає onChange і позначає вибране', () => {
    reduceMotion(true)
    const onChange = vi.fn()
    render(<Segmented label="Спосіб" value="cash" options={[{ value: 'cash', label: 'Готівка' }, { value: 'noncash', label: 'Безготівка' }]} onChange={onChange} />)
    expect(screen.getByRole('button', { name: 'Готівка' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Безготівка' }))
    expect(onChange).toHaveBeenCalledWith('noncash')
  })

  it('Switch перемикається', () => {
    reduceMotion(true)
    const onChange = vi.fn()
    render(<Switch checked={false} onChange={onChange} label="Є дедлайн" />)
    const toggle = screen.getByRole('switch', { name: 'Є дедлайн' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith(true)
  })
})

describe('MoneyField', () => {
  function Harness() {
    const [value, setValue] = useState('')
    return <MoneyField label="Сума" value={value} onChange={setValue} />
  }

  it('пропускає цифри, кому/крапку і не більше двох знаків після коми', () => {
    reduceMotion(true)
    render(<Harness />)
    const input = screen.getByLabelText('Сума') as HTMLInputElement
    fireEvent.change(input, { target: { value: '12abc' } })
    expect(input.value).toBe('12')
    fireEvent.change(input, { target: { value: '12,5' } })
    expect(input.value).toBe('12,5')
    fireEvent.change(input, { target: { value: '12,567' } })
    expect(input.value).toBe('12,5')
    // Мінус відкидається, лишається число.
    fireEvent.change(input, { target: { value: '-5' } })
    expect(input.value).toBe('5')
  })
})
