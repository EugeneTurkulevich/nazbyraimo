import { useEffect, useRef, useState } from 'react'
import { createQrDetector } from '../lib/scan'

const DENIED = 'Доступ до камери заборонено. Дозвольте його в налаштуваннях браузера або відскануйте QR звичайною камерою телефона'
const MISSING = 'У цьому браузері камера недоступна. Відскануйте QR звичайною камерою телефона: посилання відкриє Збирайку'

/**
 * Сканер QR у застосунку (рішення власника): камера вмикається лише поки відкрито цей екран, кадри нікуди
 * не передаються й не зберігаються. Кожен розпізнаний текст віддається `onText`; що з ним робити, вирішує
 * батьківський екран (наприклад, прийняти лише посилання-запрошення).
 */
export function QrScanner({ onText }: { onText: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const handler = useRef(onText)
  handler.current = onText
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let stopped = false
    let stream: MediaStream | null = null
    let timer = 0

    const run = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(MISSING)
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      } catch (e) {
        const name = (e as { name?: string }).name
        setError(name === 'NotAllowedError' || name === 'SecurityError' ? DENIED : MISSING)
        return
      }
      if (stopped) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      const element = video.current
      if (!element) return
      element.srcObject = stream
      await element.play().catch(() => undefined)
      const detect = await createQrDetector()
      if (stopped) return
      setReady(true)
      const tick = async () => {
        if (stopped) return
        if (element.readyState >= 2 && element.videoWidth > 0) {
          const text = await detect(element).catch(() => null)
          if (text && !stopped) handler.current(text)
        }
        timer = window.setTimeout(() => void tick(), 200)
      }
      void tick()
    }
    void run()

    return () => {
      stopped = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  if (error) return <p className="muted" role="alert">{error}</p>
  return (
    <div style={{ position: 'relative', borderRadius: 20, overflow: 'hidden', background: '#000', aspectRatio: '1' }}>
      <video ref={video} playsInline muted aria-label="Камера для сканування QR" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      {!ready && <div className="small" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#fff' }}>Вмикаємо камеру…</div>}
      <div aria-hidden="true" style={{ position: 'absolute', inset: '15%', border: '3px solid rgba(255,255,255,.85)', borderRadius: 24, pointerEvents: 'none' }} />
    </div>
  )
}
