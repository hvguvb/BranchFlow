import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Settings, Boxes, Building2, ChartColumn, CircleUserRound, History, LayoutDashboard, LogOut, Package, ReceiptText, ShoppingBag, Store, Truck, Users, Wallet, Warehouse } from 'lucide-react'
import { signOut, type Employee } from './api'
import { Notifications, NoticeTarget, type Kind, type Notice } from './components/notifications'
import { Brand, Loading, Preferences } from './components/common'
import { returnSteps } from './return-steps'
import { Button } from './components/ui/button'
import './workspace.css'

const Reporting = lazy(() => import('./Reporting'))
const Management = lazy(() => import('./Management'))
const InventorySetup = lazy(() => import('./InventorySetup'))
const Stock = lazy(() => import('./Stock'))
const Payables = lazy(() => import('./Payables'))
const Purchases = lazy(() => import('./Purchases'))
const Transfers = lazy(() => import('./Transfers'))
const Sales = lazy(() => import('./Sales'))
const Returns = lazy(() => import('./Returns'))
const CompanySettings = lazy(() => import('./CompanySettings'))
const Audit = lazy(() => import('./Audit'))
const icons = { overview: LayoutDashboard, reports: ChartColumn, audit: History, branches: Building2, staff: Users,
  productCatalog: Package, warehouses: Warehouse, inventory: Boxes, transfers: Truck, purchases: ShoppingBag, payables: Wallet, salesDesk: Store, returns: ReceiptText, companySettings: Settings, profile: CircleUserRound }
type Page = keyof typeof icons
const destinations: Record<Kind, Page> = {
  inspect:'returns', review:'returns', refund:'returns', incoming:'transfers', delivery:'purchases',
  low:'inventory', adjust:'inventory', supplier:'payables', voucher:'payables', customer:'salesDesk',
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
  if (ops || user.roles.includes('BRANCH_MANAGER') || user.roles.includes('WAREHOUSE_MANAGER')) pages.push('inventory', 'transfers', 'purchases')
  const managesSales = ops || user.roles.includes('BRANCH_MANAGER')
  const accountingOnly = !managesSales && !user.roles.includes('SALES_STAFF') && user.roles.includes('ACCOUNTANT')
  if (managesSales || user.roles.includes('SALES_STAFF') || accountingOnly) pages.push('salesDesk')
  if (ops || user.roles.includes('ACCOUNTANT')) pages.push('payables')
  const steps = returnSteps(user.roles)
  if (steps.length) pages.push('returns')
  if (ops || user.roles.includes('BRANCH_MANAGER')) pages.push('audit')
  if (ops) pages.push('companySettings')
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
  const [target, focus] = useState<{kind:Kind; serial:number}>()
  const [basket, setBasket] = useState(false)
  function follow(notice:Notice) {
    const destination = destinations[notice.kind]
    if (basket || !pages.includes(destination)) return
    setBranchId(notice.branchId)
    setPage(destination)
    focus(previous => ({kind:notice.kind,serial:(previous?.serial ?? 0)+1}))
    window.scrollTo(0,0)
  }
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const roles = user.roles.map(role => t(role)).join(' / ')
  async function leave() {
    setBusy(true)
    setFailed(false)
    try { await signOut() } catch { setFailed(true); setBusy(false) }
  }
  return <div className="workspace">
    <header><Brand/>{import.meta.env.MODE === 'demo' && <span className="demo-tag">{t('demoMode')}</span>}<div className="workspace-tools">
      <Notifications key={[user.id,user.branchId,...user.roles].join('-')} navigate={follow} basket={basket}/>
      <Preferences/>
    </div></header>
    <aside>
      <nav ref={navigation}>{pages.map(item => {
        const Icon = icons[item]
        return <button key={item} aria-current={page === item ? 'page' : undefined} onClick={() => {
          if (item === page && basket) return
          focus(undefined); setBasket(false); setPage(item)
        }}>
          <Icon size={19}/>{t(item === 'salesDesk' && accountingOnly ? 'accounting' : item)}
        </button>
      })}</nav>
      <div className="identity"><strong>{user.name}</strong><div className="muted text-sm">{roles}</div></div>
      <Button className="exit" variant="outline" disabled={busy} onClick={leave} aria-label={t('logout')}>
        <LogOut size={18}/><span>{t('logout')}</span>
      </Button>
    </aside>
    <NoticeTarget.Provider value={target?.kind}>
      <main key={target?.serial ?? 0}>
      {failed && <p className="error mb-4" role="alert">{t('logoutError')}</p>}
      {page !== 'salesDesk' && <h1>{t(page === 'returns' && steps.length === 1 && steps[0] === 'APPROVED' ? 'refunds' : page)}</h1>}
      {page === 'profile' ? <section className="panel break-words">
        <h2>{user.name}</h2><p className="muted"><bdi>{user.email}</bdi></p>
        <dl className="mt-6 grid gap-2">
          <dt className="muted">{t('role')}</dt><dd>{roles}</dd>
          <dt className="muted mt-2">{t('branchId')}</dt><dd>{user.branchId}</dd>
        </dl>
      </section> : page === 'overview' || page === 'reports'
        ? <Suspense fallback={<Loading/>}><Reporting ops={ops} overview={page === 'overview'}/></Suspense>
        : page === 'companySettings'
        ? <Suspense fallback={<Loading/>}><CompanySettings/></Suspense>
        : page === 'audit'
        ? <Suspense fallback={<Loading/>}><Audit ops={ops}/></Suspense>
        : page === 'branches' || page === 'staff'
        ? <Suspense fallback={<Loading/>}><Management key={page} page={page} user={user} onUser={onUser}
          branchId={branchId} showTeam={id => { setBranchId(id); setPage('staff') }}/></Suspense>
        : page === 'productCatalog' || page === 'warehouses'
        ? <Suspense fallback={<Loading/>}><InventorySetup key={page} page={page} ops={ops}
          branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : page === 'inventory'
        ? <Suspense fallback={<Loading/>}><Stock user={user} branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : page === 'payables'
        ? <Suspense fallback={<Loading/>}><Payables user={user} branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : page === 'purchases'
        ? <Suspense fallback={<Loading/>}><Purchases user={user} branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : page === 'transfers'
        ? <Suspense fallback={<Loading/>}><Transfers user={user} branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : page === 'salesDesk'
        ? <Suspense fallback={<Loading/>}><Sales basketChanged={setBasket} user={user} branchId={branchId} selectBranch={setBranchId}/></Suspense>
        : <Suspense fallback={<Loading/>}><Returns steps={steps} branchId={user.branchId}/></Suspense>}
      </main>
    </NoticeTarget.Provider>
  </div>
}
