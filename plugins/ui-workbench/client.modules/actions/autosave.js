import { apiRequest } from '@flowx/client-modules/ui'
import { confirmModal } from '@flowx/client-modules/modal'
import { activeRun } from '../model/history.js'
import { clone } from '../model/values.js'
import { renderEditor } from '../views/editor.js'
import { refreshCatalogCards } from '../views/node-card.js'
import { refreshRuns } from './runs.js'
import { showPendingReminders } from './reminders.js'
import { renderTriggerSwitch, showTriggerSwitch, updateSaveStatus } from '../views/topbar.js'
import { updateWorkflowStatuses } from '../views/workflow-tree.js'

const INPUT_DELAY = 400
const MAX_INPUT_WAIT = 2000

function clearSaveTimers(edit) {
  if (!edit) return
  window.clearTimeout(edit.timer)
  window.clearTimeout(edit.maxTimer)
  edit.timer = edit.maxTimer = null
}

// Keep a recovery copy only until the server acknowledges the edit.
function rememberDraft(app, workflow) {
  const { edit } = workflow
  // A stale window must not replace the recovery copy for the newer revision.
  if (edit?.error?.conflict) return
  if (!edit && !workflow.hasDraft) return
  const key = `draft:${workflow.id}`
  workflow.hasDraft = !!edit
  const write = edit ? app.storage.set(key, {
    revision: workflow.revision, draft: edit.draft, error: edit.error,
  }) : app.storage.delete(key)
  write.catch(error => console.error('工作流草稿保存失败', error))
}

export function restoreDraft(app, workflow, saved) {
  if (!saved) return
  workflow.hasDraft = true
  if (saved.revision !== workflow.revision || !Array.isArray(saved.draft?.nodes) || !Array.isArray(saved.draft?.edges)) {
    rememberDraft(app, workflow)
    return
  }
  const error = saved.error?.retryable ? null : saved.error
  workflow.edit = { draft: saved.draft, error, pending: !error }
}

export function discardDraft(app, workflow) {
  clearSaveTimers(workflow.edit)
  workflow.edit = null
  rememberDraft(app, workflow)
}

function confirmStop(app, workflow, automatic, pending = false) {
  const effect = automatic
    ? '将关闭自动触发，并停止该工作流所有运行中、等待应答和等待重试的任务。编辑完成后，请手动重新开启自动触发。'
    : '将停止该工作流所有运行中、等待应答和等待重试的任务。编辑完成后，可手动重新运行。'
  const cancel = pending ? '\n取消将放弃本次未保存的修改。' : ''
  return confirmModal(app.rootEl, {
    title: '修改工作流节点', action: '停止并修改', danger: true,
    message: `确定修改「${workflow.title}」的节点吗？\n\n${effect}${cancel}`,
  })
}

// Ask before changing the draft, including any positions shifted by insertion.
// Keep unguarded edits synchronous so change can flush the input immediately.
export async function editNode(app, apply, { addedType, cancel } = {}) {
  const { workflow, draft, runs, overview } = app.state
  if (app.confirmingEdit) return
  if (workflow.edit?.confirmStop) return apply()
  const automatic = workflow.triggersEnabled && showTriggerSwitch(app.state)
  if (!automatic && !activeRun(runs ?? []) && !overview?.get(workflow.id)?.status) return apply()
  const addingTrigger = workflow.triggersEnabled && addedType?.startsWith('trigger.') && addedType !== 'trigger.manual'
  // Moving focus into the dialog can synchronously emit change on the input.
  app.confirmingEdit = true
  try {
    const accepted = await confirmStop(app, workflow, automatic || addingTrigger)
    if (!app.rootEl || app.state.draft !== draft || app.state.history.open) return
    if (!accepted) return cancel?.()
    const edit = workflow.edit ??= { draft }
    edit.confirmStop = true
    apply()
  } finally {
    app.confirmingEdit = false
  }
}

export function scheduleAutosave(app, { defer = false } = {}) {
  const { workflow, draft } = app.state
  if (!draft || app.state.history.open) return
  const edit = workflow.edit ??= { draft }
  if (edit.error?.conflict) return
  edit.pending = true
  edit.error = null
  const toggle = app.rootEl?.querySelector('[data-action="toggle-triggers"]')
  if (toggle && !workflow.triggersEnabled && draft.nodes.some(node => node.type === 'trigger.schedule')) toggle.disabled = true
  updateSaveStatus(app)
  if (defer && !edit.confirmStop) {
    window.clearTimeout(edit.timer)
    const save = () => flushAutosave(app, workflow)
    edit.timer = window.setTimeout(save, INPUT_DELAY)
    edit.maxTimer ??= window.setTimeout(save, MAX_INPUT_WAIT)
  } else {
    void flushAutosave(app, workflow)
  }
}

