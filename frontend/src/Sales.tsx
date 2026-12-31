import { useContext } from 'react'
import { NoticeTarget } from './components/notifications'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Building2, Plus, ReceiptText, RefreshCw, Search, ShoppingCart, Wallet, BookOpen, Users } from 'lucide-react'
import { ApiError, get, request, type Employee } from './api'
import { amount } from './money'
import { Data, Empty, number } from './components/data'
import { Saved } from './components/directory'
import { Button } from './components/ui/button'
import { Editor } from './components/editor'
import type { Branch } from './components/management-dialog'
import { Receipt, SoldAt, type Invoice, type Sale } from './components/receipt'
import { Customers } from './components/customers'
import { Checkout, type Options } from './components/checkout'
import { Cashbook, CashCount, Expense, LastCount, type Register } from './components/cash'
import './inventory-setup.css'
import './sales.css'

function Registers({ path, manager, accountant }: { path: string; manager: boolean; accountant: boolean }) {
  const { t } = useTranslation()
  const [creating, create] = useState(false)
  const [action, choose] = useState<{ register: Register; mode: 'expense' | 'count' | 'close' }>()
  const dismiss = () => choose(undefined)
  const saved = () => { dismiss(); refresh(n => n + 1) }
  const [revision, refresh] = useState(0)
  async function save(form: FormData) {
    const name = String(form.get('name')).trim()
    const openingSyp = amount(String(form.get('openingSyp')))
    if (!name) throw new ApiError(400, 'INVALID_REQUEST')
    await request(path + '/registers', undefined, { method: 'POST', body: { name, openingSyp } })
    create(false)
    refresh(revision + 1)
  }
  return <section className="panel">
    <div className="toolbar justify-between">
      <h2>{t('registers')}</h2>
      {manager && <Button onClick={() => create(true)}><Plus size={18}/>{t('openRegister')}</Button>}
    </div>
    {!!revision && !creating && !action && <Saved/>}
    <Data<Register[]> key={revision} path={path + '/registers'}>{rows => !rows.length ? <Empty/> :
      <table className="catalog-table">
        <thead><tr><th>{t('register')}</th><th className="text-end">{t('openingCash')}</th>
          <th className="text-end">{t('currentCash')}</th><th>{t('lastCashCount')}</th>
          {accountant && <th>{t('actions')}</th>}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>
          <td><strong><bdi>{row.name}</bdi></strong> <span className="muted">#{row.id}</span>
            <div className="text-sm muted">{t(row.closedToday ? 'closedToday' : 'registerActive')}</div></td>
          <td data-field={t('openingCash')} className="text-end"><bdi>{number(row.openingSyp)}</bdi></td>
          <td data-field={t('currentCash')} className="text-end"><strong><bdi>{number(row.balanceSyp)}</bdi></strong></td>
          <td data-field={t('lastCashCount')}>{row.lastCount ? <LastCount count={row.lastCount}/> : '—'}</td>
          {accountant && <td>{!row.closedToday && <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => choose({ register: row, mode: 'expense' })}>{t('addExpense')}</Button>
            <Button variant="outline" onClick={() => choose({ register: row, mode: 'count' })}>{t('reconcile')}</Button>
            <Button variant="outline" onClick={() => choose({ register: row, mode: 'close' })}>{t('closeRegister')}</Button>
          </div>}</td>}
        </tr>)}</tbody>
      </table>}
    </Data>
    {action && (action.mode === 'expense'
      ? <Expense register={action.register} path={path + '/cash/expenses'} close={dismiss} saved={saved}/>
      : <CashCount register={action.register} closing={action.mode === 'close'}
          path={path + (action.mode === 'close' ? '/cash/closings' : '/cash/counts')} close={dismiss} saved={saved}/>)}
    {creating && <Editor title="openRegister" submit="openRegister" close={() => create(false)} save={save}>
      <label>{t('registerName')}<input name="name" required maxLength={120} dir="auto"/></label>
      <label>{t('openingCash')}<input name="openingSyp" required defaultValue="0" inputMode="decimal" dir="ltr"/></label>
      <p className="muted text-sm">{t('openingHint')}</p>
    </Editor>}
  </section>
}

