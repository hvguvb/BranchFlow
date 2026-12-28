import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ArchiveRestore, Building2, CheckCircle2, LockKeyhole, Pencil, Plus, Search, UserCheck, UserMinus, Users } from 'lucide-react'
import { roles, type Employee } from './api'
import { Data } from './components/data'
import { Button } from './components/ui/button'
import { BranchDialog, StaffDialog, type Branch, type BranchAction, type Member, type StaffAction } from './components/management-dialog'
import './management.css'

type Props = {
  user: Employee; onUser: (employee: Employee) => void; branchId: number
  showTeam: (id: number) => void; page: 'branches' | 'staff'
}

function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (q: string) => void }) {
  return <label className="directory-search">
    <Search size={18}/><input aria-label={label} type="search" placeholder={label} value={value}
      onChange={event => onChange(event.target.value)}/>
  </label>
}

function Saved() {
  const { t } = useTranslation()
  return <p role="status" className="saved"><CheckCircle2 size={17}/>{t('saved')}</p>
}

function Branches({ showTeam }: Pick<Props, 'showTeam'>) {
  const { t } = useTranslation()
  const [archived, setArchived] = useState(false)
  const [query, setQuery] = useState('')
  const [action, setAction] = useState<BranchAction>()
  const [revision, setRevision] = useState(0)
  function changeList(next: boolean) {
    setArchived(next)
    setQuery('')
    setRevision(0)
  }
  function done() {
    if (action?.kind === 'restoreBranch' || action?.kind === 'addBranch') setArchived(false)
    setAction(undefined)
    setRevision(n => n + 1)
    setQuery('')
  }
  return <div className="directory">
    <div className="toolbar">
      <div className="segments">
        {[false, true].map(flag => <button key={String(flag)} aria-pressed={archived === flag} onClick={() => changeList(flag)}>
          {t(flag ? 'archived' : 'active')}
        </button>)}
      </div>
      <SearchBox label={t('findBranch')} value={query} onChange={setQuery}/>
      <Button className="ms-auto" onClick={() => setAction({ kind: 'addBranch' })}><Plus size={18}/>{t('addBranch')}</Button>
    </div>
    {!!revision && !action && <Saved/>}
    <Data<Branch[]> key={revision} path={archived ? 'branches?archived=true' : 'branches'}>{branches => {
      const shown = branches.filter(b => (b.name + ' ' + b.code).toLowerCase().includes(query.trim().toLowerCase()))
      if (!shown.length) return <p className="panel muted text-center">{t(query ? 'noMatches' : archived ? 'noArchived' : 'empty')}</p>
      return <div className="branch-grid">{shown.map(branch => <article key={branch.id} className="panel">
        <div className="flex items-center gap-4">
          <div className="branch-symbol"><Building2 size={24}/></div>
          <div className="min-w-0 break-words"><h2><bdi>{branch.name}</bdi></h2>
            <bdi className="muted text-sm">{branch.code}</bdi>
          </div>
        </div>
        <div className="branch-actions">
          {archived ? <Button variant="outline" onClick={() => setAction({ kind: 'restoreBranch', branch })}>
            <ArchiveRestore size={16}/>{t('restoreBranch')}
          </Button> : <>
            <Button className="me-auto" variant="outline" onClick={() => showTeam(branch.id)}><Users size={16}/>{t('viewTeam')}</Button>
            <Button variant="icon" aria-label={t('editBranch')} title={t('editBranch')} onClick={() => setAction({ kind: 'editBranch', branch })}>
              <Pencil size={17}/>
            </Button>
            <Button variant="icon" aria-label={t('archive')} title={t('archive')} onClick={() => setAction({ kind: 'archive', branch })}>
              <Archive size={18}/>
            </Button>
          </>}
        </div>
      </article>)}</div>
    }}</Data>
    {action && <BranchDialog action={action} close={() => setAction(undefined)} done={done}/>}
  </div>
}

