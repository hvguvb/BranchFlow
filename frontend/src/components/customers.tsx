import { useContext } from 'react'
import { NoticeTarget } from './notifications'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Banknote, Pencil, UserPlus } from 'lucide-react'
import { ApiError, request } from '../api'
import { amount, decimal, digits, hundredths } from '../money'
import { Data, Empty, number } from './data'
import { SearchBox } from './directory'
import { Editor } from './editor'
import { Button } from './ui/button'
import { today, type Register } from './cash'
import { SoldAt } from './receipt'

type Balance = {
  totalSyp: string; collectedSyp: string; dueSyp: string
  collections: { reference: string; paidAt: string; register: string; amountSyp: string }[]
}
type Debt = Balance & {
  id: number; invoiceNo: string; soldAt: string; depositSyp: string; offsetSyp: string
}
type Opening = Balance & { recordedAt: string }
type Customer = { id: number; name: string; phone: string; active: boolean; dueSyp: string; opening: Opening | null; invoices: Debt[] }
type Action = { customer?: Customer; debt?: Debt | Opening }
type Props = { path: string; accountant: boolean }
const units = (value: string) => BigInt(value.replace('.', ''))

function History({ rows }: { rows: Balance['collections'] }) {
  const { t } = useTranslation()
  if (!rows.length) return null
  return <details><summary>{t('paymentHistory')}</summary>
    {rows.map(p => <div key={p.reference} className="customer-heading py-2 text-sm">
      <bdi>{p.reference}</bdi><SoldAt value={p.paidAt}/><bdi>{p.register}</bdi>
      <strong><bdi>{number(p.amountSyp)}</bdi> {t('amount')}</strong>
    </div>)}
  </details>
}

function openingAmount(raw: string) {
  const value = digits(raw.trim()).replaceAll('٬', ',')
  return amount(/^\d{1,3}(,\d{3})+([.٫]\d{1,2})?$/.test(value) ? value.replaceAll(',', '') : value || '0')
}

function CustomerEditor({ path, action, close, done }: {
  path: string; action: Action; close: () => void; done: (receipt?: string) => void
}) {
  const { t } = useTranslation()
  const { customer, debt } = action
  const opening = debt && 'recordedAt' in debt
  const [day] = useState(today)
  const [reference] = useState(() => 'RC-' + crypto.randomUUID().replaceAll('-', '').slice(0,16).toUpperCase())
  const [value, input] = useState('')
  const [pending, freeze] = useState<object>()
  const title = debt ? 'collect' : customer ? 'editCustomer' : 'newCustomer'
  const url = path + '/customers'
  async function save(form: FormData) {
    if (!debt) {
      const raw = digits(String(form.get('phone'))).replace(/[\s()-]/g,'')
      const phone = raw.replace(/^00/,'+').replace(/^0(?=[1-9])/,'+963')
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new ApiError(400,'customerPhone')
      const body = { name: String(form.get('name')).trim(), phone,
        ...(!customer?.opening && { openingDebtSyp: openingAmount(String(form.get('openingDebt') ?? '')) }) }
      if (customer) {
        await request(url + '/' + customer.id, undefined, { method:'PATCH', body:{...body, active:form.has('active')} })
      } else await request(url, undefined, { method:'POST', body })
      done()
      return
    }
    const amountSyp = amount(value)
    if (hundredths(amountSyp) <= 0n || hundredths(amountSyp) > units(debt.dueSyp)) throw new ApiError(400,'COLLECTION_EXCEEDS')
    const body = pending ?? { day, reference, ...(opening ? { openingCustomerId:customer?.id } : { saleId:debt.id }), registerId:Number(form.get('registerId')), amountSyp }
    if (!pending && !form.get('registerId')) throw new ApiError(400,'pickRegister')
    try {
      const response = await request(url + '/collections', undefined, { method:'POST', body })
      const result = await response.json()
      done(result.reference + ' · ' + number(result.amountSyp) + ' ' + t('amount'))
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) throw e
      freeze(body)
      throw new ApiError(503,'collectionUnknown')
    }
  }
  return <Editor title={title} submit={pending ? 'retry' : debt ? 'collect' : 'save'} close={close} save={save}>
    {debt ? <>
      <strong><bdi>{customer?.name} #{customer?.id}</bdi> · <bdi>{opening ? t('openingDebt') : debt.invoiceNo}</bdi></strong>
      <div>{t('debt')} <strong><bdi>{number(debt.dueSyp)}</bdi> {t('amount')}</strong></div>
      <fieldset disabled={!!pending} className="grid gap-4 min-w-0">
        <label>{t('collectionAmount')}<input required inputMode="decimal" dir="ltr" value={value}
          onChange={e => input(e.target.value)}/></label>
        {debt.dueSyp.split('.')[0].length <= 16 && <Button variant="outline"
          onClick={() => input(debt.dueSyp)}>{t('fullDue')}</Button>}
        <Data<Register[]> path={path + '/registers'}>{registers => {
          const open = registers.filter(r => !r.closedToday)
          return open.length ? <label>{t('register')}<select name="registerId" required defaultValue="">
            <option disabled value="">{t('pickRegister')}</option>
            {open.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label> : <p className="error">{t('noRegister')}</p>
        }}</Data>
        <label key={value}><input type="checkbox" required/>{t(opening ? 'confirmOpeningCollection' : 'confirmCollection')}</label>
      </fieldset>
      <small className="muted"><bdi>{reference}</bdi></small>
    </> : <>
      <label>{t('fullName')}<input name="name" required maxLength={120} dir="auto" defaultValue={customer?.name}/></label>
      <label>{t('phone')}<input name="phone" type="tel" dir="ltr" required maxLength={25} placeholder="+963 9XX XXX XXX"
        defaultValue={customer?.phone}/></label>
      <p className="muted text-sm">{t('customerPhone')}</p>
      {!customer?.opening && <>
        <label>{t('openingDebtInput')}<input name="openingDebt" inputMode="decimal" dir="ltr" placeholder="0"
          aria-describedby="opening-help" maxLength={26}/></label>
        <p id="opening-help" className="muted text-sm">{t('openingHelp')}</p>
      </>}
      {customer && <label><input name="active" type="checkbox" defaultChecked={customer.active}/>{t('allowCredit')}</label>}
    </>}
  </Editor>
}

