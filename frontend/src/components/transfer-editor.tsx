import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Plus, Trash2 } from 'lucide-react'
import { ApiError, request } from '../api'
import { digits } from '../money'
import { number } from './data'
import { Editor } from './editor'
import { SearchBox } from './directory'
import { Button } from './ui/button'
import type { Balance } from './stock-editor'

type Line = { productId: number; sku: string; name: string; quantity: number }
type Manifest = {
  reference: string; fromBranchId: number; toBranchId: number; sourceId: number; destinationId: number; lines: Line[]
}
export type Shipment = Manifest & {
  id: number; status: 'IN_TRANSIT' | 'RECEIVED'; dispatchedAt: string; receivedAt: string | null
}
export type Depot = { id: number; name: string }
type Props = { path: string; depots: Depot[]; close: () => void; done: (shipment: Shipment) => void }

export function Route({ item, home, depots }: { item: Manifest; home: number; depots: Depot[] }) {
  const { t } = useTranslation()
  function place(branch: number, id: number) {
    const local = branch === home && depots.find(d => d.id === id)
    return <span className="flex items-center flex-wrap gap-x-2">
      {local && <bdi>{local.name}</bdi>}<bdi dir="ltr">{branch}-{id}</bdi>
    </span>
  }
  return <div className="shipment-route" aria-label={t('transferRoute')}>
    {place(item.fromBranchId, item.sourceId)}<ArrowRight size={17} className="rtl:rotate-180 shrink-0"/>
    {place(item.toBranchId, item.destinationId)}
  </div>
}

export function ManifestLines({ lines }: { lines: Line[] }) {
  return <ul className="shipment-lines">{lines.map(line => <li key={line.productId}>
    <span><bdi>{line.name}</bdi> <bdi className="muted text-xs">{line.sku}</bdi></span>
    <strong dir="ltr">× {number(line.quantity)}</strong>
  </li>)}</ul>
}

export function TransferEditor({ path, depots, item, close, done }: Props & { item: Manifest | Shipment }) {
  const { t } = useTranslation()
  const [uncertain, freeze] = useState(false)
  const receiving = 'id' in item
  const { reference, sourceId, toBranchId, destinationId, lines } = item
  async function save() {
    try {
      const body = receiving ? { reference } : { reference, sourceId, toBranchId, destinationId,
        lines: lines.map(({ productId, quantity }) => ({ productId, quantity })) }
      const result = await request(receiving ? path + '/' + item.id + '/receive' : path, undefined,
        { method: 'POST', body })
      done(await result.json())
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) {
        if (e.code === 'STOCK_OUT_OF_RANGE') throw new ApiError(409, 'transferOverflow')
        if (e.code === 'INSUFFICIENT_STOCK') throw new ApiError(409, 'transferShort')
        throw e
      }
      freeze(true)
      throw new ApiError(503, 'transferUnknown')
    }
  }
  return <Editor title={receiving ? 'receiveStock' : 'reviewDispatch'}
    submit={uncertain ? 'retry' : receiving ? 'receiveStock' : 'sendStock'} save={save} close={close}>
    <strong><bdi>{reference}</bdi></strong>
    <Route item={item} home={receiving ? item.toBranchId : item.fromBranchId} depots={depots}/>
    <ManifestLines lines={lines}/>
    <p className="muted text-sm">{t(receiving ? 'deliveryHint' : 'dispatchHint')}</p>
    {receiving && <label><input type="checkbox" required disabled={uncertain}/>{t('verifyDelivery')}</label>}
  </Editor>
}

function destination(raw: string, home: number) {
  const match = /^([1-9]\d{0,9})-([1-9]\d{0,9})$/.exec(digits(raw.trim()))
  if (!match) return
  const toBranchId = Number(match[1]), destinationId = Number(match[2])
  if (toBranchId !== home && toBranchId <= 2147483647 && destinationId <= 2147483647) {
    return { toBranchId, destinationId }
  }
}

