/** Розпізнавач QR для відеопотоку: повертає текст коду або null. */
export type QrDetector = (video: HTMLVideoElement) => Promise<string | null>

interface NativeDetector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>
}

/**
 * Вбудований `BarcodeDetector` (Chrome, Android), а де його немає (iPhone, Firefox) - бібліотека jsQR,
 * що вантажиться лише тоді, коли сканування справді відкрито.
 */
export async function createQrDetector(): Promise<QrDetector> {
  const Native = (window as unknown as { BarcodeDetector?: new (options: { formats: string[] }) => NativeDetector }).BarcodeDetector
  if (Native) {
    try {
      const detector = new Native({ formats: ['qr_code'] })
      return async (video) => (await detector.detect(video))[0]?.rawValue ?? null
    } catch {
      // Формат не підтримано - переходимо до бібліотеки.
    }
  }
  const { default: jsQR } = await import('jsqr')
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  return async (video) => {
    if (!context) return null
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    const frame = context.getImageData(0, 0, canvas.width, canvas.height)
    return jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' })?.data ?? null
  }
}
