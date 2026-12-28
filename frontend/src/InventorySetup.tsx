import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ArchiveRestore, Building2, LockKeyhole, Package, Pencil, Plus, Tags, Truck, Warehouse } from 'lucide-react'
import { get } from './api'
import { Button } from './components/ui/button'
import { Data, number } from './components/data'
import { Failure, Loading } from './components/common'
import { Saved, SearchBox } from './components/directory'
import type { Branch } from './components/management-dialog'
import { CatalogEditor, labels, type Action, type Kind, type Item, type Links, type Named } from './components/catalog-editor'
import './inventory-setup.css'

const icons = { products: Package, categories: Tags, suppliers: Truck, warehouses: Warehouse }
const tabs = ['products', 'categories', 'suppliers'] as const
const pageSize = 20

type Records = Links & { items: Item[] }

async function loadRecords(kind: Kind, path: string, archived: boolean, signal: AbortSignal): Promise<Records> {
  const items = get<Item[]>(path + (archived ? '?archived=true' : ''), signal)
  if (kind !== 'products') return { items: await items, categories: [], suppliers: [] }

  // Archived products can reference inactive records. Preserve their names in
  // the list, but only offer active records when restoring a product.
  const options = async (url: string) => {
    const active = get<Named[]>(url, signal)
    if (!archived) return active
    const both = await Promise.all([active, get<Named[]>(url + '?archived=true', signal)])
    return both.flat()
  }
  const [products, categories, suppliers] = await Promise.all([items, options('categories'), options('suppliers')])
  return { items: products, categories, suppliers }
}

