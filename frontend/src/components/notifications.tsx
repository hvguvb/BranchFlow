import { createContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, Banknote, Bell, BellRing, Boxes, CheckCheck, ClipboardList, PackageOpen, RefreshCw, RotateCcw, ShoppingBag, Truck, Users, Wallet, X } from 'lucide-react'
import { get, sessionEvents } from '../api'
import { Failure, Loading } from './common'
import { number } from './data'
import '../notifications.css'

const categories = {
  inspect: PackageOpen, review: RotateCcw, refund: Banknote, adjust: ClipboardList, incoming: Truck,
  delivery: ShoppingBag, voucher: Wallet, supplier: Banknote, customer: Users, low: Boxes,
}
export type Kind = keyof typeof categories
export type Notice = { kind: Kind; branchId: number; branch: string; count: number }
export const NoticeTarget = createContext<Kind | undefined>(undefined)

export function Notifications({ navigate, basket }: { navigate: (row: Notice) => void; basket: boolean }) {
  const { t, i18n } = useTranslation()
  const [open, show] = useState(false)
  const [rows, setRows] = useState<Notice[]>()
  const [failed, fail] = useState(false)
  const [revision, setRevision] = useState(0)
  function refresh() { setRevision(n => n + 1) }
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) refresh() }
    const timer = window.setInterval(onVisible, 60000)
    document.addEventListener('visibilitychange',onVisible)
    sessionEvents.addEventListener('changed',refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',onVisible)
      sessionEvents.removeEventListener('changed',refresh)
    }
  },[])
  useEffect(() => {
    const controller = new AbortController()
    get<Notice[]>('notifications',controller.signal).then(data => {
      if (!controller.signal.aborted) { setRows(data); fail(false) }
    }).catch(() => {
      if (!controller.signal.aborted) { setRows(undefined); fail(true) }
    })
    return () => controller.abort()
  },[revision])

  const total = rows?.reduce((sum,row) => sum + row.count,0) ?? 0
  const groups = new Map<number,Notice[]>()
  for (const row of rows ?? []) {
    if (!groups.has(row.branchId)) groups.set(row.branchId,[])
    groups.get(row.branchId)!.push(row)
  }
  const retry = () => { fail(false); setRows(undefined); refresh() }
  return <Dialog.Root open={open} onOpenChange={next => { show(next); if (next) refresh() }}>
    <Dialog.Trigger className="notice-trigger" aria-label={t('notifications')} title={t('notifications')}>
      <Bell size={21}/>
      {total > 0 && <span dir="ltr">{total > 99 ? '99+' : total}</span>}
      {failed && <span>!</span>}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="notice-shade"/>
      <Dialog.Content className="notice-drawer" dir={i18n.dir()}>
        <div className="notice-top">
          <Dialog.Title className="flex items-center gap-2 text-xl font-bold">
            <BellRing size={21}/>{t('notifications')} {total > 0 && <span>({number(total)})</span>}
          </Dialog.Title>
          <button className="ms-auto" onClick={retry} aria-label={t('refresh')}><RefreshCw size={18}/></button>
          <Dialog.Close aria-label={t('close')}><X size={20}/></Dialog.Close>
        </div>
        <Dialog.Description className="muted text-sm">{t('noticeHint')}</Dialog.Description>
        {basket && <p className="text-sm error mt-3">{t('noticeBasket')}</p>}
        <div className="notice-list">
          {failed ? <Failure retry={retry}/> : !rows ? <Loading/> : !total ?
            <div className="notice-empty"><CheckCheck size={32}/><strong>{t('noticeEmpty')}</strong></div> :
            [...groups].map(([id,items]) => <section key={id}>
              <h3><bdi>{items[0].branch}</bdi></h3>
              {items.map(item => {
                const Icon = categories[item.kind]
                return <button key={item.kind} disabled={basket} onClick={() => { show(false); navigate(item) }}>
                  <span className="notice-icon"><Icon size={19}/></span>
                  <span>{t('notice_' + item.kind)}</span>
                  <strong>{number(item.count)}</strong>
                  <ArrowRight className="rtl:rotate-180" size={16}/>
                </button>
              })}
            </section>)}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
