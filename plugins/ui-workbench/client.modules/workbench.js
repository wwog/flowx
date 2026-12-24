import { h } from '@flowx/client-modules/ui'
import { flushDrafts, retryAutosaves } from './actions/autosave.js'
import { commitTitle } from './actions/title.js'
import { discoverWorkflows } from './actions/sync.js'
import { connectEvents, refreshRuns } from './actions/runs.js'
import { clearSelection } from './actions/selection.js'
import { openHistory } from './actions/history.js'
import { acceptImports, browseRuns, loadAll, refreshNodes, selectWorkflow } from './actions/workflows.js'
import { droppedFiles } from './transfer/files.js'
import { reviewImports } from './transfer/dialog.js'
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
  if (event.key !== 'Escape' || event.isComposing || !app.rootEl?.isConnected || document.querySelector('dialog[open]')) return
  if (closeToolbarMenu(app) || closeNodeMenu(app) || closeWorkflowMenu(app, true) || state.history.open) return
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

export function createWorkbench(ctx) {
  const app = {
    storage: ctx.storage,
    get: name => ctx.get?.(name),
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
    const open = app.get('agent.openStep')
    if (!open) return showToast(app, '请启用 Agent 插件', 'error')
    open({ runId, callIndex, attempt }).catch(error => showToast(app, error.message, 'error'))
  }
  const listeners = []

  function listen(target, type, handler, options) {
    const listener = (event) => handler(app, event)
    target.addEventListener(type, listener, options)
    listeners.push(() => target.removeEventListener(type, listener))
  }

  app.importFiles = async entries => {
    if (!entries.length || app.importing || app.state.busy) return
    const controller = app.importing = new AbortController()
    const items = await reviewImports(entries, controller, app.get('plugins.summary'))
    if (app.importing !== controller) return
    app.importing = null
    if (items.some(item => item.installed)) {
      ctx.emit?.('plugins/installed')
      if (app.rootEl) await refreshNodes(app).catch(() => { app.retryNodes = true })
    }
    const imports = items.flatMap(item => item.saved ? [item.saved] : [])
    if (!imports.length) return
    const shell = app.get('shell')
    if (!app.rootEl?.isConnected && shell) shell.navigate('main', { imports })
    else await acceptImports(app, imports)
  }
  listen(window, 'dragover', (_, event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
  })
  listen(window, 'drop', (_, event) => {
    if (!event.dataTransfer || event.defaultPrevented) return
    const entries = droppedFiles(event.dataTransfer)
    if (!entries.length) return
    event.preventDefault()
    void app.importFiles(entries)
  })

  function openInterrupted() {
    delete window.__flowxOpenInterrupted
    const shell = app.get('shell')
    const target = { interrupted: true }
    if (!app.rootEl?.isConnected || shell && shell.activeView() !== 'main') return shell?.navigate('main', target)
    shell?.closeSidebar()
    app.target = target
    void visitWorkflow(target)
  }
  listen(window, 'flowx-open-interrupted', openInterrupted)
  if (window.__flowxOpenInterrupted) queueMicrotask(openInterrupted)

  async function visitWorkflow(target) {
    await app.ready
    if (!app.rootEl?.isConnected || app.target !== target) return
    if (target.interrupted) return browseRuns(app, { interrupted: true })
    const { definitionId, runId } = target
    if (definitionId && !app.state.workflows.some(item => item.id === definitionId)) {
      await discoverWorkflows(app)
      if (!app.rootEl || app.target !== target) return
    }
    if (definitionId && (!runId || definitionId !== app.state.selectedWorkflowId)) {
      await selectWorkflow(app, definitionId)
    }
    if (!app.rootEl || app.target !== target) return
    if (runId) await openHistory(app, runId)
    else if (app.state.selectedWorkflowId !== definitionId) showToast(app, '无法打开该工作流，请刷新后重试', 'error')
  }

  function mount({ navigation, target } = {}) {
    app.target = target
    if (target?.imports) queueMicrotask(() => acceptImports(app, target.imports))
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
      if (target?.runId || target?.definitionId || target?.interrupted) void visitWorkflow(target)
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
    if (target?.runId || target?.definitionId || target?.interrupted) void visitWorkflow(target)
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
    app.importing?.abort()
    app.importing = null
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
