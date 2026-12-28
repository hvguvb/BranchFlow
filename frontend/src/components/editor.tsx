import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { ApiError } from '../api'
import { Button } from './ui/button'

export function Editor({ title, submit, close, save, children, danger }: {
  title: string; submit: string; close: () => void; save: (form: FormData) => Promise<void>
  children: ReactNode; danger?: boolean
}) {
  const { t, i18n } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await save(form)
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined
      setError(code && i18n.exists(code) ? code : 'saveError')
    } finally { setBusy(false) }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-10 bg-black/45"/>
      <Dialog.Content className="panel modal editor z-20" aria-describedby={undefined}>
        <div className="flex items-center justify-between gap-4 mb-5">
          <Dialog.Title className="text-xl font-bold">{t(title)}</Dialog.Title>
          <Dialog.Close asChild><Button disabled={busy} variant="icon" aria-label={t('close')}><X size={20}/></Button></Dialog.Close>
        </div>
        <form onSubmit={handle} onChange={() => { if (error) setError('') }}>
          <div className="editor-fields">
            <fieldset className="grid gap-4 min-w-0" disabled={busy}>{children}</fieldset>
          </div>
          {error && <p className="error mt-4" role="alert">{t(error)}</p>}
          <div className="flex flex-wrap justify-end gap-3 pt-4">
            <Button disabled={busy} variant="outline" onClick={close}>{t('cancel')}</Button>
            <Button type="submit" className={danger ? 'destructive' : ''} disabled={busy}>{t(busy ? 'saving' : submit)}</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
