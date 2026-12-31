import { useContext } from 'react'
import { NoticeTarget } from './components/notifications'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, RefreshCw, RotateCcw } from 'lucide-react'
import { Data, Empty, number } from './components/data'
import { Button } from './components/ui/button'
import { ReturnRequest } from './components/return-request'
import { Review, type Action } from './components/return-review'
import { SearchBox } from './components/directory'
import { SoldAt } from './components/receipt'
import type { Outcome, Step, Ticket } from './return-steps'
import './inventory-setup.css'
import './returns.css'

const titles = { NEW: 'newReturn', REQUESTED: 'awaitInspection', INSPECTED: 'awaitReview', APPROVED: 'awaitPayment' }

function Card({ ticket, path, done }: { ticket: Ticket; path: string; done: (result: Outcome) => void }) {
  const { t } = useTranslation()
  const [action, edit] = useState<Action>()
  const empty = ticket.status === 'INSPECTED' && ticket.lines.every(l => l.received === 0)
  return <article className="panel return-card">
    <div className="return-head">
      <div className="person">
        <span className="initial"><RotateCcw size={19}/></span>
        <div><h2><bdi>{ticket.reference}</bdi></h2>
          <p className="muted text-sm">{t('invoiceNo')} <bdi>{ticket.invoiceNo}</bdi> · {t('warehouse')} #{ticket.warehouseId}</p>
        </div>
      </div>
      <span className="muted text-sm"><SoldAt value={ticket.requestedAt}/></span>
    </div>
    <table className="catalog-table">
      <thead><tr><th>{t('name')}</th><th>{t('requestedQty')}</th>
        {ticket.status !== 'REQUESTED' && <><th>{t('receivedQty')}</th><th>{t('condition')}</th><th>{t('refundSyp')}</th></>}
      </tr></thead>
      <tbody>{ticket.lines.map(line => <tr key={line.saleLineId}>
        <td><strong><bdi>{line.name}</bdi></strong><div className="muted text-xs"><bdi>{line.sku}</bdi></div></td>
        <td data-field={t('requestedQty')}>{number(line.quantity)}</td>
        {'received' in line && <>
          <td data-field={t('receivedQty')}>{number(line.received)}</td>
          <td data-field={t('condition')}><span className="state" data-active={line.received > 0 && line.condition === 'SELLABLE'}>
            {t(!line.received ? 'notReceived' : line.condition === 'DAMAGED' ? 'damaged' : 'sellable')}</span></td>
          <td data-field={t('refundSyp')}><bdi>{number(line.refundSyp)}</bdi></td>
        </>}
      </tr>)}</tbody>
    </table>
    <div className="return-footer">
      {ticket.status !== 'REQUESTED' && <div>{t('refundSyp')} <strong>{number(ticket.refundSyp)} {t('amount')}</strong></div>}
      {ticket.cashRefundSyp && <div>{t('cashRefund')} <strong>{number(ticket.cashRefundSyp)} {t('amount')}</strong></div>}
      {empty && <p className="muted text-sm">{t('NOTHING_RECEIVED')}</p>}
      <div className="flex flex-wrap gap-2 ms-auto">
        {ticket.status === 'REQUESTED' ? <Button onClick={() => edit('inspectReturn')}>{t('inspectReturn')}</Button>
          : ticket.status === 'APPROVED' ? <Button onClick={() => edit('payReturn')}>{t(ticket.cashRefundSyp ? 'settleCredit' : 'payReturn')}</Button>
          : <>
            <Button variant="outline" onClick={() => edit('rejectReturn')}>{t('rejectReturn')}</Button>
            {!empty && <Button onClick={() => edit('approveReturn')}>{t('approveReturn')}</Button>}
          </>}
      </div>
    </div>
    {action && <Review action={action} ticket={ticket} path={path} done={done} close={() => edit(undefined)}/>}
  </article>
}

function Queue({ rows, path, done }: { rows: Ticket[]; path: string; done: (result: Outcome) => void }) {
  const { t } = useTranslation()
  const [query, search] = useState('')
  const term = query.trim().toLowerCase()
  const filtered = rows.filter(r => [r.reference, r.invoiceNo, ...r.lines.flatMap(l => [l.name,l.sku])]
    .some(field => field.toLowerCase().includes(term)))
  if (!rows.length) return <div className="panel"><Empty/></div>
  return <div className="grid gap-4">
    <SearchBox label={t('findReturn')} value={query} onChange={search}/>
    {!filtered.length && <p className="muted">{t('noMatches')}</p>}
    {filtered.map(ticket => <Card key={ticket.id} ticket={ticket} path={path} done={done}/>)}
  </div>
}

export default function Returns({ steps, branchId }: { steps: Step[]; branchId: number }) {
  const { t } = useTranslation()
  const target = useContext(NoticeTarget)
  const initial: Step = target === 'inspect' ? 'REQUESTED' : target === 'review' ? 'INSPECTED' : target === 'refund' ? 'APPROVED' : steps[0]
  const [step, select] = useState(steps.includes(initial) ? initial : steps[0])
  const [pages, paginate] = useState<number[]>([])
  const [version, reload] = useState(0)
  const [saved, notice] = useState<Outcome>()
  const path = 'branches/' + branchId + '/returns'
  const queue = path + '?status=' + step + (pages.length ? '&afterId=' + pages.at(-1) : '')
  function refresh(next: Step, message?: Outcome) {
    select(next)
    paginate([])
    notice(message)
    reload(n => n + 1)
  }
  function done(result: Outcome) {
    refresh(step, result)
    window.scrollTo(0,0)
  }
  return <div className="directory returns">
    <div className="toolbar">
      {steps.length === 1 ? <h2>{t(titles[step])}</h2> :
        <div className="segments flex-wrap">{steps.map(key =>
          <button key={key} aria-pressed={key === step} onClick={() => refresh(key)}>{t(titles[key])}</button>)}</div>}
      <Button variant="icon" className="ms-auto" title={t('refresh')} aria-label={t('refresh')}
        onClick={() => refresh(step)}><RefreshCw size={18}/></Button>
    </div>
    {saved && <div role="status" className="saved"><CheckCircle2 size={18}/>
      <div><strong><bdi>{saved.reference}</bdi></strong> · {t(saved.message)}
        {saved.paymentRef && saved.refundSyp && <div>{number(saved.refundSyp)} {t('amount')} · <bdi>{saved.paymentRef}</bdi></div>}
      </div>
    </div>}
    {step === 'NEW' ? <ReturnRequest key={version} path={path} done={done}/> :
      <Data<Ticket[]> key={version} path={queue}>{rows => <>
        <Queue rows={rows} path={path} done={done}/>
        <div className="flex flex-wrap gap-2 mt-4">
          {!!pages.length && <Button variant="outline" onClick={() => paginate(pages.slice(0,-1))}>{t('previousBatch')}</Button>}
          {rows.length === 50 && <Button variant="outline" onClick={() => paginate([...pages,rows[49].id])}>{t('nextBatch')}</Button>}
        </div>
      </>}</Data>}
  </div>
}
