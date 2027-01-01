import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Save } from 'lucide-react'
import { ApiError, request } from './api'
import { Data } from './components/data'
import { CompanyHeading, type Company } from './components/receipt'
import { Button } from './components/ui/button'
import './sales.css'
import './company.css'

const colors = [
  ['#077759','greenInk'], ['#235198','blueInk'], ['#7A3D75','plumInk'], ['#90451B','brownInk'],
] as const

function SettingsForm({ initial, reload }: { initial: Company; reload: () => void }) {
  const { t } = useTranslation()
  const [company, setCompany] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [saved, notify] = useState(false)
  function change(values: Partial<Company>) {
    setCompany({ ...company, ...values })
    notify(false)
    if (error !== 'SETTINGS_CHANGED') warn('')
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    notify(false)
    warn('')
    try {
      const response = await request('company', undefined, { method: 'PATCH', body: company })
      setCompany(await response.json())
      notify(true)
    } catch (e) {
      warn(e instanceof ApiError && e.code ? e.code : 'error')
    } finally {
      setBusy(false)
    }
  }
  return <div className="company-layout">
    <form className="panel" onSubmit={save}>
      <fieldset disabled={busy} className="grid gap-4 min-w-0">
        <label>{t('businessName')}
          <input required dir="auto" maxLength={120} value={company.name} onChange={e => change({name:e.target.value})}/>
        </label>
        <label>{t('phone')}
          <input type="tel" dir="ltr" maxLength={32} value={company.phone} onChange={e => change({phone:e.target.value})}/>
        </label>
        <label>{t('businessAddress')}
          <input dir="auto" maxLength={180} value={company.address} onChange={e => change({address:e.target.value})}/>
        </label>
        <label>{t('invoiceFooter')}
          <input dir="auto" maxLength={240} value={company.footer} onChange={e => change({footer:e.target.value})}/>
        </label>
        <fieldset>
          <legend>{t('invoiceColor')}</legend>
          <div className="flex gap-3 mt-2">
            {colors.map(([color,label]) => <button type="button" className="ink" key={color}
              style={{background:color}} aria-label={t(label)} title={t(label)}
              aria-pressed={company.accent===color} onClick={() => change({accent:color})}>
              {company.accent===color && <Check size={20}/>}
            </button>)}
          </div>
        </fieldset>
        <label className="seller-toggle"><input type="checkbox" checked={company.showSeller}
          onChange={e => change({showSeller:e.target.checked})}/>{t('showSeller')}</label>
        <p className="muted text-sm">{t('futureInvoices')}</p>
        {error && <p role="alert" className="error">{t(error)}</p>}
        {saved && <p role="status" className="saved">{t('saved')}</p>}
        {error === 'SETTINGS_CHANGED'
          ? <Button variant="outline" onClick={reload}>{t('refresh')}</Button>
          : <Button type="submit"><Save size={17}/>{t(busy ? 'saving' : 'save')}</Button>}
      </fieldset>
    </form>
    <section className="panel invoice-sample">
      <h2>{t('invoicePreview')}</h2>
      <div className="receipt-header" style={{borderColor:company.accent}}>
        <CompanyHeading company={company}/>
        <div><strong>{t('cashInvoice')}</strong><div dir="ltr">BF-0001</div></div>
      </div>
      {company.showSeller && <p className="muted text-sm">{t('seller')} #4</p>}
      <div className="sample-line"><span>{t('sampleItem')} × 2</span><bdi>170,000 {t('amount')}</bdi></div>
      <div className="sample-line font-bold"><span>{t('total')}</span><bdi>170,000 {t('amount')}</bdi></div>
      {company.footer && <p className="invoice-footer" dir="auto">{company.footer}</p>}
    </section>
  </div>
}

export default function CompanySettings() {
  const [revision, refresh] = useState(0)
  return <Data<Company> key={revision} path="company">{data =>
    <SettingsForm initial={data} reload={() => refresh(n => n+1)}/>
  }</Data>
}
