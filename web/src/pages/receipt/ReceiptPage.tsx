import { motion } from 'motion/react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import type { ReceiptPublicDoc, SocietyOffer } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDateTime } from '../../lib/format'
import { useDoc } from '../../lib/useDoc'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Empty, PageSkeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Page, TopBar } from '../../ui/Layout'
import { AnimatedMoney } from '../../ui/Numbers'
import { SocietyOfferSheet } from '../societies/Offer'

function AnimatedCheck() {
  return (
    <motion.svg viewBox="0 0 120 120" width={128} height={128} aria-hidden="true" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 18 }}>
      <circle cx="60" cy="60" r="52" fill="var(--success-soft)" />
      <motion.circle cx="60" cy="60" r="52" fill="none" stroke="var(--success)" strokeWidth="7" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }} style={{ rotate: -90, transformOrigin: '60px 60px' }} />
      <motion.path d="M38 62l16 16 30-34" fill="none" stroke="var(--success)" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.55, duration: 0.45, ease: [0.22, 1, 0.36, 1] }} />
    </motion.svg>
  )
}

/** Чек платежу: за кодом видно лише суму. Із чека можна приєднатись до збору. */
export function ReceiptPage({ code }: { code: string }) {
  const { user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const receipt = useDoc<ReceiptPublicDoc>(`receipts/${code}`, 10 * 60_000)
  const [busy, setBusy] = useState(false)
  const [offer, setOffer] = useState<{ offer: SocietyOffer; fid: string } | null>(null)

  const join = async () => {
    setBusy(true)
    try {
      const result = await api.receiptClaim({ code })
      const many = result.fids.length > 1
      toast.show(
        result.joined ? (many ? `Ви приєдналися до зборів: ${result.fids.length}` : 'Ви приєдналися до збору') : many ? 'Ви вже учасник цих зборів' : 'Ви вже учасник цього збору',
        'success',
      )
      if (result.offer) setOffer({ offer: result.offer, fid: result.fid })
      else navigate(`/${result.fid}`, { replace: true })
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <TopBar back="/" title="Чек про внесок" />
      <Page nav={false}>
        {receipt.loading ? (
          <PageSkeleton />
        ) : !receipt.data ? (
          <Empty icon="receipt" title="Код не знайдено" text="Перевірте код: його могли скопіювати не повністю, або платіж було скасовано організатором." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        ) : (
          <div className="stack-lg center" style={{ alignItems: 'center', paddingTop: 12 }}>
            <AnimatedCheck />
            <div className="stack" style={{ gap: 4 }}>
              <p className="muted" style={{ fontWeight: 650 }}>Отримано суму</p>
              <h1 style={{ fontSize: 44 }}>
                <AnimatedMoney value={receipt.data.amount} duration={1.3} />
              </h1>
              <p className="muted small">{formatDateTime(receipt.data.createdAt)}</p>
            </div>
            <div className="card stack" style={{ width: '100%', textAlign: 'left' }}>
              <div className="row">
                <Icon name="sparkles" className="faint" />
                <h3>Дякуємо за внесок!</h3>
              </div>
              <p className="muted">Цей чек підтверджує ваш внесок. Приєднайтесь до збору, щоб стежити за його прогресом і бачити те, що організатор відкрив для учасників.</p>
              {user ? (
                <Button block loading={busy} onClick={() => void join()}>
                  <Icon name="link" size={20} /> Приєднатись до збору
                </Button>
              ) : (
                <Link to={`/login?next=/${code}`} className="btn btn-block">
                  Увійти й приєднатись
                </Link>
              )}
            </div>
          </div>
        )}
      </Page>
      <SocietyOfferSheet
        offer={offer?.offer ?? null}
        code={code}
        onDone={(sid) => {
          const next = offer?.fid
          setOffer(null)
          navigate(sid ? `/${sid}` : `/${next ?? ''}`, { replace: true })
        }}
      />
    </>
  )
}