export function flushAutosave(app, workflow = app.state.workflow) {
  const edit = workflow?.edit
  if (!edit || edit.error) return
  clearSaveTimers(edit)
  return edit.saving ??= writeGraph(app, workflow, edit)
}

// apiRequest serializes the draft synchronously. Only one PUT per workflow can
// be in flight, and edits made during it are sent together in the next PUT.
async function writeGraph(app, workflow, edit) {
  let pendingEnable
  do {
    edit.pending = false
    const confirmed = edit.confirmStop
    if (confirmed && app.state.workflow === workflow) {
      const toggle = app.rootEl?.querySelector('[data-action="toggle-triggers"]')
      if (toggle) toggle.disabled = true
    }
    try {
      const response = await apiRequest(`/workflows/${encodeURIComponent(workflow.id)}/graph`, {
        method: 'PUT', headers: { 'If-Match': `"${workflow.revision}"` },
        body: { nodes: edit.draft.nodes, edges: edit.draft.edges, confirmStop: confirmed },
      })
      if (workflow.edit !== edit) return
      const saved = response.workflow
      pendingEnable = response.pendingEnable
      const recheck = workflow.check?.issues.length || saved.check?.issues.length
      workflow.graph = saved.graph
      workflow.check = saved.check
      workflow.revision = saved.revision
      workflow.triggers = saved.triggers
      workflow.hasExternalTrigger = saved.hasExternalTrigger
      workflow.triggersEnabled = saved.triggersEnabled
      workflow.needsManualEnable = saved.needsManualEnable
      if (recheck && app.rootEl && app.state.workflow === workflow) refreshCatalogCards(app, { checksOnly: true })
      if (confirmed) {
        // A fast second keystroke must not prompt on the just-stopped runs.
        await refreshRuns(app, { silent: true })
        if (workflow.edit !== edit) return
        edit.confirmStop = false
      }
    } catch (error) {
      if (workflow.edit !== edit) return
      if (confirmed) edit.confirmStop = false
      // A run can start between polls, or another tab can re-enable triggers.
      if (error.status === 412) {
        clearSaveTimers(edit)
        edit.pending = false
        edit.error = { code: error.code, message: error.message, conflict: true }
      } else if (error.code === 'TRIGGERS_ENABLED' || error.code === 'RUN_ACTIVE') {
        const accepted = edit.confirmStop || await confirmStop(app, workflow, error.code === 'TRIGGERS_ENABLED', true)
        if (workflow.edit !== edit) return
        if (!app.rootEl?.isConnected) {
          edit.error = { code: error.code, message: error.message, retryable: true }
          break
        }
        if (!accepted) {
          discardDraft(app, workflow)
          if (app.state.workflow === workflow) {
            app.state.draft = clone(workflow.graph)
            renderEditor(app)
          }
          return
        }
        clearSaveTimers(edit)
        edit.confirmStop = true
        edit.pending = true
      } else if (!edit.pending) {
        edit.error = { code: error.code, message: error.message, retryable: !error.status || error.status >= 500 }
      }
    }
  } while (edit.pending && !edit.timer)
  edit.saving = null
  if (!edit.pending && !edit.error) workflow.edit = null
  rememberDraft(app, workflow)
  updateWorkflowStatuses(app)
  void showPendingReminders(app, pendingEnable)
  if (app.state.workflow !== workflow || !app.rootEl) return
  updateSaveStatus(app)
  const toggle = app.rootEl.querySelector('[data-action="toggle-triggers"]')
  if (!showTriggerSwitch(app.state)) toggle?.remove()
  else if (toggle) toggle.replaceWith(renderTriggerSwitch(app.state))
}

export function retryAutosaves(app) {
  for (const workflow of app.state.workflows) {
    if (!workflow.edit?.error?.retryable) continue
    workflow.edit.error = null
    void flushAutosave(app, workflow)
  }
  updateSaveStatus(app)
}

export function flushDrafts(app) {
  for (const workflow of app.state.workflows) {
    if (!workflow.edit) continue
    rememberDraft(app, workflow)
    void flushAutosave(app, workflow)
  }
}
