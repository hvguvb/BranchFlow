import { useTranslation } from 'react-i18next'
import { ApiError, request } from '../api'
import { Editor } from './editor'

export type Named = { id: number; name: string; phone?: string | null; archivedAt: string | null }
export type Product = {
  id: number; name: string; sku: string; categoryId: number; supplierIds: number[]
  priceSyp: string; costSyp: string
}
export type Item = Named | Product
export type Kind = 'products' | 'categories' | 'suppliers' | 'warehouses'
export type Links = { categories: Named[]; suppliers: Named[] }
export type Action = { type: 'add' } | { type: 'edit' | 'archive' | 'restore'; item: Item }
export const labels = {
  products: { add: 'addProduct', edit: 'editProduct', name: 'productName' },
  categories: { add: 'addCategory', edit: 'editCategory', name: 'categoryName' },
  suppliers: { add: 'addSupplier', edit: 'editSupplier', name: 'supplierName' },
  warehouses: { add: 'addWarehouse', edit: 'editWarehouse', name: 'warehouseName' },
}

const field = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const digits = (value: string) => value.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16))

// Normalize the typed decimal as text to preserve NUMERIC(18,2) precision.
function amount(value: string) {
  const normalized = digits(value).replace('٫', '.').replace(/^0+(?=\d)/, '')
  if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(normalized)) throw new ApiError(400, 'invalidAmount')
  const [whole, fraction = ''] = normalized.split('.')
  return whole + '.' + fraction.padEnd(2, '0')
}

function productChanges(form: FormData, prior?: Product) {
  const sku = field(form, 'sku').toUpperCase()
  if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(sku)) throw new ApiError(400, 'invalidSku')
  const categoryId = Number(form.get('categoryId'))
  if (!categoryId) throw new ApiError(400, 'CATEGORY_UNAVAILABLE')
  const supplierIds = form.getAll('supplierIds').map(Number).sort((a,b) => a - b)
  if (supplierIds.length > 100) throw new ApiError(400, 'supplierLimit')
  const priceSyp = amount(field(form, 'priceSyp'))
  const costSyp = amount(field(form, 'costSyp'))
  return {
    ...(sku !== prior?.sku && { sku }),
    ...(categoryId !== prior?.categoryId && { categoryId }),
    ...(priceSyp !== prior?.priceSyp && { priceSyp }),
    ...(costSyp !== prior?.costSyp && { costSyp }),
    ...(supplierIds.join() !== prior?.supplierIds.join() && { supplierIds }),
  }
}

function ProductFields({ links, product }: { links: Links; product?: Product }) {
  const { t } = useTranslation()
  const categories = links.categories.filter(c => !c.archivedAt)
  const suppliers = links.suppliers.filter(s => !s.archivedAt)
  const category = categories.find(c => c.id === product?.categoryId)
  const lostLinks = product && (!category || links.suppliers.some(s => s.archivedAt && product.supplierIds.includes(s.id)))
  return <>
    {lostLinks && <p className="error">{t('inactiveLinks')}</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      <label>{t('sku')}<input name="sku" dir="ltr" className="uppercase" maxLength={64} required defaultValue={product?.sku}/></label>
      <label>{t('category')}<select name="categoryId" required defaultValue={category?.id ?? ''}>
        <option value="" disabled>{t('chooseCategory')}</option>
        {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select></label>
      <label>{t('retail')}<input name="priceSyp" inputMode="decimal" dir="ltr" required defaultValue={product?.priceSyp}/></label>
      <label>{t('cost')}<input name="costSyp" inputMode="decimal" dir="ltr" required defaultValue={product?.costSyp}/></label>
    </div>
    <fieldset className="min-w-0">
      <legend className="font-semibold text-sm mb-2">{t('suppliers')} <small className="muted">({t('optional')})</small></legend>
      {suppliers.length ? <div className="role-picker supplier-picker">{suppliers.map(s =>
        <label key={s.id}><input type="checkbox" name="supplierIds" value={s.id} defaultChecked={product?.supplierIds.includes(s.id)}/>
          <bdi>{s.name}</bdi>
        </label>)}</div> : <p className="muted text-sm">{t('noSuppliers')}</p>}
    </fieldset>
  </>
}

type Props = {
  action: Action; kind: Kind; path: string; links: Links; branchName?: string
  close: () => void; done: () => void
}

export function CatalogEditor({ action, kind, path, links, branchName, close, done }: Props) {
  const { t } = useTranslation()
  const item = 'item' in action ? action.item : undefined
  const product = item && 'sku' in item ? item : undefined
  const phone = item && 'phone' in item ? item.phone : null
  const archive = action.type === 'archive'
  const restore = action.type === 'restore'
  const confirm = archive || (restore && !product)
  const title = archive ? 'archiveItem' : restore ? (product ? 'restoreProduct' : 'restoreItem')
    : item ? labels[kind].edit : labels[kind].add

  async function save(form: FormData) {
    const url = item ? path + '/' + item.id : path
    if (confirm) {
      await request(url, undefined, archive ? { method: 'DELETE' } : { method: 'PATCH', body: { archived: false } })
    } else {
      const name = field(form, 'name')
      if (!name) throw new ApiError(400, 'INVALID_REQUEST')
      const body: Record<string, unknown> = {}
      if (name !== item?.name) body.name = name
      if (kind === 'products') {
        Object.assign(body, productChanges(form, product))
        if (restore) body.active = true
      }
      if (kind === 'suppliers') {
        const next = digits(field(form, 'phone')) || null
        if (next && (!/^\+?[0-9() .-]+$/.test(next) || next.replace(/\D/g, '').length < 3)) {
          throw new ApiError(400, 'invalidPhone')
        }
        if (next !== phone) body.phone = next
      }
      if (!Object.keys(body).length) return close()
      await request(url, undefined, { method: item ? 'PATCH' : 'POST', body })
    }
    done()
  }

  return <Editor title={title} submit={action.type === 'edit' ? 'save' : title} danger={archive} save={save} close={close}>
    {branchName && <p className="muted">{t('branch')} · <bdi>{branchName}</bdi></p>}
    {confirm ? <p>{t(archive ? 'archivePrompt' : 'restorePrompt', { name: item?.name })}</p> : <>
      <label>{t(labels[kind].name)}<input name="name" required maxLength={120} defaultValue={item?.name}/></label>
      {kind === 'suppliers' && <label>{t('phone')} ({t('optional')})
        <input name="phone" type="tel" dir="ltr" maxLength={32} defaultValue={phone ?? ''}/>
      </label>}
      {kind === 'products' && <ProductFields links={links} product={product}/>}
    </>}
  </Editor>
}
