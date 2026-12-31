import { useContext } from 'react'
import { NoticeTarget } from './components/notifications'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Banknote, CheckCircle2, Clock3, RefreshCw, Wallet } from 'lucide-react'
import { ApiError, request, type Employee } from './api'
import { amount, decimal, hundredths } from './money'
import { Data, Empty, number } from './components/data'
import { Editor } from './components/editor'
import { Button } from './components/ui/button'
import { SoldAt } from './components/receipt'
import { today, type Register } from './components/cash'
import type { Branch } from './components/management-dialog'
import './management.css'
import './payables.css'

type Voucher = {
  id: number; reference: string; status: 'AUTHORIZED' | 'PAID' | 'CANCELLED'
  amountSyp: string; authorizedAt: string; settledAt: string | null; register: string | null
}
type Instruction = Voucher & { supplier: string; supplierId: number; own: boolean }
type Debt = {
  id: number; reference: string; supplier: string; supplierId: number; receivedAt: string
  totalSyp: string; paidSyp: string; dueSyp: string; payments: Voucher[]
}
type Action = { kind: 'authorize'; debt: Debt } | { kind: 'pay' | 'cancel'; voucher: Voucher; supplier: string }
type Result = { reference: string; status: Voucher['status'] }
type Props = { user: Employee; branchId: number; selectBranch: (id: number) => void }

// An aggregate may exceed the size limit on a single payment. PostgreSQL
// returns numeric amounts at scale 2, so sum the exact integer hundredths.
function cents(value: string) { return BigInt(value.replace('.', '')) }

function PaymentDialog({ action, root, close, done }: {
  action: Action; root: string; close: () => void; done: (result: Result) => void
}) {
  const { t } = useTranslation()
  const [day] = useState(today)
  const [reference] = useState(() => action.kind === 'authorize'
    ? 'SP-' + crypto.randomUUID().toUpperCase() : action.voucher.reference)
  const [pending, setPending] = useState<object>()
  const [registerId, select] = useState('')
  const [raw, input] = useState('')
  const title = { authorize: 'authorizePayment', cancel: 'cancelVoucher', pay: 'recordPayment' }[action.kind]
  function payload() {
    if (action.kind === 'authorize') {
      const amountSyp = amount(raw)
      if (hundredths(amountSyp) === 0n || hundredths(amountSyp) > cents(action.debt.dueSyp)) {
        throw new ApiError(400, 'EXCEEDS_DUE')
      }
      return { reference, orderId: action.debt.id, amountSyp }
    }
    if (action.kind === 'cancel') return { reference }
    if (!registerId) throw new ApiError(400, 'pickRegister')
    return { reference, registerId: Number(registerId), day }
  }
  async function save() {
    const body = pending ?? payload()
    const path = root + '/payables' + (action.kind === 'authorize' ? '' : '/' + action.voucher.id + '/' + action.kind)
    try {
      const result = await request(path, undefined, { method: 'POST', body })
      done(await result.json())
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) {
        if (e.code === 'INSUFFICIENT_CASH') throw new ApiError(409, 'supplierCashShort')
        throw e
      }
      setPending(body)
      throw new ApiError(503, 'voucherUnknown')
    }
  }
  return <Editor title={title} submit={pending ? 'retry' : title} danger={action.kind === 'cancel'} close={close} save={save}>
    <strong><bdi>{action.kind === 'authorize' ? action.debt.supplier : action.supplier}</bdi></strong>
    <fieldset disabled={!!pending} className="grid gap-4 grid-cols-1 min-w-0">
      {action.kind === 'authorize' ? <>
        <p><bdi>{action.debt.reference}</bdi> · {t('supplierDue')} <strong><bdi>{number(action.debt.dueSyp)}</bdi> {t('amount')}</strong></p>
        <label>{t('voucherAmount')}<input required dir="ltr" inputMode="decimal" value={raw}
          onChange={event => input(event.target.value)}/></label>
        {action.debt.dueSyp.split('.')[0].length <= 16 && <Button variant="outline"
          onClick={() => input(action.debt.dueSyp)}>{t('fullDue')}</Button>}
        <p className="muted text-sm">{t('authorizeHint')}</p>
      </> : <>
        <strong className="text-xl"><bdi>{number(action.voucher.amountSyp)}</bdi> {t('amount')}</strong>
        {action.kind === 'pay'
          ? <Data<Register[]> path={root + '/sales/registers'}>{registers => {
            const open = registers.filter(r => !r.closedToday)
            const affordable = (r: Register) => cents(r.balanceSyp) >= cents(action.voucher.amountSyp)
            return open.length ? <>
              <label>{t('register')}<select required aria-label={t('register')} value={registerId}
                onChange={event => select(event.target.value)}>
                <option disabled value="">{t('pickRegister')}</option>
                {open.map(r => <option key={r.id} value={r.id} disabled={!affordable(r)}>{r.name} · {number(r.balanceSyp)} {t('amount')}</option>)}
              </select></label>
              {!open.some(affordable) && <p className="error">{t('supplierCashShort')}</p>}
              <label key={registerId}><input type="checkbox" required/>{t('confirmCashRefund')}</label>
            </> : <p className="error">{t('noRegister')}</p>
          }}</Data>
          : <label><input type="checkbox" required/>{t('cancelVoucherHint')}</label>}
      </>}
    </fieldset>
    <small className="muted break-all"><bdi>{reference}</bdi></small>
  </Editor>
}

