import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Boxes, Building2, ChevronDown, ClipboardList, Package, ReceiptText, RefreshCw, RotateCcw, Truck, UserRound, Wallet } from 'lucide-react'
import { Data, number } from './components/data'
import { SearchBox } from './components/directory'
import { Button } from './components/ui/button'
import type { Branch } from './components/management-dialog'
import './audit.css'

const entities = {
  Branch: ['branch', Building2], Employee: ['employee', UserRound], Category: ['category', Package],
  Supplier: ['supplier', Truck], Product: ['name', Package], Warehouse: ['warehouse', Building2],
  Stock: ['auditStock', Boxes], Adjustment: ['auditAdjustment', ClipboardList], Register: ['register', Wallet],
  CompanySettings: ['companySettings', Building2],
  OpeningDebt: ['openingDebt', Wallet],
  Customer: ['customer', UserRound], Collection: ['collectionSyp', Wallet],
  SupplierPayment: ['supplierPaidSyp', Wallet],
  PurchaseOrder: ['purchases', Truck], Sale: ['auditSale', ReceiptText], ReturnRequest: ['auditReturn', RotateCcw], Transfer: ['auditTransfer', Truck],
} as const
const actions = ['BOOTSTRAP','CREATE','UPDATE','ARCHIVE','RESTORE','DEACTIVATE','REACTIVATE','TRANSFER_IN',
  'TRANSFER_OUT','THRESHOLD','OPENING','REQUEST','APPROVED','REJECTED','COUNT','EXPENSE','CLOSE','REQUESTED','INSPECTED',
  'REFUNDED','DISPATCH','RECEIPT','RECEIVED','CANCELLED','AUTHORIZED','PAID']
const labels: Record<string,string> = {
  phone: 'phone', address: 'businessAddress', footer: 'invoiceFooter', accent: 'invoiceColor', showSeller: 'showSeller',
  openingDebtSyp: 'openingDebt', customerId: 'customer', depositSyp: 'depositSyp', collectionSyp: 'collectionSyp',
  paymentSyp: 'supplierPaidSyp', supplier: 'supplier', day: 'cashDay', category: 'category', amountSyp: 'expenseSyp',
  name: 'auditName', sku: 'sku', code: 'code', roles: 'auditRoles', active: 'active', accessReset: 'auditAccess',
  productId: 'name', categoryId: 'category', priceSyp: 'retail', available: 'available', damaged: 'damaged',
  warehouseId: 'warehouse', lowThreshold: 'threshold', recorded: 'recorded', counted: 'counted', reason: 'countReason',
  requestedById: 'auditRequestedBy', requestedAt: 'auditRequestedAt', reviewedById: 'reviewedBy', reviewedAt: 'auditReviewedAt',
  before: 'auditBefore', after: 'auditAfter', registerId: 'register', openingSyp: 'openingCash', expectedSyp: 'expectedCash',
  countedSyp: 'countedCash', differenceSyp: 'difference', note: 'auditNote', invoiceNo: 'invoiceNo', grossSyp: 'subtotal',
  discountSyp: 'discount', totalSyp: 'total', reference: 'auditReference', fromBranchId: 'auditSender', toBranchId: 'auditReceiving',
  sourceId: 'auditSource', destinationId: 'receivingWarehouse', sellingBranchId: 'auditSelling', receivingBranchId: 'auditReceiving',
  saleLineId: 'auditLine', quantity: 'quantity', received: 'receivedQty', condition: 'condition', refundSyp: 'refundSyp',
}
type Fields = Record<string, string | number | boolean | string[]>
type Entry = {
  id: number; branchId: number | null; branch: string | null; actor: string | null; actorId: number | null
  action: string; entity: keyof typeof entities; entityId: number; occurredAt: string
  facts: Fields; before: Fields; after: Fields; lines: Fields[]
}
type Page = { entries: Entry[]; hasMore: boolean }
type Cursor = { beforeId: string; beforeTime: string }

