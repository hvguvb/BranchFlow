import { useTranslation } from 'react-i18next'
import { Printer, Plus, ArrowLeft } from 'lucide-react'
import { Button } from './ui/button'
import { decimal, hundredths } from '../money'
import { number } from './data'
import { Brand } from './common'

export type Company = {
  id: number; name: string; phone: string; address: string; footer: string; accent: string; showSeller: boolean
}

export function CompanyHeading({ company }: { company?: Company }) {
  if (!company) return <Brand/>
  return <div className="invoice-company">
    <strong style={{color: company.accent}}><bdi>{company.name}</bdi></strong>
    {company.address && <div dir="auto">{company.address}</div>}
    {company.phone && <div><bdi dir="ltr">{company.phone}</bdi></div>}
  </div>
}

export type Sale = {
  credit?: boolean; customerId?: number; customerName?: string; depositSyp?: string
  id: number; invoiceNo: string; registerId: number; warehouseId: number; soldAt: string; soldById: number; totalSyp: string
}
export type Invoice = Sale & {
  company?: Company
  branchId: number; grossSyp: string; discountSyp: string
  lines: { id: number; name: string; sku: string; quantity: number; unitPriceSyp: string; discountSyp: string; totalSyp: string }[]
}

export function SoldAt({ value }: { value: string }) {
  const { i18n } = useTranslation()
  return <time dateTime={value}>{new Date(value).toLocaleString(i18n.language === 'ar' ? 'ar-SY' : 'en-GB',
    { dateStyle: 'medium', timeStyle: 'short' })}</time>
}

export function Totals({ gross, discount, total }: { gross: string; discount: string; total: string }) {
  const { t } = useTranslation()
  return <dl className="sale-totals">
    <dt>{t('subtotal')}</dt><dd><bdi>{number(gross)}</bdi></dd>
    <dt>{t('discount')}</dt><dd><bdi>{number(discount)}</bdi></dd>
    <dt>{t('total')}</dt><dd><bdi>{number(total)}</bdi> {t('amount')}</dd>
  </dl>
}

export function Receipt({ invoice, next, issued }: { invoice: Invoice; next: () => void; issued: boolean }) {
  const { t } = useTranslation()
  return <div className="receipt-view">
    <div className="toolbar">
      <Button variant="outline" onClick={next}>{issued ? <Plus size={17}/> : <ArrowLeft className="rtl:rotate-180" size={17}/>}
        {t(issued ? 'newSale' : 'invoices')}</Button>
      <Button onClick={() => window.print()}><Printer size={17}/>{t('printInvoice')}</Button>
    </div>
    <article className="panel receipt">
      <div className="receipt-header" style={{borderColor:invoice.company?.accent}}>
        <CompanyHeading company={invoice.company}/>
        <div><h2>{t(invoice.customerId ? 'creditInvoice' : 'cashInvoice')}</h2><strong className="invoice-number"><bdi>{invoice.invoiceNo}</bdi></strong></div>
      </div>
      <div className="receipt-info">
        <SoldAt value={invoice.soldAt}/>
        <span>{t('branch')} #{invoice.branchId}</span><span>{t('register')} #{invoice.registerId}</span>
        <span>{t('warehouse')} #{invoice.warehouseId}</span>{invoice.company?.showSeller !== false && <span>{t('seller')} #{invoice.soldById}</span>}
      </div>
      <table className="catalog-table">
        <thead><tr>{['name','quantity','priceSyp','discount','total'].map(label => <th key={label}>{t(label)}</th>)}</tr></thead>
        <tbody>{invoice.lines.map(line => <tr key={line.id}>
          <td><strong><bdi>{line.name}</bdi></strong><div className="muted text-xs"><bdi>{line.sku}</bdi></div></td>
          <td data-field={t('quantity')}>{number(line.quantity)}</td>
          <td data-field={t('priceSyp')}>{number(line.unitPriceSyp)}</td>
          <td data-field={t('discount')}>{number(line.discountSyp)}</td>
          <td data-field={t('total')}><strong>{number(line.totalSyp)}</strong></td>
        </tr>)}</tbody>
      </table>
      <Totals gross={invoice.grossSyp} discount={invoice.discountSyp} total={invoice.totalSyp}/>
      {invoice.customerId && invoice.depositSyp && <div className="grid gap-2 mt-4">
        <strong>{t('customer')} · <bdi>{invoice.customerName} #{invoice.customerId}</bdi></strong>
        <span>{t('depositSyp')} <bdi>{number(invoice.depositSyp)}</bdi> {t('amount')}</span>
        <strong>{t('originalDebt')} <bdi>{number(decimal(BigInt(invoice.totalSyp.replace('.', '')) - hundredths(invoice.depositSyp)))}</bdi> {t('amount')}</strong>
      </div>}
      {invoice.company?.footer && <p className="invoice-footer" dir="auto">{invoice.company.footer}</p>}
    </article>
  </div>
}
