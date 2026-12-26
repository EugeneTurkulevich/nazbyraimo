import { Link, useParams } from 'react-router'
import { parseId } from '@zbyraika/shared'
import { CollectionPage } from './collection/CollectionPage'
import { FundraiserPage } from './fundraiser/FundraiserPage'
import { ReceiptPage } from './receipt/ReceiptPage'
import { SocietyPage } from './societies/SocietyPage'
import { Empty } from '../ui/Feedback'
import { Page, TopBar } from '../ui/Layout'

export function NotFoundPage() {
  return (
    <>
      <TopBar back="/" />
      <Page nav={false}>
        <Empty icon="search" title="Сторінку не знайдено" text="Такої адреси немає. Можливо, посилання скопійовано не повністю." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
      </Page>
    </>
  )
}

/** Адреса `/<код>`: за першим символом коду визначаємо, що це: збір (0), колекція (1) чи чек (2) чи товариство (3). */
export function CodePage() {
  const { code = '' } = useParams()
  const parsed = parseId(code)
  if (!parsed) return <NotFoundPage />
  switch (parsed.type) {
    case 'fundraiser':
      return <FundraiserPage key={parsed.id} fid={parsed.id} />
    case 'collection':
      return <CollectionPage key={parsed.id} cid={parsed.id} />
    case 'receipt':
      return <ReceiptPage key={parsed.id} code={parsed.id} />
    case 'society':
      return <SocietyPage key={parsed.id} sid={parsed.id} />
  }
}
