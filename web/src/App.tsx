import { Suspense, lazy, useEffect } from 'react'
import { Route, Routes, useLocation, useParams } from 'react-router'
import { parseId } from '@zbyraika/shared'
import { CodePage, NotFoundPage } from './pages/CodePage'
import { HomePage } from './pages/Home'
import { LoginPage } from './pages/Login'
import { PageSkeleton } from './ui/Feedback'
import { Page } from './ui/Layout'

// Публічні сторінки (головна, збір, чек, колекція) вантажимо одразу, а керування,
// форми й адмінку - окремими частинами, щоб відвідувач не завантажував зайвого.
const ManagePage = lazy(() => import('./pages/manage/ManagePage').then((m) => ({ default: m.ManagePage })))
const ManageCollectionPage = lazy(() => import('./pages/collection/CollectionForms').then((m) => ({ default: m.ManageCollectionPage })))
const NewCollectionPage = lazy(() => import('./pages/collection/CollectionForms').then((m) => ({ default: m.NewCollectionPage })))
const NewFundraiserPage = lazy(() => import('./pages/NewFundraiser').then((m) => ({ default: m.NewFundraiserPage })))
const PeopleListsPage = lazy(() => import('./pages/PeopleLists').then((m) => ({ default: m.PeopleListsPage })))
const MePage = lazy(() => import('./pages/Me').then((m) => ({ default: m.MePage })))
const EmbedRoute = lazy(() => import('./pages/embed/EmbedPage').then((m) => ({ default: m.EmbedRoute })))
const JoinPage = lazy(() => import('./pages/societies/JoinPage').then((m) => ({ default: m.JoinPage })))
const PayPage = lazy(() => import('./pages/societies/PayPage').then((m) => ({ default: m.PayPage })))
const AdminUsersPage = lazy(() => import('./pages/admin/AdminUsers').then((m) => ({ default: m.AdminUsersPage })))
const AdminUserPage = lazy(() => import('./pages/admin/AdminUserPage').then((m) => ({ default: m.AdminUserPage })))
const VotePage = lazy(() => import('./pages/votes/VotePage').then((m) => ({ default: m.VotePage })))
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })))

function Loading() {
  return (
    <Page nav={false}>
      <PageSkeleton />
    </Page>
  )
}

/** `/<код>/manage`: керування збором (0…) або колекцією (1…). */
function ManageRoute() {
  const { code = '' } = useParams()
  const parsed = parseId(code)
  if (parsed?.type === 'fundraiser') return <ManagePage key={parsed.id} fid={parsed.id} />
  if (parsed?.type === 'collection') return <ManageCollectionPage key={parsed.id} cid={parsed.id} />
  return <NotFoundPage />
}

export default function App() {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  return (
    <div className="app">
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/new" element={<NewFundraiserPage />} />
          <Route path="/new-collection" element={<NewCollectionPage />} />
          <Route path="/me" element={<MePage />} />
          <Route path="/lists" element={<PeopleListsPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/admin/users" element={<AdminUsersPage />} />
          <Route path="/admin/users/:uid" element={<AdminUserPage />} />
          <Route path="/join/:token" element={<JoinPage />} />
          <Route path="/pay/:token" element={<PayPage />} />
          <Route path="/vote/:hostId/:vid" element={<VotePage />} />
          <Route path="/embed/:code" element={<EmbedRoute />} />
          <Route path="/:code/manage" element={<ManageRoute />} />
          <Route path="/:code" element={<CodePage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </div>
  )
}
