import { useContext } from 'react'
import { NoticeTarget } from './components/notifications'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Building2, Plus, RefreshCw, Truck, X } from 'lucide-react'
import { ApiError, request, type Employee } from './api'
import { decimal, digits, hundredths, amount } from './money'
import { Data, Empty, number } from './components/data'
import { Editor } from './components/editor'
import { SearchBox } from './components/directory'
import { SoldAt } from './components/receipt'
import { Button } from './components/ui/button'
import type { Branch } from './components/management-dialog'
import './inventory-setup.css'
import './transfers.css'

type Product = { productId: number; name: string; sku: string }
type Choice = Product & { supplierId: number; supplier: string; unitCostSyp: string }
type Options = { warehouses: { id: number; name: string }[]; products: Choice[] }
type Draft = Choice & { qty: string }
type Order = {
  id: number; reference: string; supplier: string; warehouse: string; orderedAt: string; closedAt: string | null
  status: 'ORDERED' | 'RECEIVED' | 'CANCELLED'; totalSyp?: string
  lines: (Product & { quantity: number; unitCostSyp?: string })[]
}
type DialogProps = { path: string; close: () => void; done: (order: Order) => void }

function quantity(raw: string) {
  const value = digits(raw.trim())
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647) throw new ApiError(400, 'invalidQuantity')
  return Number(value)
}

function preview(lines: Draft[]) {
  try {
    return decimal(lines.reduce((sum, item) => sum + BigInt(quantity(item.qty)) * hundredths(item.unitCostSyp), 0n))
  } catch { return undefined }
}

