import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownLeft, ArrowUpRight, Wallet } from 'lucide-react'
import { request } from '../api'
import { amount, decimal, hundredths } from '../money'
import { Data, Table, number, type Row, type Column } from './data'
import { Editor } from './editor'
import { Export } from './export'
import { SoldAt } from './receipt'

type Statement = { rows: Row[]; totals: Row; columns: Column[]; title: string }
type Count = { at: string; actorId: number; expectedSyp: string; countedSyp: string; differenceSyp: string; note: string }
export type Register = { id: number; name: string; openingSyp: string; balanceSyp: string; lastCount?: Count }

function today() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Damascus' }).format(new Date())
}

export function Cashbook({ path }: { path: string }) {
  const { t, i18n } = useTranslation()
  const [day, select] = useState(today)
  const url = path + '?day=' + day + '&lang=' + i18n.language
  const metrics = { cashInSyp: ArrowDownLeft, cashOutSyp: ArrowUpRight, netCashSyp: Wallet }
  return <>
    <div className="filters justify-between">
      <label>{t('cashDay')}<input type="date" min="0001-01-01" max={today()} value={day}
        onChange={e => { if (e.target.value && e.target.validity.valid) select(e.target.value) }}/></label>
      <Export path={url} name={'cash-' + day + '-' + i18n.language}/>
    </div>
    <Data<Statement> path={url}>{data => <>
      <div className="metrics mb-5">
        {Object.entries(metrics).map(([key, Icon]) => <section key={key} className="panel">
          <div className="flex items-center justify-between muted text-sm gap-2">{t(key)}<Icon size={20}/></div>
          <strong className="metric"><bdi>{number(data.totals[key])}</bdi> <small>{t('amount')}</small></strong>
        </section>)}
      </div>
      <section className="panel">
        <h2 className="mb-4">{data.title}</h2>
        <Table columns={data.columns} rows={data.rows} totals={data.totals}/>
      </section>
    </>}</Data>
  </>
}

function Difference({ value }: { value: string }) {
  const { t } = useTranslation()
  if (/^0(?:\.0+)?$/.test(value)) return <strong>{t('cashMatches')}</strong>
  return <strong className="error">{t(value.startsWith('-') ? 'shortage' : 'surplus')}{' '}
    <bdi>{number(value.replace(/^-/, ''))}</bdi> {t('amount')}</strong>
}

export function LastCount({ count }: { count: Count }) {
  const { t } = useTranslation()
  return <div className="text-sm">
    <Difference value={count.differenceSyp}/>
    <div>{t('expectedCash')} <bdi>{number(count.expectedSyp)}</bdi> · {t('countedCash')} <bdi>{number(count.countedSyp)}</bdi></div>
    {count.note && <div><bdi>{count.note}</bdi></div>}
    <div className="muted"><SoldAt value={count.at}/> · #{count.actorId}</div>
  </div>
}

export function CashCount({ register, path, close, saved }: {
  register: Register; path: string; close: () => void; saved: () => void
}) {
  const { t } = useTranslation()
  const [cash, setCash] = useState('')
  let difference: bigint | undefined
  try {
    // Balances can be negative after refunds and can exceed one individual payment.
    const expected = BigInt(register.balanceSyp.replace('.', ''))
    difference = hundredths(cash) - expected
  } catch { /* Wait for a complete amount. The submit handler validates it again. */ }
  async function save(form: FormData) {
    await request(path, undefined, { method: 'POST', body: {
      registerId: register.id, expectedSyp: register.balanceSyp,
      countedSyp: amount(cash), note: String(form.get('note') ?? '').trim(),
    } })
    saved()
  }
  return <Editor title="reconcile" submit="saveCashCount" close={close} save={save}>
    <strong><bdi>{register.name}</bdi></strong>
    <div>{t('currentCash')} <bdi>{number(register.balanceSyp)}</bdi></div>
    <label>{t('countedCash')}<input dir="ltr" inputMode="decimal" required value={cash}
      onChange={e => setCash(e.target.value)}/></label>
    {difference !== undefined && <>
      <div aria-live="polite"><Difference value={difference < 0n ? '-' + decimal(-difference) : decimal(difference)}/></div>
      {difference !== 0n && <label>{t('countReason')}<input name="note" dir="auto" maxLength={240} required/></label>}
    </>}
    <p className="muted text-sm">{t('countHint')}</p>
  </Editor>
}
