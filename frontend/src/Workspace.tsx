import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Boxes, Building2, ChartColumn, CircleUserRound, LayoutDashboard, LogOut, Package, ReceiptText, Store, Users, Warehouse } from 'lucide-react'
import { signOut, type Employee } from './api'
import { Brand, Loading, Preferences } from './components/common'
import { Data, Table, type Row } from './components/data'
import { Button } from './components/ui/button'
import './workspace.css'

const Reporting = lazy(() => import('./Reporting'))
const Management = lazy(() => import('./Management'))
const InventorySetup = lazy(() => import('./InventorySetup'))
const feeds = {
  inventory: { url: 'inventory', fields: ['sku','name','warehouse','available','damaged'] },
  catalog: { url: 'sales/checkout', fields: ['sku','name','warehouse','priceSyp'] },
  refunds: { url: 'returns?status=APPROVED', fields: ['reference','invoiceNo','refundSyp'] },
}
const icons = { overview: LayoutDashboard, reports: ChartColumn, branches: Building2, staff: Users,
  productCatalog: Package, warehouses: Warehouse, inventory: Boxes, catalog: Store, refunds: ReceiptText, profile: CircleUserRound }
type Page = keyof typeof icons

function Feed({ page, branch }: { page: keyof typeof feeds; branch: number }) {
  const { t } = useTranslation()
  const { url, fields } = feeds[page]
  const [cursors, setCursors] = useState<number[]>([])
  const path = 'branches/' + branch + '/' + url + (cursors.length ? '&afterId=' + cursors.at(-1) : '')
  const columns = fields.map(key => ({ key, label: t(key), numeric: key.endsWith('Syp') || ['available','damaged'].includes(key) }))
  return <section className="panel">
    <Data<Row[] | { products: Row[] }> path={path}>{data => {
      const rows = Array.isArray(data) ? data : data.products
      return <>
        <Table rows={rows} columns={columns}/>
        {page === 'refunds' && <div className="flex gap-2 mt-4">
          {!!cursors.length && <Button variant="outline" onClick={() => setCursors(cursors.slice(0,-1))}>{t('previousBatch')}</Button>}
          {rows.length === 50 && <Button variant="outline" onClick={() => setCursors([...cursors, Number(rows[49].id)])}>{t('nextBatch')}</Button>}
        </div>}
      </>
    }}</Data>
  </section>
}

export default function Workspace({ user, onUser }: { user: Employee; onUser: (employee: Employee) => void }) {
  const { t, i18n } = useTranslation()
  const ops = user.roles.includes('OPERATIONS_MANAGER')
  const pages: Page[] = []
  if (ops || user.roles.includes('BRANCH_MANAGER')) pages.push('overview', 'reports')
  if (ops) pages.push('branches')
  if (ops || user.roles.includes('BRANCH_MANAGER')) pages.push('staff')
  if (ops) pages.push('productCatalog')
  if (ops || user.roles.includes('BRANCH_MANAGER')) pages.push('warehouses')
  if (user.roles.includes('WAREHOUSE_MANAGER')) pages.push('inventory')
  if (user.roles.includes('SALES_STAFF')) pages.push('catalog')
  if (user.roles.includes('ACCOUNTANT')) pages.push('refunds')
  pages.push('profile')
  const [page, setPage] = useState(pages[0])
  const navigation = useRef<HTMLElement>(null)
  useEffect(() => {
    const nav = navigation.current
    if (nav && nav.scrollWidth > nav.clientWidth) {
      nav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
    }
  }, [page, i18n.language])
  const [branchId, setBranchId] = useState(user.branchId)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const roles = user.roles.map(role => t(role)).join(' / ')
  async function leave() {
    setBusy(true)
    setFailed(false)
    try { await signOut() } catch { setFailed(true); setBusy(false) }
  }
  return <div className="workspace">
    <header><Brand/><Preferences/></header>
    <aside>
      <nav ref={navigation}>{pages.map(item => {
        const Icon = icons[item]
        return <button key={item} aria-current={page === item ? 'page' : undefined} onClick={() => setPage(item)}>
          <Icon size={19}/>{t(item)}
        </button>
      })}</nav>
      <div className="identity"><strong>{user.name}</strong><div className="muted text-sm">{roles}</div></div>
      <Button className="exit" variant="outline" disabled={busy} onClick={leave} aria-label={t('logout')}>
        <LogOut size={18}/><span>{t('logout')}</span>
      </Button>
    </aside>
    <main>
      {failed && <p className="error mb-4" role="alert">{t('logoutError')}</p>}
      <h1>{t(page)}</h1>
      {page === 'profile' ? <section className="panel break-words">
        <h2>{user.name}</h2><p className="muted"><bdi>{user.email}</bdi></p>
        <dl className="mt-6 grid gap-2">
          <dt className="muted">{t('role')}</dt><dd>{roles}</dd>
          <dt className="muted mt-2">{t('branchId')}</dt><dd>{user.branchId}</dd>
        </dl>
      </section> : page === 'overview' || page === 'reports'
        ? <Suspense fallback={<Loading/>}><Reporting ops={ops} overview={page === 'overview'}/></Suspense>
        : page === 'branches' || page === 'staff'
        ? <Suspense fallback={<Loading/>}><Management key={page} page={page} user={user} onUser={onUser}
          branchId={branchId} showTeam={id => { setBranchId(id); setPage('staff') }}/></Suspense>
        : page === 'productCatalog' || page === 'warehouses'
        ? <Suspense fallback={<Loading/>}><InventorySetup key={page} page={page} ops={ops}
          branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : <Feed key={page} page={page} branch={user.branchId}/>}
    </main>
  </div>
}