function Invoices({ path, reviewAll }: { path: string; reviewAll: boolean }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [invoice, display] = useState<Invoice>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pages, paginate] = useState<number[]>([])
  async function lookup(suffix: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try { display(await get<Invoice>(path + '/' + suffix)) }
    catch (e) { setError(e instanceof ApiError && e.status === 404 ? 'SALE_NOT_FOUND' : 'error') }
    finally { setBusy(false) }
  }
  function search(event: FormEvent) {
    event.preventDefault()
    const ref = query.trim().toUpperCase()
    if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(ref)) return setError('invalidInvoice')
    void lookup('invoice/' + encodeURIComponent(ref))
  }
  if (invoice) return <Receipt invoice={invoice} issued={false} next={() => display(undefined)}/>
  return <section className="panel">
    {!reviewAll && <p className="muted mb-4">{t('ownReceipts')}</p>}
    <form className="toolbar" onSubmit={search}>
      <label className="directory-search"><Search size={18}/>
        <input aria-label={t('invoiceNumber')} placeholder={t('invoiceNumber')} required maxLength={64}
          type="search" value={query} onChange={e => { setQuery(e.target.value); setError('') }}/>
      </label>
      <Button type="submit" disabled={busy}>{t('findInvoice')}</Button>
    </form>
    {error && <p className="error mb-4" role="alert">{t(error)}</p>}
    {reviewAll && <Data<Sale[]> path={path + (pages.length ? '?beforeId=' + pages.at(-1) : '')}>{sales => <>
      {!sales.length ? <Empty/> : <table className="catalog-table">
        <thead><tr>{['invoiceNo','when','register','seller','total','actions'].map(k => <th key={k}>{t(k)}</th>)}</tr></thead>
        <tbody>{sales.map(row => <tr key={row.id}>
          <td><strong><bdi>{row.invoiceNo}</bdi></strong>{row.credit && <div className="muted text-sm">{t('creditInvoice')}</div>}</td>
          <td data-field={t('when')}><SoldAt value={row.soldAt}/></td>
          <td data-field={t('register')}>#{row.registerId}</td>
          <td data-field={t('seller')}>#{row.soldById}</td>
          <td data-field={t('total')}><strong><bdi>{number(row.totalSyp)}</bdi> {t('amount')}</strong></td>
          <td><Button variant="outline" disabled={busy} onClick={() => lookup(String(row.id))}>{t('viewInvoice')}</Button></td>
        </tr>)}</tbody>
      </table>}
      <div className="flex flex-wrap gap-2 mt-4">
        {!!pages.length && <Button variant="outline" onClick={() => paginate(pages.slice(0,-1))}>{t('previousBatch')}</Button>}
        {sales.length === 50 && <Button variant="outline" onClick={() => paginate([...pages,sales[49].id])}>{t('nextBatch')}</Button>}
      </div>
    </>}</Data>}
  </section>
}

const sections = { checkout: ShoppingCart, cashbook: BookOpen, registers: Wallet, invoices: ReceiptText, customers: Users }
type Section = keyof typeof sections

function Desk({ user, branchId, branches, selectBranch, basketChanged }: {
  basketChanged: (value:boolean) => void
  user: Employee; branchId: number; branches?: Branch[]; selectBranch: (id: number) => void
}) {
  const { t } = useTranslation()
  const ops = user.roles.includes('OPERATIONS_MANAGER')
  const manager = ops || user.roles.includes('BRANCH_MANAGER')
  const seller = ops || user.roles.includes('SALES_STAFF')
  const accountant = user.roles.includes('ACCOUNTANT') && user.branchId === branchId
  const target = useContext(NoticeTarget)
  const [section, setSection] = useState<Section>(target === 'customer' && (accountant || ops) ? 'customers' : seller ? 'checkout' : manager ? 'registers' : 'cashbook')
  const [version, reload] = useState(0)
  const [invoice, issued] = useState<Invoice>()
  const [hasItems, setHasItems] = useState(false)
  function lock(value:boolean) { setHasItems(value); basketChanged(value) }
  const path = 'branches/' + branchId + '/sales'
  function change(tab: Section) {
    setSection(tab)
    reload(n => n + 1)
    issued(undefined)
    lock(false)
  }
  return <div className="directory sales-desk">
    <h1>{t(!seller && !manager ? 'accounting' : !manager && section === 'checkout' && !invoice ? 'catalog' : 'salesDesk')}</h1>
    {branches && <label className="branch-select mb-5"><Building2 size={20}/>
      <select aria-label={t('branch')} disabled={hasItems} value={branchId} onChange={e => {
        change(section)
        selectBranch(Number(e.target.value))
      }}>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
      </select>
    </label>}
    <div className="catalog-switch">
      {(Object.keys(sections) as Section[]).map(tab => {
        if (tab === 'customers' && !ops && !accountant) return null
        if (tab === 'checkout' && !seller) return null
        if ((tab === 'registers' || tab === 'cashbook') && !manager && !accountant) return null
        const Icon = sections[tab]
        return <button key={tab} disabled={hasItems} aria-pressed={section === tab} onClick={() => change(tab)}>
          <Icon size={18}/>{t(tab)}
        </button>
      })}
      <button className="ms-auto" disabled={hasItems} aria-label={t('refresh')} title={t('refresh')}
        onClick={() => change(section)}><RefreshCw size={17}/></button>
    </div>
    <div key={version}>
      {invoice ? <Receipt invoice={invoice} issued next={() => change('checkout')}/>
        : section === 'customers' ? <Customers path={path} accountant={accountant}/>
        : section === 'cashbook' ? <Cashbook path={path + '/cash'}/>
        : section === 'registers' ? <Registers path={path} manager={manager} accountant={accountant}/>
        : section === 'invoices' ? <Invoices path={path} reviewAll={manager || accountant}/>
        : <Data<Options> path={path + '/checkout'}>{options =>
          <Checkout path={path} ops={ops} options={options} lock={lock} openRegisters={manager ? () => change('registers') : undefined}
            complete={result => { lock(false); issued(result); window.scrollTo(0,0) }}/>
        }</Data>}
    </div>
  </div>
}

type Props = { basketChanged: (value:boolean) => void; user: Employee; branchId: number; selectBranch: (id: number) => void }
export default function Sales(props: Props) {
  if (!props.user.roles.includes('OPERATIONS_MANAGER')) return <Desk {...props} branchId={props.user.branchId}/>
  return <Data<Branch[]> path="branches">{branches => {
    const branch = branches.find(b => b.id === props.branchId) ?? branches[0]
    return branch ? <Desk {...props} branchId={branch.id} branches={branches}/> : <Empty/>
  }}</Data>
}