export function Customers({ path, accountant }: Props) {
  const { t } = useTranslation()
  const [query, search] = useState('')
  const [outstanding, limit] = useState(useContext(NoticeTarget) === 'customer')
  const [action, show] = useState<Action>()
  const [revision, reload] = useState(0)
  const [saved, notify] = useState('')
  const [open, select] = useState<number>()
  const term = digits(query.trim()).toLowerCase()
  const phoneTerm = term.replace(/[\s()-]/g,'').replace(/^00/,'+').replace(/^0(?=[1-9])/,'+963')
  function done(receipt?: string) {
    notify(receipt ?? t('saved'))
    if (!receipt) { search(''); limit(false) }
    show(undefined)
    reload(n => n+1)
  }
  return <section className="customer-ledger">
    <div className="toolbar justify-between">
      <SearchBox value={query} onChange={value => { search(value); select(undefined) }} label={t('searchCustomers')}/>
      {outstanding && <Button variant="outline" onClick={() => limit(false)}>{t('notice_customer')} · {t('clear')}</Button>}
      <Button onClick={() => show({})}><UserPlus size={17}/>{t('newCustomer')}</Button>
    </div>
    {saved && <p className="saved" role="status"><bdi>{saved}</bdi></p>}
    <Data<Customer[]> key={revision} path={path + '/customers'}>{rows => {
      const visible = rows.filter(c => !outstanding || units(c.dueSyp)>0n).filter(c => (phoneTerm && c.phone.includes(phoneTerm)) || [c.name,'#'+c.id,...c.invoices.map(i => i.invoiceNo)]
        .some(v => v.toLowerCase().includes(term)))
      const due = visible.reduce((sum,c) => sum + units(c.dueSyp),0n)
      return <div className="grid gap-4">
        <div className="panel customer-heading">
          <div><span className="muted">{t('totalDue')}</span>
            <div className="metric"><bdi>{number(decimal(due))}</bdi> <small>{t('amount')}</small></div>
          </div>
          <span>{t('customers')} · <strong>{visible.length}</strong></span>
        </div>
        {!visible.length && <Empty/>}
        {visible.map(c => {
          const expanded = (open === undefined ? visible[0]?.id : open) === c.id
          return <article className="panel" key={c.id}>
            <div className="customer-heading">
              <div><h2><bdi>{c.name} #{c.id}</bdi> {!c.active && <small>{t('inactive')}</small>}</h2>
                <bdi className="muted text-sm" dir="ltr">{c.phone}</bdi></div>
              <div className="flex gap-3 items-center flex-wrap">
                <strong><bdi>{number(c.dueSyp)}</bdi> {t('amount')}</strong>
                <Button variant="outline" onClick={() => show({ customer:c })}><Pencil size={15}/>{t('editCustomer')}</Button>
              </div>
            </div>
            {c.opening && <section className="credit-record opening-debt">
              <div className="customer-heading">
                <strong>{t('openingDebt')} <span className="muted text-sm inline-block"><SoldAt value={c.opening.recordedAt}/></span></strong>
                {!units(c.opening.dueSyp) ? <strong>{t('paidInFull')}</strong> : accountant &&
                  <Button onClick={() => show({customer:c,debt:c.opening!})}><Banknote size={18}/>{t('collect')}</Button>}
              </div>
              <dl>{(['totalSyp','collectedSyp','dueSyp'] as const).map((key,index) =>
                <div key={key}><dt className="muted text-sm">{t(['originalOpening','collectionSyp','debt'][index])}</dt>
                  <dd><strong><bdi>{number(c.opening![key])}</bdi> {t('amount')}</strong></dd></div>)}</dl>
              <History rows={c.opening.collections}/>
            </section>}
            {!!c.invoices.length && <button className="forgot mt-3" aria-expanded={expanded} onClick={() => select(expanded ? 0 : c.id)}>
              {t('invoices')} ({c.invoices.length}) {expanded ? '−' : '+'}
            </button>}
            {expanded && c.invoices.map(i => <div className="credit-record" key={i.id}>
              <div className="customer-heading">
                <div><strong><bdi>{i.invoiceNo}</bdi></strong> <span className="muted text-sm inline-block"><SoldAt value={i.soldAt}/></span></div>
                {!units(i.dueSyp) ? <strong>{t('paidInFull')}</strong> : accountant &&
                  <Button onClick={() => show({customer:c,debt:i})}><Banknote size={18}/>{t('collect')}</Button>}
              </div>
              <dl>{(['totalSyp','depositSyp','collectedSyp','offsetSyp','dueSyp'] as const).map((key,index) =>
                <div key={key}><dt className="muted text-sm">{t(['total','depositSyp','collectionSyp','offsetSyp','debt'][index])}</dt>
                  <dd><strong><bdi>{number(i[key])}</bdi> {t('amount')}</strong></dd></div>)}</dl>
              <History rows={i.collections}/>
            </div>)}
          </article>
        })}
      </div>
    }}</Data>
    {action && <CustomerEditor path={path} action={action} close={() => show(undefined)} done={done}/>}
  </section>
}
