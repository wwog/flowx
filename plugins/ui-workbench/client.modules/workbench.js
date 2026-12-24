import { h } from '@flowx/client-modules/ui'
import { flushDrafts, retryAutosaves } from './actions/autosave.js'
import { commitTitle } from './actions/title.js'
import { connectEvents, refreshRuns } from './actions/runs.js'
import { clearSelection } from './actions/selection.js'
import { openHistory } from './actions/history.js'
import { loadAll, refreshNodes, selectWorkflow } from './actions/workflows.js'
import { clearConnection } from './canvas/edges.js'
import { onClick } from './events/click.js'
import { onChange, onInput } from './events/forms.js'
import { onEdgeHover } from './events/hover.js'
import {
  onDoubleClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
} from './events/pointer.js'
import { createState } from './model/state.js'
import { clearPendingRun } from './model/history.js'
import { showToast } from './ui/toast.js'
import { replaceRunPanel } from './views/editor.js'
import { closeNodeMenu, openNodeMenu } from './views/node-menu.js'
import { closeToolbarMenu } from './views/world.js'
import { closeWorkflowMenu, onWorkflowMenuKey, openWorkflowMenu } from './views/workflow-tree.js'

const POLL_MS = 2000

function onEditorKeyDown(app, event) {
  const { state } = app
  if (event.key !== 'Escape' || event.isComposing || !app.rootEl?.isConnected) return
  if (closeToolbarMenu(app) || closeNodeMenu(app) || closeWorkflowMenu(app, true) || state.history.open || app.rootEl.querySelector('dialog[open]')) return
  if (state.runPanelOpen) {
    state.runPanelOpen = false
    replaceRunPanel(app)
    app.rootEl.querySelector('[data-action="toggle-runpanel"]')?.focus()
    return
  }
  window.clearTimeout(app.pendingInsert)
  if (app.connectState) clearConnection(app)
  else clearSelection(app)
}

export function createWorkbench(agentLink, storage) {
  const app = {
    storage,
    state: createState(),
    rootEl: null,
    eventSource: null,
    pollTimer: null,
    runRefreshTimer: null,
    toastTimer: null,
    historyPlayTimer: null,
    dragState: null,
    connectState: null,
    pendingInsert: null,
    refreshRunsInFlight: false,
    refreshRunsQueued: false,
  }
  app.state.openAgent = (runId, callIndex, attempt) => {
    const open = agentLink?.()
    if (!open) return showToast(app, '请启用 Agent 插件', 'error')
    open({ runId, callIndex, attempt }).catch(error => showToast(app, error.message, 'error'))
  }
  const listeners = []

  function listen(target, type, handler, options) {
    const listener = (event) => handler(app, event)
    target.addEventListener(type, listener, options)
    listeners.push(() => target.removeEventListener(type, listener))
  }

  async function visitRun(target) {
    await app.ready
    if (!app.rootEl || app.target !== target) return
    if (target.definitionId && target.definitionId !== app.state.selectedWorkflowId) {
      await selectWorkflow(app, target.definitionId)
    }
    if (app.rootEl && app.target === target) await openHistory(app, target.runId)
  }

  function mount({ navigation, target } = {}) {
    app.target = target
    if (!app.tree) {
      app.tree = h('div', { class: 'fx-workflow-tree', role: 'group', 'aria-label': '所有工作流' })
      listen(app.tree, 'click', onClick)
      listen(app.tree, 'contextmenu', openWorkflowMenu)
      listen(app.tree, 'keydown', onWorkflowMenuKey)
      listen(app.tree, 'scroll', () => closeWorkflowMenu(app))
      listen(window, 'resize', () => closeWorkflowMenu(app))
      listen(window, 'blur', () => closeWorkflowMenu(app))
    }
    navigation?.appendChild(app.tree)
    if (app.rootEl) {
      // A plugin change may have updated card heights while the canvas was detached.
      void refreshNodes(app).catch(() => { app.retryNodes = true })
      if (target?.runId) void visitRun(target)
      else void refreshRuns(app, { silent: true })
      return app.rootEl
    }
    const root = h('div', { class: 'fx-editor' })
    app.rootEl = root
    const dismissMenu = (app, event) => {
      closeToolbarMenu(app, event.target.closest?.('.fx-toolbar-group'))
      if (!event.target.closest?.('.fx-node-menu')) closeNodeMenu(app)
      if (!event.target.closest?.('.fx-workflow-menu')) closeWorkflowMenu(app)
    }
    listen(document, 'focusin', dismissMenu)
    listen(document, 'pointerdown', (app, event) => {
      if (event.target.closest?.('.fx-modal')) return
      dismissMenu(app, event)
      const focused = document.activeElement
      if (focused?.matches('[data-workflow-title]') && !event.target.closest?.('.fx-workflow-title')) focused.blur()
      if (!app.state.runPanelOpen || event.target.closest?.('[data-run-panel], [data-action="toggle-runpanel"]')) return
      app.state.runPanelOpen = false
      replaceRunPanel(app)
    })
    listen(window, 'resize', closeNodeMenu)
    listen(window, 'blur', closeNodeMenu)
    listen(window, 'blur', closeToolbarMenu)
    listen(root, 'wheel', closeNodeMenu, { passive: true })
    listen(root, 'contextmenu', openNodeMenu)
    listen(root, 'pointerdown', onPointerDown)
    listen(root, 'click', onClick)
    listen(root, 'dblclick', onDoubleClick)
    listen(root, 'pointerover', onEdgeHover)
    listen(root, 'pointerout', onEdgeHover)
    listen(root, 'focusout', commitTitle)
    listen(root, 'input', onInput)
    listen(root, 'compositionend', onInput)
    listen(root, 'change', onChange)
    listen(root, 'wheel', onWheel, { passive: false })
    listen(window, 'keydown', onEditorKeyDown)
    listen(window, 'pagehide', flushDrafts)
    listen(window, 'online', retryAutosaves)
    listen(window, 'pointermove', onPointerMove)
    listen(window, 'pointerup', onPointerUp)
    listen(window, 'pointercancel', onPointerUp)
    app.ready = loadAll(app)
    if (target?.runId) void visitRun(target)
    connectEvents(app, () => {
      void refreshNodes(app).catch(() => { app.retryNodes = true })
    })
    app.pollTimer = window.setInterval(() => {
      if (!document.hidden) {
        if (app.retryNodes) {
          app.retryNodes = false
          void refreshNodes(app).catch(() => { app.retryNodes = true })
        }
        void refreshRuns(app, { silent: true })
      }
    }, POLL_MS)
    return root
  }

  function dispose() {
    flushDrafts(app)
    for (const remove of listeners.splice(0)) remove()
    window.clearTimeout(app.pendingInsert)
    window.clearInterval(app.pollTimer)
    window.clearTimeout(app.runRefreshTimer)
    clearPendingRun(app.state)
    window.clearTimeout(app.state.history.closeTimer)
    window.clearTimeout(app.historyPlayTimer)
    window.clearTimeout(app.toastTimer)
    app.state.history.playing = false
    app.eventSource?.close()
    app.terminal?.source.close()
    app.terminal = null
    app.tree?.remove()
    app.tree = null
    app.rootEl?.replaceChildren()
    app.rootEl = null
    app.dragState = null
    app.connectState = null
  }

  return { mount, dispose }
}