function stamp(iso: string, lang: string) {
  return new Date(iso).toLocaleString(lang === 'ar' ? 'ar-SY' : 'en-GB',
    { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Damascus' })
}

function Facts({ fields }: { fields: Fields }) {
  const { t, i18n } = useTranslation()
  function display(key: string, value: Fields[string]) {
    if (Array.isArray(value)) return value.map(role => t(role)).join(' · ')
    if (typeof value === 'boolean') return t(value ? 'auditYes' : 'auditNo')
    if (key.endsWith('Id')) return '#' + value
    if (key.endsWith('At')) return stamp(String(value), i18n.language)
    if (key.endsWith('Syp')) return number(value) + (['openingSyp','countedSyp','refundSyp','priceSyp'].includes(key) ? '' : ' ' + t('amount'))
    if (key === 'category') return t('expense_' + value)
    if (key === 'condition') return t(value === 'SELLABLE' ? 'sellable' : 'damaged')
    return typeof value === 'number' ? number(value) : value
  }
  return <dl className="audit-facts">
    {Object.entries(fields).filter(([key, value]) => labels[key] && value !== '').map(([key, value]) =>
      <div key={key}><dt>{t(labels[key])}</dt><dd><bdi>{display(key, value)}</bdi></dd></div>)}
  </dl>
}

function EventRow({ entry }: { entry: Entry }) {
  const { t, i18n } = useTranslation()
  const [label, Icon] = entities[entry.entity] ?? ['auditRecord', ClipboardList]
  const { facts, before, after } = entry
  const title = facts.reference ?? facts.invoiceNo ?? after.name ?? before.name ?? facts.name
  return <details className="audit-event">
    <summary>
      <span className="person">
        <span className="initial"><Icon size={18}/></span>
        <span><strong>{t(label)} · {t('audit_' + entry.action)}</strong>
          <small><bdi>{title || '#' + entry.entityId}</bdi></small></span>
      </span>
      <span className="audit-author"><bdi>{entry.actor ?? t('auditRemote')}</bdi>
        <small><bdi>{entry.branch ?? t('auditCompany')}</bdi></small></span>
      <time dateTime={entry.occurredAt}>{stamp(entry.occurredAt, i18n.language)}</time>
      <ChevronDown size={18}/>
    </summary>
    <div className="audit-details">
      <div className="tags">
        <span>{t('auditEntry')} <bdi>#{entry.id}</bdi></span>
        <span>{t('auditRecord')} <bdi>#{entry.entityId}</bdi></span>
        {entry.actorId && <span>{t('auditBy')} <bdi>{entry.actor} #{entry.actorId}</bdi></span>}
      </div>
      {!!Object.keys(facts).length && <Facts fields={facts}/>}
      {(!!Object.keys(before).length || !!Object.keys(after).length) && <div className="audit-snapshots">
        {!!Object.keys(before).length && <div><strong>{t('auditBefore')}</strong><Facts fields={before}/></div>}
        {!!Object.keys(after).length && <div><strong>{t('auditAfter')}</strong><Facts fields={after}/></div>}
      </div>}
      {entry.lines.map((line, i) => <Facts fields={line} key={i}/>)}
    </div>
  </details>
}

function Log({ branches }: { branches?: Branch[] }) {
  const { t } = useTranslation()
  const [query, search] = useState('')
  const [filters, setFilters] = useState<Record<string,string>>({})
  const [pages, paginate] = useState<Cursor[]>([])
  const [version, reload] = useState(0)
  function change(key: string, value: string) {
    const next = { ...filters }
    if (value) next[key] = value
    else delete next[key]
    setFilters(next)
    paginate([])
  }
  function apply(event: FormEvent) {
    event.preventDefault()
    change('q', query.trim())
  }
  const params = new URLSearchParams({ ...filters, ...pages.at(-1) })
  return <div className="directory audit">
    <div className="flex items-center justify-between gap-3 mb-4">
      <p className="muted text-sm">{t('auditHint')}</p>
      <Button variant="icon" aria-label={t('refresh')} onClick={() => { paginate([]); reload(n => n + 1) }}>
        <RefreshCw size={18}/>
      </Button>
    </div>
    <form className="panel mb-5" onSubmit={apply}>
      <div className="toolbar">
        <SearchBox label={t('auditSearch')} value={query} onChange={value => {
          search(value.slice(0,120))
          if (!value) change('q','')
        }}/>
        <Button type="submit">{t('auditApply')}</Button>
        <Button variant="outline" onClick={() => { search(''); setFilters({}); paginate([]) }}>{t('clear')}</Button>
      </div>
      <div className="filters">
        {branches && <label>{t('branch')}
          <select value={filters.branchId ?? ''} onChange={e => change('branchId',e.target.value)}>
            <option value="">{t('auditScope')}</option><option value="company">{t('auditCompany')}</option>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
          </select>
        </label>}
        <label>{t('auditEntity')}
          <select value={filters.entity ?? ''} onChange={e => change('entity',e.target.value)}>
            <option value="">{t('auditAllTypes')}</option>
            {Object.entries(entities).filter(([key]) => branches || !['Supplier','Category','Product'].includes(key))
              .map(([key,[label]]) => <option value={key} key={key}>{t(label)}</option>)}
          </select>
        </label>
        <label>{t('auditAction')}
          <select value={filters.action ?? ''} onChange={e => change('action',e.target.value)}>
            <option value="">{t('auditAllActions')}</option>
            {actions.map(key => <option value={key} key={key}>{t('audit_' + key)}</option>)}
          </select>
        </label>
        <label>{t('auditFrom')}<input type="date" value={filters.from ?? ''} max={filters.to || '9999-12-31'}
          onChange={e => { if (e.target.validity.valid) change('from',e.target.value) }}/></label>
        <label>{t('auditTo')}<input type="date" value={filters.to ?? ''} min={filters.from || '0001-01-01'} max="9999-12-31"
          onChange={e => { if (e.target.validity.valid) change('to',e.target.value) }}/></label>
      </div>
    </form>
    <Data<Page> key={version} path={'audit?' + params}>{({ entries, hasMore }) => {
      const last = entries.at(-1)
      return <>
        <section className="panel audit-list">
          {entries.length ? entries.map(entry => <EventRow entry={entry} key={entry.id}/>) :
            <p className="muted text-center p-8">{t('auditEmpty')}</p>}
        </section>
        {(!!pages.length || hasMore) && <div className="flex justify-end gap-3 items-center mt-4">
          <Button variant="outline" disabled={!pages.length} onClick={() => paginate(pages.slice(0,-1))}>{t('previous')}</Button>
          <bdi>{pages.length + 1}</bdi>
          <Button variant="outline" disabled={!hasMore || !last} onClick={() => {
            if (last) paginate([...pages, { beforeId: String(last.id), beforeTime: last.occurredAt }])
          }}>{t('next')}</Button>
        </div>}
      </>
    }}</Data>
  </div>
}

export default function Audit({ ops }: { ops: boolean }) {
  if (!ops) return <Log/>
  return <Data<Branch[]> path="branches">{active =>
    <Data<Branch[]> path="branches?archived=true">{archived =>
      <Log branches={[...active, ...archived]}/>
    }</Data>
  }</Data>
}
