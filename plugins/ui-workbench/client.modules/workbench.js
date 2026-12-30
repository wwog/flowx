import { t } from './locale.js'
import { h } from '@flowx/client-modules/ui'
import { flushDrafts, retryAutosaves } from './actions/autosave.js'
import { discoverWorkflows } from './actions/sync.js'
import { connectEvents, needsRunRefresh, refreshRuns } from './actions/runs.js'
import { clearSelection } from './actions/selection.js'
import { moveNode } from './actions/graph.js'
import { revealCanvasControl } from './canvas/viewport.js'
import { nodeMoves } from './canvas/layout.js'
import { openHistory } from './actions/history.js'
import { displayCatalog, acceptImports, browseRuns, loadAll, refreshNodes, selectWorkflow } from './actions/workflows.js'
import { droppedFiles } from './transfer/files.js'
import { reviewImports } from './transfer/dialog.js'
import { onClick } from './events/click.js'
import { onChange, onInput } from './events/forms.js'
import { onEdgeHover } from './events/hover.js'
import {
  cancelGesture,
  onDoubleClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
} from './events/pointer.js'
import { createState } from './model/state.js'
import { clearPendingRun } from './model/history.js'
import { showToast } from './ui/toast.js'
import { renderEditor, replaceRunPanel } from './views/editor.js'
import { refreshNodeSummaries } from './views/node-card.js'
import { closeNodeMenu, openNodeMenu } from './views/node-menu.js'
import { closeToolbarMenu } from './views/world.js'
import { closeWorkflowMenu, onWorkflowMenuKey, openWorkflowMenu } from './views/workflow-tree.js'

const POLL_MS = 2000

