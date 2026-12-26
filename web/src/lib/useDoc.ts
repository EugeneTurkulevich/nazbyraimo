import {
  collection,
  doc,
  getDoc,
  getDocFromCache,
  getDocs,
  limit,
  onSnapshot,
  query,
  startAfter,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore'
import { useCallback, useEffect, useRef, useState } from 'react'
import { db } from '../firebase'

/**
 * Кеш читань. Мета - мінімум читань Firestore: повторне відкриття сторінки в межах TTL
 * не звертається до сервера, а застарілий запис показується одразу, поки оновлюється.
 */
const cache = new Map<string, { value: unknown; at: number }>()

export function invalidateDoc(...paths: string[]): void {
  for (const path of paths) cache.delete(path)
}

export interface DocState<T> {
  /** undefined - завантажується; null - документа немає або немає доступу. */
  data: T | null | undefined
  error: Error | null
  loading: boolean
  refresh: () => void
}

function isPermissionError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'permission-denied'
}

export function useDoc<T = DocumentData>(path: string | null, ttlMs = 60_000): DocState<T> {
  const [nonce, setNonce] = useState(0)
  const [state, setState] = useState<{ path: string | null; data: T | null | undefined; error: Error | null }>({
    path: null,
    data: undefined,
    error: null,
  })

  useEffect(() => {
    if (!path) return
    let cancelled = false
    const cached = cache.get(path)
    if (cached) setState({ path, data: cached.value as T | null, error: null })
    else setState({ path, data: undefined, error: null })
    if (cached && Date.now() - cached.at < ttlMs) return

    void (async () => {
      try {
        if (!cached) {
          // Миттєво показуємо те, що є в локальному кеші, а далі оновлюємо з сервера.
          try {
            const local = await getDocFromCache(doc(db, path))
            if (!cancelled && local.exists()) setState({ path, data: local.data() as T, error: null })
          } catch {
            // У кеші немає - це нормально.
          }
        }
        const snap = await getDoc(doc(db, path))
        const value = snap.exists() ? (snap.data() as T) : null
        cache.set(path, { value, at: Date.now() })
        if (!cancelled) setState({ path, data: value, error: null })
      } catch (error) {
        if (cancelled) return
        // Немає доступу = для читача документа не існує.
        if (isPermissionError(error)) setState({ path, data: null, error: null })
        else setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: error as Error }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [path, ttlMs, nonce])

  const refresh = useCallback(() => {
    if (path) cache.delete(path)
    setNonce((n) => n + 1)
  }, [path])

  const current = state.path === path ? state : { path, data: undefined, error: null }
  return { data: path ? current.data : null, error: current.error, loading: path !== null && current.data === undefined && !current.error, refresh }
}

/** Жива підписка на документ (для адмін-екранів, де дані змінюють функції опитування). */
export function useLiveDoc<T = DocumentData>(path: string | null): DocState<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null | undefined; error: Error | null }>({
    path: null,
    data: undefined,
    error: null,
  })
  useEffect(() => {
    if (!path) return
    return onSnapshot(
      doc(db, path),
      (snap) => setState({ path, data: snap.exists() ? (snap.data() as T) : null, error: null }),
      (error) => setState({ path, data: isPermissionError(error) ? null : undefined, error: isPermissionError(error) ? null : error }),
    )
  }, [path])
  const current = state.path === path ? state : { path, data: undefined, error: null }
  const noop = useCallback(() => undefined, [])
  return { data: path ? current.data : null, error: current.error, loading: path !== null && current.data === undefined && !current.error, refresh: noop }
}

export interface ListState<T> {
  items: T[]
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  error: Error | null
  loadMore: () => void
  reload: () => void
}

/** Посторінковий список (за замовчуванням по 20), щоб не читати зайвого. */
export function usePagedList<T>(
  path: string | null,
  constraints: QueryConstraint[],
  depsKey: string,
  pageSize = 20,
): ListState<T> {
  const [items, setItems] = useState<T[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [nonce, setNonce] = useState(0)
  const last = useRef<QueryDocumentSnapshot | null>(null)
  const constraintsRef = useRef(constraints)
  constraintsRef.current = constraints

  useEffect(() => {
    if (!path) return
    let cancelled = false
    setLoading(true)
    setError(null)
    last.current = null
    void getDocs(query(collection(db, path), ...constraintsRef.current, limit(pageSize)))
      .then((snap) => {
        if (cancelled) return
        last.current = snap.docs.at(-1) ?? null
        setItems(snap.docs.map((d) => d.data() as T))
        setHasMore(snap.docs.length === pageSize)
        setLoading(false)
      })
      .catch((e: Error) => {
        if (cancelled) return
        setError(e)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, depsKey, pageSize, nonce])

  const loadMore = useCallback(() => {
    if (!path || !last.current || loadingMore) return
    setLoadingMore(true)
    void getDocs(query(collection(db, path), ...constraintsRef.current, startAfter(last.current), limit(pageSize)))
      .then((snap) => {
        last.current = snap.docs.at(-1) ?? last.current
        setItems((prev) => [...prev, ...snap.docs.map((d) => d.data() as T)])
        setHasMore(snap.docs.length === pageSize)
      })
      .catch((e: Error) => setError(e))
      .finally(() => setLoadingMore(false))
  }, [path, pageSize, loadingMore])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return { items, loading, loadingMore, hasMore, error, loadMore, reload }
}

/** Жива підписка на невеликий запит (наприклад, «нерозібране»). */
export function useLiveList<T>(path: string | null, constraints: QueryConstraint[], depsKey: string): { items: T[]; loading: boolean } {
  const [state, setState] = useState<{ items: T[]; loading: boolean }>({ items: [], loading: true })
  const constraintsRef = useRef(constraints)
  constraintsRef.current = constraints
  useEffect(() => {
    if (!path) return
    return onSnapshot(
      query(collection(db, path), ...constraintsRef.current),
      (snap) => setState({ items: snap.docs.map((d) => d.data() as T), loading: false }),
      () => setState({ items: [], loading: false }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, depsKey])
  return state
}
