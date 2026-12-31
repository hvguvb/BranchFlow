import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, request } from '../api'
import { digits } from '../money'
import { newReference, type Choice, type Outcome, type Ticket, type RequestedLine } from '../return-steps'
import { Data, number } from './data'
import { Editor } from './editor'

export type Action = 'inspectReturn' | 'approveReturn' | 'rejectReturn' | 'payReturn'
type Change = { url: string; method: 'POST' | 'PATCH'; body: object }

function InspectionLine({ line }: { line: RequestedLine }) {
  const { t } = useTranslation()
  const [value, set] = useState('')
  const zero = /^0+$/.test(digits(value.trim()))
  return <div className="inspection-line">
    <strong><bdi>{line.name}</bdi></strong>
    <p className="muted text-sm"><bdi>{line.sku}</bdi> · {t('requestedQty')} {number(line.quantity)}</p>
    <div className="inspection-fields">
      <label>{t('receivedQty')}
        <input required inputMode="numeric" name={'qty' + line.saleLineId} value={value}
          onChange={e => set(e.target.value)} dir="ltr" maxLength={10}/>
      </label>
      <label>{t('condition')}
        <select name={'condition' + line.saleLineId} disabled={zero} key={String(zero)} required defaultValue="">
          <option value="" disabled>{t(zero ? 'notReceived' : 'selectCondition')}</option>
          <option value="SELLABLE">{t('sellable')}</option>
          <option value="DAMAGED">{t('damaged')}</option>
        </select>
      </label>
    </div>
  </div>
}

export function Review({ path, ticket, action, close, done }: {
  path: string; ticket: Ticket; action: Action; close: () => void; done: (outcome: Outcome) => void
}) {
  const { t } = useTranslation()
  const [paymentRef] = useState(() => newReference('PAY'))
  const [retry, freeze] = useState<Change>()
  const base = path + '/' + ticket.id
  function change(form: FormData): Change {
    if (action === 'inspectReturn') {
      const lines = ticket.lines.map(({ saleLineId, quantity }) => {
        const raw = digits(String(form.get('qty' + saleLineId)).trim())
        if (!/^\d+$/.test(raw) || Number(raw) > quantity) throw new ApiError(400, 'INVALID_INSPECTION')
        const received = Number(raw)
        // The API requires a condition even when there are no units to restock.
        return { saleLineId, received, condition: received ? form.get('condition' + saleLineId) : 'SELLABLE' }
      })
      return { url: base + '/inspection', method: 'PATCH', body: { lines } }
    }
    if (action === 'payReturn') {
      const registerId = Number(form.get('registerId'))
      if (!registerId) throw new ApiError(400, 'pickRegister')
      return { url: base + '/refund', method: 'POST', body: { registerId, paymentRef, expectedCashSyp: ticket.cashRefundSyp } }
    }
    return { url: base + '/review', method: 'PATCH',
      body: { decision: action === 'approveReturn' ? 'APPROVED' : 'REJECTED' } }
  }
  async function save(form: FormData) {
    const operation = retry ?? change(form)
    try {
      const response = await request(operation.url, undefined, operation)
      const result = await response.json()
      const message = {
        inspectReturn: 'inspectionSent', approveReturn: 'reviewApproved', rejectReturn: 'reviewRejected', payReturn: ticket.cashRefundSyp ? 'creditSettled' : 'refundPaid',
      }[action]
      done({ reference: ticket.reference, message, paymentRef: result.paymentRef, refundSyp: result.cashRefundSyp ?? result.refundSyp })
    } catch (e) {
      if (e instanceof ApiError && e.status < 500 && e.code) {
        if (e.code === 'STOCK_OUT_OF_RANGE') throw new ApiError(409, 'refundStockLimit')
        throw e
      }
      freeze(operation)
      throw new ApiError(503, action === 'payReturn' ? 'uncertainRefund' : 'uncertainReturn')
    }
  }
  const title = action === 'payReturn' && ticket.cashRefundSyp ? 'settleCredit' : action
  return <Editor title={title} submit={retry ? 'retry' : action === 'inspectReturn' ? 'submitInspection' : title}
    danger={action === 'rejectReturn'} close={close} save={save}>
    <div><strong><bdi>{ticket.reference}</bdi></strong>
      <p className="muted text-sm">{t('invoiceNo')} <bdi>{ticket.invoiceNo}</bdi> · {t('warehouse')} #{ticket.warehouseId}</p>
    </div>
    <fieldset className="grid gap-4 min-w-0" disabled={!!retry}>
      {ticket.status === 'REQUESTED' ? <>
        <p className="muted text-sm">{t('inspectionHint')}</p>
        {ticket.lines.map(l => <InspectionLine key={l.saleLineId} line={l}/>)}
      </> : <>
        {ticket.lines.map(l => <div key={l.saleLineId}>
          <div className="return-head"><strong><bdi>{l.name}</bdi></strong><span>{number(l.refundSyp)} {t('amount')}</span></div>
          <p className="muted text-sm"><bdi>{l.sku}</bdi> · {t('receivedQty')} {number(l.received)} / {number(l.quantity)}
            {' · '}{t(!l.received ? 'notReceived' : l.condition === 'DAMAGED' ? 'damaged' : 'sellable')}</p>
        </div>)}
        <p className="return-total">{t('refundSyp')} <strong>{number(ticket.refundSyp)} {t('amount')}</strong></p>
        {action === 'payReturn' ? <>
          {ticket.cashRefundSyp && <div className="grid gap-2">
            <span>{t('offsetSyp')} <bdi>{number(ticket.offsetSyp!)}</bdi> {t('amount')}</span>
            <strong>{t('cashRefund')} <bdi>{number(ticket.cashRefundSyp)}</bdi> {t('amount')}</strong>
          </div>}
          <Data<Choice[]> path={path + '/registers'}>{choices => choices.length ?
            <label>{t('register')}<select name="registerId" required defaultValue="">
              <option value="" disabled>{t('pickRegister')}</option>
              {choices.map(r => <option value={r.id} key={r.id}>{r.name}</option>)}
            </select></label> : <p className="error">{t('noRefundRegister')}</p>}
          </Data>
          <div className="muted text-sm">{t('paymentRef')} <bdi>{paymentRef}</bdi></div>
          <label><input required type="checkbox"/>{t(ticket.cashRefundSyp && !/[1-9]/.test(ticket.cashRefundSyp) ? 'confirmOffset' : 'confirmCashRefund')}</label>
        </> : <p className="muted">{t(action === 'rejectReturn' ? 'rejectReturnHint' : 'approveReturnHint')}</p>}
      </>}
    </fieldset>
  </Editor>
}
