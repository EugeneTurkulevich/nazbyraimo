import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AnimatedNumber } from './Numbers'

afterEach(cleanup)

describe('AnimatedNumber з prefers-reduced-motion', () => {
  it('одразу показує значення без анімації', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })
    render(<AnimatedNumber value={120} />)
    expect(screen.getByText('120')).toBeTruthy()
  })
})