function NewOrder({ options, path, done, close }: DialogProps & { options: Options }) {
  const { t } = useTranslation()
  const [reference] = useState(() => 'PO-' + crypto.randomUUID().toUpperCase())
  const [warehouse, setWarehouse] = useState('')
  const [supplier, setSupplier] = useState('')
  const [lines, setLines] = useState<Draft[]>([])
  const [retry, freeze] = useState(false)
  const vendors = new Map(options.products.map(p => [p.supplierId,p.supplier]))
  const available = options.products.filter(p => p.supplierId === Number(supplier)
    && !lines.some(l => l.productId === p.productId))
  const total = preview(lines)
  function change(id: number, patch: Partial<Pick<Draft, 'qty' | 'unitCostSyp'>>) {
    setLines(lines.map(line => line.productId === id ? { ...line, ...patch } : line))
  }
  async function save() {
    if (!lines.length) throw new ApiError(400, 'purchaseEmpty')
    const body = { reference, warehouseId: Number(warehouse), supplierId: Number(supplier),
      lines: lines.map(l => ({ productId: l.productId, quantity: quantity(l.qty), unitCostSyp: amount(l.unitCostSyp) })) }
    try {
      const result = await request(path, undefined, { method: 'POST', body })
      done(await result.json())
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) throw e
      freeze(true)
      throw new ApiError(503, 'purchaseUnknown')
    }
  }
  return <Editor title="newPurchase" submit={retry ? 'retry' : 'savePurchase'} save={save} close={close}>
    <fieldset disabled={retry} className="grid grid-cols-1 gap-4 min-w-0">
      <label>{t('warehouse')}<select aria-label={t('warehouse')} value={warehouse} required onChange={e => setWarehouse(e.target.value)}>
        <option value="" disabled>{t('chooseWarehouse')}</option>
        {options.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select></label>
      <label>{t('supplier')}<select aria-label={t('supplier')} required value={supplier} disabled={!!lines.length} onChange={e => setSupplier(e.target.value)}>
        <option value="" disabled>—</option>
        {[...vendors].map(([id,name]) => <option key={id} value={id}>{name} · #{id}</option>)}
      </select></label>
      <label>{t('addProduct')}<select aria-label={t('addProduct')} value="" disabled={!available.length || lines.length >= 100}
        onChange={e => {
          const selected = available.find(p => p.productId === Number(e.target.value))
          if (selected) setLines([...lines, { ...selected, qty: '1' }])
        }}>
        <option value="" disabled>{t('chooseProduct')}</option>
        {available.map(p => <option key={p.productId} value={p.productId}>{p.sku} · {p.name}</option>)}
      </select></label>
      {lines.map(item => <div key={item.productId} className="grid gap-2 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <strong><bdi>{item.name}</bdi> · <bdi>{item.sku}</bdi></strong>
          <Button variant="icon" aria-label={t('removeLine') + ' ' + item.sku}
            onClick={() => setLines(lines.filter(l => l.productId !== item.productId))}><X size={17}/></Button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label>{t('quantity')}<input required dir="ltr" inputMode="numeric" value={item.qty}
            aria-label={t('quantity') + ' ' + item.sku} onChange={e => change(item.productId, { qty: e.target.value })}/></label>
          <label>{t('cost')}<input required dir="ltr" inputMode="decimal" value={item.unitCostSyp}
            aria-label={t('cost') + ' ' + item.sku} onChange={e => change(item.productId, { unitCostSyp: e.target.value })}/></label>
        </div>
      </div>)}
      <strong className="shipment-route flex-wrap">{t('total')} <bdi>{total == null ? '—' : number(total)}</bdi> {t('amount')}</strong>
      <p className="muted text-sm">{t('purchaseHint')}</p>
      <small className="muted break-all"><bdi>{reference}</bdi></small>
    </fieldset>
  </Editor>
}

function Details({ order }: { order: Order }) {
  const { t } = useTranslation()
  return <>
    <div className="shipment-route flex-wrap"><Truck size={18}/><bdi>{order.supplier}</bdi> · <bdi>{order.warehouse}</bdi></div>
    <ul className="shipment-lines">{order.lines.map(line => <li key={line.productId}>
      <div><bdi>{line.name}</bdi> <small className="muted"><bdi>{line.sku}</bdi></small>
        {line.unitCostSyp != null && <div className="muted text-sm">{t('cost')} <bdi>{number(line.unitCostSyp)}</bdi></div>}
      </div>
      <strong dir="ltr">× {number(line.quantity)}</strong>
    </li>)}</ul>
    {order.totalSyp != null && <strong>{t('total')} <bdi>{number(order.totalSyp)}</bdi> {t('amount')}</strong>}
  </>
}

function Finish({ order, receive, path, done, close }: DialogProps & { order: Order; receive: boolean }) {
  const { t } = useTranslation()
  const action = receive ? 'receivePurchase' : 'cancelPurchase'
  async function save() {
    try {
      const response = await request(path + '/' + order.id + (receive ? '/receive' : '/cancel'), undefined,
        { method: 'POST', body: { reference: order.reference } })
      done(await response.json())
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STOCK_OUT_OF_RANGE') throw new ApiError(409, 'purchaseLimit')
      throw e
    }
  }
  return <Editor title={action} submit={action} save={save} close={close} danger={!receive}>
    <strong className="break-all"><bdi>{order.reference}</bdi></strong>
    <Details order={order}/>
    <label><input type="checkbox" required/>{t(receive ? 'verifyPurchase' : 'verifyCancelPurchase')}</label>
  </Editor>
}

function Orders({ branchId, ops, warehouse }: { branchId: number; ops: boolean; warehouse: boolean }) {
  const { t } = useTranslation()
  const path = 'branches/' + branchId + '/purchases'
  const [dialog, show] = useState<'new' | { order: Order; receive: boolean }>()
  const [saved, setSaved] = useState<Order>()
  const [revision, refresh] = useState(0)
  const [status, filter] = useState(useContext(NoticeTarget) === 'delivery' ? 'ORDERED' : '')
  const [query, search] = useState('')
  const [text, type] = useState('')
  const [pages, paginate] = useState<number[]>([])
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (query) params.set('q', query)
  if (pages.length) params.set('beforeId', String(pages.at(-1)))
  function done(order: Order) {
    show(undefined)
    setSaved(order)
    search(''); type(''); filter(''); paginate([])
    refresh(n => n + 1)
  }
  const props = { path, done, close: () => show(undefined) }
  return <div className="shipments">
    <form className="toolbar" onSubmit={event => {
      event.preventDefault()
      search(text.trim()); paginate([]); setSaved(undefined)
    }}>
      <SearchBox label={t('findPurchase')} value={text} onChange={value => {
        type(value)
        if (!value) { search(''); paginate([]) }
      }}/>
      <Button type="submit" variant="outline">{t('auditApply')}</Button>
      <select aria-label={t('status')} value={status} onChange={e => {
        filter(e.target.value); paginate([]); setSaved(undefined)
      }}>
        <option value="">{t('allStatus')}</option>
        {['ORDERED','RECEIVED','CANCELLED'].map(key => <option value={key} key={key}>{t(key)}</option>)}
      </select>
      <Button aria-label={t('refresh')} variant="icon" onClick={() => { refresh(n => n + 1); setSaved(undefined) }}>
        <RefreshCw size={18}/>
      </Button>
      {ops && <Button onClick={() => show('new')}><Plus size={18}/>{t('newPurchase')}</Button>}
    </form>
    {saved && <p className="saved" role="status"><bdi>{saved.reference}</bdi> · {t(saved.status)}</p>}
    <Data<Order[]> key={revision} path={path + '?' + params}>{orders => <div className="grid gap-4">
      {!orders.length && <section className="panel"><Empty/></section>}
      {orders.map(order => <article key={order.id} className="panel shipment-card">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2><bdi>{order.reference}</bdi></h2>
          <strong className="text-sm">{t(order.status)}</strong>
        </div>
        <Details order={order}/>
        <div className="flex flex-wrap gap-3 justify-between items-center">
          <div className="text-sm muted">
            <div>{t('orderedAt')} <SoldAt value={order.orderedAt}/></div>
            {order.closedAt && <div>{t(order.status)} <SoldAt value={order.closedAt}/></div>}
          </div>
          {order.status === 'ORDERED' && <div className="flex flex-wrap gap-2">
            {ops && <Button variant="outline" onClick={() => show({ order, receive: false })}>{t('cancelPurchase')}</Button>}
            {warehouse && <Button onClick={() => show({ order, receive: true })}>{t('receivePurchase')}</Button>}
          </div>}
        </div>
      </article>)}
      <div className="flex gap-2 flex-wrap">
        {!!pages.length && <Button variant="outline" onClick={() => paginate(pages.slice(0,-1))}>{t('previousBatch')}</Button>}
        {orders.length === 50 && <Button variant="outline" onClick={() => paginate([...pages,orders[49].id])}>{t('nextBatch')}</Button>}
      </div>
    </div>}</Data>
    {dialog === 'new' ? <Data<Options> path={path + '/options'}>{options =>
      options.warehouses.length && options.products.length ? <NewOrder options={options} {...props}/> :
        <section className="panel"><p role="alert">{t(options.warehouses.length ? 'purchaseNoProducts' : 'needWarehouse')}</p>
          <Button className="mt-4" onClick={props.close}>{t('close')}</Button></section>
    }</Data> : dialog && <Finish {...props} {...dialog}/>}
  </div>
}

type Props = { user: Employee; branchId: number; selectBranch: (id: number) => void }
export default function Purchases({ user, branchId, selectBranch }: Props) {
  const { t } = useTranslation()
  const warehouse = user.roles.includes('WAREHOUSE_MANAGER')
  if (!user.roles.includes('OPERATIONS_MANAGER')) return <div className="directory">
    <Orders ops={false} warehouse={warehouse} branchId={user.branchId}/>
  </div>
  return <Data<Branch[]> path="branches">{branches => {
    const branch = branches.find(b => b.id === branchId) ?? branches[0]
    return branch ? <div className="directory">
      <label className="branch-select mb-5"><Building2 size={20}/>
        <select aria-label={t('branch')} value={branch.id} onChange={e => selectBranch(Number(e.target.value))}>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
        </select>
      </label>
      <Orders key={branch.id} ops warehouse={warehouse && user.branchId === branch.id} branchId={branch.id}/>
    </div> : <Empty/>
  }}</Data>
}
