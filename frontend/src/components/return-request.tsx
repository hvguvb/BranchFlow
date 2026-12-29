import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
import { ApiError, get, request } from '../api'
import { digits, decimal } from '../money'
import { newReference, type Choice, type Item, type Outcome } from '../return-steps'
import { Data, number } from './data'
import { Editor } from './editor'
import { Button } from './ui/button'

type Capacity = Item & { remaining: number; refundableSyp: string }
type Invoice = { invoiceNo: string; lines: Capacity[] }
type Props = { path: string; done: (outcome: Outcome) => void }

// Match PostgreSQL return_share. Allocate the remaining discount in integer
// hundredths, rounding only once per selected invoice line.
function estimate(line: Capacity, quantity: number) {
  if (!quantity) return 0n
  const [whole, fraction = ''] = line.refundableSyp.split('.')
  const cents = BigInt(whole + fraction.padEnd(2, '0'))
  const capacity = BigInt(line.remaining)
  return (2n * cents * BigInt(quantity) + capacity) / (2n * capacity)
}

function ReturnForm({ path, invoice, choices, done }: Props & { invoice: Invoice; choices: Choice[] }) {
  const { t } = useTranslation()
  const [warehouseId, choose] = useState(choices.length === 1 ? choices[0].id : 0)
  const allQuantities = () => Object.fromEntries(invoice.lines.map(line => [line.saleLineId, String(line.remaining)]))
  const [values, edit] = useState<Record<number, string>>(() => invoice.lines.length === 1 ? allQuantities() : {})
  const [reference] = useState(() => newReference('RT'))
  const [confirm, show] = useState(false)
  const [uncertain, flag] = useState(false)
  const lines = invoice.lines.map(line => {
    const raw = digits(values[line.saleLineId]?.trim() || '0')
    const invalid = !/^\d+$/.test(raw) || Number(raw) > line.remaining
    const quantity = invalid ? 0 : Number(raw)
    return { ...line, quantity, invalid, share: estimate(line, quantity) }
  })
  const selected = lines.filter(l => l.quantity)
  const total = number(decimal(selected.reduce((sum, line) => sum + line.share, 0n)))
  const invalid = lines.some(l => l.invalid)
  const exhausted = !lines.some(l => l.remaining)
  const warehousePicker = <select aria-label={t('receivingWarehouse')} required disabled={uncertain || !choices.length}
    value={warehouseId || ''} onChange={e => choose(Number(e.target.value))}>
    <option value="" disabled>{t('chooseWarehouse')}</option>
    {choices.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
  </select>
  async function send() {
    if (!warehouseId) throw new ApiError(400, 'chooseWarehouse')
    try {
      await request(path, undefined, { method: 'POST', body: {
        invoiceNo: invoice.invoiceNo, reference, warehouseId,
        lines: selected.map(({ saleLineId, quantity }) => ({ saleLineId, quantity })),
      } })
      done({ reference, message: 'requestSent' })
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) throw e
      flag(true)
      throw new ApiError(503, 'uncertainReturn')
    }
  }
  return <section className="panel return-card">
    <div className="return-head">
      <h2>{t('invoiceNo')} <bdi>{invoice.invoiceNo}</bdi></h2>
      {lines.length > 1 && !exhausted && <Button variant="outline" disabled={uncertain}
        onClick={() => edit(allQuantities())}>{t('returnAll')}</Button>}
      {warehousePicker}
    </div>
    <table className="catalog-table">
      <thead><tr>{['name','returnable','remainingAmount','returnQty','estimate'].map(k => <th key={k}>{t(k)}</th>)}</tr></thead>
      <tbody>{lines.map(line => <tr key={line.saleLineId}>
        <td><strong><bdi>{line.name}</bdi></strong><div className="muted text-xs"><bdi>{line.sku}</bdi></div></td>
        <td data-field={t('returnable')}>{number(line.remaining)}</td>
        <td data-field={t('remainingAmount')}><bdi>{number(line.refundableSyp)}</bdi></td>
        <td data-field={t('returnQty')}>
          <input className="return-qty" dir="ltr" inputMode="numeric" placeholder="0" maxLength={10}
            aria-label={t('returnQty') + ' ' + line.sku} aria-invalid={line.invalid} disabled={!line.remaining || uncertain}
            value={values[line.saleLineId] ?? ''} onChange={e => edit({ ...values, [line.saleLineId]: e.target.value })}/>
        </td>
        <td data-field={t('estimate')}><strong>{line.invalid ? '—' : number(decimal(line.share))}</strong></td>
      </tr>)}</tbody>
    </table>
    {invalid && <p role="alert" className="error">{t('RETURN_QUANTITY_EXCEEDED')}</p>}
    {!exhausted && !invalid && (!choices.length || !selected.length) &&
      <p className="muted mt-4 text-sm" role="status">{t(!choices.length ? 'needWarehouse' : 'enterReturnQty')}</p>}
    {uncertain && <p role="alert" className="error">{t('uncertainReturn')} <bdi>{reference}</bdi></p>}
    {exhausted ? <p className="muted mt-4">{t('nothingLeft')}</p> : <div className="return-footer">
      <div>{t('estimate')} <strong><bdi>{invalid ? '—' : total}</bdi> {t('amount')}</strong></div>
      <Button disabled={!choices.length || invalid || !selected.length} onClick={() => show(true)}>
        {t(uncertain ? 'retry' : 'checkRequest')}
      </Button>
    </div>}
    {confirm && <Editor title="checkRequest" submit={uncertain ? 'retry' : 'sendRequest'} close={() => show(false)} save={send}>
      <div><strong><bdi>{reference}</bdi></strong>
        <p className="muted">{t('invoiceNo')} <bdi>{invoice.invoiceNo}</bdi></p>
      </div>
      <label>{t('receivingWarehouse')}{warehousePicker}</label>
      {!warehouseId && <p className="muted text-sm">{t('chooseBeforeSend')}</p>}
      {selected.map(line => <div key={line.saleLineId} className="return-head">
        <bdi>{line.name} × {line.quantity}</bdi><strong>{number(decimal(line.share))} {t('amount')}</strong>
      </div>)}
      <p className="return-total">{t('estimate')} <strong>{total} {t('amount')}</strong></p>
      <p className="muted text-sm">{t('reserveHint')}</p>
    </Editor>}
  </section>
}

