import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Minus, Package, Plus, ShoppingCart, Trash2 } from 'lucide-react'
import { ApiError, request } from '../api'
import { amount, digits, decimal, hundredths } from '../money'
import { number } from './data'
import { SearchBox } from './directory'
import { Editor } from './editor'
import { Totals, type Invoice } from './receipt'
import { Button } from './ui/button'

type Product = { productId: number; name: string; sku: string; warehouseId: number; warehouse: string; priceSyp: string }
export type Options = { customers?: { id: number; name: string; lastFour: string }[]; products: Product[]; registers: { id: number; name: string }[] }
type Line = { product: Product; quantity: string; discount: string }
type Props = {
  path: string; ops: boolean; options: Options; lock: (busy: boolean) => void
  complete: (invoice: Invoice) => void; openRegisters?: () => void
}

function calculate(line: Line) {
  const raw = digits(line.quantity.trim())
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2147483647) return { error: 'invalidQuantity' } as const
  const quantity = Number(raw)
  const gross = hundredths(line.product.priceSyp) * BigInt(quantity)
  let discount: bigint
  try { discount = hundredths(line.discount.trim() || '0') }
  catch { return { error: 'invalidAmount' } as const }
  if (discount > gross) return { error: 'INVALID_DISCOUNT' } as const
  return { quantity, gross, discount, total: gross - discount }
}

function basket(lines: Line[], ops: boolean) {
  const items = []
  let gross = 0n, discount = 0n
  for (const line of lines) {
    const value = calculate(line)
    if ('error' in value) return
    gross += value.gross
    discount += value.discount
    items.push({ productId: line.product.productId, quantity: value.quantity, expectedPriceSyp: line.product.priceSyp,
      ...(ops && value.discount > 0n && { discountSyp: decimal(value.discount) }) })
  }
  return { items, gross: decimal(gross), discount: decimal(discount), total: decimal(gross - discount) }
}

function BasketItem({ line, ops, update, remove }: {
  line: Line; ops: boolean; update: (patch: Partial<Line>) => void; remove: () => void
}) {
  const { t } = useTranslation()
  const value = calculate(line)
  const quantity = Number(digits(line.quantity))
  const step = (delta: number) => update({ quantity: String(Number.isInteger(quantity) ? quantity + delta : 1) })
  return <li>
    <div className="flex items-center justify-between gap-2">
      <div><strong><bdi>{line.product.name}</bdi></strong>
        <p className="muted text-xs"><bdi>{line.product.sku}</bdi> · <bdi>{number(line.product.priceSyp)}</bdi> {t('amount')}</p>
      </div>
      <Button variant="icon" aria-label={t('removeLine')} title={t('removeLine')} onClick={remove}><Trash2 size={17}/></Button>
    </div>
    <div className="line-edit">
      <div className="stepper">
        <Button variant="icon" disabled={!(quantity > 1)} aria-label={t('decrease')} onClick={() => step(-1)}><Minus size={16}/></Button>
        <input aria-label={t('quantity')} inputMode="numeric" dir="ltr" maxLength={10} value={line.quantity}
          onChange={e => update({ quantity: e.target.value })}/>
        <Button variant="icon" disabled={quantity >= 2147483647} aria-label={t('increase')} onClick={() => step(1)}><Plus size={16}/></Button>
      </div>
      {ops && <label>{t('lineDiscount')}<input inputMode="decimal" dir="ltr" placeholder="0" maxLength={19}
        value={line.discount} onChange={e => update({ discount: e.target.value })}/></label>}
    </div>
    {value.error ? <p role="alert" className="error">{t(value.error)}</p>
      : <p className="text-end font-semibold"><bdi>{number(decimal(value.total))}</bdi> {t('amount')}</p>}
  </li>
}

