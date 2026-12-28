import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { ApiError, expire, request, roles, type Employee, type Role } from '../api'
import { Button } from './ui/button'

export type Branch = { id: number; name: string; code: string }
export type Member = Omit<Employee, 'branchId'> & { active: boolean }
export type BranchAction = { kind: 'addBranch' } | { kind: 'editBranch' | 'archive' | 'restoreBranch'; branch: Branch }
export type StaffAction = { kind: 'addStaff' } | { kind: 'editStaff' | 'deactivate' | 'reactivate'; member: Member }
type DialogProps = { close: () => void; done: (destination?: number) => void }

function Editor({ title, submit, close, save, children, danger }: {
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
        <form onSubmit={handle}>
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

const field = (form: FormData, key: string) => String(form.get(key) ?? '').trim()

export function BranchDialog({ action, close, done }: DialogProps & { action: BranchAction }) {
  const { t } = useTranslation()
  const branch = 'branch' in action ? action.branch : undefined
  const editing = action.kind === 'editBranch'
  const archive = action.kind === 'archive'
  const confirm = archive || action.kind === 'restoreBranch'
  async function save(form: FormData) {
    const path = branch ? 'branches/' + branch.id : 'branches'
    if (confirm) {
      await request(path, undefined, archive ? { method: 'DELETE' } : { method: 'PATCH', body: { archived: false } })
    } else {
      const name = field(form, 'name')
      const code = field(form, 'code').toUpperCase()
      if (!name) throw new ApiError(400, 'INVALID_REQUEST')
      if (!/^[A-Z0-9_-]{2,20}$/.test(code)) throw new ApiError(400, 'codeHelp')
      await request(path, undefined, { method: editing ? 'PATCH' : 'POST', body: { name, code } })
    }
    done()
  }
  return <Editor title={action.kind} submit={editing ? 'save' : action.kind} close={close} save={save} danger={archive}>
    {confirm ? <p>{t(archive ? 'confirmArchive' : 'confirmRestore', { name: branch?.name })}</p> : <>
      <label>{t('branchName')}<input name="name" required maxLength={120} defaultValue={branch?.name}/></label>
      <label>{t('code')}<input dir="ltr" name="code" className="uppercase" required maxLength={20} defaultValue={branch?.code}/></label>
      <p className="muted text-sm">{t('codeHelp')}</p>
    </>}
  </Editor>
}

type StaffProps = DialogProps & {
  action: StaffAction; branches: Branch[]; branch: Branch; user: Employee; onUser: (employee: Employee) => void
}

export function StaffDialog({ action, branches, branch, user, onUser, close, done }: StaffProps) {
  const { t } = useTranslation()
  const member = 'member' in action ? action.member : undefined
  const self = member?.id === user.id
  const deactivate = action.kind === 'deactivate'
  const confirm = deactivate || action.kind === 'reactivate'
  const [reset, setReset] = useState(false)
  const [selected, setSelected] = useState<Role[]>(member?.roles ?? ['EMPLOYEE'])

  async function save(form: FormData) {
    const url = 'branches/' + branch.id + '/staff'
    const path = member ? url + '/' + member.id : url
    if (confirm && member) {
      await request(path, undefined, deactivate ? { method: 'DELETE' } : { method: 'PATCH', body: { active: true } })
      done()
      return
    }
    const name = field(form, 'name')
    const email = field(form, 'email').toLowerCase()
    const password = String(form.get('password') ?? '')
    const destination = self ? branch.id : Number(form.get('branch'))
    if (!name) throw new ApiError(400, 'INVALID_REQUEST')
    if (!selected.length) throw new ApiError(400, 'pickRole')
    if ((!member || reset) && password !== form.get('confirm')) throw new ApiError(400, 'mismatch')

    // Send only changed fields. Even a redundant roles or email update revokes sessions.
    const changes: Partial<Employee> & { password?: string } = {}
    if (member?.name !== name) changes.name = name
    if (member?.email !== email) changes.email = email
    if (password) changes.password = password
    if (!self && (!member || member.roles.length !== selected.length || selected.some(role => !member.roles.includes(role)))) {
      changes.roles = selected
    }
    if (member && destination !== branch.id) changes.branchId = destination
    if (!Object.keys(changes).length) return close()
    await request(member ? path : 'branches/' + destination + '/staff', undefined, {
      method: member ? 'PATCH' : 'POST', body: changes,
    })
    if (self && (changes.email || changes.password)) return expire()
    if (self) onUser({ ...user, name })
    done(destination)
  }

  return <Editor title={action.kind} submit={action.kind === 'editStaff' ? 'save' : action.kind}
    close={close} save={save} danger={deactivate}>
    {confirm ? <p>{t(deactivate ? 'confirmDeactivate' : 'confirmReactivate', { name: member?.name })}</p> : <>
      <label>{t('fullName')}<input name="name" autoComplete="off" required maxLength={120} defaultValue={member?.name}/></label>
      <label>{t('email')}<input name="email" type="email" dir="ltr" autoComplete="off" required maxLength={254} defaultValue={member?.email}/></label>
      <label>{t('branch')}<select name="branch" defaultValue={branch.id} disabled={self}>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
      </select></label>
      <fieldset disabled={self}>
        <legend className="font-semibold text-sm mb-2">{t('role')}</legend>
        <div className="role-picker">{roles.map(role => <label key={role}>
          <input type="checkbox" checked={selected.includes(role)} onChange={e => setSelected(e.target.checked
            ? [...selected, role] : selected.filter(item => item !== role))}/>
          {t(role)}
        </label>)}</div>
        {selected.includes('OPERATIONS_MANAGER') && <p className="muted text-sm mt-2">{t('opsHint')}</p>}
      </fieldset>
      {self && <p className="muted text-sm">{t('ownAccess')}</p>}
      {member && <label className="flex items-center gap-2">
        <input type="checkbox" checked={reset} onChange={e => setReset(e.target.checked)}/>{t('resetPassword')}
      </label>}
      {(!member || reset) && <div>
        <div className="grid gap-3 mb-2 sm:grid-cols-2">
          <label>{t('newPassword')}<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required/></label>
          <label>{t('confirmPassword')}<input name="confirm" type="password" autoComplete="new-password" required maxLength={256}/></label>
        </div>
        <p className="muted text-sm">{t('passwordHelp')}</p>
      </div>}
      {member && <p className="muted text-sm">{t(self ? 'ownSession' : 'accessChange')}</p>}
    </>}
  </Editor>
}
