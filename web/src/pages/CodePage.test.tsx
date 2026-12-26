import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Сторінки підміняємо заглушками: тут перевіряється лише маршрутизація за першим символом коду.
vi.mock('./fundraiser/FundraiserPage', () => ({ FundraiserPage: ({ fid }: { fid: string }) => <div>збір:{fid}</div> }))
vi.mock('./collection/CollectionPage', () => ({ CollectionPage: ({ cid }: { cid: string }) => <div>колекція:{cid}</div> }))
vi.mock('./receipt/ReceiptPage', () => ({ ReceiptPage: ({ code }: { code: string }) => <div>чек:{code}</div> }))
vi.mock('./societies/SocietyPage', () => ({ SocietyPage: ({ sid }: { sid: string }) => <div>товариство:{sid}</div> }))

import { CodePage } from './CodePage'

afterEach(cleanup)

function at(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:code" element={<CodePage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('CodePage: тип сутності за першим символом коду', () => {
  it('0 - збір', () => {
    at('/0abcdefghijkl')
    expect(screen.getByText('збір:0abcdefghijkl')).toBeTruthy()
  })
  it('1 - колекція', () => {
    at('/1abcdefghijkl')
    expect(screen.getByText('колекція:1abcdefghijkl')).toBeTruthy()
  })
  it('2 - чек', () => {
    at('/2abcdefghijkl')
    expect(screen.getByText('чек:2abcdefghijkl')).toBeTruthy()
  })
  it('3 - товариство', () => {
    at('/3abcdefghijkl')
    expect(screen.getByText('товариство:3abcdefghijkl')).toBeTruthy()
  })
  it('усе інше - «не знайдено»', () => {
    at('/4abcdefghijkl')
    expect(screen.getByText('Сторінку не знайдено')).toBeTruthy()
  })
  it('код неправильної довжини - «не знайдено»', () => {
    at('/0abc')
    expect(screen.getByText('Сторінку не знайдено')).toBeTruthy()
  })
})
