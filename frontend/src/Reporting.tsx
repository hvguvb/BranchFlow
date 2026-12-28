import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Download, Wallet, TrendingUp, PackageCheck, CircleAlert, Banknote } from 'lucide-react'
import { request } from './api'
import { Data, Empty, Table, number, type Row, type Column } from './components/data'
import { Button } from './components/ui/button'

const kinds = ['sales','branches','products','registers','low-stock']
type Report = { rows: Row[]; totals: Row; columns: Column[]; title: string; branch: string | null }
type Dashboard = Record<string, Report>
type Branch = { id: number; name: string }

function currentMonth() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Damascus', year: 'numeric', month: '2-digit' }).format(new Date())
}

function DailyChart({ rows, month }: { rows: Row[]; month: string }) {
  const { t } = useTranslation()
  if (!rows.length) return <Empty/>
  const values = new Map(rows.map(row => [row.period, row.netSalesSyp]))
  const last = new Date(month + '-01T00:00:00Z')
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  const days = Array.from({ length: last.getUTCDate() }, (_, index) => {
    const period = month + '-' + String(index + 1).padStart(2, '0')
    return { period, value: Number(values.get(period) ?? 0) }
  })
  return <div dir="ltr" className="h-64 mt-6">
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={days} margin={{ left: 6, top: 8, right: 6 }}>
        <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="4 5"/>
        <XAxis dataKey="period" interval="equidistantPreserveStart" minTickGap={12}
          tickFormatter={s => s.slice(-2)} axisLine={false} tickLine={false} fontSize={12} stroke="var(--muted)"/>
        <YAxis width={65} axisLine={false} tickLine={false} fontSize={12} stroke="var(--muted)" tickFormatter={n => n.toLocaleString('en', { notation: 'compact' })}/>
        <Tooltip cursor={{ fill: 'var(--mint)' }} contentStyle={{ background: 'var(--paper)', borderColor: 'var(--line)', borderRadius: 10 }}
          formatter={value => number(String(value)) + ' SYP'}/>
        <Bar dataKey="value" name={t('net')} fill="var(--accent)" radius={[4,4,0,0]} isAnimationActive={false}/>
      </BarChart>
    </ResponsiveContainer>
  </div>
}

function Overview({ data, ops, month }: { data: Dashboard; ops: boolean; month: string }) {
  const { t } = useTranslation()
  const totals = data.sales.totals
  const items = [
    { key: 'net', icon: Banknote, value: totals.netSalesSyp, money: true },
    ...(ops && totals.profitSyp != null ? [{ key: 'profit', icon: TrendingUp, value: totals.profitSyp, money: true }] : []),
    { key: 'units', icon: PackageCheck, value: totals.netUnits, money: false },
  ]
  return <div className="grid gap-5">
    <div className="metrics">
      {items.map(({ key, icon: Icon, value, money }) => <section className="panel" key={key}>
        <div className="flex items-center justify-between gap-2 muted text-sm"><span>{t(key)}</span><Icon size={21}/></div>
        <strong className="metric"><bdi>{number(value)}</bdi> {money && <small>{t('amount')}</small>}</strong>
      </section>)}
    </div>
    <div className="charts">
      <section className="panel"><h2>{t('trend')} <small className="muted">({t('amount')})</small></h2>
        <DailyChart rows={data.sales.rows} month={month}/>
      </section>
      <section className="panel"><h2>{t('top')}</h2>
        {data.products.rows.length ? <ol className="ranking">{data.products.rows.map((row,i) =>
          <li key={row.productId}>
            <span className="rank">{i + 1}</span>
            <div className="flex-1 min-w-0 break-words"><strong>{row.product}</strong><div className="muted text-xs">{row.sku}</div></div>
            <span title={t('units')}>{number(row.netUnits)} <span className="muted text-xs">{t('units')}</span></span>
          </li>)}</ol> : <Empty/>}
      </section>
    </div>
    <section className="panel">
      <h2>{t('today')}</h2>
      <div className="flex flex-wrap gap-x-10 gap-y-3 mt-4">
        <div className="summary"><Wallet size={19}/>{t('cash')} <strong><bdi>{number(data.registers.totals.balanceSyp)}</bdi> {t('amount')}</strong></div>
        <div className="summary"><CircleAlert size={19}/>{t('alerts')} <strong>{number(data['low-stock'].totals.alerts)}</strong></div>
      </div>
    </section>
  </div>
}

function Export({ path, name }: { path: string; name: string }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function download(format: string) {
    setBusy(true)
    setFailed(false)
    try {
      const response = await request(path + '&format=' + format)
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = 'branchflow-' + name + '.' + format
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return <div className="flex flex-wrap gap-2 items-center">
    {failed && <p role="alert" className="error">{t('error')}</p>}
    {['csv','pdf'].map(format => <Button key={format} variant="outline" disabled={busy}
      aria-label={t('download') + ' ' + format.toUpperCase()} onClick={() => download(format)}>
      <Download size={16}/>{format.toUpperCase()}
    </Button>)}
  </div>
}

export default function Reporting({ ops, overview }: { ops: boolean; overview: boolean }) {
  const { t, i18n } = useTranslation()
  const [month, setMonth] = useState(currentMonth)
  const [branch, setBranch] = useState('')
  const [kind, setKind] = useState('sales')
  const live = !overview && (kind === 'registers' || kind === 'low-stock')
  const params = new URLSearchParams({ lang: i18n.language })
  if (!live) params.set('month', month)
  if (ops && branch) params.set('branchId', branch)
  const path = (overview ? 'dashboard' : 'reports/' + kind) + '?' + params
  return <>
    <div className="filters">
      {!overview && <label>{t('report')}
        <select value={kind} onChange={e => setKind(e.target.value)}>
          {kinds.map(name => <option key={name} value={name}>{t(name)}</option>)}
        </select>
      </label>}
      {ops && <Data<Branch[]> path="branches">{branches => <label>{t('branch')}
        <select value={branch} onChange={e => setBranch(e.target.value)}>
          <option value="">{t('all')}</option>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>}</Data>}
      {live ? <span className="muted py-2">{t('live')}</span> :
        <label>{t('month')}<input type="month" min="0001-01" max="9999-12" value={month}
          onChange={e => { if (e.target.value && e.target.validity.valid) setMonth(e.target.value) }}/></label>}
    </div>
    {overview ? <Data<Dashboard> path={path}>{data => <Overview data={data} month={month} ops={ops}/>}</Data>
      : <Data<Report> path={path}>{report => <section className="panel">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <h2>{report.title}</h2><Export path={path} name={kind + '-' + i18n.language}/>
        </div>
        <Table columns={report.columns} rows={report.rows} totals={report.totals}/>
      </section>}</Data>}
  </>
}
