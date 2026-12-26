import { orderBy, where } from 'firebase/firestore'
import type { FundraiserDoc, JournalDoc } from '@zbyraika/shared'
import { JOURNAL_ICONS } from '../../i18n/uk'
import { formatDateTime } from '../../lib/format'
import { usePagedList } from '../../lib/useDoc'
import { Button } from '../../ui/Button'
import { Chip, Empty, Skeleton } from '../../ui/Feedback'

/** Повний журнал змін: нічого не стирається, навіть відхилені платежі й витрати. */
export function JournalTab({ f, uid }: { f: FundraiserDoc; uid: string }) {
  const list = usePagedList<JournalDoc>(`fundraisers/${f.id}/journal`, [where('ownerUid', '==', uid), orderBy('at', 'desc')], `${f.id}:${f.updatedAt}`, 30)
  return (
    <div className="stack-lg">
      <div>
        <h2>Журнал змін</h2>
        <p className="muted small">Усі дії зі збором зберігаються. Записи не можна змінити чи видалити.</p>
      </div>
      {list.loading ? (
        <Skeleton height={64} radius={16} />
      ) : list.items.length === 0 ? (
        <Empty icon="history" title="Журнал порожній" />
      ) : (
        <div className="card card-flush list">
          {list.items.map((entry) => (
            <div key={entry.id} className="list-row" style={{ alignItems: 'flex-start' }}>
              <div className="grow stack" style={{ gap: 4 }}>
                <div style={{ fontWeight: 600 }}>{entry.summary}</div>
                <div className="small muted row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span>{formatDateTime(entry.at)}</span>
                  {JOURNAL_ICONS[entry.action] && <Chip>{JOURNAL_ICONS[entry.action]}</Chip>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {list.hasMore && (
        <Button variant="secondary" loading={list.loadingMore} onClick={list.loadMore}>
          Показати ще
        </Button>
      )}
    </div>
  )
}