function Team({ user, onUser, showTeam, branchId, branches }: Props & { branches: Branch[] }) {
  const { t } = useTranslation()
  const ops = user.roles.includes('OPERATIONS_MANAGER')
  const branch = branches.find(b => b.id === branchId) ?? branches[0]
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [role, setRole] = useState('')
  const [action, setAction] = useState<StaffAction>()
  const [revision, setRevision] = useState(0)
  if (!branch) return <p>{t('BRANCH_NOT_FOUND')}</p>
  function clear() { setQuery(''); setStatus(''); setRole('') }
  function done(destination?: number) {
    clear()
    if (destination) showTeam(destination)
    setAction(undefined)
    setRevision(n => n + 1)
  }

  return <div className="directory">
    <div className="toolbar">
      {ops ? <>
        <label className="branch-select"><Building2 size={20}/>
          <select aria-label={t('branch')} value={branch.id} onChange={event => {
            clear()
            setRevision(0)
            showTeam(Number(event.target.value))
          }}>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
          </select>
        </label>
        <Button className="ms-auto" onClick={() => setAction({ kind: 'addStaff' })}><Plus size={18}/>{t('addStaff')}</Button>
      </> : <>
        <h2 className="flex items-center gap-2"><Building2 size={20}/><bdi>{branch.name}</bdi></h2>
        <span className="muted flex items-center gap-2 text-sm"><LockKeyhole size={15}/>{t('readOnly')}</span>
      </>}
    </div>
    {!!revision && !action && <Saved/>}
    <div className="panel">
      <div className="toolbar">
        <SearchBox label={t('findStaff')} value={query} onChange={setQuery}/>
        <select aria-label={t('role')} value={role} onChange={e => setRole(e.target.value)}>
          <option value="">{t('allRoles')}</option>
          {roles.map(item => <option key={item} value={item}>{t(item)}</option>)}
        </select>
        <select aria-label={t('status')} value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">{t('allStatus')}</option>
          <option value="active">{t('active')}</option><option value="inactive">{t('inactive')}</option>
        </select>
        {(query || status || role) && <button className="forgot" onClick={clear}>{t('clear')}</button>}
      </div>
      <Data<Member[]> key={revision} path={'branches/' + branch.id + '/staff'}>{members => {
        const shown = members.filter(m => (!status || m.active === (status === 'active')) &&
          (!role || m.roles.some(item => item === role)) &&
          (m.name + ' ' + m.email).toLowerCase().includes(query.trim().toLowerCase()))
        if (!shown.length) return <p className="muted p-8 text-center">{t(members.length ? 'noMatches' : 'noStaff')}</p>
        return <table className="employee-table">
          <thead><tr><th>{t('employee')}</th><th>{t('role')}</th><th>{t('status')}</th>
            {ops && <th className="text-end">{t('actions')}</th>}</tr></thead>
          <tbody>{shown.map(member => {
            const self = member.id === user.id
            const toggle = member.active ? 'deactivate' : 'reactivate'
            return <tr key={member.id}>
              <td><div className="person">
                <span className="initial" aria-hidden="true">{Array.from(member.name)[0].toUpperCase()}</span>
                <div><strong><bdi>{member.name}</bdi></strong>{self && <small className="muted"> ({t('you')})</small>}
                  <div className="muted text-sm"><bdi>{member.email}</bdi></div>
                </div>
              </div></td>
              <td><div className="tags">{member.roles.map(item => <span key={item}>{t(item)}</span>)}</div></td>
              <td><span className="state" data-active={member.active}>{t(member.active ? 'active' : 'inactive')}</span></td>
              {ops && <td><div className="flex justify-end gap-1">
                <Button variant="icon" title={t('editStaff')} aria-label={t('editStaff')} onClick={() => setAction({ kind: 'editStaff', member })}>
                  <Pencil size={17}/>
                </Button>
                {!self && <Button variant="icon" title={t(toggle)} aria-label={t(toggle)} onClick={() => setAction({ kind: toggle, member })}>
                  {member.active ? <UserMinus size={18}/> : <UserCheck size={18}/>}
                </Button>}
              </div></td>}
            </tr>
          })}</tbody>
        </table>
      }}</Data>
    </div>
    {action && ops && <StaffDialog action={action} user={user} onUser={onUser} branches={branches} branch={branch}
      close={() => setAction(undefined)} done={done}/>}
  </div>
}

export default function Management(props: Props) {
  if (props.page === 'branches' && props.user.roles.includes('OPERATIONS_MANAGER')) return <Branches showTeam={props.showTeam}/>
  return <Data<Branch[]> path="branches">{branches => <Team {...props} branches={branches}/>}</Data>
}
