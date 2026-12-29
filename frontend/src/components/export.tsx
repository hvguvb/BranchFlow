import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download } from 'lucide-react'
import { request } from '../api'
import { Button } from './ui/button'

export function Export({ path, name }: { path: string; name: string }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function download(format: string) {
    setBusy(true)
    setFailed(false)
    try {
      const response = await request(path + '&format=' + format)
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = 'branchflow-' + name + '.' + format
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return <div className="flex flex-wrap gap-2 items-center">
    {failed && <p role="alert" className="error">{t('error')}</p>}
    {['csv','pdf'].map(format => <Button key={format} variant="outline" disabled={busy}
      aria-label={t('download') + ' ' + format.toUpperCase()} onClick={() => download(format)}>
      <Download size={16}/>{format.toUpperCase()}
    </Button>)}
  </div>
}
