import type { PeopleListDoc } from '@zbyraika/shared'
import { plural } from '../lib/format'
import { Icon } from './Icon'

/** Вибір збереженого списку людей (для застосування до збору). */
export function SavedListChooser({ lists, onPick }: { lists: PeopleListDoc[]; onPick: (list: PeopleListDoc) => void }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      {lists.map((list) => (
        <button key={list.id} type="button" className="card row-between" onClick={() => onPick(list)} style={{ textAlign: 'left' }}>
          <div style={{ minWidth: 0 }}>
            <strong className="truncate">{list.title}</strong>
            <div className="small muted">
              {list.people.length} {plural(list.people.length, ['людина', 'людини', 'людей'])}
            </div>
          </div>
          <Icon name="chevron-right" className="faint" />
        </button>
      ))}
    </div>
  )
}