export function ReturnRequest({ path, done }: Props) {
  const { t } = useTranslation()
  const [query, change] = useState('')
  const [invoice, display] = useState<Invoice>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  async function search(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const ref = query.trim().toUpperCase()
    if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(ref)) return fail('invalidInvoice')
    display(undefined)
    setBusy(true)
    fail('')
    try { display(await get<Invoice>(path + '/lookup?invoiceNo=' + encodeURIComponent(ref))) }
    catch (e) { fail(e instanceof ApiError && e.status === 404 ? 'INVOICE_NOT_FOUND' : 'error') }
    finally { setBusy(false) }
  }
  return <>
    <section className="panel mb-5">
      <p className="muted text-sm mt-2 mb-4">{t('lookupHint')}</p>
      <form className="toolbar mb-0" onSubmit={search}>
        <label className="directory-search"><Search size={18}/><input aria-label={t('invoiceNumber')} required maxLength={64}
          placeholder={t('invoiceNumber')} type="search" value={query} disabled={busy}
          onChange={e => { change(e.target.value); display(undefined); fail('') }}/></label>
        <Button type="submit" disabled={busy}>{t(busy ? 'loading' : 'findInvoice')}</Button>
        {import.meta.env.MODE === 'demo' && <button className="forgot" type="submit"
          disabled={busy} onClick={() => change('DAM-1001')}>{t('sampleInvoice')}</button>}
      </form>
      {error && <p className="error mt-3" role="alert">{t(error)}</p>}
    </section>
    {invoice && <Data<Choice[]> path={path + '/warehouses'}>{choices =>
      <ReturnForm path={path} invoice={invoice} choices={choices} done={done}/>
    }</Data>}
  </>
}