function Results({ records, kind, archived, ops, open }: {
  records: Records; kind: Kind; archived: boolean; ops: boolean; open: (action: Action) => void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [supplier, setSupplier] = useState('')
  const [page, setPage] = useState(0)
  const isProduct = kind === 'products'
  const Icon = icons[kind]
  const term = query.trim().toLowerCase()
  const filtered = records.items.filter(item => {
    if ('sku' in item) {
      if (category && item.categoryId !== Number(category)) return false
      if (supplier && !item.supplierIds.includes(Number(supplier))) return false
      return (item.name + ' ' + item.sku).toLowerCase().includes(term)
    }
    return (item.name + ' ' + (item.phone ?? '')).toLowerCase().includes(term)
  })
  const categories = new Map(records.categories.map(c => [c.id, c.name]))
  const suppliers = new Map(records.suppliers.map(s => [s.id, s.name]))
  const first = page * pageSize
  const search = kind === 'suppliers' ? 'findSupplier' : isProduct ? 'findProduct' : 'findName'
  const filtering = query || category || supplier
  return <section className="panel">
    <div className="toolbar">
      <SearchBox label={t(search)} value={query} onChange={value => { setQuery(value); setPage(0) }}/>
      {isProduct && <>
        <select aria-label={t('category')} value={category} onChange={e => { setCategory(e.target.value); setPage(0) }}>
          <option value="">{t('allCategories')}</option>
          {records.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label={t('supplier')} value={supplier} onChange={e => { setSupplier(e.target.value); setPage(0) }}>
          <option value="">{t('allSuppliers')}</option>
          {records.suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </>}
      {filtering && <button className="forgot" onClick={() => {
        setQuery(''); setCategory(''); setSupplier(''); setPage(0)
      }}>{t('clear')}</button>}
    </div>
    {!filtered.length ? <div className="catalog-empty"><Icon size={34}/>
      <p>{t(filtering ? 'noMatches' : archived ? 'noArchiveItems' : 'empty')}</p>
    </div> : <table className="catalog-table" data-kind={kind}>
      <thead><tr>
        <th>{t(labels[kind].name)}</th>
        {isProduct && <><th>{t('category')}</th><th>{t('suppliers')}</th>
          <th className="text-end">{t('retail')}</th><th className="text-end">{t('cost')}</th></>}
        {kind === 'suppliers' && <th>{t('phone')}</th>}
        {ops && <th className="text-end">{t('actions')}</th>}
      </tr></thead>
      <tbody>{filtered.slice(first, first + pageSize).map(item => <tr key={item.id}>
        <td><div className="person">
          <span className="initial"><Icon size={18}/></span>
          <div><strong><bdi>{item.name}</bdi></strong>
            {'sku' in item && <div className="muted text-xs mt-1"><bdi>{item.sku}</bdi></div>}
          </div>
        </div></td>
        {'sku' in item && <>
          <td data-field={t('category')}><bdi>{categories.get(item.categoryId)}</bdi></td>
          <td data-field={t('suppliers')}><div className="tags">{item.supplierIds.length
            ? item.supplierIds.map(id => <span key={id}><bdi>{suppliers.get(id)}</bdi></span>)
            : <small className="muted">{t('noSupplier')}</small>}</div></td>
          <td data-field={t('retail')} className="text-end font-semibold"><bdi>{number(item.priceSyp)}</bdi></td>
          <td data-field={t('cost')} className="text-end"><bdi>{number(item.costSyp)}</bdi></td>
        </>}
        {kind === 'suppliers' && 'phone' in item && <td data-field={t('phone')}><bdi dir="ltr">{item.phone || '—'}</bdi></td>}
        {ops && <td><div className="flex items-center justify-end gap-1">
          {archived ? <Button variant="outline" onClick={() => open({ type: 'restore', item })}>
            <ArchiveRestore size={16}/>{t('restoreItem')}
          </Button> : <>
            <Button variant="icon" title={t(labels[kind].edit)} aria-label={t(labels[kind].edit)}
              onClick={() => open({ type: 'edit', item })}><Pencil size={17}/></Button>
            <Button variant="icon" title={t('archiveItem')} aria-label={t('archiveItem')}
              onClick={() => open({ type: 'archive', item })}><Archive size={18}/></Button>
          </>}
        </div></td>}
      </tr>)}</tbody>
    </table>}
    {filtered.length > pageSize && <div className="flex flex-wrap gap-3 justify-end items-center mt-4">
      <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{t('previous')}</Button>
      <bdi>{page + 1} / {Math.ceil(filtered.length / pageSize)}</bdi>
      <Button variant="outline" disabled={first + pageSize >= filtered.length} onClick={() => setPage(page + 1)}>{t('next')}</Button>
    </div>}
  </section>
}

function Listing({ kind, ops, branch, chooseCategories }: {
  kind: Kind; ops: boolean; branch?: Branch; chooseCategories?: () => void
}) {
  const { t } = useTranslation()
  const path = branch ? 'branches/' + branch.id + '/warehouses' : kind
  const [archived, setArchived] = useState(false)
  const [action, setAction] = useState<Action>()
  const [records, setRecords] = useState<Records>()
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    loadRecords(kind, path, archived, controller.signal).then(result => {
      if (!controller.signal.aborted) setRecords(result)
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [kind, path, archived, revision])

  function reload(showArchive: boolean, success = false) {
    setFailed(false)
    setRecords(undefined)
    setAction(undefined)
    setSaved(success)
    setArchived(showArchive)
    setRevision(n => n + 1)
  }

  if (failed) return <Failure retry={() => reload(archived)}/>
  if (!records) return <Loading/>
  const needCategory = kind === 'products' && !records.categories.some(c => !c.archivedAt)
  return <>
    {ops && <div className="toolbar">
      <div className="segments">
        {[false, true].map(flag => <button key={String(flag)} aria-pressed={archived === flag}
          onClick={() => { if (archived !== flag) reload(flag) }}>{t(flag ? 'archived' : 'active')}</button>)}
      </div>
      {!archived && !needCategory && <Button className="ms-auto" onClick={() => setAction({ type: 'add' })}>
        <Plus size={18}/>{t(labels[kind].add)}
      </Button>}
    </div>}
    {saved && !action && <Saved/>}
    {needCategory && <div className="catalog-notice">
      <p>{t('needCategory')}</p><Button variant="outline" onClick={chooseCategories}>{t('categories')}</Button>
    </div>}
    <Results kind={kind} archived={archived} ops={ops} records={records} open={setAction}/>
    {ops && action && <CatalogEditor kind={kind} path={path} action={action} links={records} branchName={branch?.name}
      close={() => setAction(undefined)} done={() => reload(false, true)}/>}
  </>
}

type Props = { page: 'productCatalog' | 'warehouses'; ops: boolean; branchId: number; selectBranch: (id: number) => void }

export default function InventorySetup({ page, ops, branchId, selectBranch }: Props) {
  const { t } = useTranslation()
  const [kind, setKind] = useState<typeof tabs[number]>('products')
  if (page === 'warehouses') return <Data<Branch[]> path="branches">{branches => {
    const branch = branches.find(b => b.id === branchId) ?? branches[0]
    if (!branch) return <p>{t('BRANCH_NOT_FOUND')}</p>
    return <div className="directory catalog-directory">
      <div className="toolbar">
        {ops ? <label className="branch-select"><Building2 size={20}/>
          <select aria-label={t('branch')} value={branch.id} onChange={e => selectBranch(Number(e.target.value))}>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
          </select>
        </label> : <>
          <h2 className="flex items-center gap-2"><Building2 size={20}/><bdi>{branch.name}</bdi></h2>
          <span className="muted flex items-center gap-2 text-sm"><LockKeyhole size={15}/>{t('readOnly')}</span>
        </>}
      </div>
      <Listing key={branch.id} kind="warehouses" ops={ops} branch={branch}/>
    </div>
  }}</Data>
  if (!ops) return null
  return <div className="directory catalog-directory">
    <div className="catalog-switch">
      {tabs.map(tab => {
        const Icon = icons[tab]
        return <button key={tab} aria-pressed={tab === kind} onClick={() => setKind(tab)}>
          <Icon size={18}/>{t(tab)}
        </button>
      })}
    </div>
    <Listing key={kind} kind={kind} ops={ops} chooseCategories={() => setKind('categories')}/>
  </div>
}
