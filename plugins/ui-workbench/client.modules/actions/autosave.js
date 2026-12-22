import { apiRequest } from '../api.js'
import { activeRun } from '../model/history.js'
import { clone } from '../model/values.js'
import { renderEditor } from '../views/editor.js'
import { refreshRuns } from './runs.js'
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
function rememberDraft(workflow) {
  const key = `flowx.draft:${workflow.id}`
  try {
    const edit = workflow.edit
    if (!edit) window.sessionStorage.removeItem(key)
    else window.sessionStorage.setItem(key, JSON.stringify({
      revision: workflow.revision, draft: edit.draft, error: edit.error,
    }))
  } catch {
    // Storage may be disabled or full. Switching workflows still keeps the edit.
  }
}

export function restoreDraft(workflow) {
  const key = `flowx.draft:${workflow.id}`
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(key))
    if (!saved) return
    if (saved.revision !== workflow.revision || !Array.isArray(saved.draft?.nodes) || !Array.isArray(saved.draft?.edges)) {
      window.sessionStorage.removeItem(key)
      return
    }
    // Retry unfinished canvases cached by clients that required a runnable graph.
    const error = saved.error?.retryable || saved.error?.code === 'INVALID_GRAPH' ? null : saved.error
    workflow.edit = { draft: saved.draft, error, pending: !error }
  } catch {
    // An unavailable or unreadable cache must not prevent loading the editor.
  }
}

export function discardDraft(workflow) {
  clearSaveTimers(workflow.edit)
  workflow.edit = null
  rememberDraft(workflow)
}

function confirmStop(workflow, automatic, pending = false) {
  const effect = automatic
    ? '将关闭自动触发，并停止该工作流所有运行中、等待应答和等待重试的任务。编辑完成后，请手动重新开启自动触发。'
    : '将停止该工作流所有运行中、等待应答和等待重试的任务。编辑完成后，可手动重新运行。'
  const cancel = pending ? '\n取消将放弃本次未保存的修改。' : ''
  return window.confirm(`确定修改「${workflow.title}」的节点吗？\n\n${effect}${cancel}`)
}

// Ask before changing the draft, including any positions shifted by insertion.
export function allowNodeEdit(app, addedType) {
  const { workflow, draft, runs, overview } = app.state
  if (workflow.edit?.confirmStop) return true
  const automatic = workflow.triggersEnabled && showTriggerSwitch(app.state)
  if (!automatic && !activeRun(runs ?? []) && !overview?.get(workflow.id)?.status) return true
  const addingTrigger = workflow.triggersEnabled && addedType?.startsWith('trigger.') && addedType !== 'trigger.manual'
  if (!confirmStop(workflow, automatic || addingTrigger)) return false
  const edit = workflow.edit ??= { draft }
  edit.confirmStop = true
  return true
}

export function scheduleAutosave(app, { defer = false } = {}) {
  const { workflow, draft } = app.state
  if (!draft || app.state.history.open) return
  const edit = workflow.edit ??= { draft }
  edit.pending = true
  edit.error = null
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
  do {
    edit.pending = false
    const confirmed = edit.confirmStop
    if (confirmed && app.state.workflow === workflow) {
      const toggle = app.rootEl?.querySelector('[data-action="toggle-triggers"]')
      if (toggle) toggle.disabled = true
    }
    try {
      const { workflow: saved } = await apiRequest(`/workflows/${encodeURIComponent(workflow.id)}/graph`, {
        method: 'PUT', headers: { 'If-Match': '*' },
        body: { nodes: edit.draft.nodes, edges: edit.draft.edges, confirmStop: confirmed },
      })
      if (workflow.edit !== edit) return
      workflow.graph = saved.graph
      workflow.revision = saved.revision
      workflow.triggers = saved.triggers
      workflow.hasExternalTrigger = saved.hasExternalTrigger
      if (confirmed) {
        workflow.triggersEnabled = saved.triggersEnabled
        // A fast second keystroke must not prompt on the just-stopped runs.
        await refreshRuns(app, { silent: true })
        if (workflow.edit !== edit) return
        edit.confirmStop = false
      }
    } catch (error) {
      if (workflow.edit !== edit) return
      if (confirmed) edit.confirmStop = false
      // A run can start between polls, or another tab can re-enable triggers.
      if (error.code === 'TRIGGERS_ENABLED' || error.code === 'RUN_ACTIVE') {
        if (!edit.confirmStop && !confirmStop(workflow, error.code === 'TRIGGERS_ENABLED', true)) {
          discardDraft(workflow)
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
  rememberDraft(workflow)
  updateWorkflowStatuses(app)
  if (app.state.workflow !== workflow || !app.rootEl) return
  updateSaveStatus(app)
  const toggle = app.rootEl.querySelector('[data-action="toggle-triggers"]')
  if (!showTriggerSwitch(app.state)) toggle?.remove()
  else if (toggle?.disabled) toggle.replaceWith(renderTriggerSwitch(app.state))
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
    rememberDraft(workflow)
    void flushAutosave(app, workflow)
  }
}
