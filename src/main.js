import { t, translate } from './i18n.js'

translate()
const status = document.querySelector('#status')
try {
  const health = await (await fetch('/api/health')).json()
  status.textContent = health.ok ? t('backendReady') : t('backendDown')
} catch {
  status.textContent = t('backendDown')
}
