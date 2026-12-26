// GCLOUD_PROJECT задається у vitest.config.ts (окремий проєкт, щоб не перетинатися
// з rules.test.ts, який чистить demo-zbyraika).
import { vi } from 'vitest'
import { generateId, type FundraiserDoc, type FundraiserView } from '@zbyraika/shared'
import { db } from '../../src/admin'
import type { Actor, Deps } from '../../src/core'

export const PROJECT = 'demo-zbyraika-svc'
export const KEY = Buffer.alloc(32, 7).toString('base64')

export const owner: Actor = { uid: 'owner', displayName: 'Власник' }
export const stranger: Actor = { uid: 'stranger', displayName: 'Стороння' }
export const member: Actor = { uid: 'member', displayName: 'Сусід' }
export const superAdmin: Actor = { uid: 'root', displayName: 'Root', isSuperAdmin: true }

export const T0 = Date.UTC(2026, 9, 13, 12, 0, 0)

export type FetchHandler = (url: string, init: RequestInit | undefined) => unknown

export interface TestDeps extends Deps {
  clock: { t: number }
  fetchMock: ReturnType<typeof vi.fn>
  authMock: {
    updateUser: ReturnType<typeof vi.fn>
    revokeRefreshTokens: ReturnType<typeof vi.fn>
    getUserByEmail: ReturnType<typeof vi.fn>
    getUser: ReturnType<typeof vi.fn>
    listUsers: ReturnType<typeof vi.fn>
  }
}

/** Мок fetch: відповідає за першою підстрічкою URL, що збіглась. */
export function mockFetch(routes: Record<string, FetchHandler>) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    for (const [needle, handler] of Object.entries(routes)) {
      if (url.includes(needle)) {
        const result = handler(url, init)
        if (result instanceof Response) return result
        return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
      }
    }
    return new Response(JSON.stringify({ error: 'no route', url }), { status: 404 })
  })
}

export function makeDeps(routes: Record<string, FetchHandler> = {}): TestDeps {
  const clock = { t: T0 }
  const fetchMock = mockFetch(routes)
  const authMock = {
    updateUser: vi.fn(async () => ({})),
    revokeRefreshTokens: vi.fn(async () => undefined),
    // За замовчуванням акаунтів із таким email немає; тести підставляють свій.
    getUserByEmail: vi.fn(async (): Promise<{ uid: string; emailVerified: boolean }> => {
      throw Object.assign(new Error('not found'), { code: 'auth/user-not-found' })
    }),
    // За замовчуванням акаунт існує без прав адміністратора; тести підставляють свої записи.
    getUser: vi.fn(async (uid: string) => ({ uid, emailVerified: false, disabled: false, customClaims: undefined, metadata: {}, providerData: [] })),
    listUsers: vi.fn(async () => ({ users: [], pageToken: undefined })),
  }
  return {
    db,
    auth: authMock as unknown as Deps['auth'],
    now: () => clock.t,
    id: generateId,
    fetch: fetchMock as unknown as typeof fetch,
    encKey: () => KEY,
    clock,
    fetchMock,
    authMock,
  }
}

export async function clearDb(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080'
  const res = await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
  if (!res.ok) throw new Error(`clearDb failed: ${res.status}`)
}

export async function read<T>(path: string): Promise<T | undefined> {
  const snap = await db.doc(path).get()
  return snap.exists ? (snap.data() as T) : undefined
}

export const readFundraiser = (fid: string) => read<FundraiserDoc>(`fundraisers/${fid}`)
export const readView = (fid: string, which: 'public' | 'participants') =>
  read<FundraiserView>(`fundraisers/${fid}/views/${which}`)

export async function readAll<T>(path: string): Promise<T[]> {
  const snap = await db.collection(path).get()
  return snap.docs.map((d) => d.data() as T)
}

/** Мінімальний валідний вхід створення збору з перевизначеннями. */
export function fundraiserInput(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Ремонт даху',
    description: 'Збираємо на ремонт',
    target: { amount: 1_000_000, mode: 'fixed', onReach: 'continue' },
    startsAt: T0 - 86_400_000,
    ...overrides,
  }
}
