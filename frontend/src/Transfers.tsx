import { useContext } from 'react'
import { NoticeTarget } from './components/notifications'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownLeft, ArrowUpRight, Building2, CheckCircle2, Plus, RefreshCw, Search, Truck } from 'lucide-react'
import type { Employee } from './api'
import { Data, number } from './components/data'
import { Button } from './components/ui/button'
import { SoldAt } from './components/receipt'
import type { Branch } from './components/management-dialog'
import type { Balance } from './components/stock-editor'
import { Dispatch, ManifestLines, Route, TransferEditor, type Depot, type Shipment } from './components/transfer-editor'
import './management.css'
import './transfers.css'

type Transit = { incoming: number; outgoing: number }
type Scope = { home: number; canMove: boolean; path: string; depots: Depot[] }

function Summary({ path, home, depots }: Scope) {
  const { t } = useTranslation()
  return <section className="panel shipment-summary">
    <div>
      <h2>{t('myCodes')}</h2>
      <p className="muted text-sm my-2">{t('shareCode')}</p>
      <div className="tags">{depots.map(w => <span key={w.id}>
        <bdi>{w.name}</bdi> · <strong><bdi dir="ltr">{home}-{w.id}</bdi></strong>
      </span>)}</div>
    </div>
    <div>
      <h2 className="flex items-center gap-2"><Truck size={20}/>{t('transitTotals')}</h2>
      <Data<Transit[]> path={path + '/in-transit'}>{rows => <div className="flex flex-wrap gap-5 mt-3">
        <span className="summary"><ArrowDownLeft size={18}/>{t('INBOUND')} <strong>{number(rows.reduce((n,r) => n + r.incoming, 0))}</strong></span>
        <span className="summary"><ArrowUpRight size={18}/>{t('OUTBOUND')} <strong>{number(rows.reduce((n,r) => n + r.outgoing, 0))}</strong></span>
      </div>}</Data>
    </div>
  </section>
}

function History({ scope, done }: { scope: Scope; done: (item: Shipment) => void }) {
  const { t } = useTranslation()
  const { path, home, canMove, depots } = scope
  const incoming = useContext(NoticeTarget) === 'incoming'
  const [direction, select] = useState(incoming ? 'INBOUND' : '')
  const [status, filter] = useState(incoming ? 'IN_TRANSIT' : '')
  const [text, type] = useState('')
  const [reference, lookup] = useState('')
  const [invalid, warn] = useState(false)
  const [pages, paginate] = useState<number[]>([])
  const [receiving, receive] = useState<Shipment>()
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (direction) params.set('direction', direction)
  if (reference) params.set('reference', reference)
  if (pages.length) params.set('beforeId', String(pages.at(-1)))
  function search(event: FormEvent) {
    event.preventDefault()
    const value = text.trim().toUpperCase()
    if (value && !/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(value)) return warn(true)
    lookup(value)
    paginate([])
  }
  return <>
    <form className="toolbar" onSubmit={search}>
      <label className="directory-search"><Search size={18}/>
        <input type="search" dir="auto" maxLength={64} aria-label={t('transferRef')} placeholder={t('transferRef')}
          value={text} onChange={e => { type(e.target.value); warn(false); if (!e.target.value) { lookup(''); paginate([]) } }}/>
      </label>
      <Button variant="outline" type="submit">{t('findTransfer')}</Button>
      <select aria-label={t('direction')} value={direction} onChange={e => { select(e.target.value); paginate([]) }}>
        <option value="">{t('bothWays')}</option>
        <option value="INBOUND">{t('INBOUND')}</option><option value="OUTBOUND">{t('OUTBOUND')}</option>
      </select>
      <select aria-label={t('status')} value={status} onChange={e => { filter(e.target.value); paginate([]) }}>
        <option value="">{t('allStatus')}</option>
        <option value="IN_TRANSIT">{t('IN_TRANSIT')}</option><option value="RECEIVED">{t('RECEIVED')}</option>
      </select>
      {(text || status || direction) && <Button variant="outline" onClick={() => {
        type(''); lookup(''); warn(false); select(''); filter(''); paginate([])
      }}>{t('clear')}</Button>}
    </form>
    {invalid && <p className="error mb-4" role="alert">{t('invalidTransferRef')}</p>}
    <Data<Shipment[]> path={path + '?' + params}>{rows => <div className="grid gap-4">
      {!rows.length && <p className="panel muted text-center">{t('noTransfers')}</p>}
      {rows.map(item => {
        const incoming = item.toBranchId === home
        const complete = item.status === 'RECEIVED'
        const Icon = incoming ? ArrowDownLeft : ArrowUpRight
        return <article className="panel shipment-card" key={item.id}>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="person">
              <span className="initial"><Icon size={20}/></span>
              <div><small className="muted">{t(incoming ? 'INBOUND' : 'OUTBOUND')}</small>
                <h2><bdi>{item.reference}</bdi></h2></div>
            </div>
            <span className="state" data-active={complete}>{t(item.status)}</span>
          </div>
          <Route item={item} home={home} depots={depots}/>
          <ManifestLines lines={item.lines}/>
          <div className="flex justify-between flex-wrap gap-3 items-center">
            <div className="muted text-sm">
              <div>{t('sentAt')} <SoldAt value={item.dispatchedAt}/></div>
              {item.receivedAt && <div>{t('arrivedAt')} <SoldAt value={item.receivedAt}/></div>}
            </div>
            {canMove && incoming && !complete && <Button onClick={() => receive(item)}>{t('receiveStock')}</Button>}
          </div>
        </article>
      })}
      <div className="flex gap-3">
        {!!pages.length && <Button variant="outline" onClick={() => paginate(pages.slice(0,-1))}>{t('previousBatch')}</Button>}
        {rows.length === 50 && <Button variant="outline" onClick={() => paginate([...pages, rows[49].id])}>{t('nextBatch')}</Button>}
      </div>
    </div>}</Data>
    {receiving && <TransferEditor path={path} depots={depots} item={receiving} done={done} close={() => receive(undefined)}/>}
  </>
}

