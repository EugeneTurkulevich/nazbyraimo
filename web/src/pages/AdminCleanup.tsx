import { collection, getDocs, limit, orderBy, query, where } from 'firebase/firestore'
import { useState } from 'react'
import { DELETION, formatUah, isId, looksLikeTest, type FundraiserDoc } from '@zbyraika/shared'
import { api } from '../api'
import { db } from '../firebase'
import { extractCode } from '../lib/codes'
import { formatDate } from '../lib/format'
import { useToast } from '../state/ToastContext'
import { Button, ConfirmButton } from '../ui/Button'
import { Skeleton } from '../ui/Feedback'
import { TextField } from '../ui/Inputs'

const DAY = 86_400_000

/**
 * Видалення зборів адміністратором додатку (будь-який рівень, з причиною; стирається через 30 днів) і список
 * зборів, схожих на пробні, для ручного розбору. Порожні збори без активності система прибирає сама.
 */
export function AdminCleanup() {
  const toast = useToast()
  const [code, setCode] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [found, setFound] = useState<FundraiserDoc[] | null>(null)

  const fid = extractCode(code)
  const validCode = fid !== null && isId(fid, 'fundraiser')

  const run = (key: string, action: () => Promise<unknown>, message: string, after?: () => void) => {
    setBusy(key)
    action()
      .then(() => {
        toast.show(message, 'success')
        after?.()
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  const scan = () => {
    setBusy('scan')
    const cutoff = Date.now() - 14 * DAY
    getDocs(query(collection(db, 'fundraisers'), where('updatedAt', '<', cutoff), orderBy('updatedAt'), limit(200)))
      .then((snap) => setFound(snap.docs.map((d) => d.data() as FundraiserDoc).filter((f) => looksLikeTest(f))))
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <>
      <section className="card stack">
        <h2>Видалення збору</h2>
        <p className="muted small">
          Збір іде в кошик на {DELETION.retentionDays} днів, потім стирається остаточно з чеками. Власник не може відновити збір, видалений адміністратором.
        </p>
        <TextField label="Код або посилання на збір" value={code} onChange={(event) => setCode(event.target.value)} autoCapitalize="off" autoCorrect="off" />
        <TextField label="Причина (обов'язково)" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} />
        <div className="row">
          <ConfirmButton
            className="grow"
            label="У кошик"
            loading={busy === 'delete'}
            disabled={!validCode || reason.trim().length < 3}
            onConfirm={() => run('delete', () => api.adminFundraiserDelete({ fid: fid as string, reason: reason.trim() }), 'Збір перенесено в кошик')}
          />
          <Button className="grow" variant="secondary" loading={busy === 'restore'} disabled={!validCode} onClick={() => run('restore', () => api.fundraiserRestore({ fid: fid as string }), 'Збір відновлено')}>
            Відновити
          </Button>
        </div>
      </section>

      <section className="card stack">
        <h2>Схожі на пробні</h2>
        <p className="muted small">
          Збори без руху понад 14 днів, з малою кількістю платежів і суми та без банок. Порожні система прибирає сама через {DELETION.idleDays} днів; тут - решта, для ручного розбору.
        </p>
        <Button variant="secondary" loading={busy === 'scan'} onClick={scan}>
          Знайти
        </Button>
        {found === null ? null : busy === 'scan' ? (
          <Skeleton height={64} radius={16} />
        ) : found.length === 0 ? (
          <p className="muted small">Нічого не знайдено.</p>
        ) : (
          <div className="list">
            {found.map((f) => (
              <div key={f.id} className="row-between" style={{ padding: '10px 0', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div className="truncate" style={{ fontWeight: 650 }}>{f.title}</div>
                  <div className="small muted">
                    {f.id} · створено {formatDate(f.createdAt)} · платежів {f.totals.paymentsCount}, {formatUah(f.totals.collected)}
                  </div>
                </div>
                <ConfirmButton
                  size="sm"
                  label="У кошик"
                  confirmLabel="Точно?"
                  loading={busy === f.id}
                  onConfirm={() =>
                    run(
                      f.id,
                      () => api.adminFundraiserDelete({ fid: f.id, reason: 'Пробний збір (ручний розбір)' }),
                      'Збір перенесено в кошик',
                      () => setFound((prev) => prev?.filter((item) => item.id !== f.id) ?? null),
                    )
                  }
                />
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}