function onEditorKeyDown(app, event) {
  const { state } = app
  if (event.key !== 'Escape' || event.isComposing || !app.rootEl?.isConnected || document.querySelector('dialog[open]')) return
  if (app.connectState || app.dragState) return cancelGesture(app)
  if (closeToolbarMenu(app) || closeNodeMenu(app) || closeWorkflowMenu(app, true) || state.history.open) return
  if (state.runPanelOpen) {
    state.runPanelOpen = false
    replaceRunPanel(app)
    app.rootEl.querySelector('[data-action="toggle-runpanel"]')?.focus()
    return
  }
  window.clearTimeout(app.pendingInsert)
  clearSelection(app, true)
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
    refreshRunsQueued: null,
  }
  let languagePending = false
  function refreshLanguage() {
    if (!languagePending || !app.rootEl?.isConnected || app.connectState || app.dragState) return
    const focused = document.activeElement
    // Keep unfinished edits mounted until the user leaves the field.
    if ((app.rootEl.contains(focused) || app.tree.contains(focused)) &&
        focused.matches('input, textarea, [contenteditable=true]')) {
      focused.addEventListener('blur', () => queueMicrotask(refreshLanguage), { once: true, signal: listeners.signal })
      return
    }
    languagePending = false
    app.tree.setAttribute('aria-label', t('所有工作流'))
    const action = app.rootEl.contains(focused) && focused.dataset.action
    // Repeated actions (one per node or edge) have stable order for a translation.
    const matches = () => [...app.rootEl.querySelectorAll('[data-action]')].filter(el => el.dataset.action === action)
    const position = action && matches().indexOf(focused)
    renderEditor(app, { preserveViewport: true })
    if (action && !focused.isConnected) matches()[position]?.focus({ preventScroll: true })
  }
  ctx.on?.('locale/change', () => {
    if (app.catalog) displayCatalog(app.state, app.catalog)
    languagePending = !!app.rootEl
    refreshLanguage()
  })
  app.state.nodeView = plugin => app.get('workbench.nodes.' + plugin)
  ctx.on?.('client-ready', () => refreshNodeSummaries(app))
  ctx.on?.('modules-changed', () => refreshNodeSummaries(app))
  app.state.confirmWorkflowAccess = async (...args) => {
    try {
      const confirm = app.get('agent.confirmWorkflowAccess')
      if (!confirm) throw new Error(t('请启用智能体插件'))
      return await confirm(...args)
    } catch (error) { showToast(app, error.message, 'error') }
  }
  app.state.openAgent = (runId, callIndex, attempt) => {
    const open = app.get('agent.openStep')
    if (!open) return showToast(app, t('请启用智能体插件'), 'error')
    open({ runId, callIndex, attempt }).catch(error => showToast(app, error.message, 'error'))
  }
  const listeners = new window.AbortController()

  function listen(target, type, handler, options) {
    target.addEventListener(type, event => handler(app, event), { ...options, signal: listeners.signal })
  }

  function reloadNodes() {
    app.retryNodes = false
    return refreshNodes(app).catch(() => { app.retryNodes = true })
  }

  app.importFiles = async entries => {
    if (!entries.length || app.importing || app.state.busy) return
    const controller = app.importing = new AbortController()
    const items = await reviewImports(entries, controller, app.get('plugins.summary'))
    if (app.importing !== controller) return
    app.importing = null
    if (items.some(item => item.installed)) {
      ctx.emit?.('plugins/installed')
      if (app.rootEl) await reloadNodes()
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
      if (!app.rootEl?.isConnected || app.target !== target) return
    }
    app.target = undefined
    if (definitionId && (!runId || definitionId !== app.state.workflow?.id)) {
      // Pin the requested run before the workflow overview can open the newest one.
      void selectWorkflow(app, definitionId)
    }
    if (runId) {
      if (runId !== app.state.history.runId) await openHistory(app, runId)
    } else if (app.state.workflow?.id !== definitionId) showToast(app, t('无法打开该工作流，请刷新后重试'), 'error')
  }

  function resume(target) {
    refreshLanguage()
    app.target = target
    if (target?.imports) queueMicrotask(() => acceptImports(app, target.imports))
    // A plugin change may have updated card heights while the canvas was detached.
    window.clearTimeout(app.runRefreshTimer)
    app.runRefreshTimer = null
    void reloadNodes()
    if (target?.runId || target?.definitionId || target?.interrupted) void visitWorkflow(target)
    else void refreshRuns(app, { silent: true })
  }

  function mount({ navigation, target, openSidebar } = {}) {
    app.openSidebar = openSidebar
    if (!app.tree) {
      app.tree = h('div', { class: 'fx-workflow-tree', role: 'group', 'aria-label': t('所有工作流') })
      listen(app.tree, 'click', onClick)
      listen(app.tree, 'contextmenu', openWorkflowMenu)
      listen(app.tree, 'keydown', onWorkflowMenuKey)
      listen(app.tree, 'scroll', () => closeWorkflowMenu(app))
      listen(window, 'resize', () => closeWorkflowMenu(app))
      listen(window, 'blur', () => closeWorkflowMenu(app))
    }
    if (navigation && app.tree.parentNode !== navigation) navigation.appendChild(app.tree)
    if (app.rootEl) {
      resume(target)
      return app.rootEl
    }
    app.target = target
    if (target?.imports) queueMicrotask(() => acceptImports(app, target.imports))
    const root = h('div', { class: 'fx-editor' })
    app.rootEl = root
    const dismissMenu = (app, event) => {
      closeToolbarMenu(app, event.target.closest?.('.fx-toolbar-group'))
      if (!event.target.closest?.('.fx-node-menu')) closeNodeMenu(app)
      if (!event.target.closest?.('.fx-workflow-menu')) closeWorkflowMenu(app)
      if (app.state.runPanelOpen && (event.type === 'pointerdown' || event.target.closest?.('.fx-toolbar-group')) &&
          !event.target.closest?.('[data-run-panel], [data-action="toggle-runpanel"]')) {
        app.state.runPanelOpen = false
        replaceRunPanel(app)
      }
    }
    listen(document, 'focusin', dismissMenu)
    listen(root, 'mousedown', (_, event) => {
      // WebKit can focus the enclosing <main> on press, dismissing the menu before click.
      const button = event.target.closest?.('.fx-node-menu button:enabled, .fx-toolbar-group button:enabled')
      if (!button || event.button !== 0) return
      event.preventDefault()
      button.focus({ preventScroll: true })
    })
    listen(document, 'pointerdown', (app, event) => {
      if (event.target.closest?.('.fx-modal')) return
      dismissMenu(app, event)
    })
    listen(window, 'resize', closeNodeMenu)
    listen(window, 'blur', closeNodeMenu)
    listen(window, 'blur', closeToolbarMenu)
    listen(root, 'wheel', closeNodeMenu, { passive: true })
    listen(root, 'contextmenu', openNodeMenu)
    listen(root, 'pointerdown', (app, event) => {
      // Node drags prevent the browser's normal focus change.
      const title = app.tree.querySelector('[data-workflow-title]:focus')
      if (title) title.previousElementSibling.focus({ preventScroll: true })
      onPointerDown(app, event)
    })
    listen(root, 'focusin', (app, event) => {
      if (event.target.matches('[data-action="select-node"], .fx-next-step')) revealCanvasControl(app, event.target)
    })
    listen(root, 'keydown', (app, event) => {
      if (!event.target.matches('[data-action="select-node"]') || !Object.hasOwn(nodeMoves, event.key) ||
          event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      moveNode(app, event.target.closest('.fx-node').dataset.nodeId, event.key)
    })
    listen(root, 'click', onClick)
    listen(root, 'dblclick', onDoubleClick)
    listen(root, 'pointerover', onEdgeHover)
    listen(root, 'pointerout', onEdgeHover)
    listen(root, 'input', onInput)
    listen(root, 'compositionend', onInput)
    listen(root, 'change', onChange)
    listen(root, 'wheel', onWheel, { passive: false })
    listen(window, 'keydown', onEditorKeyDown)
    listen(window, 'pagehide', flushDrafts)
    listen(window, 'online', retryAutosaves)
    listen(window, 'pointermove', onPointerMove)
    function finishPointer(app, event) {
      onPointerUp(app, event)
      if (languagePending) queueMicrotask(refreshLanguage)
    }
    listen(window, 'pointerup', finishPointer)
    listen(window, 'pointercancel', finishPointer)
    listen(root, 'lostpointercapture', (app, event) => {
      if (event.target === root) finishPointer(app, event)
    })
    listen(window, 'blur', app => { cancelGesture(app); refreshLanguage() })
    app.ready = loadAll(app)
    if (target?.runId || target?.definitionId || target?.interrupted) void visitWorkflow(target)
    connectEvents(app, reloadNodes)
    function poll() {
      if (!needsRunRefresh(app)) return
      if (app.retryNodes) void reloadNodes()
      void refreshRuns(app, { silent: true })
    }
    listen(document, 'visibilitychange', () => {
      if (!document.hidden) poll()
    })
    app.pollTimer = window.setInterval(poll, POLL_MS)
    return root
  }

  function dispose() {
    app.importing?.abort()
    app.importing = null
    flushDrafts(app)
    listeners.abort()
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

  return { mount, resume, dispose }
}
