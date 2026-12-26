import { useEffect, useState } from 'react'

/** Поточний час, що оновлюється раз на `intervalMs` (для лічильників «залишилось/прострочено»). */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/** Заголовок вкладки браузера. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return
    const previous = document.title
    document.title = `${title} · Збирайка`
    return () => {
      document.title = previous
    }
  }, [title])
}
