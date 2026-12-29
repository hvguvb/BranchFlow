import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, request } from '../api'
import { Data, number } from './data'
import { Editor } from './editor'
import type { Named, Product } from './catalog-editor'

type Location = { warehouseId: number; productId: number; name: string; sku: string; warehouse: string }
export type Balance = Location & { available: number; damaged: number; lowThreshold: number; lowStock: boolean }
export type Counter = 'BRANCH_MANAGER' | 'WAREHOUSE_MANAGER'
export type Adjustment = Location & {
  id: number; recorded: number; counted: number; reason: string; canReview: boolean
  requestedAs: Counter; requestedAt: string; requestedById: number
  decision: 'PENDING' | 'APPROVED' | 'REJECTED'; reviewedAt: string | null; reviewedById: number | null
}
export type Movement = Location & {
  id: number; kind: string; delta: number; condition: 'SELLABLE' | 'DAMAGED'
  occurredAt: string; actorId: number; adjustmentId: number | null
}
export type Entry = Balance | Adjustment | Movement
export type Action =
  | { type: 'openStock'; balances: Balance[]; warehouse: string }
  | { type: 'setThreshold' | 'recordCount'; item: Balance }
  | { type: 'approve' | 'reject'; item: Adjustment }

export function ItemLabel({ item }: { item: Location }) {
  return <div><strong><bdi>{item.name}</bdi></strong>
    <div className="muted text-xs mt-1"><bdi>{item.sku}</bdi> · <bdi>{item.warehouse}</bdi></div>
  </div>
}

export function Delta({ value }: { value: number }) {
  return <bdi dir="ltr" className="stock-delta" data-negative={value < 0}>{value > 0 && '+'}{number(value)}</bdi>
}

function parseUnits(raw: string) {
  const value = raw.trim().replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16))
  return /^\d+$/.test(value) && Number(value) <= 2147483647 ? Number(value) : undefined
}

function units(form: FormData, key: string) {
  const value = parseUnits(String(form.get(key) ?? ''))
  if (value === undefined) throw new ApiError(400, 'invalidUnits')
  return value
}

function Opening({ branchId, balances, warehouse }: { branchId: number; balances: Balance[]; warehouse: string }) {
  const { t } = useTranslation()
  const [selected, select] = useState(warehouse)
  const existing = new Set(balances.filter(b => b.warehouseId === Number(selected)).map(b => b.productId))
  return <Data<Named[]> path={'branches/' + branchId + '/warehouses'}>{warehouses => <>
    <label>{t('warehouse')}
      <select required name="warehouseId" value={selected} onChange={e => select(e.target.value)}>
        <option value="">{t('chooseWarehouse')}</option>
        {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
    </label>
    {!warehouses.length && <p className="muted">{t('needWarehouse')}</p>}
    <Data<Product[]> path="products">{products => {
      const remaining = products.filter(p => !existing.has(p.id))
      return <>
        <label>{t('name')}
          <select required name="productId" key={selected} defaultValue="" disabled={!selected}>
            <option value="">{t('chooseProduct')}</option>
            {remaining.map(p => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
          </select>
        </label>
        {!products.length ? <p className="muted">{t('needProduct')}</p>
          : selected && !remaining.length && <p className="muted">{t('fullyOpened')}</p>}
      </>
    }}</Data>
  </>}</Data>
}

function Count({ item, roles }: { item: Balance; roles: Counter[] }) {
  const { t } = useTranslation()
  const [count, setCount] = useState('')
  const [role, setRole] = useState(roles[0])
  const actual = parseUnits(count)
  return <>
    {roles.length > 1 && <label>{t('role')}<select value={role} onChange={e => setRole(e.target.value as Counter)}>
      {roles.map(r => <option key={r} value={r}>{t(r)}</option>)}
    </select></label>}
    <input type="hidden" name="requestedAs" value={role}/>
    <label>{t('counted')}<input name="counted" inputMode="numeric" required value={count} onChange={e => setCount(e.target.value)}/></label>
    <p className="stock-preview" aria-live="polite">{t('recorded')} <strong>{number(item.available)}</strong>
      {t('difference')} {actual === undefined ? '—' : <Delta value={actual - item.available}/>}</p>
    <label>{t('countReason')}<input name="reason" required maxLength={500} dir="auto"/></label>
    <p className="muted text-sm">{t('reviewHint', { role: t(role === 'BRANCH_MANAGER' ? 'OPERATIONS_MANAGER' : 'BRANCH_MANAGER') })}</p>
  </>
}

export function StockEditor({ action, branchId, roles, close, done }: {
  action: Action; branchId: number; roles: Counter[]; close: () => void; done: () => void
}) {
  const { t } = useTranslation()
  const { type } = action
  const path = 'branches/' + branchId + '/inventory'
  const submit = type === 'setThreshold' ? 'save' : type === 'recordCount' ? 'submitCount' : type
  async function save(form: FormData) {
    if (action.type === 'openStock') {
      const warehouseId = Number(form.get('warehouseId'))
      const productId = Number(form.get('productId'))
      if (!warehouseId || !productId) throw new ApiError(400, 'INVALID_REQUEST')
      await request(path + '/stock', undefined, { method: 'POST', body: {
        warehouseId, productId, available: units(form, 'available'), lowThreshold: units(form, 'lowThreshold'),
      } })
    } else if (action.type === 'setThreshold') {
      const { warehouseId, productId } = action.item
      await request(path + '/stock', undefined, { method: 'PATCH', body: {
        warehouseId, productId, lowThreshold: units(form, 'lowThreshold'),
      } })
    } else if (action.type === 'recordCount') {
      const { warehouseId, productId, available } = action.item
      const counted = units(form, 'counted')
      const reason = String(form.get('reason') ?? '').trim()
      if (counted === available) throw new ApiError(400, 'UNCHANGED_COUNT')
      if (!reason) throw new ApiError(400, 'INVALID_REQUEST')
      await request(path + '/adjustments', undefined, { method: 'POST', body: {
        warehouseId, productId, recorded: available, counted, reason, requestedAs: form.get('requestedAs'),
      } })
    } else if (action.type === 'approve' || action.type === 'reject') {
      await request(path + '/adjustments/' + action.item.id, undefined, { method: 'PATCH',
        body: { decision: action.type === 'approve' ? 'APPROVED' : 'REJECTED' } })
    }
    done()
  }
  return <Editor title={type} submit={submit} close={close} save={save} danger={type === 'reject'}>
    {type !== 'openStock' && <ItemLabel item={action.item}/>}
    {type === 'openStock' && <>
      <Opening branchId={branchId} balances={action.balances} warehouse={action.warehouse}/>
      <label>{t('openingQty')}<input name="available" required inputMode="numeric"/></label>
    </>}
    {(type === 'openStock' || type === 'setThreshold') && <>
      <label>{t('threshold')}<input name="lowThreshold" required inputMode="numeric"
        defaultValue={type === 'setThreshold' ? action.item.lowThreshold : 0}/></label>
      <p className="muted text-sm">{t('thresholdHint')}</p>
    </>}
    {type === 'recordCount' && <Count item={action.item} roles={roles}/>}
    {(type === 'approve' || type === 'reject') && <>
      <p><bdi>{action.item.reason}</bdi></p>
      <p className="stock-preview">{t('recorded')} <strong>{number(action.item.recorded)}</strong>
        {t('counted')} <strong>{number(action.item.counted)}</strong>
        {t('difference')} <Delta value={action.item.counted - action.item.recorded}/></p>
      <p>{t(type === 'approve' ? 'approveHint' : 'rejectHint')}</p>
    </>}
  </Editor>
}
