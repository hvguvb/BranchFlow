import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Globe2, LoaderCircle, Moon, Sun } from 'lucide-react'
import { Button } from './ui/button'

export function Brand() {
  return <div dir="ltr" className="brand"><img src="/mark.svg" alt="" width="34" height="34"/>BranchFlow</div>
}

export function Preferences() {
  const { t, i18n } = useTranslation()
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark')
  const arabic = i18n.language === 'ar'
  function toggle() {
    const theme = dark ? 'light' : 'dark'
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
    setDark(!dark)
  }
  return <div className="flex items-center gap-2">
    <button className="language" lang={arabic ? 'en' : 'ar'} onClick={() => i18n.changeLanguage(arabic ? 'en' : 'ar')}>
      <Globe2 size={18}/>{arabic ? 'English' : 'العربية'}
    </button>
    <Button variant="icon" aria-label={t(dark ? 'light' : 'dark')} onClick={toggle}>
      {dark ? <Sun size={20}/> : <Moon size={20}/>}
    </Button>
  </div>
}

export function Loading() {
  const { t } = useTranslation()
  return <div role="status" className="flex justify-center items-center gap-2 p-12"><LoaderCircle className="animate-spin"/>{t('loading')}</div>
}

export function Failure({ retry }: { retry: () => void }) {
  const { t } = useTranslation()
  return <div className="text-center p-8">
    <p className="error mb-4" role="alert">{t('error')}</p>
    <Button variant="outline" onClick={retry}>{t('retry')}</Button>
  </div>
}
