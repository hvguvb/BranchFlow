import { useTranslation } from 'react-i18next'
import { CheckCircle2, Search } from 'lucide-react'
import '../management.css'

export function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (q: string) => void }) {
  return <label className="directory-search">
    <Search size={18}/><input aria-label={label} type="search" placeholder={label} value={value}
      onChange={event => onChange(event.target.value)}/>
  </label>
}

export function Saved() {
  const { t } = useTranslation()
  return <p role="status" className="saved"><CheckCircle2 size={17}/>{t('saved')}</p>
}