export function Dispatch({ home, stock, ...props }: Props & { home: number; stock: Balance[] }) {
  const { t } = useTranslation()
  const { depots } = props
  const [sourceId, select] = useState(depots[0]?.id)
  const [code, setCode] = useState('')
  const [query, search] = useState('')
  const [basket, update] = useState<Record<number, string>>({})
  const [review, show] = useState<Manifest>()
  const [error, fail] = useState('')
  const [reference] = useState(() => 'MOVE-' + crypto.randomUUID().replaceAll('-', '').slice(0,16).toUpperCase())
  const available = stock.filter(p => p.warehouseId === sourceId && p.available > 0)
  const selected = available.filter(p => p.productId in basket)
  const choices = available.filter(p => !(p.productId in basket) &&
    (p.name + ' ' + p.sku).toLowerCase().includes(query.trim().toLowerCase()))
  function prepare(event: FormEvent) {
    event.preventDefault()
    const route = destination(code, home)
    if (!route) return fail('invalidRoute')
    const lines = selected.map(({ productId, name, sku }) => ({
      productId, name, sku, quantity: Number(digits(basket[productId].trim())),
    }))
    if (!lines.length || lines.some((l, i) => !/^\d+$/.test(digits(basket[l.productId].trim())) ||
      l.quantity < 1 || l.quantity > selected[i].available)) return fail('checkUnits')
    fail('')
    show({ reference, fromBranchId: home, sourceId, ...route, lines })
  }
  return <section className="panel">
    <div className="shipment-grid">
      <div className="min-w-0">
        <label className="grid gap-2 text-sm">{t('fromDepot')}
          <select value={sourceId} disabled={!!selected.length}
            onChange={e => { select(Number(e.target.value)); search(''); fail('') }}>
            {depots.map(w => <option key={w.id} value={w.id}>{w.name} · {home}-{w.id}</option>)}
          </select>
        </label>
        <div className="my-4"><SearchBox label={t('findProduct')} value={query} onChange={search}/></div>
        {!available.length ? <p className="muted">{t('noShippable')}</p> : selected.length === 100 ?
          <p className="muted">{t('shipmentLimit')}</p> : <div className="shipment-options">
            {choices.map(p => <button key={p.productId} aria-label={t('addShipment') + ' ' + p.sku}
              onClick={() => { update({ ...basket, [p.productId]: '1' }); fail('') }}>
              <span><strong><bdi>{p.name}</bdi></strong><br/><bdi className="muted text-xs">{p.sku}</bdi></span>
              <span className="muted text-sm">{t('available')} {number(p.available)}</span><Plus size={18}/>
            </button>)}
            {!choices.length && query && <p className="muted">{t('noMatches')}</p>}
          </div>}
      </div>
      <form className="shipment-basket" onSubmit={prepare}>
        <label className="grid gap-2 text-sm">{t('toDepot')}
          <input value={code} dir="ltr" placeholder={home === 1 ? '2-2' : '1-1'} maxLength={24} required
            onChange={e => { setCode(e.target.value); fail('') }}/>
        </label>
        <p className="muted text-sm mt-2">{t('codeHint')}</p>
        {import.meta.env.MODE === 'demo' && <Button variant="outline" className="mt-2"
          onClick={() => { setCode(home === 1 ? '2-2' : '1-1'); fail('') }}>{t(home === 1 ? 'tryAleppo' : 'tryDamascus')}</Button>}
        <h2 className="mt-5">{t('shipment')} ({selected.length})</h2>
        {selected.map(p => <div key={p.productId} className="shipment-item">
          <div><strong><bdi>{p.name}</bdi></strong>
            <div className="muted text-xs"><bdi>{p.sku}</bdi> · {t('available')} {number(p.available)}</div></div>
          <label className="text-xs grid gap-1">{t('quantity')}
            <input inputMode="numeric" dir="ltr" maxLength={10} required aria-label={t('quantity') + ' ' + p.sku}
              value={basket[p.productId]} onChange={e => { update({ ...basket, [p.productId]: e.target.value }); fail('') }}/>
          </label>
          <Button variant="icon" aria-label={t('removeLine') + ' ' + p.sku} onClick={() => {
            const next = { ...basket }
            delete next[p.productId]
            update(next)
            fail('')
          }}><Trash2 size={17}/></Button>
        </div>)}
        {error && <p role="alert" className="error mt-3">{t(error)}</p>}
        <Button type="submit" className="w-full mt-4" disabled={!selected.length}>{t('reviewDispatch')}</Button>
      </form>
    </div>
    {review && <TransferEditor {...props} item={review} close={() => show(undefined)}/>}
  </section>
}
