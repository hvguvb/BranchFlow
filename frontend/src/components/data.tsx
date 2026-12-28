import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { get } from '../api'
import { Loading, Failure } from './common'
import { Button } from './ui/button'

export type Row = Record<string, number | string>
export type Column = { key: string; label: string; numeric: boolean }

export function Data<T>({ path, children }: { path: string; children: (data: T) => ReactNode }) {
  const [result, setResult] = useState<{ path: string; data?: T }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    get<T>(path, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ path, data })
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ path })
    })
    return () => controller.abort()
  }, [path, attempt])
  if (result?.path !== path) return <Loading/>
  if (result.data === undefined) return <Failure retry={() => { setResult(undefined); retry(attempt + 1) }}/>
  return children(result.data)
}

const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
export function number(value: string | number) {
  if (typeof value === 'number') return formatter.format(value)
  // Keep the API's exact decimal values even above Number.MAX_SAFE_INTEGER.
  const [whole, fraction] = value.split('.')
  const digits = fraction?.replace(/0+$/, '')
  const sign = whole.startsWith('-') ? '-' : ''
  return sign + formatter.format(BigInt(whole.replace(/^-/, ''))) + (digits ? '.' + digits : '')
}

export function Empty() {
  const { t } = useTranslation()
  return <p className="muted p-8 text-center">{t('empty')}</p>
}

export function Table({ columns, rows, totals }: { columns: Column[]; rows: Row[]; totals?: Row }) {
  const { t } = useTranslation()
  const [page, setPage] = useState(0)
  if (!rows.length) return <Empty/>
  const size = 20
  const cells = (row: Row) => columns.map(({ key, numeric }) =>
    <td key={key} className={numeric ? 'text-end' : ''}>
      {row[key] != null && <bdi>{numeric ? number(row[key]) : row[key]}</bdi>}
    </td>)
  return <>
    <div className="overflow-x-auto">
      <table>
        <thead><tr>{columns.map(col => <th key={col.key} scope="col" className={col.numeric ? 'text-end' : ''}>{col.label}</th>)}</tr></thead>
        <tbody>{rows.slice(page * size, (page + 1) * size).map((row, i) => <tr key={i}>{cells(row)}</tr>)}</tbody>
        {totals && <tfoot><tr>{cells({ ...totals, [columns[0].key]: t('total') })}</tr></tfoot>}
      </table>
    </div>
    {rows.length > size && <div className="flex justify-end items-center gap-3 mt-4">
      <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{t('previous')}</Button>
      <bdi>{page + 1} / {Math.ceil(rows.length / size)}</bdi>
      <Button variant="outline" disabled={(page + 1) * size >= rows.length} onClick={() => setPage(page + 1)}>{t('next')}</Button>
    </div>}
  </>
}
