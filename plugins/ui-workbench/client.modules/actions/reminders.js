import { apiRequest } from '@flowx/client-modules/ui'
import { remindToEnableWorkflows } from '@flowx/client-modules/modal'

// The host can finish loading a plugin on restart, or a saved edit may fix the last issue.
export async function showPendingReminders(app, pending) {
  if (!pending?.length || !app.rootEl?.isConnected) return
  const shell = app.get('shell')
  if (!shell) return
  const ids = app.state.workflows.filter(item => pending.includes(item.id) && !item.edit &&
    !item.triggersEnabled && !item.check?.issues.length && !item.check?.incompleteReason).map(item => item.id)
  if (!ids.length) return
  try {
    const result = await apiRequest('/workflows/enable-reminders', { method: 'POST', body: { ids } })
    remindToEnableWorkflows(app.rootEl, shell, result, '')
  } catch {
    app.retryNodes = true
  }
}