function VoucherInfo({ item }: { item: Voucher }) {
  const { t } = useTranslation()
  return <div className="voucher-info">
    <div><strong>{t(item.status)}</strong> · <bdi>{number(item.amountSyp)}</bdi> {t('amount')}
      {item.register && <> · <bdi>{item.register}</bdi></>}</div>
    <small className="muted"><SoldAt value={item.settledAt ?? item.authorizedAt}/> · <bdi>{item.reference}</bdi></small>
  </div>
}

function Accounts({ rows, show }: { rows: Debt[]; show: (action: Action) => void }) {
  const { t } = useTranslation()
  const [supplier, pick] = useState('')
  const [waiting, limit] = useState(useContext(NoticeTarget) === 'supplier')
  const suppliers = new Map(rows.map(d => [d.supplierId,d.supplier]))
  const selected = rows.filter(d => (!supplier || String(d.supplierId) === supplier) &&
    (!waiting || (cents(d.dueSyp)>0n && !d.payments.some(p => p.status==='AUTHORIZED'))))
  const metrics = [
    { field: 'totalSyp', label: 'receivedValue', Icon: Banknote },
    { field: 'paidSyp', label: 'supplierPaidSyp', Icon: CheckCircle2 },
    { field: 'dueSyp', label: 'supplierDue', Icon: Wallet },
  ] as const
  if (!rows.length) return <section className="panel muted">{t('noReceivedOrders')}</section>
  return <>
    <div className="filters">
      <label>{t('supplier')}<select aria-label={t('supplier')} value={supplier} onChange={e => pick(e.target.value)}>
        <option value="">{t('allSuppliers')}</option>
        {[...suppliers].map(([id,name]) => <option key={id} value={id}>{name} · #{id}</option>)}
      </select></label>
      {waiting && <Button variant="outline" onClick={() => limit(false)}>{t('notice_supplier')} · {t('clear')}</Button>}
    </div>
    <div className="metrics mb-5">
      {metrics.map(({field,label,Icon}) => <section key={field} className="panel">
        <div className="flex items-center justify-between gap-2 muted text-sm">{t(label)}<Icon size={20}/></div>
        <strong className="metric"><bdi>{number(decimal(selected.reduce((sum,d) => sum + cents(d[field]),0n)))}</bdi>
          {' '}<small>{t('amount')}</small></strong>
      </section>)}
    </div>
    <div className="payable-list">
      {selected.map(d => {
        const pending = d.payments.find(p => p.status === 'AUTHORIZED')
        const paid = cents(d.dueSyp) === 0n
        return <article className="panel" key={d.id}>
          <div className="payable-row">
            <div><h2><bdi>{d.supplier}</bdi> <small className="muted"><bdi>#{d.supplierId}</bdi></small></h2>
              <small className="muted"><bdi>{d.reference}</bdi> · <SoldAt value={d.receivedAt}/></small>
            </div>
            <strong className="payable-status">{t(paid ? 'paidInFull' : cents(d.paidSyp) ? 'partPaid' : 'unpaid')}</strong>
          </div>
          <div className="payable-row payable-totals">
            {metrics.map(({field,label}) => <div key={field}>
              <div className="text-sm muted">{t(label)}</div>
              <strong><bdi>{number(d[field])}</bdi> {t('amount')}</strong>
            </div>)}
          </div>
          {pending && <div className="payable-row">
            <VoucherInfo item={pending}/>
            <Button variant="outline" onClick={() => show({ kind: 'cancel', voucher: pending, supplier: d.supplier })}>{t('cancelVoucher')}</Button>
          </div>}
          {d.payments.some(p => p.status !== 'AUTHORIZED') && <details>
            <summary>{t('paymentHistory')}</summary>
            {d.payments.filter(p => p.status !== 'AUTHORIZED').map(p => <VoucherInfo key={p.id} item={p}/>)}
          </details>}
          {!paid && !pending && <Button onClick={() => show({ kind: 'authorize', debt: d })}>{t('authorizePayment')}</Button>}
        </article>
      })}
    </div>
  </>
}

function Instructions({ rows, show }: { rows: Instruction[]; show: (action: Action) => void }) {
  const { t } = useTranslation()
  const [status, filter] = useState('AUTHORIZED')
  const visible = rows.filter(p => !status || p.status === status)
  return <>
    <div className="filters">
      <label>{t('status')}<select aria-label={t('status')} value={status} onChange={e => filter(e.target.value)}>
        <option value="">{t('allStatus')}</option>
        {['AUTHORIZED','PAID','CANCELLED'].map(key => <option key={key} value={key}>{t(key)}</option>)}
      </select></label>
    </div>
    <div className="payable-list">
      {!visible.length && <section className="panel"><Empty/></section>}
      {visible.map(v => <article key={v.id} className="panel">
        <h2><bdi>{v.supplier}</bdi> <small className="muted"><bdi>#{v.supplierId}</bdi></small></h2>
        <VoucherInfo item={v}/>
        {v.status === 'AUTHORIZED' && (v.own ? <p className="muted text-sm">{t('otherAccountant')}</p> :
          <Button onClick={() => show({ kind: 'pay', voucher: v, supplier: v.supplier })}>{t('recordPayment')}</Button>)}
      </article>)}
    </div>
  </>
}

function Ledger({ branch, ops, accountant }: { branch: number; ops: boolean; accountant: boolean }) {
  const { t } = useTranslation()
  const target = useContext(NoticeTarget)
  const [queue, select] = useState(!ops || (accountant && target === 'voucher'))
  const [action, show] = useState<Action>()
  const [revision, refresh] = useState(0)
  const [saved, setSaved] = useState<Result>()
  const root = 'branches/' + branch
  const path = root + '/payables'
  function reload(result?: Result) {
    show(undefined)
    setSaved(result)
    refresh(n => n + 1)
  }
  return <div className="payables">
    <div className="payable-row mb-4">
      <h2 className="flex items-center gap-2"><Clock3 size={19}/>{t(queue ? 'paymentVouchers' : 'receivedOrders')}</h2>
      <div className="flex gap-2 items-center">
        {ops && accountant && <Button variant="outline" onClick={() => { select(!queue); reload() }}>
          {t(queue ? 'receivedOrders' : 'paymentVouchers')}
        </Button>}
        <Button variant="icon" aria-label={t('refresh')} onClick={() => reload()}><RefreshCw size={18}/></Button>
      </div>
    </div>
    {saved && <p role="status" className="saved"><bdi>{saved.reference}</bdi> · {t(saved.status)}</p>}
    {queue ? <Data<Instruction[]> key={revision} path={path + '/vouchers'}>{rows =>
      <Instructions rows={rows} show={show}/>}</Data>
      : <Data<Debt[]> key={revision} path={path}>{rows => <Accounts rows={rows} show={show}/>}</Data>}
    {action && <PaymentDialog action={action} root={root} close={() => show(undefined)} done={reload}/>}
  </div>
}

export default function Payables({ user, branchId, selectBranch }: Props) {
  const { t } = useTranslation()
  if (!user.roles.includes('OPERATIONS_MANAGER')) return <Ledger branch={user.branchId} ops={false} accountant/>
  return <Data<Branch[]> path="branches">{branches => {
    const branch = branches.find(b => b.id === branchId) ?? branches[0]
    return branch ? <>
      <div className="filters">
        <label>{t('branch')}<select aria-label={t('branch')} value={branch.id} onChange={e => selectBranch(Number(e.target.value))}>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
        </select></label>
      </div>
      <Ledger key={branch.id} branch={branch.id} ops accountant={user.roles.includes('ACCOUNTANT') && user.branchId === branch.id}/>
    </> : <Empty/>
  }}</Data>
}
