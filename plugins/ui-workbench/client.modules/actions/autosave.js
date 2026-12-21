import { apiRequest } from '../api.js'
import { showTriggerSwitch, updateSaveStatus } from '../views/topbar.js'
import { updateWorkflowStatuses } from '../views/workflow-tree.js'

const INPUT_DELAY = 400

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
  window.clearTimeout(workflow.edit?.timer)
  workflow.edit = null
  rememberDraft(workflow)
}

export function scheduleAutosave(app, { defer = false } = {}) {
  const { workflow, draft } = app.state
  if (!draft || app.state.history.open) return
  const edit = workflow.edit ??= { draft }
  edit.pending = true
  edit.error = null
  updateSaveStatus(app)
  if (defer) {
    window.clearTimeout(edit.timer)
    edit.timer = window.setTimeout(() => flushAutosave(app, workflow), INPUT_DELAY)
  } else {
    void flushAutosave(app, workflow)
  }
}

export function flushAutosave(app, workflow = app.state.workflow) {
  const edit = workflow?.edit
  if (!edit || edit.error) return
  window.clearTimeout(edit.timer)
  edit.timer = null
  return edit.saving ??= writeGraph(app, workflow, edit)
}

// apiRequest serializes the draft synchronously. Only one PUT per workflow can
// be in flight, and edits made during it are sent together in the next PUT.
async function writeGraph(app, workflow, edit) {
  do {
    edit.pending = false
    try {
      const { workflow: saved } = await apiRequest(`/workflows/${encodeURIComponent(workflow.id)}/graph`, {
        method: 'PUT', headers: { 'If-Match': '*' }, body: edit.draft,
      })
      // Title and trigger enablement have their own endpoints and may have
      // changed since this request started. Leave the live editor untouched.
      workflow.graph = saved.graph
      workflow.revision = saved.revision
      workflow.triggers = saved.triggers
      workflow.hasExternalTrigger = saved.hasExternalTrigger
    } catch (error) {
      if (!edit.pending) {
        edit.error = { code: error.code, message: error.message, retryable: !error.status || error.status >= 500 }
      }
    }
    if (workflow.edit !== edit) return // Deleted while this save was in flight.
  } while (edit.pending && !edit.timer)
  edit.saving = null
  if (!edit.pending && !edit.error) workflow.edit = null
  rememberDraft(workflow)
  updateWorkflowStatuses(app)
  if (app.state.workflow !== workflow || !app.rootEl) return
  updateSaveStatus(app)
  if (!showTriggerSwitch(app.state)) app.rootEl.querySelector('[data-action="toggle-triggers"]')?.remove()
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