function Desk({ user, home, branches, selectBranch }: {
  user: Employee; home: number; branches?: Branch[]; selectBranch: (id: number) => void
}) {
  const { t } = useTranslation()
  const canMove = user.roles.includes('WAREHOUSE_MANAGER') && home === user.branchId
  const [creating, create] = useState(false)
  const [result, saved] = useState<Shipment>()
  const [version, reload] = useState(0)
  const root = 'branches/' + home
  const path = root + '/transfers'
  function refresh(item?: Shipment) {
    saved(item)
    create(false)
    reload(n => n + 1)
    if (item) window.scrollTo(0,0)
  }
  return <div className="directory shipments">
    <Data<Depot[]> path={path + '/warehouses'} key={version}>{depots => {
      const scope = { path, home, canMove, depots }
      return <>
        <div className="toolbar">
          {creating && <h2>{t('newTransfer')}</h2>}
          {branches && <label className="branch-select"><Building2 size={20}/>
            <select aria-label={t('branch')} disabled={creating} value={home} onChange={e => selectBranch(Number(e.target.value))}>
              {branches.map(b => <option value={b.id} key={b.id}>{b.name} ({b.code})</option>)}
            </select>
          </label>}
          {!canMove && <span className="muted text-sm">{t('readOnly')}</span>}
          {creating ? <Button variant="outline" className="ms-auto" onClick={() => refresh()}>{t('cancel')}</Button>
          : <div className="ms-auto flex gap-2 items-center">
            <Button variant="icon" aria-label={t('refresh')} title={t('refresh')} onClick={() => refresh()}><RefreshCw size={18}/></Button>
            {canMove && !!depots.length && <Button onClick={() => { saved(undefined); create(true) }}>
              <Plus size={18}/>{t('newTransfer')}</Button>}
          </div>}
        </div>
        {result && <p className="saved flex-wrap" role="status"><CheckCircle2 size={18}/>
          {t(result.status === 'RECEIVED' ? 'transferReceived' : 'transferSent')} <strong><bdi>{result.reference}</bdi></strong></p>}
        {canMove && creating ? <Data<Balance[]> path={root + '/inventory'}>{stock =>
          <Dispatch {...scope} stock={stock} done={refresh} close={() => refresh()}/>
        }</Data> : <>
          {depots.length ? <Summary {...scope}/> : <p className="muted mb-4">{t('needWarehouse')}</p>}
          <History scope={scope} done={refresh}/>
        </>}
      </>
    }}</Data>
  </div>
}

type Props = { user: Employee; branchId: number; selectBranch: (id: number) => void }
export default function Transfers(props: Props) {
  if (!props.user.roles.includes('OPERATIONS_MANAGER')) return <Desk {...props} home={props.user.branchId}/>
  return <Data<Branch[]> path="branches">{branches => {
    const branch = branches.find(b => b.id === props.branchId) ?? branches[0]
    return branch && <Desk {...props} key={branch.id} home={branch.id} branches={branches}/>
  }}</Data>
}
