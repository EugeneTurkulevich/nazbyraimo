import { linkFor, shareLink, copyText } from '../lib/share'
import { useToast } from '../state/ToastContext'
import { Button } from './Button'
import { Icon } from './Icon'

/** Код і посилання чека: адмін передає їх тому, хто вніс гроші. */
export function ReceiptBlock({ code, amountLabel }: { code: string; amountLabel?: string }) {
  const toast = useToast()
  const url = linkFor(code)
  return (
    <div className="stack">
      <div className="label">Код чека</div>
      <div className="code-box">{code}</div>
      <div className="row">
        <Button
          variant="secondary"
          size="sm"
          className="grow"
          onClick={() => void copyText(url).then((ok) => toast.show(ok ? 'Посилання скопійовано' : 'Не вдалося скопіювати', ok ? 'success' : 'error'))}
        >
          <Icon name="copy" size={18} /> Копіювати
        </Button>
        <Button
          size="sm"
          className="grow"
          onClick={() =>
            void shareLink(url, amountLabel ? `Чек: ${amountLabel}` : 'Чек про внесок').then((r) => {
              if (r === 'copied') toast.show('Посилання скопійовано', 'success')
            })
          }
        >
          <Icon name="share" size={18} /> Надіслати
        </Button>
      </div>
      <p className="field-hint">За цим посиланням людина побачить лише суму внеску й зможе приєднатись до збору.</p>
    </div>
  )
}
