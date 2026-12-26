import { afterEach, vi } from 'vitest'

// jsdom не має matchMedia, а motion використовує його для prefers-reduced-motion.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }),
})
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo

afterEach(() => {
  document.body.innerHTML = ''
})
