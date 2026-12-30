import { lazy, Suspense, useState, useEffect, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, Mail } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import { ApiError, demoSignIn, restore, sessionEvents, signIn, type Employee } from './api'
import { Button } from './components/ui/button'
import { Brand, Failure, Loading, Preferences } from './components/common'

const Workspace = lazy(() => import('./Workspace'))

function Health() {
  const { t } = useTranslation()
  const [status, setStatus] = useState('checking')
  useEffect(() => {
    const controller = new AbortController()
    async function check() {
      try {
        const res = await fetch('/health', { signal: controller.signal, cache: 'no-store' })
        setStatus(res.ok && (await res.json()).status === 'ok' ? 'online' : 'offline')
      } catch {
        if (!controller.signal.aborted) setStatus('offline')
      }
    }
    void check()
    const timer = setInterval(check, 30000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [])
  return <span className="health" data-status={status}>{t(status)}</span>
}

function Login({ onLogin }: { onLogin: (employee: Employee) => void }) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function login(start: () => Promise<Employee>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      onLogin(await start())
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0
      setError(status === 429 ? 'rate' : status === 401 || status === 400 ? 'invalid' : 'error')
    } finally { setBusy(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void login(() => signIn(String(data.get('email')).trim(), String(data.get('password'))))
  }
  return <main className="login">
    <header><Brand/><Preferences/></header>
    <section className="story">
      <h1>{t('first')}<br/><span>{t('second')}</span></h1>
      <img src="/branches.svg" alt="" width="660" height="420" />
    </section>
    <section className="entry">
      {import.meta.env.MODE === 'demo' ? <div className="demo-login">
        <h2 className="text-3xl font-bold">{t('demoTitle')}</h2>
        <p className="muted mt-2 mb-5">{t('demoHelp')}</p>
        {Object.entries({ ops: 'OPERATIONS_MANAGER', sales: 'SALES_STAFF', warehouse: 'WAREHOUSE_MANAGER', damascus: 'damascusDepot',
          manager: 'BRANCH_MANAGER', accountant: 'ACCOUNTANT' }).map(([account, role]) =>
          <Button key={account} variant="outline" className="w-full justify-between py-3 mb-2 text-start"
            disabled={busy} onClick={() => login(() => demoSignIn(account))}>
            <span>{t(role)}<small className="muted block mt-1 font-normal">{t('demo_' + account)}</small></span>
            <ArrowRight className="rtl:rotate-180" size={18}/>
          </Button>)}
        {error && <p className="error" role="alert">{t(error)}</p>}
      </div> : <form onSubmit={submit}>
        <h2>{t('welcome')}</h2>
        <p className="muted mt-2 mb-9">{t('intro')}</p>
        <label htmlFor="email">{t('email')}</label>
        <div className="field mb-5">
          <Mail size={20}/>
          <input id="email" name="email" type="email" dir="ltr" autoComplete="username" required maxLength={254} placeholder="name@company.com"/>
        </div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="password">{t('password')}</label>
          <Dialog.Root>
            <Dialog.Trigger className="forgot">{t('forgot')}</Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-10 bg-black/40"/>
              <Dialog.Content className="panel modal z-20">
                <Dialog.Title className="font-bold text-xl">{t('reset')}</Dialog.Title>
                <Dialog.Description className="muted my-5">{t('contact')}</Dialog.Description>
                <Dialog.Close asChild><Button>{t('close')}</Button></Dialog.Close>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
        <div className="field">
          <LockKeyhole size={20}/>
          <input id="password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" required maxLength={256} placeholder={t('enterPassword')}/>
          <Button variant="icon" aria-label={t(visible ? 'hide' : 'show')} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff size={19}/> : <Eye size={19}/>}
          </Button>
        </div>
        {error && <p className="error mt-4" role="alert">{t(error)}</p>}
        <Button type="submit" className="w-full mt-7 h-13" disabled={busy}>
          {t(busy ? 'loggingIn' : 'login')}
          {busy ? <LoaderCircle className="animate-spin" size={20}/> : <ArrowRight className="rtl:rotate-180" size={20}/>}
        </Button>
      </form>}
      <Health/>
    </section>
  </main>
}

export function App() {
  const [user, setUser] = useState<Employee | null | undefined>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    function clear() { setUser(null) }
    sessionEvents.addEventListener('expired', clear)
    restore().then(employee => { if (active) setUser(employee) }).catch(error => {
      if (!active) return
      if (error instanceof ApiError && error.status === 401) clear()
      else setFailed(true)
    })
    return () => { active = false; sessionEvents.removeEventListener('expired', clear) }
  }, [])
  if (failed) return <div className="grid min-h-dvh place-items-center"><Failure retry={() => location.reload()}/></div>
  if (user === undefined) return <Loading/>
  if (!user) return <Login onLogin={setUser}/>
  return <Suspense fallback={<Loading/>}><Workspace user={user} onUser={setUser}/></Suspense>
}
