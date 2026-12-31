import { useContext } from 'react'
import { NoticeTarget } from './components/notifications'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Boxes, Building2, ClipboardList, History, Plus, RefreshCw, TriangleAlert } from 'lucide-react'
import type { Employee } from './api'
import { Button } from './components/ui/button'
import { Data, number } from './components/data'
import { Saved, SearchBox } from './components/directory'
import type { Branch } from './components/management-dialog'
import { Delta, ItemLabel, StockEditor, type Action, type Balance, type Counter, type Entry } from './components/stock-editor'
import './inventory-setup.css'
import './stock.css'

const tabs = { levels: Boxes, adjustments: ClipboardList, movements: History }
type Tab = keyof typeof tabs
const columns = {
  levels: ['name', 'available', 'damaged', 'threshold', 'actions'],
  adjustments: ['name', 'countReason', 'difference', 'status', 'actions'],
  movements: ['name', 'movement', 'condition', 'difference', 'when'],
}
const pageSize = 20

function StockRow({ item, ops, roles, open }: {
  item: Entry; ops: boolean; roles: Counter[]; open: (action: Action) => void
}) {
  const { t, i18n } = useTranslation()
  const date = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString(
    i18n.language === 'ar' ? 'ar-SY' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }
  )}</time>
  return <tr>
    <td><ItemLabel item={item}/>
      {'requestedAt' in item && <div className="muted text-xs mt-1">#{item.id} · {date(item.requestedAt)}</div>}
    </td>
    {'available' in item ? <>
      <td data-field={t('available')}><div><strong>{number(item.available)}</strong>
        {item.lowStock && <div className="stock-warning"><TriangleAlert size={14}/>{t('low-stock')}</div>}</div></td>
      <td data-field={t('damaged')}>{number(item.damaged)}</td>
      <td data-field={t('threshold')}>{number(item.lowThreshold)}</td>
      <td><div className="stock-actions">
        {ops && <Button variant="outline" onClick={() => open({ type: 'setThreshold', item })}>{t('setThreshold')}</Button>}
        {!!roles.length && <Button variant="outline" onClick={() => open({ type: 'recordCount', item })}>{t('recordCount')}</Button>}
      </div></td>
    </> : 'decision' in item ? <>
      <td><bdi>{item.reason}</bdi><div className="muted text-xs mt-1">{t(item.requestedAs)} #{item.requestedById}</div></td>
      <td data-field={t('difference')}><div>
        <Delta value={item.counted - item.recorded}/>
        <div className="muted text-xs mt-1">{t('recorded')} {number(item.recorded)} · {t('counted')} {number(item.counted)}</div>
      </div></td>
      <td data-field={t('status')}><div>
        <span className="state" data-active={item.decision === 'APPROVED'}>{t(item.decision)}</span>
        {item.reviewedAt && <div className="muted text-xs mt-1">{t('reviewedBy')} #{item.reviewedById} · {date(item.reviewedAt)}</div>}
      </div></td>
      <td>{item.canReview && <div className="stock-actions">
        <Button variant="outline" onClick={() => open({ type: 'reject', item })}>{t('reject')}</Button>
        <Button className="text-sm px-4 py-2" onClick={() => open({ type: 'approve', item })}>{t('approve')}</Button>
      </div>}</td>
    </> : <>
      <td data-field={t('movement')}><div>{t(item.kind)} {item.adjustmentId && '#' + item.adjustmentId}
        <div className="muted text-xs mt-1">{t('employee')} #{item.actorId}</div></div></td>
      <td data-field={t('condition')}>{t(item.condition === 'DAMAGED' ? 'damaged' : 'available')}</td>
      <td data-field={t('difference')}><Delta value={item.delta}/></td>
      <td data-field={t('when')}>{date(item.occurredAt)}</td>
    </>}
  </tr>
}

function Listing({ tab, rows, user, branchId, reload }: {
  tab: Tab; rows: Entry[]; user: Employee; branchId: number; reload: (next: Tab, saved: boolean) => void
}) {
  const { t } = useTranslation()
  const ops = user.roles.includes('OPERATIONS_MANAGER')
  const roles = user.roles.filter((role): role is Counter => user.branchId === branchId &&
    (role === 'WAREHOUSE_MANAGER' || role === 'BRANCH_MANAGER'))
  const [action, open] = useState<Action>()
  const [warehouse, select] = useState('')
  const [query, search] = useState('')
  const target = useContext(NoticeTarget)
  const [status, filter] = useState(tab === 'levels' && target === 'low' ? 'low' :
    tab === 'adjustments' && target === 'adjust' ? 'mine' : '')
  const [page, setPage] = useState(0)
  const warehouses = new Map(rows.map(row => [row.warehouseId, row.warehouse]))
  const term = query.trim().toLowerCase()
  const matches = rows.filter(row => (!warehouse || row.warehouseId === Number(warehouse)) &&
    (row.name + ' ' + row.sku).toLowerCase().includes(term))
  const filtered = matches.filter(row => !status || ('available' in row ? row.lowStock :
    'decision' in row ? (status === 'mine' ? row.canReview : row.decision === status) : row.kind === status))
  const first = page * pageSize
  const clear = () => { select(''); search(''); filter(''); setPage(0) }
  const done = () => reload(action?.type === 'recordCount' ? 'adjustments' : tab, true)
  const options = tab === 'adjustments' ? ['PENDING', 'APPROVED', 'REJECTED'] : [...new Set(rows.flatMap(r => 'kind' in r ? [r.kind] : []))]
  return <section className="panel">
    <div className="toolbar">
      <SearchBox label={t('findProduct')} value={query} onChange={value => { search(value); setPage(0) }}/>
      <select aria-label={t('warehouse')} value={warehouse} onChange={e => { select(e.target.value); setPage(0) }}>
        <option value="">{t('allWarehouses')}</option>
        {[...warehouses].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      {tab === 'levels' ? <Button variant="outline" className="alerts-toggle" aria-pressed={!!status}
        onClick={() => { filter(status ? '' : 'low'); setPage(0) }}>
        <TriangleAlert size={16}/>{t('low-stock')} <span>{matches.filter(row => 'lowStock' in row && row.lowStock).length}</span>
      </Button> : <select aria-label={t(tab === 'adjustments' ? 'status' : 'movement')} value={status}
        onChange={e => { filter(e.target.value); setPage(0) }}>
        <option value="">{t(tab === 'adjustments' ? 'allStatus' : 'allMovements')}</option>
        {tab === 'adjustments' && target === 'adjust' && <option value="mine">{t('notice_adjust')}</option>}
        {options.map(key => <option key={key} value={key}>{t(key)}</option>)}
      </select>}
      {(warehouse || query || status) && <button className="forgot" onClick={clear}>{t('clear')}</button>}
      {ops && tab === 'levels' && <Button onClick={() => open({ type: 'openStock', warehouse,
        balances: rows.filter((item): item is Balance => 'available' in item) })}><Plus size={17}/>{t('openStock')}</Button>}
    </div>
    {!filtered.length ? <p className="catalog-empty">{t(query || status || warehouse ? 'noMatches' : 'empty')}</p> :
      <table className="catalog-table stock-table">
        <thead><tr>{columns[tab].map(key => <th key={key}>{t(key)}</th>)}</tr></thead>
        <tbody>{filtered.slice(first, first + pageSize).map(item =>
          <StockRow key={'id' in item ? item.id : item.warehouseId + '-' + item.productId}
            item={item} ops={ops} roles={roles} open={open}/>)}</tbody>
      </table>}
    {filtered.length > pageSize && <div className="flex items-center justify-end gap-3 mt-4">
      <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{t('previous')}</Button>
      <bdi>{page + 1} / {Math.ceil(filtered.length / pageSize)}</bdi>
      <Button variant="outline" disabled={first + pageSize >= filtered.length} onClick={() => setPage(page + 1)}>{t('next')}</Button>
    </div>}
    {action && <StockEditor branchId={branchId} roles={roles} action={action} close={() => open(undefined)} done={done}/>}
  </section>
}

function Inventory({ user, branchId }: { user: Employee; branchId: number }) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<Tab>(useContext(NoticeTarget) === 'adjust' ? 'adjustments' : 'levels')
  const [revision, refresh] = useState(0)
  const [saved, setSaved] = useState(false)
  const path = 'branches/' + branchId + '/inventory' + (tab === 'levels' ? '' : '/' + tab)
  function reload(next: Tab, success = false) {
    setTab(next)
    setSaved(success)
    refresh(value => value + 1)
  }
  return <div className="directory catalog-directory">
    <div className="catalog-switch">
      {(Object.keys(tabs) as Tab[]).map(key => {
        const Icon = tabs[key]
        return <button key={key} aria-pressed={tab === key} onClick={() => reload(key)}><Icon size={18}/>{t(key)}</button>
      })}
      <button className="stock-refresh" aria-label={t('refresh')} title={t('refresh')} onClick={() => reload(tab)}><RefreshCw size={17}/></button>
    </div>
    {saved && <Saved/>}
    <Data<Entry[]> key={revision} path={path}>{rows =>
      <Listing tab={tab} user={user} branchId={branchId} rows={rows} reload={reload}/>
    }</Data>
  </div>
}

export default function Stock({ user, branchId, selectBranch }: {
  user: Employee; branchId: number; selectBranch: (id: number) => void
}) {
  const { t } = useTranslation()
  if (!user.roles.includes('OPERATIONS_MANAGER')) return <Inventory user={user} branchId={user.branchId}/>
  return <Data<Branch[]> path="branches">{branches => {
    const branch = branches.find(b => b.id === branchId) ?? branches[0]
    if (!branch) return <p>{t('BRANCH_NOT_FOUND')}</p>
    return <div className="directory">
      <label className="branch-select mb-5"><Building2 size={20}/>
        <select aria-label={t('branch')} value={branch.id} onChange={e => selectBranch(Number(e.target.value))}>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
        </select>
      </label>
      <Inventory key={branch.id} user={user} branchId={branch.id}/>
    </div>
  }}</Data>
}