export function Checkout({ path, ops, options, lock, openRegisters, complete }: Props) {
  const { t } = useTranslation()
  const { products, registers } = options
  const warehouses = new Map(products.map(p => [p.warehouseId, p.warehouse]))
  const [warehouseId, warehouse] = useState(products[0]?.warehouseId ?? 0)
  const [registerId, register] = useState(registers[0]?.id ?? 0)
  const [lines, setLines] = useState<Line[]>([])
  const [query, search] = useState('')
  const [credit, setCredit] = useState(false)
  const [customerId, pickCustomer] = useState('')
  const [deposit, setDeposit] = useState('0')
  const [review, show] = useState(false)
  const [invoiceNo] = useState(() => 'BF-' + crypto.randomUUID().replaceAll('-', '').slice(0,16).toUpperCase())
  const [uncertain, flag] = useState(false)
  const order = basket(lines, ops)
  const term = query.trim().toLowerCase()
  const visible = products.filter(p => p.warehouseId === warehouseId && (p.name + ' ' + p.sku).toLowerCase().includes(term))
  function update(items: Line[]) {
    lock(items.length > 0)
    if (!items.length) { setCredit(false); pickCustomer(''); setDeposit('0') }
    setLines(items)
  }
  function add(product: Product) {
    const item = lines.find(line => line.product.productId === product.productId)
    if (item) {
      const current = Number(digits(item.quantity))
      if (current >= 2147483647) return
      update(lines.map(line => line !== item ? line : { ...line,
        quantity: String(Number.isInteger(current) && current > 0 ? current + 1 : 1) }))
    } else update([...lines, { product, quantity: '1', discount: '' }])
  }

  let depositSyp = ''
  try { depositSyp = amount(deposit) } catch { /* Show validation inline while typing. */ }
  const customer = options.customers?.find(c => c.id === Number(customerId))
  const outstanding = order && depositSyp ? BigInt(order.total.replace('.', '')) - hundredths(depositSyp) : 0n
  const validCredit = !!customer && outstanding > 0n
  async function submit() {
    if (credit && !validCredit) throw new ApiError(400, 'INVALID_DEPOSIT')
    if (!order || !order.items.length || !registerId) throw new ApiError(400, 'INVALID_REQUEST')
    try {
      const result = await request(path, undefined, { method: 'POST',
        body: { invoiceNo, warehouseId, registerId, lines: order.items,
          ...(credit && { credit: { customerId: Number(customerId), depositSyp } }) } })
      complete(await result.json())
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) throw e
      flag(true)
      throw new ApiError(503, 'uncertainSale')
    }
  }

  return <>
    {!registers.length && <div className="catalog-notice">
      <p>{t('noRegister')}</p>
      {openRegisters && <Button variant="outline" onClick={openRegisters}>{t('registers')}</Button>}
    </div>}
    <div className="checkout-grid">
      <section className="panel">
        <div className="sale-selectors">
          <label>{t('warehouse')}<select value={warehouseId} disabled={!!lines.length || !warehouses.size}
            onChange={e => { warehouse(Number(e.target.value)); search('') }}>
            {[...warehouses].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>{t('register')}<select value={registerId} disabled={!registers.length || uncertain}
            onChange={e => register(Number(e.target.value))}>
            {registers.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label>
        </div>
        <SearchBox label={t('findProduct')} value={query} onChange={search}/>
        <div className="sale-products">
          {visible.map(p => <button key={p.productId} aria-label={t('addToCart') + ' ' + p.sku}
            disabled={!registerId || uncertain || (lines.length >= 100 && !lines.some(l => l.product.productId === p.productId))}
            onClick={() => add(p)}>
            <span className="initial"><Package size={18}/></span>
            <span><strong><bdi>{p.name}</bdi></strong><small className="muted block"><bdi>{p.sku}</bdi></small></span>
            <span className="sale-price"><bdi>{number(p.priceSyp)}</bdi> {t('amount')}</span><Plus size={18}/>
          </button>)}
        </div>
        {!visible.length && <p className="catalog-empty">{t(products.length ? 'noMatches' : 'noSaleProducts')}</p>}
      </section>
      <section className="panel basket">
        <div className="flex justify-between gap-3 items-center">
          <h2 className="flex items-center gap-2"><ShoppingCart size={19}/>{t('basket')} ({lines.length})</h2>
          {!!lines.length && !uncertain && <button className="forgot" onClick={() => update([])}>{t('clearBasket')}</button>}
        </div>
        {!lines.length && <p className="muted my-6 text-sm">{t('emptyBasket')}</p>}
        <fieldset disabled={uncertain} className="min-w-0">
          <ul>{lines.map(line => <BasketItem key={line.product.productId} line={line} ops={ops}
            update={patch => update(lines.map(item => item === line ? { ...line, ...patch } : item))}
            remove={() => update(lines.filter(item => item !== line))}/>)}</ul>
        </fieldset>
        {lines.length === 100 && <p className="muted text-sm">{t('basketLimit')}</p>}
        {order && <Totals {...order}/>}
        {!!lines.length && options.customers && <fieldset disabled={uncertain} className="grid gap-3 mb-4 min-w-0">
          <label>{t('saleMethod')}<select value={credit ? 'credit' : 'cash'}
            onChange={e => setCredit(e.target.value === 'credit')}>
            <option value="cash">{t('cashInvoice')}</option>
            <option value="credit">{t('creditInvoice')}</option>
          </select></label>
          {credit && (!options.customers.length ? <p className="muted text-sm">{t('noCustomers')}</p> : <>
            <label>{t('customer')}<select value={customerId} onChange={e => pickCustomer(e.target.value)}>
              <option disabled value="">{t('selectCustomer')}</option>
              {options.customers.map(c => <option key={c.id} value={c.id}>{c.name} · #{c.id} · …{c.lastFour}</option>)}
            </select></label>
            <label>{t('depositSyp')}<input dir="ltr" inputMode="decimal" value={deposit} onChange={e => setDeposit(e.target.value)}/></label>
            {order && (outstanding > 0n
              ? <strong>{t('debt')} <bdi>{number(decimal(outstanding))}</bdi> {t('amount')}</strong>
              : <p role="alert" className="error">{t('INVALID_DEPOSIT')}</p>)}
          </>)}
        </fieldset>}
        {uncertain && <p className="error mb-3">{t('uncertainSale')} <bdi>{invoiceNo}</bdi></p>}
        <Button className="w-full" disabled={!order || !lines.length || !registerId || (credit && !validCredit)} onClick={() => show(true)}>
          {t(uncertain ? 'retry' : 'reviewSale')}
        </Button>
        {!!lines.length && !uncertain && <p className="muted text-xs mt-3">{t('cartScope')}</p>}
      </section>
    </div>
    {review && order && <Editor title="reviewSale" submit={uncertain ? 'retry' : credit ? 'issueCredit' : 'issueInvoice'}
      close={() => show(false)} save={submit}>
      <div><strong><bdi>{invoiceNo}</bdi></strong>
        <p className="muted"><bdi>{warehouses.get(warehouseId)}</bdi> · <bdi>{registers.find(r => r.id === registerId)?.name}</bdi></p>
      </div>
      {lines.map((line, i) => <div key={line.product.productId} className="flex justify-between gap-3">
        <span><bdi>{line.product.name}</bdi> · <bdi>{line.product.sku}</bdi></span>
        <bdi className="shrink-0">{order.items[i].quantity} × {number(line.product.priceSyp)}</bdi>
      </div>)}
      <Totals {...order}/>
      {credit && customer && <div className="grid gap-1">
        <strong>{t('creditInvoice')} · <bdi>{customer.name} #{customer.id}</bdi></strong>
        <span>{t('depositSyp')} <bdi>{number(depositSyp)}</bdi> {t('amount')}</span>
        <strong>{t('debt')} <bdi>{number(decimal(outstanding))}</bdi> {t('amount')}</strong>
      </div>}
      <p className="muted text-sm">{t(uncertain ? 'uncertainSale' : credit ? 'creditHint' : 'cashHint')}</p>
    </Editor>}
  </>
}
