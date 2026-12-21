export const inject = ['slots']

// All glyphs share a 24-unit grid. The solid accent stays visible at canvas scale.
const NODE_ICONS = {
  'trigger.manual': {
    color: '#ffbd58',
    line: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z',
    accent: 'M9.5 8.6Q9.5 7.6 10.4 8.1L16 11.5Q16.8 12 16 12.5L10.4 15.9Q9.5 16.4 9.5 15.4Z',
  },
  'trigger.schedule': {
    color: '#ffbd58',
    line: 'M12 21a8 8 0 1 1 0-16 8 8 0 0 1 0 16ZM3 6l3-3m12 0 3 3M12 9v4l3 1.8',
    accent: 'M12 14.6a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2',
  },
  'human.confirm': {
    color: '#ff9a88',
    line: 'M9 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8ZM2.5 20v-1a5 5 0 0 1 5-5h3',
    accent: 'M12.1 17.2l1.7-1.7 2.6 2.6 4.9-5 1.7 1.7-6.6 6.7Z',
  },
  'workflow.call': {
    color: '#b39aff',
    line: 'M11 12H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h5a3 3 0 0 1 3 3v2M10 12h8a3 3 0 0 1 3 3v3a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3v-6',
    accent: 'M6.8 5.4v4.2l3.8-2.1ZM14 14.2v4.6l4-2.3Z',
  },
  'flow.if': {
    color: '#f4ca6a',
    line: 'M3 12h3q3 0 5-3l1-1.5Q13.7 5 16 5h5m-3-3 3 3-3 3M8 12q1.5.3 3 3l1 1.5Q13.7 19 16 19h5m-3-3 3 3-3 3',
    accent: 'M4 14.2a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4',
  },
  'flow.foreach': {
    color: '#57d8c0',
    line: 'M9 5h10M9 12h5M9 19h5M18 9l3 3-3 3',
    accent: 'M2.5 3h4v4h-4ZM2.5 10h4v4h-4ZM2.5 17h4v4h-4Z',
  },
  'flow.loop': {
    color: '#80b5ff',
    line: 'M3 12v-1a5 5 0 0 1 5-5h12m-3.5-3.5L20 6l-3.5 3.5M21 12v1a5 5 0 0 1-5 5H4m3.5 3.5L4 18l3.5-3.5',
    accent: 'M12 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4',
  },
  bash: {
    color: '#a9dc84',
    line: 'M5.5 4h13a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM7 9l3 3-3 3',
    accent: 'M12 14h5v2h-5Z',
  },
}
const PLUGIN_ICON = {
  color: '#a9b9d5',
  line: 'M12 2.5 20.5 7v10L12 21.5 3.5 17V7ZM3.5 7 12 11.5 20.5 7M12 11.5v10',
  accent: 'M12 2.5 20.5 7 12 11.5 3.5 7Z',
}

function renderNodeIcon(type, className) {
  const { color, line, accent } = Object.hasOwn(NODE_ICONS, type) ? NODE_ICONS[type] : PLUGIN_ICON
  return h('div', {
    class: className,
    style: {
      color,
      background: `linear-gradient(145deg, ${color}29, ${color}10)`,
      boxShadow: `inset 0 0 0 1px ${color}26`,
    },
    'aria-hidden': 'true',
  }, h(
    'svg',
    {
      width: '64%', height: '64%', viewBox: '0 0 24 24', fill: 'none',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none',
    },
    h('path', { d: line, stroke: 'currentColor', 'stroke-width': 1.9 }),
    h('path', { d: accent, fill: 'currentColor' }),
  ))
}

const EFFECT_LABELS = { pure: '纯函数', idempotent: '幂等', external: '外部 / 人工' }
const TRIGGER_LABELS = { manual: '手动运行', schedule: '定时触发', workflow: '工作流调用' }
const STATUS_LABELS = {
  running: '运行中',
  waiting: '等待中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}
const RESERVED_NODE_IDS = new Set([
  'input', 'prev', 'loop', '__proto__', 'prototype', 'constructor', 'toString', 'valueOf',
  'toLocaleString', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
])
const POLL_MS = 2000
const HISTORY_PLAY_BASE_MS = 900

function isLoopNodeType(type) {
  return type === 'flow.loop' || type === 'flow.foreach'
}

const SVG_TAGS = new Set(['svg', 'path', 'defs', 'linearGradient', 'stop'])
const SVG_NS = 'http://www.w3.org/2000/svg'

function h(tag, attrs = {}, ...children) {
  const isSvg = SVG_TAGS.has(tag)
  const element = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') {
      if (isSvg) element.setAttribute('class', String(value))
      else element.className = String(value)
    }
    else if (key === 'text') element.textContent = String(value)
    else if (key === 'dataset') Object.assign(element.dataset, value)
    else if (key === 'style' && typeof value === 'object') Object.assign(element.style, value)
    else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value)
    } else if (value === true) element.setAttribute(key, '')
    else element.setAttribute(key, String(value))
  }
  appendChildren(element, children)
  return element
}

function appendChildren(element, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue
    if (Array.isArray(child)) appendChildren(element, child)
    else if (child instanceof Node) element.appendChild(child)
    else element.appendChild(document.createTextNode(String(child)))
  }
}

function setChildren(container, children) {
  const list = (Array.isArray(children) ? children : [children]).filter(
    (child) => child !== undefined && child !== null && child !== false,
  )
  container.replaceChildren(...list)
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function escapeAttr(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

function shortRev(value) {
  const text = String(value || '')
  return text.length > 10 ? text.slice(0, 8) : text
}

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleTimeString('zh-CN', { hour12: false })
}

function pretty(value) {
  const text = JSON.stringify(value, null, 2)
  return text === undefined ? String(value) : text
}

function truncate(text, max = 80) {
  const value = String(text)
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

async function apiRequest(path, init = {}) {
  const response = await fetch(`/api${path}`, {
    method: init.method || 'GET',
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!response.ok) {
    const error = new Error(
      data && data.error && data.error.message
        ? data.error.message
        : `请求失败（HTTP ${response.status}）`,
    )
    error.code = data && data.error ? data.error.code : undefined
    error.status = response.status
    throw error
  }
  return data
}

const state = {
  workflows: [],
  nodeMeta: [],
  triggerMeta: [],
  selectedWorkflowId: null,
  workflow: null,
  draft: null,
  dirty: false,
  selectedNodeId: null,
  selectedEdgeId: null,
  helpNodeId: null,
  runs: [],
  latestRun: null,
  latestEvents: [],
  runPanelOpen: false,
  resumeText: 'true',
  runInputText: '{}',
  paletteQuery: '',
  paletteOpen: false,
  fitOnPanelClose: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  tool: 'select',
  loading: true,
  error: null,
  sseConnected: false,
  busy: null,
  toast: null,
  fitPending: true,
  history: {
    open: false,
    runId: null,
    run: null,
    events: [],
    workflow: null,
    steps: [],
    revealedCount: 0,
    currentStepIndex: null,
    selectedNodeId: null,
    playing: false,
    speed: 1,
    loading: false,
    error: null,
    loadToken: 0,
    savedViewport: null,
    flow: null,
  },
}

let rootEl = null
let eventSource = null
let pollTimer = null
let runRefreshTimer = null
let toastTimer = null
let historyPlayTimer = null
let dragState = null
let connectState = null
let pendingInsert = null

function selectedNode() {
  return state.draft?.nodes.find((node) => node.id === state.selectedNodeId) || null
}

function selectedEdge() {
  return state.draft?.edges.find((edge) => edge.id === state.selectedEdgeId) || null
}

function activeGraph() {
  return state.history.open ? state.history.workflow?.graph || null : state.draft
}

function activeSelectedNodeId() {
  return state.history.open ? state.history.selectedNodeId : state.selectedNodeId
}

function nodeMetaFor(type) {
  return state.nodeMeta.find((node) => node.name === type) || null
}

function triggerMetaFor(type) {
  return state.triggerMeta.find((trigger) => trigger.type === type) || null
}

function originFor(type) {
  const meta = nodeMetaFor(type) || triggerMetaFor(type)
  return {
    builtin: meta?.builtin === true,
    plugin: typeof meta?.plugin === 'string' ? meta.plugin : '',
  }
}

function originBadge(type, className = '') {
  const { builtin, plugin } = originFor(type)
  if (!builtin && !plugin) return null
  return h(
    'span',
    { class: `fx-origin${className ? ` ${className}` : ''}` },
    h('span', {
      class: `fx-origin-kind${builtin ? ' builtin' : ' plugin'}`,
      text: builtin ? '[built-in]' : '[plugin]',
    }),
    plugin ? h('span', { class: 'fx-origin-plugin', text: plugin }) : null,
  )
}

function nodeDisplayTitle(node) {
  return node.title || nodeMetaFor(node.type)?.title || node.type
}

function nodeDisplayDescription(node) {
  return node.description || nodeMetaFor(node.type)?.description || ''
}

function configSummary(node) {
  const config = node.config || {}
  if (node.type.startsWith('trigger.')) {
    if (typeof config.cron === 'string' && config.cron) return `cron  ${config.cron}`
    if (node.type === 'trigger.manual') return '点击「手动运行」时跳过此入口'
    return node.type.replace('trigger.', '')
  }
  if (node.type === 'flow.if') {
    const operator = typeof config.operator === 'string' ? config.operator : 'truthy'
    if (operator === 'truthy' || operator === 'falsy') return `${operator} ${String(config.left ?? '')}`.trim()
    return `${String(config.left ?? '')} ${operator} ${String(config.right ?? '')}`.trim()
  }
  if (node.type === 'flow.foreach') {
    const items = typeof config.items === 'string' ? config.items : JSON.stringify(config.items)
    return `遍历 items  ${truncate(items ?? '', 44)}`
  }
  if (node.type === 'flow.loop') {
    return `循环 ${String(config.count ?? 1)} 次`
  }
  if (node.type === 'bash') return `$ ${truncate(config.command || '(command 为空)', 50)}`
  if (typeof config.question === 'string') return config.question || '(question 为空)'
  if (typeof config.definitionId === 'string') return `→ ${config.definitionId || '(未选择工作流)'}`
  const keys = Object.keys(config)
  if (keys.length === 0) return '尚未配置'
  return keys.slice(0, 2).join(', ')
}

function defaultConfigFromSchema(schema) {
  if (!schema || typeof schema !== 'object' || !schema.properties) return {}
  const result = {}
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  for (const [key, rawProperty] of Object.entries(schema.properties)) {
    const property = rawProperty || {}
    if (property.default !== undefined) {
      result[key] = clone(property.default)
      continue
    }
    if (!required.has(key)) continue
    if (property.type === 'number' || property.type === 'integer') result[key] = 0
    else if (property.type === 'boolean') result[key] = false
    else if (property.type === 'object') result[key] = {}
    else if (property.type === 'array') result[key] = []
    else result[key] = ''
  }
  return result
}

function uniqueNodeId(type) {
  const baseRaw = type === 'flow.loop'
    ? 'repeat'
    : type === 'flow.foreach'
      ? 'each'
      : type === 'flow.if'
        ? 'check'
        : type === 'bash'
          ? 'bash'
          : type.startsWith('trigger.')
    ? type.slice('trigger.'.length)
    : type.split('.').pop() || 'node'
  let base = baseRaw.replace(/[^A-Za-z0-9_-]/g, '') || 'node'
  if (!/^[A-Za-z_]/.test(base)) base = `n${base}`
  if (RESERVED_NODE_IDS.has(base)) base = `${base}-node`
  const existing = new Set((state.draft?.nodes || []).map((node) => node.id))
  if (!existing.has(base)) return base
  let index = 2
  while (existing.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

function uniqueEdgeId() {
  const existing = new Set((state.draft?.edges || []).map((edge) => edge.id))
  let index = 1
  while (existing.has(`edge-${index}`)) index += 1
  return `edge-${index}`
}

// ---------------------------------------------------------------------------
// Data loading + polling
// ---------------------------------------------------------------------------

function viewWorkflow(workflow) {
  return {
    id: workflow.id,
    title: workflow.title || workflow.id,
    description: workflow.description || '',
    graph: workflow.graph
      ? {
          nodes: workflow.graph.nodes.map((node) => ({
            ...node,
            position: node.position || { x: 120, y: 220 },
          })),
          edges: workflow.graph.edges.map((edge) => ({ ...edge })),
        }
      : null,
  }
}

function applyWorkflow(workflow) {
  state.workflow = workflow
  state.draft = workflow.graph
    ? { nodes: clone(workflow.graph.nodes), edges: clone(workflow.graph.edges) }
    : null
  state.dirty = false
  state.fitOnPanelClose = false
  state.paletteOpen = false
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.runs = []
  state.latestRun = null
  state.latestEvents = []
  state.latestEventsRunId = null
  state.lastRunPanelSignature = null
  state.runPanelOpen = false
  state.resumeText = 'true'
  state.fitPending = true
}

async function loadAll(options = {}) {
  state.loading = true
  state.error = null
  if (!options.silent) renderEditor()
  try {
    const [workflowsBody, nodesBody] = await Promise.all([
      apiRequest('/workflows'),
      apiRequest('/nodes'),
    ])
    state.workflows = workflowsBody.workflows || []
    state.nodeMeta = nodesBody.nodes || []
    state.triggerMeta = nodesBody.triggers || []
    const preferred =
      state.workflows.find((item) => item.id === state.selectedWorkflowId) ||
      state.workflows.find((item) => item.id === 'chengdu-weather') ||
      state.workflows.find((item) => item.graph) ||
      state.workflows[0]
    if (preferred) {
      state.selectedWorkflowId = preferred.id
      applyWorkflow(viewWorkflow(preferred))
      await refreshRuns({ silent: true, preservePanel: false })
    } else {
      state.workflow = null
      state.draft = null
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error)
  } finally {
    state.loading = false
    renderEditor()
    requestAnimationFrame(() => {
      if (state.fitPending) {
        fitView()
        state.fitPending = false
      }
      drawEdges()
    })
  }
}

async function selectWorkflow(id) {
  if (!id || id === state.selectedWorkflowId) return
  const workflow = state.workflows.find((item) => item.id === id)
  if (!workflow) return
  state.selectedWorkflowId = id
  state.error = null
  state.paletteQuery = ''
  applyWorkflow(viewWorkflow(workflow))
  state.runPanelOpen = false
  renderEditor()
  requestAnimationFrame(() => {
    fitView()
    state.fitPending = false
    drawEdges()
  })
  await refreshRuns({ silent: true })
}

let refreshRunsInFlight = false
let refreshRunsQueued = false

async function refreshRuns(options = {}) {
  if (refreshRunsInFlight) {
    refreshRunsQueued = true
    return
  }
  const workflowId = state.selectedWorkflowId
  if (!workflowId) return
  refreshRunsInFlight = true
  try {
    const body = await apiRequest(`/runs?definitionId=${encodeURIComponent(workflowId)}`)
    if (state.selectedWorkflowId !== workflowId) return
    const runs = (body.runs || []).slice().sort((left, right) => {
      const l = String(left.updatedAt || left.createdAt || '')
      const r = String(right.updatedAt || right.createdAt || '')
      if (l !== r) return r.localeCompare(l)
      return String(left.runId).localeCompare(String(right.runId))
    })
    const previousRunListSignature = state.runs
      .map((item) => `${item.runId}:${item.status}:${item.updatedAt || ''}`)
      .join('|')
    state.runs = runs
    const runListChanged =
      runs
        .map((item) => `${item.runId}:${item.status}:${item.updatedAt || ''}`)
        .join('|') !== previousRunListSignature
    const latest = runs[0] || null
    const previousSignature = state.latestRun
      ? `${state.latestRun.runId}:${state.latestRun.status}:${state.latestRun.updatedAt || ''}`
      : ''
    const nextSignature = latest ? `${latest.runId}:${latest.status}:${latest.updatedAt || ''}` : ''
    state.latestRun = latest
    if (latest) {
      if (previousSignature !== nextSignature || state.latestEventsRunId !== latest.runId || options.forceDetail) {
        const detail = await apiRequest(`/runs/${encodeURIComponent(latest.runId)}`)
        if (state.selectedWorkflowId !== workflowId) return
        state.latestEvents = detail.events || []
        state.latestEventsRunId = latest.runId
      }
    } else {
      state.latestEvents = []
      state.latestEventsRunId = null
    }
    const signature = latest
      ? `${latest.runId}:${latest.status}:${latest.updatedAt || ''}:${state.latestEvents.length}`
      : 'none'
    if (!options.silent) replaceRunPanel()
    else if (options.preservePanel !== false && signature !== state.lastRunPanelSignature) replaceRunPanel()
    state.lastRunPanelSignature = signature
    if (state.history.open && state.history.runId) {
      const listed = runs.find((item) => item.runId === state.history.runId)
      const current = state.history.run
      if (listed && (!current || listed.status !== current.status || listed.updatedAt !== current.updatedAt)) {
        void refreshHistoryDetail()
      } else if (runListChanged) {
        renderHistoryEditor()
      }
    } else if (!state.history.open) {
      refreshEditorNodeContext()
    }
  } catch {
    // A transient polling failure should not disturb editing; the next tick
    // or SSE event retries. Initial load errors are handled by loadAll().
  } finally {
    refreshRunsInFlight = false
    if (refreshRunsQueued) {
      refreshRunsQueued = false
      void refreshRuns({ silent: true })
    }
  }
}

function scheduleRunRefresh() {
  if (runRefreshTimer !== null) return
  runRefreshTimer = window.setTimeout(() => {
    runRefreshTimer = null
    void refreshRuns({ silent: true })
  }, 120)
}

function connectEvents() {
  if (typeof EventSource === 'undefined') return
  try {
    eventSource = new EventSource('/api/events')
    eventSource.addEventListener('hello', () => {
      state.sseConnected = true
      updateLive()
    })
    eventSource.addEventListener('run-event', () => {
      scheduleRunRefresh()
    })
    eventSource.onerror = () => {
      state.sseConnected = false
      updateLive()
    }
  } catch {
    eventSource = null
    state.sseConnected = false
  }
}

function updateLive() {
  const live = rootEl && rootEl.querySelector('[data-live]')
  if (!live) return
  live.classList.toggle('online', state.sseConnected)
  const text = live.querySelector('[data-live-text]')
  if (text) text.textContent = state.sseConnected ? 'SSE 实时已连接' : '轮询兜底（2s）'
}

// ---------------------------------------------------------------------------
// Top bar + canvas rendering
// ---------------------------------------------------------------------------

function updateDirtyIndicator() {
  if (!rootEl) return
  const indicator = rootEl.querySelector('[data-save-state]')
  if (indicator) {
    indicator.textContent = state.dirty ? '● 未保存' : '已保存'
    indicator.style.color = state.dirty ? '#f0b45a' : '#6c7180'
  }
  const saveButton = rootEl.querySelector('[data-action="save"]')
  if (saveButton) saveButton.disabled = !state.draft || !state.dirty || state.busy !== null
}

function renderTopbar() {
  const workflow = state.workflow
  const options = state.workflows.map((item) =>
    h(
      'option',
      { value: item.id, selected: item.id === state.selectedWorkflowId },
      item.graph ? item.title || item.id : `${item.title || item.id} · TS`,
    ),
  )
  const meta = workflow
    ? `${workflow.id} · ${shortRev(workflow.revision || '')}${workflow.graph ? '' : ' · TS 脚本'}`
    : ''
  return h(
    'header',
    { class: 'fx-topbar' },
    h(
      'div',
      { class: 'fx-top-workflow' },
      h(
        'select',
        {
          class: 'fx-workflow-select',
          'data-workflow-select': '',
          title: '选择工作流',
        },
        options,
      ),
      h('span', { class: 'fx-wf-meta', text: meta }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'new-workflow',
        text: '＋ 新建',
        title: '新建画布工作流',
      }),
    ),
    h('div', { class: 'fx-top-spacer' }),
    h(
      'div',
      { class: 'fx-top-actions' },
      h(
        'span',
        { class: `fx-live${state.sseConnected ? ' online' : ''}`, 'data-live': '' },
        h('span', { class: 'fx-live-dot' }),
        h('span', { 'data-live-text': '', text: state.sseConnected ? 'SSE 实时已连接' : '轮询兜底（2s）' }),
      ),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'open-history',
        title: '在画布中查看一次运行历史、逐步回放每个步骤',
        text: '运行历史',
      }),
      h('span', { class: 'fx-save-state', 'data-save-state': '', text: state.dirty ? '● 未保存' : '已保存' }),
      h('button', {
        class: 'fx-btn',
        'data-action': 'save',
        text: '保存',
        disabled: !state.draft || !state.dirty || state.busy !== null,
        title: '保存到 definition（服务端生成并编译 TS）',
      }),
      h('button', {
        class: 'fx-btn fx-btn-primary',
        'data-action': 'run',
        text: state.busy === 'run' ? '运行中…' : '▶ 手动运行',
        disabled: !state.workflow || state.busy !== null,
        title: '手动执行当前工作流（跳过触发器）',
      }),
    ),
  )
}

function updateRequiredFields(card, node) {
  const schema = triggerMetaFor(node.type)?.configSchema || nodeMetaFor(node.type)?.inputSchema
  const missing = []
  if (typeof node.title === 'string' && !node.title.trim()) missing.push('节点标题')
  for (const key of schema?.required || []) {
    const value = node.config?.[key]
    if (value == null || (typeof value === 'string' && !value.trim())) {
      missing.push(schema.properties?.[key]?.title || key)
    }
  }
  card.classList.toggle('invalid', missing.length > 0)
  const summary = card.querySelector('.fx-node-config')
  summary.hidden = missing.length > 0
  card.querySelector('.fx-node-errors')?.remove()
  if (!missing.length) return
  const errors = h('div', { class: 'fx-node-errors', role: 'alert' })
  for (const field of missing) {
    errors.appendChild(h('div', {},
      h('svg', { width: 15, height: 15, viewBox: '0 0 20 20', 'aria-hidden': 'true' },
        h('path', { d: 'M10 18a8 8 0 1 1 0-16 8 8 0 1 1 0 16ZM10 6v4.5M10 14v.1',
          stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', fill: 'none' })),
      `请填写「${field}」`,
    ))
  }
  summary.after(errors)
}

function edgeColor(port) {
  if (port === 'true' || port === 'body') return '#65dfbb'
  if (port === 'false' || port === 'done') return '#9999a5'
  return '#aa97ff'
}

function renderNodeCard(node, options = {}) {
  const historyMode = options.history === true
  const historyInfo = historyMode ? options.historyInfo || historyNodeInfo(node) : null
  const meta = nodeMetaFor(node.type)
  const isTrigger = node.type.startsWith('trigger.')
  const effectLabel = isTrigger ? '触发器' : EFFECT_LABELS[meta?.effect] || ''
  const icon = renderNodeIcon(node.type, 'fx-node-icon')
  const outputPorts =
    node.type === 'flow.if'
      ? [
          { port: 'out:true', edgePort: 'true', label: '是', title: '条件为真 (true) 时走这里' },
          { port: 'out:false', edgePort: 'false', label: '否', title: '条件为假 (false) 时走这里' },
        ]
      : isLoopNodeType(node.type)
        ? [
            { port: 'out:body', edgePort: 'body', label: '循环体', title: '每次迭代执行的 body 分支' },
            { port: 'out:done', edgePort: 'done', label: '完成', title: '循环结束后的 done 分支' },
          ]
        : [{ port: 'out', edgePort: undefined, label: '', title: '拖到目标节点左侧的输入端口' }]
  const isControl = node.type === 'flow.if' || isLoopNodeType(node.type)
  const selectedId = historyMode ? state.history.selectedNodeId : state.selectedNodeId
  const cardClasses = [
    'fx-node',
    isTrigger ? 'trigger-node' : '',
    isControl ? 'control-node' : '',
    node.id === selectedId ? 'selected' : '',
    historyMode ? 'fx-history-node' : '',
    historyMode ? `fx-hstate-${historyInfo.state}` : '',
    historyMode && historyInfo.current ? 'current' : '',
  ].filter(Boolean).join(' ')
  const card = h(
    'div',
    {
      class: cardClasses,
      'data-node-id': node.id,
      ...(historyMode ? { 'data-action': 'history-select-node', 'data-history-node': '' } : {}),
      style: { left: `${node.position?.x ?? 120}px`, top: `${node.position?.y ?? 220}px` },
    },
    h(
      'div',
      { class: 'fx-node-head' },
      icon,
      h(
        'div',
        { class: 'fx-node-heading' },
        h('div', { class: 'fx-node-title', text: nodeDisplayTitle(node) }),
        h('div', { class: 'fx-node-type', text: node.type }),
      ),
      effectLabel ? h('span', { class: `fx-node-tag${isTrigger ? ' trigger' : ''}`, text: effectLabel }) : null,
    ),
    originBadge(node.type, 'fx-node-origin'),
    !historyMode && nodeDisplayDescription(node)
      ? h('div', { class: 'fx-node-desc', text: nodeDisplayDescription(node) })
      : null,
    historyMode ? null : h('div', { class: 'fx-node-config', text: configSummary(node) }),
  )
  if (historyMode) {
    card.appendChild(
      h(
        'div',
        { class: 'fx-history-node-foot' },
        h('span', {
          class: `fx-history-node-state fx-hstate-${historyInfo.state}`,
          text: historyStateLabel(historyInfo),
        }),
        h('span', {
          class: 'fx-history-node-meta',
          text:
            !historyInfo.isTrigger &&
            !historyInfo.isLoop &&
            historyInfo.latest?.durationMs != null
              ? formatDuration(historyInfo.latest.durationMs)
              : '',
        }),
      ),
    )
    if (!historyInfo.isTrigger && !historyInfo.isLoop && historyInfo.latest) {
      const step = historyInfo.latest
      const outcomeLabel = step.status === 'failed' ? '错误' : step.status === 'waiting' ? '等待' : '输出'
      const outcomeText = historyStepOutcomeText(step) || '—'
      card.appendChild(
        h(
          'div',
          { class: 'fx-history-node-io' },
          h(
            'div',
            { class: 'fx-history-io-row' },
            h('span', { class: 'fx-history-io-key', text: '输入' }),
            h('span', {
              class: 'fx-history-io-val',
              text: summarizeValue(step.input, 76) || '—',
              title: summarizeValue(step.input, 400),
            }),
          ),
          h(
            'div',
            { class: 'fx-history-io-row' },
            h('span', { class: 'fx-history-io-key', text: outcomeLabel }),
            h('span', {
              class: 'fx-history-io-val',
              text: outcomeText,
              title: summarizeValue(step.status === 'failed' ? step.error : step.output, 400),
            }),
          ),
        ),
      )
    }
  }
  if (!historyMode) updateRequiredFields(card, node)
  const edges = activeGraph()?.edges || []
  if (!isTrigger) {
    const incoming = edges.filter((edge) => edge.to === node.id)
    const colors = new Set(incoming.map((edge) => edgeColor(effectiveEdgePort(edge))))
    card.appendChild(h('div', {
      class: `fx-port in${incoming.length ? ' connected' : ''}`,
      'data-port': 'in', title: '输入端口',
      style: { color: colors.size === 1 ? [...colors][0] : '#aa97ff' },
    }))
  }
  outputPorts.forEach((output, index) => {
    const connected = edges.some((edge) =>
      edge.from === node.id && effectiveEdgePort(edge) === output.edgePort)
    const top = outputPorts.length > 1 ? (index === 0 ? '36%' : '68%') : '50%'
    card.appendChild(
      h('div', {
        class: `fx-port out${connected ? ' connected' : ''}`,
        'data-port': output.port,
        title: output.title,
        style: { top, color: edgeColor(output.edgePort) },
      }),
    )
    if (!historyMode && !connected) {
      const title = `${nodeDisplayTitle(node)} · ${output.label || '出口'} · 添加下一步`
      card.appendChild(h('button', {
        class: 'fx-next-step', type: 'button',
        'data-action': 'next-step', 'data-from-port': output.edgePort,
        'aria-label': title, title, text: '＋', style: { top },
      }))
    }
    if (output.label) {
      card.appendChild(
        h('span', {
          class: 'fx-port-label',
          text: output.label,
          style: { top, color: edgeColor(output.edgePort) },
        }),
      )
    }
  })
  return card
}

function renderCanvasArea() {
  const workflow = state.workflow
  const draft = state.draft
  const world = h('div', { class: 'fx-world', 'data-world': '' })
  if (draft) {
    world.appendChild(h('svg', { class: 'fx-edges', 'data-edges': '', width: 4000, height: 2400 }))
    world.appendChild(h('svg', { class: 'fx-edges fx-preview-layer', width: 4000, height: 2400 },
      h('path', { id: 'fx-edge-temp', class: 'fx-edge-temp', d: '' })))
    for (const node of draft.nodes) world.appendChild(renderNodeCard(node))
    for (const edge of draft.edges) {
      const title = `在「${nodeDisplayTitle(nodeById(edge.from))}」和「${nodeDisplayTitle(nodeById(edge.to))}」之间插入一步`
      world.appendChild(h('button', {
        class: 'fx-next-step connected', type: 'button', 'data-action': 'insert-step',
        'data-insert-edge': edge.id, 'aria-label': title, title, text: '＋',
      }))
    }
  }
  const canvasChildren = [h('div', { class: 'fx-grid' })]
  if (state.loading) {
    canvasChildren.push(
      h('div', { class: 'fx-empty-canvas' }, h('div', { class: 'fx-empty-title', text: '加载工作流…' })),
    )
  } else if (state.error) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-error-banner' },
        state.error,
        h('div', { style: { marginTop: '8px' } }, h('button', {
          class: 'fx-btn fx-btn-sm',
          'data-action': 'reload',
          text: '重新加载',
        })),
      ),
    )
  } else if (!workflow) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon', text: '◇' }),
        h('div', { class: 'fx-empty-title', text: '还没有工作流' }),
        h('div', { class: 'fx-empty-text', text: '点击顶栏「新建」创建一个画布工作流。' }),
      ),
    )
  } else if (!workflow.graph) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon', text: '⌘' }),
        h('div', { class: 'fx-empty-title', text: 'TS 脚本工作流（无画布定义）' }),
        h('div', {
          class: 'fx-empty-text',
          text: `${workflow.title} 由 TypeScript 脚本定义，没有可编辑的节点图。仍可点右上角「手动运行」直接执行（会跳过它的触发器）；要可视化编排，请选择带画布的工作流。`,
        }),
      ),
    )
  } else {
    canvasChildren.push(world)
  }

  const canvas = h('div', { class: 'fx-canvas', 'data-canvas': '' }, canvasChildren)
  const overlays = []
  if (draft) {
    overlays.push(
      renderZoomBar(),
      h(
        'div',
        { class: 'fx-fab' },
        h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'fit', text: '适应画布' }),
        h('button', { class: 'fx-btn-add', 'data-action': 'add-node-focus', text: '＋ 添加节点' }),
      ),
    )
  }
  const toast = state.toast
    ? h('div', { class: `fx-toast ${state.toast.kind || ''}`, 'data-toast-slot': '', text: state.toast.message })
    : h('div', { 'data-toast-slot': '' })
  overlays.push(toast)
  overlays.push(h('div', { 'data-run-slot': '' }, renderRunPanel()))

  const wrap = h('section', { class: 'fx-canvas-wrap' }, canvas, overlays)
  return wrap
}

function renderZoomBar() {
  return h(
    'div',
    { class: 'fx-zoom-bar' },
    h('button', { class: 'fx-icon-btn', 'data-action': 'zoom-out', title: '缩小', text: '−' }),
    h('span', { class: 'fx-zoom-value', 'data-zoom-value': '', text: `${Math.round(state.zoom * 100)}%` }),
    h('button', { class: 'fx-icon-btn', 'data-action': 'zoom-in', title: '放大', text: '+' }),
    h('span', { class: 'fx-zoom-sep' }),
    h('button', { class: 'fx-icon-btn', 'data-action': 'fit', title: '适应画布', text: '⛶' }),
    h('button', {
      class: `fx-icon-btn${state.tool === 'hand' ? ' active' : ''}`,
      'data-action': 'toggle-hand',
      'data-hand': '',
      title: '手型工具 / 选择工具',
      text: '✋',
    }),
  )
}

function renderEditor() {
  if (!rootEl) return
  if (connectState) clearConnection()
  if (state.history.open) {
    renderHistoryEditor()
    return
  }
  const wasScrolled = rootEl.querySelector('[data-sidebar]')?.scrollTop || 0
  rootEl.replaceChildren(
    renderTopbar(),
    h(
      'div',
      { class: 'fx-main' },
      renderCanvasArea(),
      renderEditorPanel(),
    ),
  )
  // A full re-render replaces the transformed world element, so re-apply the
  // current pan/zoom before the browser paints (otherwise nodes jump back to
  // raw world coordinates and can slide under the sidebar).
  applyTransform()
  const sidebar = rootEl.querySelector('[data-sidebar]')
  if (sidebar) sidebar.scrollTop = wasScrolled
  updateToolState()
  updateLive()
  requestAnimationFrame(() => {
    if (state.fitPending) {
      fitView()
      state.fitPending = false
    }
    revealSelectedNode()
    drawEdges()
    updateDirtyIndicator()
  })
  updateDirtyIndicator()
}

function renderToastOnly() {
  if (!rootEl) return
  const slot = rootEl.querySelector('[data-toast-slot]')
  if (slot) {
    slot.className = state.toast ? `fx-toast ${state.toast.kind || ''}` : ''
    slot.textContent = state.toast ? state.toast.message : ''
  }
}

function showToast(message, kind = '') {
  state.toast = { message, kind }
  renderToastOnly()
  if (toastTimer !== null) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastTimer = null
    state.toast = null
    renderToastOnly()
  }, 3200)
}

// ---------------------------------------------------------------------------
// Canvas geometry
// ---------------------------------------------------------------------------

function canvasEl() {
  return rootEl ? rootEl.querySelector('[data-canvas]') : null
}

function worldEl() {
  return rootEl ? rootEl.querySelector('[data-world]') : null
}

function applyTransform() {
  const world = worldEl()
  if (world) {
    world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`
    world.style.setProperty('--port-scale', String(clamp(1 / state.zoom, 1, 2)))
  }
  const label = rootEl && rootEl.querySelector('[data-zoom-value]')
  if (label) label.textContent = `${Math.round(state.zoom * 100)}%`
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function setZoom(nextZoom, anchorX, anchorY) {
  const canvas = canvasEl()
  if (!canvas) return
  const zoom = clamp(nextZoom, 0.28, 2.2)
  const px = anchorX === undefined ? canvas.clientWidth / 2 : anchorX
  const py = anchorY === undefined ? canvas.clientHeight / 2 : anchorY
  const worldX = (px - state.panX) / state.zoom
  const worldY = (py - state.panY) / state.zoom
  if (!state.history.open) state.fitOnPanelClose = false
  state.zoom = zoom
  state.panX = px - worldX * zoom
  state.panY = py - worldY * zoom
  applyTransform()
}

function zoomBy(factor) {
  setZoom(state.zoom * factor)
}

function revealSelectedNode() {
  const canvas = canvasEl()
  const card = canvas?.querySelector('.fx-node.selected')
  if (!card || !canvas.clientWidth) return
  const right = (card.offsetLeft + card.offsetWidth) * state.zoom + state.panX + 42
  if (right > canvas.clientWidth) {
    state.panX -= right - canvas.clientWidth
    applyTransform()
  }
}

function fitView() {
  const canvas = canvasEl()
  const graph = activeGraph()
  if (!canvas || !graph || graph.nodes.length === 0) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 10 || height < 10) return
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const nodeEls = new Map([...rootEl.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  for (const node of graph.nodes) {
    const el = nodeEls.get(node.id)
    const x = node.position?.x ?? 120
    const y = node.position?.y ?? 220
    const w = el ? el.offsetWidth : node.type.startsWith('trigger.') ? 226 : 264
    const h = el ? el.offsetHeight : 110
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x + w)
    maxY = Math.max(maxY, y + h)
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return
  const bw = Math.max(80, maxX - minX)
  const bh = Math.max(60, maxY - minY)
  const paddingX = Math.max(36, Math.min(90, width * 0.055))
  const paddingY = Math.max(80, Math.min(150, height * 0.14))
  const zoom = clamp(Math.min((width - paddingX * 2) / bw, (height - paddingY * 2) / bh), 0.35, 1.1)
  state.zoom = zoom
  state.panX = (width - bw * zoom) / 2 - minX * zoom
  state.panY = (height - bh * zoom) / 2 - minY * zoom - 12
  applyTransform()
}

function refreshNodeCard(nodeId) {
  const node = state.draft?.nodes.find((item) => item.id === nodeId)
  if (!node || !rootEl) return
  const el = [...rootEl.querySelectorAll('.fx-node')].find((item) => item.dataset.nodeId === nodeId)
  if (!el) return
  const title = el.querySelector('.fx-node-title')
  if (title) title.textContent = nodeDisplayTitle(node)
  const desc = el.querySelector('.fx-node-desc')
  if (desc) desc.textContent = nodeDisplayDescription(node)
  const config = el.querySelector('.fx-node-config')
  if (config) {
    config.textContent = configSummary(node)
    updateRequiredFields(el, node)
    drawEdges()
  }
}

function connectionPath({ x: sx, y: sy }, { x: tx, y: ty }) {
  const dx = tx - sx
  const offset = dx > 0 ? dx / 2 : Math.max(46, Math.sqrt(-dx) * 7)
  return `M ${sx} ${sy} C ${sx + offset} ${sy}, ${tx - offset} ${ty}, ${tx} ${ty}`
}

function drawEdges() {
  const svg = rootEl && rootEl.querySelector('[data-edges]')
  const world = worldEl()
  if (!svg || !world) return
  const graph = activeGraph()
  const historyMode = state.history.open
  const activeHistoryEdges = historyMode ? historyActiveEdgeIds() : new Set()
  const flowEdgeIds =
    historyMode && state.history.flow ? new Set(state.history.flow.edgeIds) : new Set()
  const insertButtons = new Map([...world.querySelectorAll('[data-insert-edge]')].map(
    (button) => [button.dataset.insertEdge, button],
  ))
  const edgePathById = new Map()
  const nodeEls = new Map([...world.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  const parts = []
  for (const edge of graph?.edges || []) {
    const source = nodeEls.get(edge.from)
    const target = nodeEls.get(edge.to)
    if (!source || !target) continue
    const port = effectiveEdgePort(edge)
    const sourcePort = edgePortAnchor(source, port ? `out:${port}` : 'out') || {
      x: source.offsetLeft + source.offsetWidth,
      y: source.offsetTop + source.offsetHeight / 2,
    }
    const targetPort = edgePortAnchor(target, 'in') || {
      x: target.offsetLeft,
      y: target.offsetTop + target.offsetHeight / 2,
    }
    const button = insertButtons.get(edge.id)
    if (button) {
      // connectionPath uses point-symmetric cubic handles, so this also bisects its arc length.
      button.style.left = `${(sourcePort.x + targetPort.x) / 2}px`
      button.style.top = `${(sourcePort.y + targetPort.y) / 2}px`
    }
    const d = connectionPath(sourcePort, targetPort)
    edgePathById.set(edge.id, d)
    const historyClass = historyMode
      ? activeHistoryEdges.has(edge.id)
        ? ' fx-edge-history-active'
        : ' fx-edge-history-dim'
      : ''
    const flowClass =
      historyMode && flowEdgeIds.has(edge.id) ? ' fx-edge-flow-edge' : ''
    parts.push(
      `<path class="fx-edge-line${historyClass}${flowClass}" data-edge-line="${escapeAttr(edge.id)}" d="${d}" stroke="${edgeColor(port)}"></path>`,
    )
    if (!historyMode) {
      parts.push(`<path class="fx-edge-hit" data-edge-id="${escapeAttr(edge.id)}" d="${d}"></path>`)
    }
  }
  if (historyMode && state.history.flow?.edgeIds?.length) {
    const flowParts = state.history.flow.edgeIds
      .map((edgeId) => edgePathById.get(edgeId))
      .filter(Boolean)
    if (flowParts.length > 0) {
      const flowPath = flowParts.join(' ')
      const duration = Math.max(1, flowParts.length * 0.65).toFixed(2)
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      parts.push(`<path class="fx-edge-flow" data-flow-path="" d="${flowPath}"></path>`)
      if (!reduceMotion) {
        parts.push(
          `<circle class="fx-flow-dot" r="4.2"><animateMotion dur="${duration}s" repeatCount="indefinite" path="${escapeAttr(flowPath)}"></animateMotion></circle>`,
        )
      }
    }
  }
  svg.innerHTML = parts.join('')
  if (!historyMode) highlightEdgePorts(state.selectedEdgeId)
}

function edgePortAnchor(nodeEl, portName) {
  const port = [...nodeEl.querySelectorAll('.fx-port')].find((element) => element.dataset.port === portName)
  if (!port) return null
  return {
    x: nodeEl.offsetLeft + nodeEl.clientLeft + port.offsetLeft + port.offsetWidth / 2,
    y: nodeEl.offsetTop + nodeEl.clientTop + port.offsetTop + port.offsetHeight / 2,
  }
}

// ---------------------------------------------------------------------------
// Palette + inspector
// ---------------------------------------------------------------------------

function paletteEntries() {
  const triggers = state.triggerMeta.map((trigger) => ({
    type: trigger.type,
    title: trigger.title || trigger.type,
    description: trigger.description || '',
    kind: 'trigger',
    effect: '',
    builtin: trigger.builtin === true,
    plugin: trigger.plugin || '',
    schema: trigger.configSchema || null,
  }))
  const nodes = state.nodeMeta.map((node) => ({
    type: node.name,
    title: node.title || node.name,
    description: node.description || '',
    kind: 'node',
    effect: node.effect || '',
    builtin: node.builtin === true,
    plugin: node.plugin || '',
    schema: node.inputSchema || null,
  }))
  return [...triggers, ...nodes]
}

function renderPaletteCard(entry) {
  const kindText = entry.kind === 'trigger' ? '触发器' : EFFECT_LABELS[entry.effect] || '节点'
  return h(
    'div',
    { class: 'fx-palette-card', 'data-palette-card': entry.type },
    renderNodeIcon(entry.type, 'fx-palette-icon'),
    h(
      'div',
      { class: 'fx-palette-body' },
      h(
        'div',
        { class: 'fx-palette-head' },
        h('span', { class: 'fx-palette-title', text: entry.title }),
        h('span', { class: `fx-palette-kind${entry.kind === 'trigger' ? ' trigger' : ''}`, text: kindText }),
      ),
      originBadge(entry.type, 'fx-palette-origin'),
      h('div', { class: 'fx-palette-desc', text: entry.description || entry.type }),
    ),
    h('button', {
      class: 'fx-palette-add',
      'data-action': 'add-node',
      'data-type': entry.type,
      title: `添加 ${entry.title}`,
      text: '+',
    }),
  )
}

function renderPaletteList() {
  const query = state.paletteQuery.trim().toLowerCase()
  const entries = paletteEntries().filter((entry) => {
    if (!query) return true
    return `${entry.title} ${entry.description} ${entry.type} ${entry.plugin} ${entry.builtin ? 'built-in' : 'plugin'}`.toLowerCase().includes(query)
  })
  if (entries.length === 0) {
    return h('div', { class: 'fx-palette-empty', text: '没有匹配的节点。试试其它关键词。' })
  }
  const children = []
  const triggers = entries.filter((entry) => entry.kind === 'trigger')
  const nodes = entries.filter((entry) => entry.kind === 'node')
  if (triggers.length > 0) {
    children.push(h('div', { class: 'fx-group-label', text: '触发器 · TRIGGER' }))
    for (const entry of triggers) children.push(renderPaletteCard(entry))
  }
  if (nodes.length > 0) {
    children.push(h('div', { class: 'fx-group-label', text: '节点 · ACTION' }))
    for (const entry of nodes) children.push(renderPaletteCard(entry))
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '9px' } }, children)
}

function renderPaletteListOnly() {
  const list = rootEl && rootEl.querySelector('[data-palette-list]')
  if (list) setChildren(list, renderPaletteList())
}

function renderPaletteSidebar() {
  const total = paletteEntries().length
  return [
    h(
      'div',
      { class: 'fx-side-head' },
      h(
        'div',
        { class: 'fx-side-title-row' },
        h('h2', { class: 'fx-side-title', text: '可添加节点' }),
        h('span', { class: 'fx-side-count', text: `· ${total}` }),
        h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-panel-close', 'data-action': 'back', text: '关闭' }),
      ),
      h('input', {
        class: 'fx-search',
        type: 'search',
        placeholder: '搜索节点，例如 定时、Bash、循环…',
        'data-palette-search': '',
        value: state.paletteQuery,
        style: { marginTop: '12px' },
      }),
    ),
    h('div', { class: 'fx-side-scroll', 'data-palette-list': '' }, renderPaletteList()),
  ]
}

function looksLikeWholeTemplate(value) {
  return typeof value === 'string' && /^\s*\{\{[\s\S]*\}\}\s*$/.test(value)
}

function formatSmartValue(value) {
  if (value === undefined) return ''
  if (looksLikeWholeTemplate(value)) return value
  return JSON.stringify(value, null, 2) ?? ''
}

function parseSmartValue(raw) {
  const text = raw.trim()
  if (text === '') return { remove: true }
  if (looksLikeWholeTemplate(text)) return { value: text }
  try {
    return { value: JSON.parse(text) }
  } catch (error) {
    return { error }
  }
}

function fieldElement(node, key, property, required, value) {
  const type = property.type
  const label = h(
    'div',
    { class: 'fx-field-label' },
    h('span', { text: property.title || key }),
    required ? h('span', { class: 'fx-field-req', text: '*' }) : null,
    h('span', { class: 'fx-small fx-muted', text: property.title && property.title !== key ? key : '', style: { fontFamily: 'var(--fx-mono)', fontWeight: 400 } }),
  )
  const children = [label]
  if (property.description) children.push(h('div', { class: 'fx-field-desc', text: property.description }))
  if (Array.isArray(property.enum)) {
    const select = h(
      'select',
      { class: 'fx-input', 'data-config-key': key, 'data-config-kind': 'enum' },
      required ? null : h('option', { value: '', text: '（未设置）' }),
      property.enum.map((option) =>
        h('option', { value: String(option), selected: value === option }, String(option)),
      ),
    )
    children.push(select)
  } else if (type === 'boolean') {
    const checkbox = h('input', {
      type: 'checkbox',
      checked: value === true,
      'data-config-key': key,
      'data-config-kind': 'boolean',
    })
    children.push(h('label', { class: 'fx-check' }, checkbox, h('span', { text: value === true ? '是' : '否', 'data-check-label': '' })))
  } else if (type === 'number' || type === 'integer') {
    children.push(
      h('input', {
        class: 'fx-input',
        type: 'number',
        step: type === 'integer' ? '1' : 'any',
        'data-config-key': key,
        'data-config-kind': 'number',
        value: value === undefined || value === null ? '' : String(value),
      }),
    )
  } else if (type === 'object' || type === 'array') {
    children.push(
      h('textarea', {
        class: 'fx-textarea',
        'data-config-key': key,
        'data-config-kind': 'smart',
        placeholder: '{{node.path}} 或 JSON 值',
        text: formatSmartValue(value),
      }),
      h('div', { class: 'fx-field-error', 'data-field-error': '' }),
    )
  } else if (type === 'string') {
    children.push(
      h('input', {
        class: 'fx-input',
        type: 'text',
        'data-config-key': key,
        'data-config-kind': 'string',
        value: value === undefined || value === null ? '' : String(value),
        placeholder: property.description || '',
      }),
    )
  } else {
    children.push(
      h('textarea', {
        class: 'fx-textarea',
        'data-config-key': key,
        'data-config-kind': 'smart',
        placeholder: '{{node.path}} 或 JSON 值',
        text: formatSmartValue(value),
      }),
      h('div', { class: 'fx-field-error', 'data-field-error': '' }),
    )
  }
  return h('div', { class: 'fx-field' }, children)
}

function renderNodeInspector(node) {
  const meta = nodeMetaFor(node.type)
  const trigger = triggerMetaFor(node.type)
  const schema = trigger?.configSchema || meta?.inputSchema || null
  const properties = schema && typeof schema === 'object' && schema.properties ? schema.properties : null
  const required = new Set(schema && Array.isArray(schema.required) ? schema.required : [])
  const helpOpen = state.helpNodeId === node.id
  const helpDescription = trigger
    ? node.description || trigger.description || ''
    : nodeDisplayDescription(node) || meta?.description || ''
  const helpText = trigger?.help || meta?.help || ''
  const fields = []
  for (const [key, property] of Object.entries(properties || {})) {
    fields.push(fieldElement(node, key, property || {}, required.has(key), node.config ? node.config[key] : undefined))
  }
  if (!properties) {
    fields.push(
      h(
        'div',
        { class: 'fx-field' },
        h('div', { class: 'fx-field-label' }, h('span', { text: 'config（JSON）' })),
        h('textarea', {
          class: 'fx-textarea',
          'data-config-json': '',
          text: pretty(node.config || {}),
        }),
        h('div', { class: 'fx-field-error', 'data-field-error': '' }),
      ),
    )
  }
  return h(
    'div',
    { class: 'fx-side-scroll' },
    h(
      'div',
      { class: 'fx-inspector' },
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn', 'data-action': 'back', text: '关闭' }),
      h(
        'div',
        { class: 'fx-inspector-head' },
        renderNodeIcon(node.type, 'fx-inspector-icon'),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          h(
            'div',
            { class: 'fx-inspector-title-row' },
            h('div', { class: 'fx-inspector-title', 'data-inspector-title': '', text: nodeDisplayTitle(node) }),
            h('button', {
              class: `fx-help-btn${helpOpen ? ' active' : ''}`,
              type: 'button',
              'data-action': 'toggle-help',
              title: '查看节点说明',
              'aria-label': '查看节点说明',
              'aria-expanded': helpOpen ? 'true' : 'false',
              text: '?',
            }),
          ),
          h('div', { class: 'fx-inspector-type', text: `${node.type} · ${node.id}` }),
          originBadge(node.type, 'fx-inspector-origin'),
        ),
      ),
      helpOpen
        ? h(
            'div',
            { class: 'fx-help-popover', role: 'note', 'data-help-popover': '' },
            h('div', { class: 'fx-help-desc', text: helpDescription || '该节点暂无说明。' }),
            helpText ? h('div', { class: 'fx-help-text', text: helpText }) : null,
          )
        : null,
      h(
        'div',
        { class: 'fx-fields' },
        h(
          'div',
          { class: 'fx-field' },
          h('div', { class: 'fx-field-label' }, h('span', { text: '节点标题' }), h('span', { class: 'fx-field-req', text: '*' })),
          h('input', {
            class: 'fx-input',
            type: 'text',
            value: node.title || nodeDisplayTitle(node),
            'data-node-title': '',
            placeholder: nodeDisplayTitle(node),
          }),
        ),
        fields,
      ),
      h('div', { 'data-node-run-context-slot': '' }, renderLatestRunContext(node)),
      h(
        'div',
        { class: 'fx-inspector-actions' },
        h('button', {
          class: 'fx-btn fx-btn-danger',
          'data-action': 'delete-node',
          'data-node': node.id,
          text: '删除节点',
        }),
        h('button', { class: 'fx-btn', 'data-action': 'back', text: '完成' }),
      ),
    ),
  )
}

function renderEdgeInspector(edge) {
  const from = state.draft?.nodes.find((node) => node.id === edge.from)
  const to = state.draft?.nodes.find((node) => node.id === edge.to)
  return h(
    'div',
    { class: 'fx-side-scroll' },
    h(
      'div',
      { class: 'fx-inspector' },
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn', 'data-action': 'back', text: '关闭' }),
      h(
        'div',
        { class: 'fx-inspector-head' },
        h('div', { class: 'fx-inspector-icon', text: '⇢', style: { color: '#f3bd61', background: 'rgba(245,166,35,.14)' } }),
        h(
          'div',
          {},
          h('div', { class: 'fx-inspector-title', text: '连线' }),
          h('div', { class: 'fx-inspector-type', text: edge.id }),
        ),
      ),
      h(
        'dl',
        { class: 'fx-kv' },
        h('dt', { text: 'from' }),
        h('dd', { text: `${nodeDisplayTitle(from || { type: edge.from, title: edge.from })} (${edge.from})` }),
        edge.fromPort ? h('dt', { text: '端口' }) : null,
        edge.fromPort ? h('dd', { text: edge.fromPort }) : null,
        h('dt', { text: 'to' }),
        h('dd', { text: `${nodeDisplayTitle(to || { type: edge.to, title: edge.to })} (${edge.to})` }),
      ),
      h('div', { class: 'fx-inspector-note', text: '双击线段可删除。悬停连线后点击中点的「＋」可插入一步，拖到其他入口可改接。' }),
      h(
        'div',
        { class: 'fx-inspector-actions' },
        h('button', { class: 'fx-btn fx-btn-danger', 'data-action': 'delete-edge', text: '删除连线' }),
        h('button', { class: 'fx-btn', 'data-action': 'back', text: '完成' }),
      ),
    ),
  )
}

function renderSidebar() {
  if (state.loading) {
    return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-palette-empty', text: '加载中…' }))
  }
  if (!state.workflow) {
    return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-palette-empty', text: '选择一个工作流。' }))
  }
  if (!state.draft) {
    return [
      h(
        'div',
        { class: 'fx-side-head' },
        h('div', { class: 'fx-side-title-row' }, h('h2', { class: 'fx-side-title', text: 'TS 脚本工作流' })),
        h('div', { class: 'fx-side-hint', text: '这个工作流没有 graph 定义，不能在这里编辑节点。你可以点顶栏「手动运行」直接执行（跳过触发器），或用 IDE 修改 workflows/*.ts 后重启 host。' }),
      ),
      h(
        'div',
        { class: 'fx-side-scroll' },
        h('div', { class: 'fx-inspector-note', text: state.workflow.description || '暂无描述。' }),
        h(
          'dl',
          { class: 'fx-kv', style: { marginTop: '14px' } },
          h('dt', { text: 'id' }),
          h('dd', { text: state.workflow.id }),
          h('dt', { text: 'revision' }),
          h('dd', { text: shortRev(state.workflow.revision) }),
          h('dt', { text: '触发器' }),
          h('dd', { text: (state.workflow.triggers || []).map((trigger) => trigger.type).join(', ') || '无' }),
        ),
      ),
    ]
  }
  const node = selectedNode()
  if (node) return renderNodeInspector(node)
  const edge = selectedEdge()
  if (edge) return renderEdgeInspector(edge)
  return renderPaletteSidebar()
}

function renderEditorPanel() {
  if (state.draft && !state.paletteOpen && !selectedNode() && !selectedEdge()) return null
  return h('aside', { class: 'fx-sidebar fx-editor-panel' },
    h('div', { 'data-sidebar': '', class: 'fx-sidebar-inner' }, renderSidebar()))
}

function renderSidebarOnly() {
  const main = rootEl?.querySelector('.fx-main')
  if (!main || state.history.open) return
  main.querySelector('.fx-editor-panel')?.remove()
  const panel = renderEditorPanel()
  if (panel) main.appendChild(panel)
  else if (state.fitOnPanelClose) {
    state.fitOnPanelClose = false
    fitView()
  }
}

function clearSelection() {
  if (!state.paletteOpen && state.selectedNodeId === null && state.selectedEdgeId === null) return
  state.paletteOpen = false
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  updateSelectionClasses()
  renderSidebarOnly()
}

function highlightEdgePorts(id) {
  rootEl.querySelectorAll('.fx-port.highlight').forEach((port) => port.classList.remove('highlight'))
  if (!id || state.history.open) return
  const edge = state.draft?.edges.find((item) => item.id === id)
  if (!edge) return
  const fromPort = effectiveEdgePort(edge)
  const out = fromPort ? `out:${fromPort}` : 'out'
  for (const node of rootEl.querySelectorAll('.fx-node')) {
    const port = node.dataset.nodeId === edge.from ? out : node.dataset.nodeId === edge.to ? 'in' : null
    if (port) node.querySelector(`[data-port="${port}"]`)?.classList.add('highlight')
  }
}

function hoveredEdgeId(target) {
  const hit = target?.closest?.('[data-edge-id], [data-insert-edge], .fx-port.out.connected')
  if (!hit) return null
  if (hit.dataset.port) {
    const port = hit.dataset.port.split(':')[1]
    return edgeFrom(hit.closest('.fx-node').dataset.nodeId, port)?.id
  }
  return hit.dataset.edgeId ?? hit.dataset.insertEdge
}

function onEdgeHover(event) {
  if (connectState || state.history.open) return
  const id = hoveredEdgeId(event.target)
  if (id == null) return
  const next = event.type === 'pointerover' ? id : hoveredEdgeId(event.relatedTarget)
  for (const button of rootEl.querySelectorAll('[data-insert-edge]')) {
    button.classList.toggle('visible', button.dataset.insertEdge === next)
  }
  highlightEdgePorts(next ?? state.selectedEdgeId)
}

function updateSelectionClasses() {
  if (!rootEl) return
  highlightEdgePorts(state.selectedEdgeId)
  const selectedId = activeSelectedNodeId()
  for (const el of rootEl.querySelectorAll('.fx-node')) {
    el.classList.toggle('selected', el.dataset.nodeId === selectedId)
  }
}

function clearActiveSelection() {
  if (state.history.open) {
    historyClearSelection()
    return
  }
  clearSelection()
}

function selectNode(id) {
  if (state.selectedNodeId === id && state.selectedEdgeId === null) return
  state.paletteOpen = false
  state.selectedNodeId = id
  state.selectedEdgeId = null
  state.helpNodeId = null
  updateSelectionClasses()
  renderSidebarOnly()
}

function selectEdge(id, clientX) {
  state.paletteOpen = false
  state.selectedEdgeId = id
  state.selectedNodeId = null
  state.helpNodeId = null
  updateSelectionClasses()
  renderSidebarOnly()
  // Keep the hit path under the pointer for the second click of a double-click.
  const panel = rootEl.querySelector('.fx-editor-panel')
  if (panel && clientX >= panel.getBoundingClientRect().left - 8) {
    panel.classList.add('fx-edge-panel-left')
  }
}

// ---------------------------------------------------------------------------
// Run panel
// ---------------------------------------------------------------------------

function triggerLabel(run) {
  const trigger = run?.trigger
  if (!trigger || typeof trigger !== 'object') return '手动运行'
  if (trigger.type === 'manual') return TRIGGER_LABELS.manual
  if (trigger.type === 'schedule') return `${TRIGGER_LABELS.schedule}${trigger.triggerId ? ` · ${trigger.triggerId}` : ''}`
  if (trigger.type === 'workflow') return `${TRIGGER_LABELS.workflow}${trigger.parentRunId ? ` · 父 run ${shortRev(trigger.parentRunId)}` : ''}`
  if (trigger.plugin === 'trigger-webhook') return `Webhook · ${trigger.hook || ''}`
  if (trigger.type) return String(trigger.type)
  return '触发器'
}

function summarizeEvent(event) {
  const data = event.data || {}
  const node = data.node ? `${data.node}` : ''
  if (event.type === 'step/failed') {
    const error = data.error || {}
    return node ? `${node}: ${error.code || 'ERROR'} ${error.message || ''}` : `${error.code || 'ERROR'} ${error.message || ''}`
  }
  if (event.type === 'run/failed') {
    const error = data.error || {}
    return `${error.code || 'ERROR'} · ${error.message || ''}`
  }
  if (event.type === 'step/completed' && data.output !== undefined) {
    return node ? `${node} → ${truncate(JSON.stringify(data.output), 90)}` : truncate(JSON.stringify(data.output), 90)
  }
  if (event.type === 'step/waiting') {
    return node ? `${node} 等待应答` : '等待应答'
  }
  if (event.type === 'step/started' || event.type === 'step/completed') return node
  return ''
}

function renderRunEvents() {
  const events = state.latestEvents || []
  if (events.length === 0) return h('div', { class: 'fx-run-empty', text: '等待事件…' })
  const list = h('div', { class: 'fx-run-events' })
  for (const event of events.slice(-26)) {
    const errorEvent = event.type === 'step/failed' || event.type === 'run/failed' || event.type === 'run/interrupted'
    const text = summarizeEvent(event)
    list.appendChild(
      h(
        'div',
        { class: `fx-run-event${errorEvent ? ' err' : ''}` },
        h('span', { class: 'fx-run-event-type', text: `#${event.seq} ${event.type}` }),
        text ? h('span', { class: 'fx-run-event-text', text, title: text }) : null,
      ),
    )
  }
  return list
}

function renderRunPanel() {
  const run = state.latestRun
  if (!run) {
    if (!state.runPanelOpen) return null
    return h(
      'div',
      { class: 'fx-runpanel', 'data-run-panel': '' },
      h(
        'div',
        { class: 'fx-run-head' },
        h('div', { class: 'fx-run-head-title', text: '最近运行' }),
        h('div', { class: 'fx-run-head-spacer' }),
        h('button', { class: 'fx-icon-btn', 'data-action': 'toggle-runpanel', title: '收起', text: '×' }),
      ),
      h(
        'div',
        { class: 'fx-run-body' },
        h(
          'div',
          { class: 'fx-run-empty' },
          '还没有运行。点右上角「手动运行」执行这个工作流（手动执行会跳过触发器）。',
        ),
      ),
    )
  }
  const collapsed = !state.runPanelOpen
  const wait = run.wait
  const body = []
  if (!collapsed) {
    body.push(
      h(
        'div',
        { class: 'fx-run-meta' },
        h('code', { text: run.runId }),
        h('span', { text: triggerLabel(run) }),
        h('span', { text: formatTime(run.updatedAt || run.createdAt) }),
      ),
    )
    if (run.error) {
      body.push(h('div', { class: 'fx-run-head-title', text: '错误' }))
      body.push(h('pre', { class: 'fx-run-output', text: pretty(run.error) }))
    }
    if (run.output !== undefined) {
      body.push(h('div', { class: 'fx-run-head-title', text: '输出' }))
      body.push(h('pre', { class: 'fx-run-output', text: pretty(run.output) }))
    }
    if (wait) {
      body.push(
        h(
          'div',
          { class: 'fx-run-wait' },
          h('div', { class: 'fx-run-head-title', text: `等待人工应答 · ${wait.node || 'wait'} · call #${wait.callIndex ?? ''}` }),
          h('pre', { class: 'fx-run-output', text: pretty(wait.payload) }),
          h('textarea', {
            class: 'fx-run-input',
            'data-resume-input': '',
            placeholder: '应答 JSON，例如 true',
            text: state.resumeText,
          }),
          h('div', { class: 'fx-run-actions' }, h('button', {
            class: 'fx-btn fx-btn-primary fx-btn-sm',
            'data-action': 'resume-wait',
            text: '提交应答',
          })),
        ),
      )
    }
    body.push(h('div', { class: 'fx-run-head-title', text: '步骤 / 日志' }))
    body.push(renderRunEvents())
    const actions = [h('button', { class: 'fx-btn fx-btn-sm', 'data-action': 'refresh-runs', text: '刷新' })]
    if (['running', 'waiting', 'interrupted'].includes(run.status)) {
      actions.push(h('button', { class: 'fx-btn fx-btn-danger fx-btn-sm', 'data-action': 'cancel-run', text: '取消运行' }))
    }
    if (run.status === 'interrupted') {
      actions.push(h('button', { class: 'fx-btn fx-btn-primary fx-btn-sm', 'data-action': 'retry-run', text: '人工重试' }))
    }
    body.push(h('div', { class: 'fx-run-actions' }, actions))
  }
  return h(
    'div',
    { class: `fx-runpanel${collapsed ? ' collapsed' : ''}`, 'data-run-panel': '' },
    h(
      'div',
      { class: 'fx-run-head' },
      h(
        'div',
        { class: 'fx-run-head-title' },
        h('span', { text: '最近运行' }),
        h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }),
        h('span', { class: 'fx-small fx-muted', text: triggerLabel(run) }),
      ),
      h('div', { class: 'fx-run-head-spacer' }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm fx-run-history-btn',
        'data-action': 'open-history',
        'data-run-id': run.runId,
        title: '在画布中查看本次运行的步骤和上下文',
        text: '历史画板',
      }),
      h('button', {
        class: 'fx-icon-btn',
        'data-action': 'toggle-runpanel',
        title: collapsed ? '展开' : '收起',
        text: collapsed ? '⌃' : '⌄',
      }),
    ),
    collapsed ? null : h('div', { class: 'fx-run-body' }, body),
  )
}

function replaceRunPanel() {
  if (!rootEl) return
  if (state.history.open) return
  const slot = rootEl.querySelector('[data-run-slot]')
  if (slot) setChildren(slot, renderRunPanel())
  else renderEditor()
}

// ---------------------------------------------------------------------------
// Run history: normalized steps, canvas overlay and step-by-step playback
// ---------------------------------------------------------------------------

function formatDateTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return ''
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}

function normalizeHistoryLoops(raw) {
  if (!Array.isArray(raw)) return []
  const loops = []
  for (const frame of raw) {
    if (!frame || typeof frame !== 'object') continue
    if (
      typeof frame.nodeId !== 'string' ||
      typeof frame.index !== 'number' ||
      typeof frame.total !== 'number'
    ) {
      continue
    }
    loops.push({
      nodeId: frame.nodeId,
      index: frame.index,
      total: frame.total,
      kind: frame.kind === 'foreach' ? 'foreach' : 'loop',
    })
  }
  return loops
}

function historyDurationMs(start, end) {
  if (!start || !end) return null
  const from = new Date(start).getTime()
  const to = new Date(end).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null
  return to - from
}

/**
 * Group journal step/* events by callIndex and keep each attempt.  This is
 * what turns the streaming journal into a human-playable list of steps.
 */
function normalizeHistorySteps(events, runStatus) {
  if (!Array.isArray(events)) return []
  const byCall = new Map()
  let interruptedCallIndex = null
  for (const event of events) {
    if (event?.type === 'run/interrupted' && typeof event.data?.callIndex === 'number') {
      interruptedCallIndex = event.data.callIndex
    }
  }
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue
    if (!event.type.startsWith('step/')) {
      if (event.type === 'run/interrupted' && typeof event.data?.callIndex === 'number') {
        const interrupted = byCall.get(event.data.callIndex)
        if (interrupted && interrupted.status === 'running') {
          interrupted.status = 'interrupted'
          interrupted.interruptedError = event.data.error
          const attempt = interrupted.attempts[interrupted.attempts.length - 1]
          if (attempt && attempt.status === 'running') attempt.status = 'interrupted'
        }
      }
      continue
    }
    const callIndex = event.data?.callIndex
    if (typeof callIndex !== 'number') continue
    let step = byCall.get(callIndex)
    if (!step) {
      step = {
        callIndex,
        nodeType: String(event.data?.node ?? ''),
        graphNodeId: null,
        loops: [],
        events: [],
        attempts: [],
        status: 'running',
        attempt: 1,
      }
      byCall.set(callIndex, step)
    }
    step.events.push(event)
    const graph = event.data?.graph
    if (graph && typeof graph === 'object' && typeof graph.nodeId === 'string') {
      step.graphNodeId = graph.nodeId
      step.loops = normalizeHistoryLoops(graph.loops)
    }
    const attemptNumber = typeof event.data?.attempt === 'number' ? event.data.attempt : 1
    let attempt = step.attempts.find((item) => item.attempt === attemptNumber)
    if (!attempt) {
      attempt = { attempt: attemptNumber, status: 'running' }
      step.attempts.push(attempt)
    }
    step.attempt = attemptNumber
    if (event.type === 'step/started') {
      step.nodeType = String(event.data?.node ?? step.nodeType)
      step.status = 'running'
      step.startedAt = event.ts
      step.finishedAt = undefined
      step.input = event.data?.input
      step.output = undefined
      step.error = undefined
      step.waiting = undefined
      attempt.status = 'running'
      attempt.startedAt = event.ts
      attempt.finishedAt = undefined
      attempt.input = event.data?.input
      attempt.output = undefined
      attempt.error = undefined
      attempt.waiting = undefined
    } else if (event.type === 'step/completed') {
      step.status = 'completed'
      step.finishedAt = event.ts
      step.output = event.data?.output
      step.error = undefined
      step.waiting = undefined
      attempt.status = 'completed'
      attempt.finishedAt = event.ts
      attempt.output = event.data?.output
      attempt.error = undefined
    } else if (event.type === 'step/failed') {
      step.status = 'failed'
      step.finishedAt = event.ts
      step.error = event.data?.error
      step.output = undefined
      step.waiting = undefined
      attempt.status = 'failed'
      attempt.finishedAt = event.ts
      attempt.error = event.data?.error
      attempt.output = undefined
    } else if (event.type === 'step/waiting') {
      step.status = 'waiting'
      step.waiting = event.data
      step.waitingAt = event.ts
      step.finishedAt = undefined
      step.error = undefined
      step.output = undefined
      attempt.status = 'waiting'
      attempt.waiting = event.data
      attempt.waitingAt = event.ts
      attempt.finishedAt = undefined
    }
  }
  const steps = [...byCall.values()]
    .sort((left, right) => left.callIndex - right.callIndex)
    .map((step, index) => ({ ...step, index }))
  for (const step of steps) {
    if (step.status === 'running' && runStatus === 'interrupted' && interruptedCallIndex === step.callIndex) {
      step.status = 'interrupted'
    }
    if (runStatus === 'cancelled' && ['running', 'waiting'].includes(step.status)) {
      step.status = 'cancelled'
      const attempt = step.attempts[step.attempts.length - 1]
      if (attempt && ['running', 'waiting'].includes(attempt.status)) attempt.status = 'cancelled'
    }
    step.durationMs = historyDurationMs(step.startedAt, step.finishedAt)
    for (const attempt of step.attempts) {
      attempt.durationMs = historyDurationMs(attempt.startedAt, attempt.finishedAt)
    }
  }
  return steps
}

function historyGraphNodes() {
  return state.history.workflow?.graph?.nodes || []
}

function historyNodeById(id) {
  return historyGraphNodes().find((node) => node.id === id) || null
}

function stepNodeTitle(step, nodes) {
  const node = step.graphNodeId ? nodes.find((item) => item.id === step.graphNodeId) : null
  if (node) return nodeDisplayTitle(node)
  return step.nodeType || `步骤 #${step.callIndex}`
}

function summarizeValue(value, max = 96) {
  if (value === undefined) return ''
  if (value === null) return 'null'
  if (typeof value === 'string') return truncate(value.replace(/\s+/g, ' '), max)
  if (typeof value === 'object') {
    if (!Array.isArray(value)) {
      for (const key of ['stdout', 'stderr', 'message', 'text', 'question', 'result']) {
        if (typeof value[key] === 'string' && value[key].trim()) {
          return truncate(value[key].replace(/\s+/g, ' '), max)
        }
      }
    }
    const serialized = JSON.stringify(value)
    return truncate(serialized === undefined ? String(value) : serialized, max)
  }
  return truncate(String(value), max)
}

function historyStepOutcomeText(step) {
  if (!step) return ''
  if (step.status === 'failed') {
    return `${step.error?.code || 'ERROR'} · ${step.error?.message || ''}`
  }
  if (step.status === 'waiting') {
    return step.waiting?.payload !== undefined
      ? `等待应答：${summarizeValue(step.waiting.payload, 110)}`
      : '等待应答'
  }
  if (step.status === 'completed') return summarizeValue(step.output, 110) || '（无输出）'
  if (step.status === 'running') return '执行中…'
  if (step.status === 'interrupted') return '执行中断，等待人工重试'
  if (step.status === 'cancelled') return '已取消'
  return ''
}

function historyLoopLabel(step, nodes, short = false) {
  if (!Array.isArray(step.loops) || step.loops.length === 0) return ''
  return step.loops
    .map((frame) => {
      const node = nodes.find((item) => item.id === frame.nodeId)
      const title = node ? nodeDisplayTitle(node) : frame.nodeId
      if (short) return `${title} ${frame.index + 1}/${frame.total}`
      const kind = frame.kind === 'foreach' ? '迭代' : '循环'
      const prefix = title.startsWith(kind) ? '' : `${kind} `
      return `${prefix}${title} · 第 ${frame.index + 1}/${frame.total} 轮`
    })
    .join(' · ')
}

function historyTriggerMatches(node, run) {
  const trigger = run?.trigger
  if (!trigger || typeof trigger !== 'object') return false
  if (node.type === 'trigger.manual') return trigger.type === 'manual'
  if (node.type === 'trigger.schedule') {
    return trigger.type === 'schedule' && (!trigger.triggerId || trigger.triggerId === node.id)
  }
  const kind = node.type.slice('trigger.'.length)
  if (trigger.type !== kind) return false
  return !trigger.triggerId || trigger.triggerId === node.id
}

function historyNodeInfo(node) {
  const hist = state.history
  const revealed = Math.max(0, Math.min(hist.steps.length, hist.revealedCount))
  const hasUnmappedSteps = hist.steps.some((step) => !step.graphNodeId)
  const allSteps = hist.steps.filter((step) => step.graphNodeId === node.id)
  const visibleSteps = allSteps.filter((step) => step.index < revealed)
  const hiddenSteps = allSteps.filter((step) => step.index >= revealed)
  const isLoop = isLoopNodeType(node.type)
  const isTrigger = node.type.startsWith('trigger.')
  const loopSteps = isLoop
    ? hist.steps
        .slice(0, revealed)
        .filter((step) => step.loops.some((frame) => frame.nodeId === node.id))
    : []
  let stateKey = 'unexecuted'
  let loop = null
  if (isTrigger) {
    stateKey = historyTriggerMatches(node, hist.run) ? 'entry' : 'unexecuted'
  } else if (isLoop) {
    const frames = loopSteps.flatMap((step) =>
      step.loops.filter((frame) => frame.nodeId === node.id),
    )
    const hiddenFrames = hist.steps
      .slice(revealed)
      .flatMap((step) => step.loops.filter((frame) => frame.nodeId === node.id))
    if (frames.length > 0) {
      const iterations = frames.reduce((max, frame) => Math.max(max, frame.index + 1), 0)
      const total = frames[frames.length - 1]?.total ?? iterations
      loop = {
        iterations,
        total,
        kind: frames[frames.length - 1]?.kind === 'foreach' ? 'foreach' : 'loop',
        active: hiddenFrames.length > 0,
      }
      stateKey = loop.active ? 'running' : 'completed'
    } else if (hiddenFrames.length > 0) {
      stateKey = 'future'
    }
  } else if (visibleSteps.length > 0) {
    stateKey = visibleSteps.at(-1).status
  } else if (hiddenSteps.length > 0) {
    stateKey = 'future'
  }
  if (
    !isTrigger &&
    stateKey === 'unexecuted' &&
    hasUnmappedSteps &&
    hist.steps.length > 0
  ) {
    stateKey = 'unmapped'
  }
  const currentStep =
    hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  const markerStep = currentStep || (revealed > 0 ? hist.steps[revealed - 1] : null)
  const current = isLoop
    ? Boolean(markerStep?.loops?.some((frame) => frame.nodeId === node.id)) &&
      hist.revealedCount < hist.steps.length
    : Boolean(currentStep && currentStep.graphNodeId === node.id)
  return {
    node,
    isLoop,
    isTrigger,
    state: stateKey,
    allSteps,
    visibleSteps,
    hiddenSteps,
    loopSteps,
    latest: isLoop ? loopSteps.at(-1) || null : visibleSteps.at(-1) || null,
    count: isLoop ? loop?.iterations || 0 : visibleSteps.length,
    loop,
    current,
  }
}

function historyStateLabel(info) {
  if (info.isTrigger) return info.state === 'entry' ? '触发入口' : '未经过'
  if (info.isLoop) {
    const kind = info.loop?.kind === 'foreach' ? '迭代' : '循环'
    if (info.loop && info.state !== 'unexecuted' && info.state !== 'future') {
      return `${info.state === 'running' ? `${kind}中` : `${kind}已完成`} · ${info.loop.iterations}/${info.loop.total} 轮`
    }
  }
  if (info.state === 'future') return '待播放'
  if (info.state === 'unmapped') return '无定位'
  if (info.state === 'unexecuted') return '未执行'
  if (info.state === 'completed' && info.count > 1) return `已完成 ×${info.count}`
  return STATUS_LABELS[info.state] || info.state
}

function historyActiveEdgeIds() {
  const hist = state.history
  const graph = hist.workflow?.graph
  if (!graph) return new Set()
  const present = new Set()
  for (const node of graph.nodes) {
    const info = historyNodeInfo(node)
    if (info.state !== 'unexecuted' && info.state !== 'future' && info.state !== 'unmapped') {
      present.add(node.id)
    }
  }
  const active = new Set()
  for (const edge of graph.edges) {
    if (!present.has(edge.from) || !present.has(edge.to)) continue
    const fromNode = graph.nodes.find((node) => node.id === edge.from)
    if (!fromNode) continue
    if (fromNode.type.startsWith('trigger.') && !historyTriggerMatches(fromNode, hist.run)) continue
    if (fromNode.type === 'flow.if') {
      const wantedPort = edge.fromPort ?? 'true'
      const steps = hist.steps
        .slice(0, hist.revealedCount)
        .filter((step) => step.graphNodeId === fromNode.id && step.status === 'completed')
      const matched = steps.some((step) => {
        const result =
          step.output && typeof step.output === 'object' ? step.output.result : step.output
        return typeof result === 'boolean' && (result ? 'true' : 'false') === wantedPort
      })
      if (!matched) continue
    }
    active.add(edge.id)
  }
  return active
}

function historyRunOptions() {
  const runs = state.runs.slice()
  const current = state.history.run
  if (current && !runs.some((item) => item.runId === current.runId)) runs.unshift(current)
  return runs.sort((left, right) => {
    const l = String(left.updatedAt || left.createdAt || '')
    const r = String(right.updatedAt || right.createdAt || '')
    if (l !== r) return r.localeCompare(l)
    return String(left.runId).localeCompare(String(right.runId))
  })
}

function historyRunLabel(run) {
  if (!run) return ''
  return [
    formatDateTime(run.createdAt || run.updatedAt),
    STATUS_LABELS[run.status] || run.status,
    triggerLabel(run),
    shortRev(run.runId),
  ]
    .filter(Boolean)
    .join(' · ')
}

function historyStepRevealed(index) {
  return index >= 0 && index < state.history.revealedCount
}

function historyEntryNodeId(graph, run) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const matchingTrigger = graph.nodes.find(
    (node) => node.type.startsWith('trigger.') && historyTriggerMatches(node, run),
  )
  if (matchingTrigger) return matchingTrigger.id
  const triggerTarget = graph.edges.find((edge) =>
    byId.get(edge.from)?.type.startsWith('trigger.'),
  )?.to
  if (triggerTarget) return triggerTarget
  const incoming = new Set(
    graph.edges
      .filter((edge) => !byId.get(edge.from)?.type.startsWith('trigger.'))
      .map((edge) => edge.to),
  )
  return (
    graph.nodes.find(
      (node) => !node.type.startsWith('trigger.') && !incoming.has(node.id),
    )?.id || null
  )
}

function historyFlowPorts(node, targetStep, hist) {
  if (node.type === 'flow.if') {
    const source = [...hist.steps.slice(0, targetStep.index + 1)]
      .reverse()
      .find(
        (step) => step.graphNodeId === node.id && step.status === 'completed',
      )
    const result =
      source?.output && typeof source.output === 'object'
        ? source.output.result
        : source?.output
    return typeof result === 'boolean' ? [result ? 'true' : 'false'] : ['true', 'false']
  }
  if (isLoopNodeType(node.type)) {
    const insideLoop = targetStep.loops?.some((frame) => frame.nodeId === node.id)
    return [insideLoop ? 'body' : 'done']
  }
  return [undefined]
}

/**
 * Edges traversed between the previous step and this step.  Control nodes
 * such as flow.loop do not write step events, so this walks the graph (using
 * the target step's loop frames and recorded if-results) to reconstruct the
 * exact route, including loop body edges when the same node runs again.
 */
function historyFlowEdgesForStep(step) {
  const hist = state.history
  const graph = hist.workflow?.graph
  if (!graph || !step || !step.graphNodeId) return null
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  if (!byId.has(step.graphNodeId)) return null
  const previous = step.index > 0 ? hist.steps[step.index - 1] : null
  if (previous && !previous.graphNodeId) return null
  const startId = previous?.graphNodeId || historyEntryNodeId(graph, hist.run)
  if (!startId || !byId.has(startId)) return null
  if (!previous && startId === step.graphNodeId) return null

  const walk = (nodeId, path, isStart, seen) => {
    if (!isStart && nodeId === step.graphNodeId) return path
    if (seen.has(nodeId)) return null
    const node = byId.get(nodeId)
    if (!node) return null
    const nextSeen = new Set(seen)
    nextSeen.add(nodeId)
    for (const port of historyFlowPorts(node, step, hist)) {
      for (const edge of graph.edges) {
        if (edge.from !== nodeId) continue
        const edgePort =
          edge.fromPort ?? (node.type === 'flow.if' ? 'true' : undefined)
        if (port !== undefined && edgePort !== port) continue
        const nextNode = byId.get(edge.to)
        if (!nextNode || nextNode.type.startsWith('trigger.')) continue
        if (edge.to === step.graphNodeId) return [...path, edge.id]
        const found = walk(edge.to, [...path, edge.id], false, nextSeen)
        if (found) return found
      }
    }
    return null
  }

  const edgeIds = walk(startId, [], true, new Set())
  if (!edgeIds || edgeIds.length === 0) return null
  return { stepIndex: step.index, edgeIds }
}

function syncHistoryFlow() {
  const hist = state.history
  const step =
    hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  hist.flow = step ? historyFlowEdgesForStep(step) : null
}

function historySetStep(index) {
  const hist = state.history
  const step = hist.steps[index] || null
  hist.currentStepIndex = step ? index : null
  hist.selectedNodeId =
    step && step.graphNodeId && historyNodeById(step.graphNodeId) ? step.graphNodeId : null
  hist.flow = step ? historyFlowEdgesForStep(step) : null
}

function stopHistoryPlayback() {
  if (historyPlayTimer !== null) {
    window.clearTimeout(historyPlayTimer)
    historyPlayTimer = null
  }
  state.history.playing = false
}

function historySelectStep(index) {
  const hist = state.history
  if (!Number.isInteger(index) || index < 0 || index >= hist.steps.length) return
  if (index >= hist.revealedCount) return
  stopHistoryPlayback()
  historySetStep(index)
  renderEditor()
}

function selectHistoryNode(id) {
  const hist = state.history
  const node = historyNodeById(id)
  if (!node) return
  stopHistoryPlayback()
  hist.selectedNodeId = id
  const current = hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  const visible = hist.steps.slice(0, hist.revealedCount)
  const occurrences = visible.filter((step) => step.graphNodeId === id)
  if (occurrences.length === 0) hist.currentStepIndex = null
  else if (!current || current.graphNodeId !== id) hist.currentStepIndex = occurrences.at(-1).index
  syncHistoryFlow()
  renderEditor()
}

function historyClearSelection() {
  stopHistoryPlayback()
  state.history.selectedNodeId = null
  state.history.currentStepIndex = null
  state.history.flow = null
  renderEditor()
}

function historyShowOverview() {
  stopHistoryPlayback()
  const hist = state.history
  hist.revealedCount = hist.steps.length
  hist.currentStepIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  renderEditor()
}

function historyNext() {
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  stopHistoryPlayback()
  if (hist.currentStepIndex === null && hist.revealedCount >= total) {
    hist.revealedCount = 1
    historySetStep(0)
  } else if (hist.revealedCount < total) {
    hist.revealedCount += 1
    historySetStep(hist.revealedCount - 1)
  } else if (hist.currentStepIndex !== null && hist.currentStepIndex < total - 1) {
    historySetStep(hist.currentStepIndex + 1)
  }
  renderEditor()
}

function historyPrev() {
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  stopHistoryPlayback()
  if (hist.revealedCount < total) {
    hist.revealedCount = Math.max(0, hist.revealedCount - 1)
    if (hist.revealedCount > 0) historySetStep(hist.revealedCount - 1)
    else {
      hist.currentStepIndex = null
      hist.selectedNodeId = null
      hist.flow = null
    }
  } else if (hist.currentStepIndex === null) {
    historySetStep(total - 1)
  } else if (hist.currentStepIndex > 0) {
    historySetStep(hist.currentStepIndex - 1)
  }
  renderEditor()
}

function scheduleHistoryTick() {
  if (historyPlayTimer !== null) window.clearTimeout(historyPlayTimer)
  const delay = Math.max(80, Math.round(HISTORY_PLAY_BASE_MS / (state.history.speed || 1)))
  historyPlayTimer = window.setTimeout(() => {
    historyPlayTimer = null
    const hist = state.history
    if (!hist.open || !hist.playing) return
    if (hist.revealedCount >= hist.steps.length) {
      hist.playing = false
      renderEditor()
      return
    }
    hist.revealedCount += 1
    historySetStep(hist.revealedCount - 1)
    if (hist.revealedCount >= hist.steps.length) hist.playing = false
    renderEditor()
    if (hist.playing) scheduleHistoryTick()
  }, delay)
}

function historyTogglePlay() {
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  if (hist.playing) {
    stopHistoryPlayback()
    renderEditor()
    return
  }
  if (hist.revealedCount === 0 || hist.revealedCount >= total) {
    hist.revealedCount = 0
    hist.currentStepIndex = null
    hist.selectedNodeId = null
    hist.flow = null
  }
  hist.playing = true
  renderEditor()
  scheduleHistoryTick()
}

async function loadHistoryRun(runId, options = {}) {
  const hist = state.history
  const token = ++hist.loadToken
  if (options.fresh) {
    hist.loading = true
    hist.error = null
  }
  try {
    const body = await apiRequest(`/runs/${encodeURIComponent(runId)}`)
    if (token !== hist.loadToken || !hist.open || hist.runId !== runId) return
    const firstLoad = hist.run === null
    const previousTotal = hist.steps.length
    const wasOverview = hist.revealedCount >= previousTotal && hist.currentStepIndex === null
    hist.run = body.run
    hist.events = body.events || []
    hist.workflow = body.workflow || null
    hist.steps = normalizeHistorySteps(hist.events, hist.run?.status)
    hist.loading = false
    hist.error = null
    if (options.fresh || firstLoad) {
      hist.revealedCount = hist.steps.length
      hist.currentStepIndex = null
      hist.selectedNodeId = null
      hist.playing = false
      state.fitPending = true
    } else {
      hist.revealedCount = wasOverview
        ? hist.steps.length
        : Math.min(hist.revealedCount, hist.steps.length)
      if (hist.currentStepIndex !== null) {
        if (hist.currentStepIndex >= hist.steps.length) {
          historySetStep(hist.steps.length - 1)
        } else if (!hist.selectedNodeId) {
          const step = hist.steps[hist.currentStepIndex]
          if (step?.graphNodeId && historyNodeById(step.graphNodeId)) {
            hist.selectedNodeId = step.graphNodeId
          }
        }
      }
      if (hist.selectedNodeId && !historyNodeById(hist.selectedNodeId)) {
        hist.selectedNodeId = null
      }
    }
    syncHistoryFlow()
    renderEditor()
  } catch (error) {
    if (token !== hist.loadToken || !hist.open || hist.runId !== runId) return
    hist.loading = false
    hist.error = error instanceof Error ? error.message : String(error)
    renderEditor()
  }
}

async function refreshHistoryDetail() {
  const hist = state.history
  if (!hist.open || !hist.runId) return
  await loadHistoryRun(hist.runId, { fresh: false })
}

function resetHistoryForRun(runId) {
  const hist = state.history
  hist.runId = runId
  hist.run = null
  hist.events = []
  hist.workflow = null
  hist.steps = []
  hist.revealedCount = 0
  hist.currentStepIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  hist.playing = false
  hist.loading = true
  hist.error = null
  hist.loadToken += 1
  state.zoom = 1
  state.panX = 0
  state.panY = 0
  state.fitPending = true
}

async function openHistory(runId) {
  const targetRunId = runId || state.latestRun?.runId || state.runs[0]?.runId
  if (!targetRunId) {
    showToast('还没有可查看的运行历史', 'error')
    return
  }
  stopHistoryPlayback()
  const hist = state.history
  if (!hist.open) {
    hist.savedViewport = { zoom: state.zoom, panX: state.panX, panY: state.panY }
  }
  hist.open = true
  resetHistoryForRun(targetRunId)
  renderEditor()
  await loadHistoryRun(targetRunId, { fresh: true })
  if (state.history.open) void refreshRuns({ silent: true })
}

function closeHistory() {
  const hist = state.history
  if (!hist.open) return
  stopHistoryPlayback()
  hist.open = false
  hist.loadToken += 1
  const saved = hist.savedViewport
  if (saved) {
    state.zoom = saved.zoom
    state.panX = saved.panX
    state.panY = saved.panY
  }
  hist.savedViewport = null
  hist.runId = null
  hist.run = null
  hist.events = []
  hist.workflow = null
  hist.steps = []
  hist.revealedCount = 0
  hist.currentStepIndex = null
  hist.selectedNodeId = null
  hist.flow = null
  state.fitPending = false
  renderEditor()
  requestAnimationFrame(() => drawEdges())
}

async function switchHistoryRun(runId) {
  const hist = state.history
  if (!hist.open || !runId || runId === hist.runId) return
  stopHistoryPlayback()
  resetHistoryForRun(runId)
  renderEditor()
  await loadHistoryRun(runId, { fresh: true })
}

// ---------------------------------------------------------------------------
// Run history: rendering
// ---------------------------------------------------------------------------

function renderHistoryTopbar() {
  const hist = state.history
  const run = hist.run
  const runs = historyRunOptions()
  return h(
    'header',
    { class: 'fx-topbar fx-history-topbar' },
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm',
      'data-action': 'close-history',
      title: '返回编辑画布',
      text: '← 返回编辑',
    }),
    h('div', { class: 'fx-top-divider' }),
    h(
      'div',
      { class: 'fx-history-title' },
      h('span', { text: '运行历史' }),
      hist.workflow?.title ? h('span', { class: 'fx-wf-meta', text: hist.workflow.title }) : null,
    ),
    h(
      'select',
      {
        class: 'fx-workflow-select fx-history-run-select',
        'data-history-run-select': '',
        title: '选择一次运行',
        disabled: runs.length === 0,
      },
      runs.length > 0
        ? runs.map((item) =>
            h('option', { value: item.runId, selected: item.runId === hist.runId }, historyRunLabel(item)),
          )
        : h('option', { value: '', disabled: true }, '没有运行记录'),
    ),
    h('span', {
      class: 'fx-wf-meta',
      text: run ? `${run.definitionId} · ${shortRev(run.revision)}` : '',
    }),
    h('div', { class: 'fx-top-spacer' }),
    h(
      'div',
      { class: 'fx-top-actions' },
      run ? h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }) : null,
      h(
        'span',
        { class: `fx-live${state.sseConnected ? ' online' : ''}`, 'data-live': '' },
        h('span', { class: 'fx-live-dot' }),
        h('span', { 'data-live-text': '', text: state.sseConnected ? 'SSE 实时已连接' : '轮询兜底（2s）' }),
      ),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'refresh-history',
        disabled: hist.loading,
        text: '刷新',
      }),
    ),
  )
}

function renderHistoryCanvasArea() {
  const hist = state.history
  const graph = hist.workflow?.graph || null
  const world = h('div', { class: 'fx-world', 'data-world': '' })
  if (graph) {
    world.appendChild(h('svg', { class: 'fx-edges', 'data-edges': '', width: 4000, height: 2400 }))
    for (const node of graph.nodes) world.appendChild(renderNodeCard(node, { history: true }))
  }
  const canvasChildren = [h('div', { class: 'fx-grid' })]
  if (graph) canvasChildren.push(world)
  if (hist.loading && !hist.run) {
    canvasChildren.push(
      h('div', { class: 'fx-empty-canvas' }, h('div', { class: 'fx-empty-title', text: '加载运行历史…' })),
    )
  }
  if (hist.error) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-error-banner' },
        hist.error,
        h(
          'div',
          { style: { marginTop: '8px' } },
          h('button', { class: 'fx-btn fx-btn-sm', 'data-action': 'refresh-history', text: '重试' }),
        ),
      ),
    )
  }
  if (!graph && !hist.loading && !hist.error) {
    let title = '没有可显示的工作流画布'
    let text = ''
    if (hist.workflow && !hist.workflow.graph) {
      title = 'TS 脚本工作流（无画布定义）'
      text = '这次运行来自 TS 脚本工作流，没有节点图；右侧仍可按步骤查看完整输入、输出和上一步上下文。'
    } else if (!hist.workflow) {
      title = '找不到运行时的定义快照'
      text = '这次运行记录的 definition revision 已不可读取；右侧的步骤时间线仍然保留。'
    }
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon', text: '⌘' }),
        h('div', { class: 'fx-empty-title', text: title }),
        h('div', { class: 'fx-empty-text', text }),
      ),
    )
  }
  const canvas = h('div', { class: 'fx-canvas fx-history-canvas', 'data-canvas': '' }, canvasChildren)
  const overlays = []
  if (graph) overlays.push(renderZoomBar())
  const playbar = renderHistoryPlaybar()
  if (playbar) overlays.push(playbar)
  overlays.push(
    state.toast
      ? h('div', { class: `fx-toast ${state.toast.kind || ''}`, 'data-toast-slot': '', text: state.toast.message })
      : h('div', { 'data-toast-slot': '' }),
  )
  return h('section', { class: 'fx-canvas-wrap fx-history-canvas-wrap' }, canvas, overlays)
}

function renderHistoryPlaybar() {
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return null
  const nodes = historyGraphNodes()
  const revealed = Math.max(0, Math.min(total, hist.revealedCount))
  const current = hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  const fullOverview = hist.currentStepIndex === null && revealed >= total
  const countText = fullOverview
    ? `全览 · 共 ${total} 步`
    : revealed >= total
      ? `全览 · 第 ${(hist.currentStepIndex ?? 0) + 1} / ${total} 步`
      : `第 ${revealed} / ${total} 步`
  const info = current
    ? truncate(
        [
          stepNodeTitle(current, nodes),
          current.loops?.length ? historyLoopLabel(current, nodes, true) : '',
          historyStepOutcomeText(current),
        ]
          .filter(Boolean)
          .join(' · '),
        130,
      )
    : revealed > 0 && revealed < total
      ? `已显示前 ${revealed} 步`
      : '点播放或下一步，按执行顺序逐步查看'
  const playLabel = hist.playing
    ? '⏸ 暂停'
    : revealed > 0 && revealed < total
      ? '▶ 继续'
      : '▶ 播放'
  return h(
    'div',
    { class: 'fx-playbar', 'data-playbar': '' },
    h(
      'div',
      { class: 'fx-playbar-row' },
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'history-overview',
        title: '回到全览，显示所有步骤',
        text: '全览',
      }),
      h('button', { class: 'fx-icon-btn', 'data-action': 'history-prev', title: '上一步', text: '‹' }),
      h('button', {
        class: 'fx-btn fx-btn-primary fx-btn-sm fx-play-btn',
        'data-action': 'history-play',
        text: playLabel,
      }),
      h('button', { class: 'fx-icon-btn', 'data-action': 'history-next', title: '下一步', text: '›' }),
      h('span', { class: 'fx-playbar-count', text: countText }),
      h('span', { class: 'fx-playbar-info', text: info, title: info }),
      h(
        'select',
        { class: 'fx-play-speed', 'data-history-speed': '', title: '播放速度', 'aria-label': '播放速度' },
        [
          [0.5, '0.5×'],
          [1, '1×'],
          [2, '2×'],
          [4, '4×'],
        ].map(([value, label]) =>
          h('option', { value: String(value), selected: hist.speed === value }, label),
        ),
      ),
    ),
    h(
      'div',
      { class: 'fx-playbar-progress' },
      h('span', { style: { width: `${total > 0 ? Math.round((revealed / total) * 100) : 0}%` } }),
    ),
  )
}

function renderHistoryStepRow(step) {
  const hist = state.history
  const nodes = historyGraphNodes()
  const revealed = historyStepRevealed(step.index)
  const selected = hist.currentStepIndex === step.index
  const title = stepNodeTitle(step, nodes)
  const loop = historyLoopLabel(step, nodes, true)
  const summary = historyStepOutcomeText(step)
  const sub = [formatTime(step.startedAt), formatDuration(step.durationMs), loop].filter(Boolean).join(' · ')
  return h(
    'button',
    {
      class: `fx-history-step${selected ? ' selected' : ''}${revealed ? '' : ' pending'}`,
      type: 'button',
      'data-action': 'history-select-step',
      'data-step-index': String(step.index),
      disabled: !revealed,
      title: revealed ? summary || title : '该步骤尚未播放到',
    },
    h('span', { class: 'fx-history-step-index', text: `#${step.callIndex}` }),
    h('span', { class: `fx-history-step-dot ${step.status}` }),
    h(
      'span',
      { class: 'fx-history-step-main' },
      h(
        'span',
        { class: 'fx-history-step-title' },
        h('span', { text: title }),
        h('span', { class: 'fx-history-step-type', text: step.nodeType }),
        h('span', {
          class: `fx-badge ${step.status}`,
          text: STATUS_LABELS[step.status] || step.status,
        }),
      ),
      sub ? h('span', { class: 'fx-history-step-sub', text: sub }) : null,
      summary
        ? h('span', { class: 'fx-history-step-preview', text: summary, title: summary })
        : null,
    ),
  )
}

function renderHistoryTimeline() {
  const hist = state.history
  if (hist.steps.length === 0) {
    return h('div', { class: 'fx-run-empty', text: '这次运行还没有产生步骤。' })
  }
  return h('div', { class: 'fx-history-timeline' }, hist.steps.map((step) => renderHistoryStepRow(step)))
}

function historyValueBlock(title, value, extraClass = '') {
  return h(
    'div',
    { class: `fx-history-block${extraClass ? ` ${extraClass}` : ''}` },
    h('div', { class: 'fx-history-block-title', text: title }),
    h('pre', { class: 'fx-run-output', text: value === undefined ? '—' : pretty(value) }),
  )
}

function renderHistoryOverviewSidebar() {
  const hist = state.history
  const run = hist.run
  if (!run) {
    return h(
      'div',
      { class: 'fx-side-scroll' },
      h('div', { class: 'fx-palette-empty', text: hist.loading ? '加载中…' : hist.error || '没有运行数据。' }),
    )
  }
  const workflow = hist.workflow
  const currentRevision =
    state.workflow && state.workflow.id === run.definitionId ? state.workflow.revision : null
  const children = [
    h(
      'dl',
      { class: 'fx-kv fx-history-kv' },
      h('dt', { text: 'run' }),
      h('dd', { text: run.runId }),
      h('dt', { text: '工作流' }),
      h('dd', { text: `${run.definitionId} · ${shortRev(run.revision)}` }),
      h('dt', { text: '触发' }),
      h('dd', { text: triggerLabel(run) }),
      h('dt', { text: '开始' }),
      h('dd', { text: formatDateTime(run.createdAt) || '—' }),
      h('dt', { text: '更新' }),
      h('dd', { text: formatDateTime(run.updatedAt) || '—' }),
      h('dt', { text: '调用' }),
      h('dd', { text: `${run.callCount ?? hist.steps.length} 次` }),
    ),
  ]
  if (currentRevision && workflow?.revision && workflow.revision !== currentRevision) {
    children.push(
      h('div', {
        class: 'fx-history-snapshot-note',
        text: '这是该工作流的历史版本快照；运行之后画布可能已经更新。',
      }),
    )
  }
  children.push(historyValueBlock('输入', run.input))
  if (run.error) children.push(historyValueBlock('错误', run.error, 'fx-history-error-block'))
  if (run.output !== undefined) children.push(historyValueBlock('最终输出', run.output))
  if (run.wait) {
    children.push(
      h(
        'div',
        { class: 'fx-run-wait' },
        h('div', {
          class: 'fx-run-head-title',
          text: `等待人工应答 · ${run.wait.node || 'wait'} · call #${run.wait.callIndex ?? ''}`,
        }),
        h('pre', { class: 'fx-run-output', text: pretty(run.wait.payload) }),
        h('div', {
          class: 'fx-history-note',
          text: '这是等待中的 payload。提交应答可回到编辑画布使用「最近运行」面板，或调用 /api/waits/:id/resume。',
        }),
      ),
    )
  }
  if (hist.error) children.push(h('div', { class: 'fx-history-note fx-danger-text', text: hist.error }))
  children.push(
    h(
      'div',
      { class: 'fx-history-section-title' },
      h('span', { text: '步骤时间线' }),
      h('span', { class: 'fx-small fx-muted', text: `${hist.steps.length} 步` }),
    ),
  )
  if (hist.steps.length > 0 && hist.steps.every((step) => !step.graphNodeId)) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '这次运行没有节点定位信息（旧版本记录）；画布不会强行把步骤映射到节点，请使用下方时间线查看每一步。',
      }),
    )
  } else if (hist.steps.some((step) => !step.graphNodeId)) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '部分步骤没有节点定位信息（旧版本记录或 TS 工作流），但仍可在时间线里查看完整输入输出。',
      }),
    )
  }
  children.push(renderHistoryTimeline())
  children.push(
    h('div', {
      class: 'fx-history-legend',
      text: '点击画布节点或任意步骤查看详情；「播放」会从第 1 步开始，按 journal 顺序在画布上重演这次运行。',
    }),
  )
  return [
    h(
      'div',
      { class: 'fx-side-head' },
      h(
        'div',
        { class: 'fx-side-title-row' },
        h('h2', { class: 'fx-side-title', text: '运行概览' }),
        h('span', { class: `fx-badge ${run.status}`, text: STATUS_LABELS[run.status] || run.status }),
      ),
      h('div', {
        class: 'fx-side-hint',
        text: '在画布上复用工作流视图回看这次运行：每个节点显示实际输入/输出，选中节点可查看步骤详情和上一步上下文。',
      }),
    ),
    h('div', { class: 'fx-side-scroll fx-history-scroll' }, children),
  ]
}

function renderHistoryStepDetailSections(step, previous, nodes) {
  const sections = []
  const metaBits = [
    `call #${step.callIndex}`,
    `第 ${step.attempt} 次尝试`,
    formatDuration(step.durationMs),
    formatTime(step.startedAt),
  ].filter(Boolean)
  sections.push(
    h(
      'div',
      { class: 'fx-history-step-meta' },
      h('span', { class: `fx-badge ${step.status}`, text: STATUS_LABELS[step.status] || step.status }),
      h('span', { class: 'fx-small fx-muted', text: metaBits.join(' · ') }),
    ),
  )
  if (step.loops?.length) {
    sections.push(
      h(
        'div',
        { class: 'fx-history-loop-context' },
        h('span', { class: 'fx-history-io-key', text: '循环上下文' }),
        h('span', { text: historyLoopLabel(step, nodes) }),
      ),
    )
  }
  sections.push(
    h(
      'div',
      { class: 'fx-history-block' },
      h('div', { class: 'fx-history-block-title', text: '输入（模板已解析）' }),
      h('pre', { class: 'fx-run-output', text: pretty(step.input === undefined ? null : step.input) }),
      h('div', {
        class: 'fx-history-note',
        text: '这是节点在运行时实际收到的值；{{input}}、{{prev}} 和 {{节点.output}} 模板已经按之前的步骤解析。',
      }),
    ),
  )
  if (step.status === 'completed') {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: '输出' }),
        h('pre', { class: 'fx-run-output', text: step.output === undefined ? '—' : pretty(step.output) }),
      ),
    )
  } else if (step.status === 'failed') {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block fx-history-error-block' },
        h('div', { class: 'fx-history-block-title', text: '错误' }),
        h('div', {
          class: 'fx-history-error-code',
          text: `${step.error?.code || step.error?.name || 'ERROR'} · ${step.error?.message || ''}`,
        }),
        h('pre', { class: 'fx-run-output', text: pretty(step.error || {}) }),
      ),
    )
  } else if (step.status === 'waiting') {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: '等待应答' }),
        h('pre', { class: 'fx-run-output', text: pretty(step.waiting?.payload) }),
        h('div', {
          class: 'fx-history-note',
          text: '节点已挂起。提交的应答（resume payload）会直接成为这一步的输出；不会重新执行节点。',
        }),
      ),
    )
  } else if (step.status === 'running') {
    sections.push(
      h('div', {
        class: 'fx-history-note',
        text: '这一步正在执行或刚刚启动，输出尚未写入 journal。',
      }),
    )
  } else if (step.status === 'interrupted') {
    sections.push(
      h('div', {
        class: 'fx-history-note fx-danger-text',
        text: `这一步因外部/人工节点中断而停住${
          step.interruptedError
            ? `：${step.interruptedError.code || step.interruptedError.name || 'ERROR'} · ${step.interruptedError.message || ''}`
            : ''
        }。可在编辑画布下方的「最近运行」面板点击「人工重试」。`,
      }),
    )
  } else if (step.status === 'cancelled') {
    sections.push(
      h('div', { class: 'fx-history-note', text: '这一步开始时运行已被取消，结果没有写入。' }),
    )
  }
  if (previous) {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: '上一步的上下文' }),
        h(
          'button',
          {
            class: 'fx-history-prev',
            type: 'button',
            'data-action': 'history-select-step',
            'data-step-index': String(previous.index),
            title: '查看上一步的输入和输出',
          },
          h(
            'span',
            { class: 'fx-history-prev-main' },
            h('span', {
              class: 'fx-history-prev-title',
              text: `${stepNodeTitle(previous, nodes)} · call #${previous.callIndex}`,
            }),
            h('span', {
              class: 'fx-history-prev-preview',
              text: historyStepOutcomeText(previous) || '（无输出）',
            }),
          ),
          h('span', { class: 'fx-history-prev-go', text: '查看 ›' }),
        ),
        h('div', {
          class: 'fx-history-note',
          text: '“上一步”是 journal 顺序里紧邻的一次节点调用；模板引用还可以来自更早的同节点输出。',
        }),
      ),
    )
  } else {
    sections.push(
      h('div', { class: 'fx-history-note', text: '这是本次运行的第一个步骤，没有前置步骤上下文。' }),
    )
  }
  if (Array.isArray(step.attempts) && step.attempts.length > 1) {
    sections.push(
      h(
        'div',
        { class: 'fx-history-block' },
        h('div', { class: 'fx-history-block-title', text: `尝试记录 · ${step.attempts.length}` }),
        step.attempts.map((attempt) =>
          h(
            'div',
            { class: 'fx-history-attempt' },
            h('span', { class: `fx-history-attempt-dot ${attempt.status}` }),
            h('span', { text: `第 ${attempt.attempt} 次` }),
            h('span', {
              class: 'fx-small fx-muted',
              text: [
                STATUS_LABELS[attempt.status] || attempt.status,
                attempt.durationMs != null ? formatDuration(attempt.durationMs) : '',
                attempt.error ? attempt.error.code || attempt.error.message || '' : '',
              ]
                .filter(Boolean)
                .join(' · '),
            }),
          ),
        ),
      ),
    )
  }
  return sections
}

function historyConfigDetails(node) {
  return h(
    'details',
    { class: 'fx-history-config' },
    h('summary', { text: '节点配置（运行时快照）' }),
    h('pre', { class: 'fx-run-output', text: pretty(node.config || {}) }),
  )
}

function renderHistoryLoopInspector(node, info) {
  const children = []
  if (info.loopSteps.length > 0) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: `${info.loop?.kind === 'foreach' ? '迭代' : '循环'}控制节点本身不写 step 事件；下面按轮次列出循环体中的步骤。`,
      }),
    )
    const byIteration = new Map()
    for (const step of info.loopSteps) {
      const frame = step.loops.find((item) => item.nodeId === node.id)
      if (!frame) continue
      const list = byIteration.get(frame.index) || []
      list.push(step)
      byIteration.set(frame.index, list)
    }
    const total = info.loop?.total ?? 0
    for (const [iteration, steps] of [...byIteration.entries()].sort((left, right) => left[0] - right[0])) {
      children.push(
        h(
          'div',
          { class: 'fx-history-loop-iteration' },
          h(
            'div',
            { class: 'fx-history-loop-iteration-head' },
            h('span', { text: `第 ${iteration + 1} / ${total || '?'} 轮` }),
            h('span', { class: 'fx-small fx-muted', text: `${steps.length} 步` }),
          ),
          h('div', { class: 'fx-history-loop-steps' }, steps.map((step) => renderHistoryStepRow(step))),
        ),
      )
    }
  } else if (info.state === 'future') {
    children.push(h('div', { class: 'fx-history-note', text: '尚未播放到这个循环节点。' }))
  } else {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '在这次运行里没有执行这个循环节点（或在当前播放进度尚未到达）。',
      }),
    )
  }
  return children
}

function renderHistoryNodeInspector(node) {
  const hist = state.history
  const info = historyNodeInfo(node)
  const nodes = historyGraphNodes()
  const children = [
    h('button', {
      class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn',
      'data-action': 'history-back',
      text: '← 返回运行概览',
    }),
    h(
      'div',
      { class: 'fx-inspector-head' },
      renderNodeIcon(node.type, 'fx-inspector-icon'),
      h(
        'div',
        { style: { minWidth: 0, flex: 1 } },
        h(
          'div',
          { class: 'fx-inspector-title-row' },
          h('div', { class: 'fx-inspector-title', text: nodeDisplayTitle(node) }),
          h('span', {
            class: `fx-history-pill fx-hstate-${info.state}`,
            text: historyStateLabel(info),
          }),
        ),
        h('div', { class: 'fx-inspector-type', text: `${node.type} · ${node.id}` }),
        originBadge(node.type, 'fx-inspector-origin'),
      ),
    ),
  ]
  if (info.isTrigger) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '触发器节点只声明入口，不产生 step 事件；运行时不会把它当步骤执行。',
      }),
    )
    if (historyTriggerMatches(node, hist.run)) {
      children.push(historyValueBlock('触发信息', hist.run.trigger))
    } else {
      children.push(h('div', { class: 'fx-history-note', text: '这次运行没有经过这个触发器。' }))
    }
  } else if (info.state === 'unmapped') {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '这次运行缺少节点定位信息（旧版本记录），无法判断该节点是否执行；可在步骤时间线里查看每一步的实际输入输出。',
      }),
    )
  } else if (info.isLoop) {
    children.push(...renderHistoryLoopInspector(node, info))
  } else if (info.visibleSteps.length > 0) {
    const current =
      hist.currentStepIndex !== null &&
      hist.steps[hist.currentStepIndex]?.graphNodeId === node.id
        ? hist.steps[hist.currentStepIndex]
        : info.visibleSteps.at(-1)
    if (info.visibleSteps.length > 1) {
      children.push(
        h(
          'div',
          { class: 'fx-field' },
          h('div', { class: 'fx-field-label' }, h('span', { text: '执行记录' })),
          h(
            'select',
            { class: 'fx-input', 'data-history-occurrence': '' },
            info.visibleSteps.map((step, index) =>
              h(
                'option',
                { value: String(step.index), selected: step.index === current?.index },
                `第 ${index + 1} 次 · call #${step.callIndex} · ${STATUS_LABELS[step.status] || step.status}`,
              ),
            ),
          ),
        ),
      )
    }
    children.push(
      ...renderHistoryStepDetailSections(current, hist.steps[current.index - 1] || null, nodes),
    )
  } else if (info.hiddenSteps.length > 0) {
    children.push(
      h('div', { class: 'fx-history-note', text: '尚未播放到该节点。继续播放或点「下一步」查看执行详情。' }),
    )
  } else {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '在这次运行里没有执行该节点（可能走了其它分支，或运行在到达它之前就结束了）。',
      }),
    )
  }
  children.push(historyConfigDetails(node))
  return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-inspector' }, children))
}

function renderHistoryStepInspector(step) {
  const hist = state.history
  const nodes = historyGraphNodes()
  return h(
    'div',
    { class: 'fx-side-scroll' },
    h(
      'div',
      { class: 'fx-inspector' },
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn',
        'data-action': 'history-back',
        text: '← 返回运行概览',
      }),
      h(
        'div',
        { class: 'fx-inspector-head' },
        renderNodeIcon(step.nodeType, 'fx-inspector-icon'),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          h(
            'div',
            { class: 'fx-inspector-title-row' },
            h('div', { class: 'fx-inspector-title', text: stepNodeTitle(step, nodes) }),
            h('span', {
              class: `fx-history-pill fx-hstate-${step.status}`,
              text: STATUS_LABELS[step.status] || step.status,
            }),
          ),
          h('div', { class: 'fx-inspector-type', text: `${step.nodeType} · call #${step.callIndex}` }),
          step.graphNodeId
            ? h('div', {
                class: 'fx-inspector-type',
                text: `graph node: ${step.graphNodeId}（当前画布上找不到该节点）`,
              })
            : null,
        ),
      ),
      ...renderHistoryStepDetailSections(step, hist.steps[step.index - 1] || null, nodes),
    ),
  )
}

function renderHistorySidebar() {
  const hist = state.history
  if (hist.loading && !hist.run) {
    return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-palette-empty', text: '加载中…' }))
  }
  if (!hist.run) {
    return h(
      'div',
      { class: 'fx-side-scroll' },
      h('div', { class: 'fx-palette-empty', text: hist.error || '没有运行数据。' }),
    )
  }
  if (hist.selectedNodeId) {
    const node = historyNodeById(hist.selectedNodeId)
    if (node) return renderHistoryNodeInspector(node)
  }
  if (hist.currentStepIndex !== null) {
    const step = hist.steps[hist.currentStepIndex]
    if (step) return renderHistoryStepInspector(step)
  }
  return renderHistoryOverviewSidebar()
}

function renderHistoryEditor() {
  if (!rootEl) return
  const wasScrolled = rootEl.querySelector('[data-sidebar]')?.scrollTop || 0
  rootEl.replaceChildren(
    renderHistoryTopbar(),
    h(
      'div',
      { class: 'fx-main' },
      renderHistoryCanvasArea(),
      h(
        'aside',
        { class: 'fx-sidebar fx-history-sidebar' },
        h(
          'div',
          {
            'data-sidebar': '',
            class: 'fx-sidebar-inner',
            style: { display: 'flex', flexDirection: 'column', minHeight: '0', height: '100%' },
          },
          renderHistorySidebar(),
        ),
      ),
    ),
  )
  applyTransform()
  const sidebar = rootEl.querySelector('[data-sidebar]')
  if (sidebar) sidebar.scrollTop = wasScrolled
  updateToolState()
  updateLive()
  requestAnimationFrame(() => {
    if (state.fitPending) {
      fitView()
      state.fitPending = false
    }
    drawEdges()
  })
}

// The editor node inspector shows the selected node's latest run context, so
// the previous-step context is visible without opening the history canvas.
function renderLatestRunContext(node) {
  const run = state.latestRun
  if (!run) return null
  const events = state.latestEvents || []
  const steps = normalizeHistorySteps(events, run.status)
  const mapped = steps.some((step) => step.graphNodeId)
  const nodes = state.draft?.nodes || []
  const occurrences = steps.filter((step) => step.graphNodeId === node.id)
  const children = [
    h(
      'div',
      { class: 'fx-node-run-context-head' },
      h('span', { class: 'fx-node-run-context-title', text: '最近运行 · 节点上下文' }),
      h('span', {
        class: `fx-badge ${run.status}`,
        text: STATUS_LABELS[run.status] || run.status,
      }),
      h('div', { class: 'fx-run-head-spacer' }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm',
        'data-action': 'open-history',
        'data-run-id': run.runId,
        title: '在画布中查看这次运行',
        text: '历史画板 ↗',
      }),
    ),
  ]
  if (!mapped && events.length > 0) {
    children.push(
      h('div', {
        class: 'fx-history-note',
        text: '这次运行没有节点级定位信息（旧版本记录或 TS 工作流），可在运行历史里按步骤查看。',
      }),
    )
    return h('div', { class: 'fx-node-run-context', 'data-node-run-context': '' }, children)
  }
  if (occurrences.length === 0) {
    children.push(
      h('div', {
        class: 'fx-node-run-context-empty',
        text: '最近这次运行尚未执行到此节点。',
      }),
    )
    return h('div', { class: 'fx-node-run-context', 'data-node-run-context': '' }, children)
  }
  const step = occurrences.at(-1)
  const previous = steps[step.index - 1] || null
  children.push(
    h(
      'div',
      { class: 'fx-node-run-context-meta' },
      h('span', {
        class: `fx-badge ${step.status}`,
        text: STATUS_LABELS[step.status] || step.status,
      }),
      h('span', {
        class: 'fx-small fx-muted',
        text: [
          `call #${step.callIndex}`,
          step.loops?.length ? historyLoopLabel(step, nodes, true) : '',
          step.durationMs != null ? formatDuration(step.durationMs) : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }),
    ),
  )
  if (step.input !== undefined) {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label', text: '输入' }),
        h('pre', { class: 'fx-run-output fx-node-run-context-pre', text: pretty(step.input) }),
      ),
    )
  }
  if (step.status === 'completed') {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label', text: '输出' }),
        h('pre', {
          class: 'fx-run-output fx-node-run-context-pre',
          text: step.output === undefined ? '—' : pretty(step.output),
        }),
      ),
    )
  } else if (step.status === 'failed') {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label fx-danger-text', text: '错误' }),
        h('pre', {
          class: 'fx-run-output fx-node-run-context-pre',
          text: pretty(step.error || {}),
        }),
      ),
    )
  }
  if (previous) {
    children.push(
      h(
        'div',
        { class: 'fx-node-run-context-block' },
        h('div', { class: 'fx-node-run-context-label', text: '上一步' }),
        h(
          'div',
          { class: 'fx-node-run-context-prev' },
          h('span', {
            class: 'fx-node-run-context-prev-title',
            text: `${stepNodeTitle(previous, nodes)} · call #${previous.callIndex}`,
          }),
          h('span', {
            class: 'fx-node-run-context-prev-text',
            text: historyStepOutcomeText(previous) || '（无输出）',
          }),
        ),
        h('div', {
          class: 'fx-history-note',
          text: '节点输入里的模板变量已按上一步 / 前置节点的实际输出解析。',
        }),
      ),
    )
  }
  return h('div', { class: 'fx-node-run-context', 'data-node-run-context': '' }, children)
}

function refreshEditorNodeContext() {
  if (!rootEl || state.history.open) return
  const node = selectedNode()
  if (!node) return
  const slot = rootEl.querySelector('[data-node-run-context-slot]')
  if (!slot) return
  const content = renderLatestRunContext(node)
  if (content) setChildren(slot, content)
  else slot.replaceChildren()
}

// ---------------------------------------------------------------------------
// Mutations: add/delete/save/run/resume/cancel
// ---------------------------------------------------------------------------

function insertionPosition(fromId, downstream, anchor) {
  const source = nodeById(fromId)
  const left = source.position.x + (source.type.startsWith('trigger.') ? 226 : 264)
  const right = downstream.position.x
  if (right < left) return defaultPosition({ x: left + 96, y: anchor.y - 85 })

  // Open one column only after the user chooses a step. Keep existing rows aligned.
  const gap = 80
  const shift = Math.max(0, left + 264 + gap * 2 - right)
  if (shift) {
    for (const node of state.draft.nodes) {
      if (node.position.x >= right) node.position.x += shift
    }
  }
  return defaultPosition({
    x: (left + right + shift - 264) / 2,
    y: (anchor.y - 85 + downstream.position.y) / 2,
  })
}

function defaultPosition(preferred) {
  const canvas = canvasEl()
  const nodes = state.draft?.nodes || []
  let cx = 470
  let cy = 330
  if (canvas && canvas.clientWidth > 0) {
    cx = (canvas.clientWidth / 2 - state.panX) / state.zoom - 132
    cy = (canvas.clientHeight / 2 - state.panY) / state.zoom - 50
  }
  const cards = [...(worldEl()?.querySelectorAll('.fx-node') || [])].map((card) => {
    const { x, y } = nodeById(card.dataset.nodeId).position
    return { left: x, right: x + card.offsetWidth, top: y, bottom: y + card.offsetHeight }
  })
  // Find the closest open position without covering existing handles.
  const free = (x, y) => cards.every((card) =>
    x + 300 < card.left || x > card.right + 36 ||
    y + 230 < card.top || y > card.bottom + 30)
  if (preferred) {
    const x = Math.round(preferred.x)
    let y = Math.round(preferred.y)
    for (let i = 1; !free(x, y); i++) {
      y = Math.round(preferred.y) + Math.ceil(i / 2) * 240 * (i % 2 ? 1 : -1)
    }
    if (canvas && (x * state.zoom + state.panX < 16 || (x + 310) * state.zoom + state.panX > canvas.clientWidth ||
      y * state.zoom + state.panY < 16 || (y + 200) * state.zoom + state.panY > canvas.clientHeight - 60)) {
      state.fitPending = true
    }
    return { x, y }
  }
  const candidates = []
  for (let row = -3; row <= 3; row++) {
    for (let col = -3; col <= 3; col++) {
      const x = Math.round(cx + col * 160)
      const y = Math.round(cy + row * 115)
      if (canvas && (x * state.zoom + state.panX < 16 || (x + 264) * state.zoom + state.panX > canvas.clientWidth - 16 ||
        y * state.zoom + state.panY < 16 || (y + 180) * state.zoom + state.panY > canvas.clientHeight - 60)) continue
      if (free(x, y)) candidates.push({ x, y })
    }
  }
  const distance = (p) => Math.hypot(p.x - cx, p.y - cy)
  if (candidates.length) return candidates.sort((a, b) => distance(a) - distance(b))[0]
  if (nodes.length) {
    state.fitPending = true
    return { x: Math.max(...nodes.map((n) => n.position.x)) + 320, y: Math.round(cy) }
  }
  return { x: Math.round(cx), y: Math.round(cy) }
}

function openNextStep(fromId, fromPort, position, anchor) {
  const from = nodeById(fromId)
  if (!from || state.history.open || rootEl.querySelector('.fx-step-picker')) return
  const previous = edgeFrom(fromId, fromPort)
  const sharedEntry = from.type.startsWith('trigger.') && otherTriggerEntry(fromId)
  if (!previous && sharedEntry) {
    showToast('其他触发器已指定首步骤，请拖线到同一入口。', 'error')
    return
  }
  const heading = previous ? '插入一步' : '选择下一步'
  const branch = { true: '是', false: '否', body: '循环体', done: '完成' }[fromPort] || '出口'
  const dialog = h('dialog', { class: 'fx-step-picker', 'aria-label': heading })
  const dismiss = () => {
    dialog.close?.()
    dialog.remove()
  }
  const list = h('div', { class: 'fx-step-options' })
  const search = h('input', {
    type: 'search', class: 'fx-search', placeholder: '搜索节点或插件', 'aria-label': '搜索下一步',
  })
  const choices = paletteEntries().filter((entry) => entry.kind === 'node')
  const renderChoices = () => {
    const query = search.value.trim().toLowerCase()
    const matches = choices.filter((entry) =>
      [entry.type, entry.title, entry.plugin, entry.description].some((text) => text.toLowerCase().includes(query)))
    const rows = matches.map((entry) => h('button', {
      class: 'fx-step-option', type: 'button', 'data-next-type': entry.type,
      onclick: () => {
        dismiss()
        addNode(entry.type, { fromId, fromPort, position, anchor })
      },
    },
    renderNodeIcon(entry.type, 'fx-palette-icon'),
    h('div', { class: 'fx-palette-body' },
      h('div', { class: 'fx-palette-title', text: entry.title }),
      originBadge(entry.type, 'fx-palette-origin'),
      previous && entry.type === 'flow.if' && h('div', { class: 'fx-palette-desc', text: '是、否两路都接回原下游' }),
      previous && isLoopNodeType(entry.type) && h('div', { class: 'fx-palette-desc', text: '完成后接回原下游，需另接循环体' }),
    ),
    h('span', { class: 'fx-step-type', text: entry.type }),
    ))
    list.replaceChildren(...(rows.length ? rows : [h('div', {
      class: 'fx-palette-empty', text: '没有匹配的步骤节点',
    })]))
  }
  search.addEventListener('input', renderChoices)
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) list.querySelector('button')?.click()
  })
  dialog.append(
    h('div', { class: 'fx-side-title-row' },
      h('h2', { class: 'fx-side-title', text: heading }),
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm', type: 'button', text: '取消', onclick: dismiss }),
    ),
    h('div', { class: 'fx-step-source', text: `${nodeDisplayTitle(from)} · ${branch}` }),
  )
  if (previous) {
    const downstream = nodeDisplayTitle(nodeById(previous.to))
    dialog.append(h('div', { class: 'fx-step-notice',
      text: sharedEntry ? `所有已连接的触发器将经过新步骤，再进入「${downstream}」。`
        : `新步骤会自动接回「${downstream}」。` }))
  }
  dialog.append(search, list)
  renderChoices()
  dialog.addEventListener('cancel', dismiss)
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) dismiss()
  })
  rootEl.append(dialog)
  if (dialog.showModal) dialog.showModal()
  else dialog.setAttribute('open', '')
  search.focus()
}

function addNode(type, next) {
  if (!state.draft) return
  const trigger = triggerMetaFor(type)
  const nodeMeta = nodeMetaFor(type)
  const info = trigger || nodeMeta
  if (!info) {
    showToast(`未知节点类型：${type}`, 'error')
    return
  }
  const schema = trigger ? trigger.configSchema : nodeMeta.inputSchema
  const config = defaultConfigFromSchema(schema)
  if (type === 'flow.loop' && config.count === undefined) {
    config.count = 3
  }
  if (type === 'flow.foreach' && (config.items === undefined || config.items === '')) {
    config.items = []
  }
  if (type === 'flow.if' && config.operator === undefined) config.operator = 'truthy'
  const node = {
    id: uniqueNodeId(type),
    type,
    title: info.title || type,
    description: info.description || '',
    config,
  }
  const previous = next && edgeFrom(next.fromId, next.fromPort)
  const downstream = previous && nodeById(previous.to)
  const sharedEntry = downstream && nodeById(next.fromId)?.type.startsWith('trigger.')
  if (next && !sharedEntry) {
    const problem = validateNewEdge(next.fromId, node, next.fromPort)
    if (problem) return showToast(problem, 'error')
  }
  node.position = downstream && next.anchor
    ? insertionPosition(next.fromId, downstream, next.anchor)
    : defaultPosition(next?.position)
  if (next) {
    state.fitPending = true
    state.fitOnPanelClose = true
  }
  state.draft.nodes.push(node)
  if (sharedEntry) {
    // All connected triggers must still agree on the entry. Keep step back-edges intact.
    for (const edge of state.draft.edges) {
      if (nodeById(edge.from)?.type.startsWith('trigger.')) edge.to = node.id
    }
  } else if (next) {
    connectOutput(next.fromId, node.id, next.fromPort)
  }
  if (downstream) {
    const ports = type === 'flow.if' ? ['true', 'false'] : isLoopNodeType(type) ? ['done'] : [undefined]
    for (const port of ports) connectOutput(node.id, downstream.id, port)
  }
  state.paletteOpen = false
  state.selectedNodeId = node.id
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.dirty = true
  renderEditor()
  if (downstream && isLoopNodeType(type)) showToast('已接回原下游，请连接循环体后再保存。')
  if (!next) showToast(`已添加「${node.title}」，可拖右侧端口连接下一步`)
}

function deleteSelectedNode() {
  const node = selectedNode()
  if (!node || !state.draft) return
  state.draft.nodes = state.draft.nodes.filter((item) => item.id !== node.id)
  state.draft.edges = state.draft.edges.filter((edge) => edge.from !== node.id && edge.to !== node.id)
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.dirty = true
  renderEditor()
  showToast('已删除节点及相连的连线')
}

function deleteEdge(edge) {
  if (!edge || !state.draft) return
  state.draft.edges = state.draft.edges.filter((item) => item.id !== edge.id)
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.dirty = true
  renderEditor()
  showToast('已删除连线')
}

function nodeById(id) {
  return state.draft?.nodes.find((node) => node.id === id) || null
}

function effectiveEdgePort(edge) {
  if (edge.fromPort !== undefined) return edge.fromPort
  const source = activeGraph()?.nodes.find((node) => node.id === edge.from)
  return source?.type === 'flow.if' ? 'true' : undefined
}

function otherTriggerEntry(fromId) {
  return state.draft.edges.find((edge) =>
    edge.from !== fromId && nodeById(edge.from)?.type.startsWith('trigger.'))?.to
}

function validateNewEdge(fromId, to, fromPort) {
  const from = nodeById(fromId)
  if (!from || !to) return '节点不存在'
  if (fromId === to.id) return '不能连接到节点自身'
  if (to.type.startsWith('trigger.')) return '触发器节点没有输入端口'

  if (from.type.startsWith('trigger.')) {
    const entry = otherTriggerEntry(fromId)
    if (entry && entry !== to.id) {
      return '所有触发器的连线必须指向同一个第一个步骤节点'
    }
    // 入口由触发器的目标决定；循环/迭代入口本身会有 body 回边，
    // 所以这里不要求目标没有步骤入边，交给服务端做完整的可达性校验。
    return null
  }

  if (from.type === 'flow.if') {
    return fromPort === 'true' || fromPort === 'false' ? null : '请从「是」或「否」端口连线'
  }
  if (isLoopNodeType(from.type)) {
    return fromPort === 'body' || fromPort === 'done' ? null : '请从「循环体」或「完成」端口连线'
  }
  return fromPort === undefined ? null : '普通节点只有一个输出端口'
}

function edgeFrom(fromId, fromPort) {
  return state.draft.edges.find((edge) => edge.from === fromId && effectiveEdgePort(edge) === fromPort)
}

function connectOutput(fromId, toId, fromPort) {
  const previous = edgeFrom(fromId, fromPort)
  if (previous) {
    previous.to = toId
    return previous
  }
  const edge = { id: uniqueEdgeId(), from: fromId, to: toId }
  if (fromPort !== undefined) edge.fromPort = fromPort
  state.draft.edges.push(edge)
  return edge
}

function createEdge(fromId, toId, fromPort) {
  const problem = validateNewEdge(fromId, nodeById(toId), fromPort)
  if (problem) {
    showToast(problem, 'error')
    return false
  }
  if (edgeFrom(fromId, fromPort)?.to === toId) return true
  const edge = connectOutput(fromId, toId, fromPort)
  state.paletteOpen = false
  state.selectedEdgeId = edge.id
  state.selectedNodeId = null
  state.helpNodeId = null
  state.dirty = true
  renderEditor()
  return true
}

async function saveWorkflow(options = {}) {
  if (!state.workflow?.graph || !state.draft || state.busy) return false
  state.busy = 'save'
  try {
    const body = await apiRequest(`/workflows/${encodeURIComponent(state.selectedWorkflowId)}/graph`, {
      method: 'PUT',
      body: {
        title: state.workflow.title,
        description: state.workflow.description,
        nodes: state.draft.nodes,
        edges: state.draft.edges,
      },
    })
    const updated = body.workflow
    const index = state.workflows.findIndex((item) => item.id === updated.id)
    if (index >= 0) state.workflows[index] = updated
    else state.workflows.push(updated)
    state.workflow = viewWorkflow(updated)
    state.dirty = false
    if (!options.quiet) {
      state.busy = null
      renderEditor()
      showToast('已保存并重新编译', 'success')
    }
    return true
  } catch (error) {
    state.busy = null
    showToast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    if (!options.quiet) renderEditor()
    return false
  } finally {
    state.busy = null
  }
}

async function runWorkflow() {
  if (!state.workflow || state.busy) return
  try {
    if (state.dirty && state.draft) {
      const saved = await saveWorkflow({ quiet: true })
      if (!saved) return
    }
    state.busy = 'run'
    renderEditor()
    let input = {}
    try {
      input = JSON.parse(state.runInputText || '{}')
    } catch {
      showToast('手动运行输入不是有效 JSON', 'error')
      return
    }
    const result = await apiRequest('/runs', {
      method: 'POST',
      body: { definitionId: state.selectedWorkflowId, input },
    })
    state.busy = null
    state.runPanelOpen = true
    state.latestRun = {
      runId: result.runId,
      definitionId: state.selectedWorkflowId,
      status: 'running',
      trigger: { type: 'manual', source: 'http' },
      createdAt: new Date().toISOString(),
    }
    state.latestEvents = []
    state.latestEventsRunId = result.runId
    renderEditor()
    await refreshRuns({ forceDetail: true })
  } catch (error) {
    state.busy = null
    renderEditor()
    showToast(`运行失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

async function cancelLatestRun() {
  const run = state.latestRun
  if (!run) return
  try {
    await apiRequest(`/runs/${encodeURIComponent(run.runId)}/cancel`, { method: 'POST', body: { reason: 'cancelled from canvas' } })
    await refreshRuns({ forceDetail: true })
  } catch (error) {
    showToast(`取消失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

async function retryLatestRun() {
  const run = state.latestRun
  if (!run) return
  try {
    await apiRequest(`/runs/${encodeURIComponent(run.runId)}/retry`, { method: 'POST', body: {} })
    await refreshRuns({ forceDetail: true })
  } catch (error) {
    showToast(`重试失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

async function resumeLatestWait() {
  const run = state.latestRun
  const wait = run?.wait
  if (!wait) return
  let payload
  try {
    payload = JSON.parse(state.resumeText || 'null')
  } catch {
    showToast('应答内容不是有效 JSON', 'error')
    return
  }
  try {
    await apiRequest(`/waits/${encodeURIComponent(wait.waitId)}/resume`, { method: 'POST', body: { payload } })
    state.resumeText = 'true'
    await refreshRuns({ forceDetail: true })
  } catch (error) {
    showToast(`提交失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

async function createNewWorkflow() {
  if (state.busy) return
  const name = window.prompt('新工作流名称（可留空使用默认名）', '')
  if (name === null) return
  const title = name.trim() || '未命名工作流'
  const id = `workflow-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`
  const triggerType = state.triggerMeta.some((item) => item.type === 'trigger.manual') ? 'trigger.manual' : null
  const firstNode =
    state.nodeMeta.find((node) => node.name === 'bash') ||
    state.nodeMeta[0]
  const nodes = []
  if (triggerType) {
    nodes.push({
      id: 'manual',
      type: triggerType,
      title: triggerMetaFor(triggerType)?.title || '手动触发',
      description: triggerMetaFor(triggerType)?.description || '',
      config: {},
      position: { x: 100, y: 240 },
    })
  }
  if (firstNode) {
    const firstConfig = defaultConfigFromSchema(firstNode.inputSchema)
    if (firstNode.name === 'bash' && !firstConfig.command) firstConfig.command = 'echo "hello flowx"'
    nodes.push({
      id: uniqueNodeId(firstNode.name),
      type: firstNode.name,
      title: firstNode.title || firstNode.name,
      description: firstNode.description || '',
      config: firstConfig,
      position: { x: 420, y: 240 },
    })
  }
  if (nodes.length === 0) {
    showToast('没有可用节点，无法创建图形工作流', 'error')
    return
  }
  const edges = nodes.length >= 2 ? [{ id: 'edge-1', from: nodes[0].id, to: nodes[1].id }] : []
  state.busy = 'save'
  try {
    const body = await apiRequest(`/workflows/${encodeURIComponent(id)}/graph`, {
      method: 'PUT',
      body: { title, description: '通过画布新建', nodes, edges },
    })
    state.workflows.push(body.workflow)
    state.selectedWorkflowId = id
    applyWorkflow(viewWorkflow(body.workflow))
    state.busy = null
    state.runPanelOpen = false
    renderEditor()
    requestAnimationFrame(() => {
      fitView()
      state.fitPending = false
      drawEdges()
    })
    showToast('已创建工作流', 'success')
  } catch (error) {
    state.busy = null
    renderEditor()
    showToast(`创建失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

// ---------------------------------------------------------------------------
// Pointer interactions
// ---------------------------------------------------------------------------

function canvasPoint(event) {
  const canvas = canvasEl()
  const rect = canvas.getBoundingClientRect()
  return {
    px: event.clientX - rect.left,
    py: event.clientY - rect.top,
    wx: (event.clientX - rect.left - state.panX) / state.zoom,
    wy: (event.clientY - rect.top - state.panY) / state.zoom,
  }
}

// Compare in screen pixels so the snap distance stays usable at every zoom.
const INPUT_SNAP_RADIUS = 18

function inputAtPoint(clientX, clientY) {
  const hit = document.elementFromPoint?.(clientX, clientY)
  if (hit && (!canvasEl()?.contains(hit) || hit.closest('.fx-port.out, .fx-runpanel, .fx-next-step'))) return null
  let nearest = null
  let distance = INPUT_SNAP_RADIUS
  for (const port of connectState.inputs) {
    const rect = port.getBoundingClientRect()
    if (!rect.width || !rect.height) continue
    const dx = clientX - (rect.left + rect.width / 2)
    const dy = clientY - (rect.top + rect.height / 2)
    const gap = Math.hypot(dx, dy)
    if (gap > distance) continue
    distance = gap
    nearest = port
  }
  return nearest
}

function updateTempEdge(clientX, clientY) {
  const { source, fromPort, target } = connectState
  const temp = rootEl.querySelector('#fx-edge-temp')
  if (!temp) return
  const next = inputAtPoint(clientX, clientY)
  const node = next?.closest('.fx-node')
  if (target !== next) {
    target?.classList.remove('snap-target')
    next?.classList.add('snap-target')
    connectState.target = next
  }

  const start = edgePortAnchor(source, fromPort ? `out:${fromPort}` : 'out')
  const point = canvasPoint({ clientX, clientY })
  const end = next ? edgePortAnchor(node, 'in') : { x: point.wx, y: point.wy }
  temp.setAttribute('d', connectionPath(start, end))
}

function beginConnect(fromId, portEl, event) {
  if (!state.draft) return
  if (!nodeById(fromId)) return
  const rawPort = portEl.dataset.port || 'out'
  const fromPort = rawPort.startsWith('out:') ? rawPort.slice('out:'.length) : undefined
  const inputs = [...rootEl.querySelectorAll('.fx-node .fx-port.in')].filter((port) =>
    !validateNewEdge(fromId, nodeById(port.closest('.fx-node').dataset.nodeId), fromPort))
  highlightEdgePorts(null)
  rootEl.querySelector('.fx-next-step.visible')?.classList.remove('visible')
  for (const port of inputs) port.classList.add('available')
  if (state.toast) {
    state.toast = null
    renderToastOnly()
  }
  connectState = {
    fromId, fromPort, source: portEl.closest('.fx-node'), inputs, target: null,
    startX: event.clientX, startY: event.clientY,
  }
  rootEl.classList.add('is-connecting')
  portEl.classList.add('connecting')
  const temp = rootEl.querySelector('#fx-edge-temp')
  temp.setAttribute('stroke', edgeColor(fromPort))
  temp.setAttribute('d', '')
}

function clearConnection() {
  rootEl.classList.remove('is-connecting')
  for (const port of connectState.inputs) port.classList.remove('available', 'snap-target')
  rootEl.querySelector('.fx-port.connecting')?.classList.remove('connecting')
  rootEl.querySelector('#fx-edge-temp')?.setAttribute('d', '')
  connectState = null
  highlightEdgePorts(state.selectedEdgeId)
}

function endConnect(event) {
  const { fromId, fromPort, startX, startY } = connectState
  const { clientX, clientY } = event
  const cancelled = event.type === 'pointercancel'
  const port = cancelled ? null : inputAtPoint(clientX, clientY)
  clearConnection()
  if (cancelled) return
  if (port) return createEdge(fromId, port.closest('.fx-node').dataset.nodeId, fromPort)
  if (Math.hypot(clientX - startX, clientY - startY) < 5) return

  // Re-test after restoring the + buttons. Only the bare canvas opens the picker.
  const hit = document.elementFromPoint?.(clientX, clientY)
  if (!hit || (hit !== canvasEl() && hit !== worldEl())) return
  const { wx, wy } = canvasPoint(event)
  openNextStep(fromId, fromPort, { x: wx, y: wy - 85 })
}

function onDoubleClick(event) {
  if (state.history.open || !state.draft) return
  const hit = event.target.closest?.('[data-edge-id], [data-insert-edge]')
  if (!hit) return
  window.clearTimeout(pendingInsert)
  const id = hit.dataset.edgeId ?? hit.dataset.insertEdge
  const edge = state.draft.edges.find((item) => item.id === id)
  if (edge) deleteEdge(edge)
}

function onPointerDown(event) {
  if (!rootEl) return
  if (connectState || (!state.history.open && !state.draft)) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('[data-action], .fx-step-picker')) return
  if (target.closest('.fx-topbar') || target.closest('.fx-sidebar') || target.closest('.fx-runpanel') || target.closest('.fx-zoom-bar') || target.closest('.fx-fab') || target.closest('.fx-playbar')) return

  if (state.history.open) {
    if (target.closest('.fx-canvas')) {
      dragState = {
        kind: 'pan',
        startX: event.clientX,
        startY: event.clientY,
        panX: state.panX,
        panY: state.panY,
        moved: false,
      }
      state.canvasEl = canvasEl()
      if (state.canvasEl) state.canvasEl.classList.add('panning')
      if (rootEl.setPointerCapture) {
        try {
          rootEl.setPointerCapture(event.pointerId)
        } catch {
          // ignore
        }
      }
    }
    return
  }

  const portEl = target.closest('[data-port]')
  if (portEl?.dataset.port === 'in') return
  if (portEl && typeof portEl.dataset.port === 'string' && portEl.dataset.port.startsWith('out')) {
    const nodeEl = portEl.closest('.fx-node')
    if (!nodeEl) return
    event.preventDefault()
    event.stopPropagation()
    beginConnect(nodeEl.dataset.nodeId, portEl, event)
    if (rootEl.setPointerCapture) {
      try {
        rootEl.setPointerCapture(event.pointerId)
      } catch {
        // ignore
      }
    }
    return
  }
  const edgeEl = target.closest('[data-edge-id]')
  if (edgeEl) {
    event.preventDefault()
    selectEdge(edgeEl.dataset.edgeId, event.clientX)
    return
  }
  const nodeEl = target.closest('.fx-node')
  if (nodeEl) {
    const node = state.draft.nodes.find((item) => item.id === nodeEl.dataset.nodeId)
    if (!node) return
    event.preventDefault()
    dragState = {
      kind: 'node',
      node,
      nodeEl,
      startX: event.clientX,
      startY: event.clientY,
      initial: { x: node.position?.x ?? 120, y: node.position?.y ?? 220 },
      moved: false,
    }
    nodeEl.classList.add('dragging')
    if (rootEl.setPointerCapture) {
      try {
        rootEl.setPointerCapture(event.pointerId)
      } catch {
        // ignore
      }
    }
    return
  }
  if (target.closest('.fx-canvas')) {
    // clicking blank canvas clears selection; dragging pans the viewport.
    dragState = {
      kind: 'pan',
      startX: event.clientX,
      startY: event.clientY,
      panX: state.panX,
      panY: state.panY,
      moved: false,
    }
    state.canvasEl = canvasEl()
    if (state.canvasEl) state.canvasEl.classList.add('panning')
    if (rootEl.setPointerCapture) {
      try {
        rootEl.setPointerCapture(event.pointerId)
      } catch {
        // ignore
      }
    }
  }
}

function onPointerMove(event) {
  if (connectState) {
    updateTempEdge(event.clientX, event.clientY)
    return
  }
  if (!dragState) return
  if (dragState.kind === 'node') {
    const dx = (event.clientX - dragState.startX) / state.zoom
    const dy = (event.clientY - dragState.startY) / state.zoom
    if (!dragState.moved && Math.abs(event.clientX - dragState.startX) + Math.abs(event.clientY - dragState.startY) > 2) {
      dragState.moved = true
    }
    dragState.node.position = {
      x: Math.round(dragState.initial.x + dx),
      y: Math.round(dragState.initial.y + dy),
    }
    dragState.nodeEl.style.left = `${dragState.node.position.x}px`
    dragState.nodeEl.style.top = `${dragState.node.position.y}px`
    drawEdges()
  } else if (dragState.kind === 'pan') {
    const dx = event.clientX - dragState.startX
    const dy = event.clientY - dragState.startY
    if (!dragState.moved && Math.abs(dx) + Math.abs(dy) > 2) dragState.moved = true
    if (!state.history.open && dragState.moved) state.fitOnPanelClose = false
    state.panX = dragState.panX + dx
    state.panY = dragState.panY + dy
    applyTransform()
  }
}

function onPointerUp(event) {
  if (connectState) {
    endConnect(event)
    return
  }
  if (!dragState) return
  const current = dragState
  dragState = null
  if (current.kind === 'node') {
    current.nodeEl.classList.remove('dragging')
    if (current.moved) {
      state.dirty = true
      updateDirtyIndicator()
    } else if (event.type === 'pointerup') {
      selectNode(current.node.id)
      revealSelectedNode()
    }
  } else if (current.kind === 'pan') {
    if (state.canvasEl) state.canvasEl.classList.remove('panning')
    if (!current.moved) clearActiveSelection()
  }
}

function onWheel(event) {
  if (!activeGraph() || !rootEl) return
  const target = event.target
  if (!(target instanceof Element) || !target.closest('.fx-canvas')) return
  if (target.closest('.fx-runpanel') || target.closest('.fx-sidebar') || target.closest('.fx-playbar')) return
  event.preventDefault()
  const canvas = canvasEl()
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  const factor = Math.exp(-event.deltaY * 0.0012)
  setZoom(state.zoom * clamp(factor, 0.8, 1.25), px, py)
}

// ---------------------------------------------------------------------------
// Form input handling
// ---------------------------------------------------------------------------

function parseConfigInput(target, node) {
  const key = target.dataset.configKey
  const kind = target.dataset.configKind
  if (!key || !node) return
  if (!node.config || typeof node.config !== 'object') node.config = {}
  const config = node.config
  if (kind === 'boolean') {
    config[key] = Boolean(target.checked)
    const label = target.closest('.fx-check')?.querySelector('[data-check-label]')
    if (label) label.textContent = target.checked ? '是' : '否'
  } else if (kind === 'number') {
    if (target.value === '') delete config[key]
    else {
      const value = Number(target.value)
      if (Number.isFinite(value)) config[key] = value
    }
  } else if (kind === 'enum') {
    if (target.value === '') delete config[key]
    else config[key] = target.value
  } else if (kind === 'json' || kind === 'smart') {
    const errorLabel = target.parentElement?.querySelector('[data-field-error]')
    const parsed = parseSmartValue(target.value)
    if (parsed.remove) {
      delete config[key]
      target.classList.remove('invalid')
      if (errorLabel) errorLabel.textContent = ''
    } else if ('error' in parsed) {
      target.classList.add('invalid')
      if (errorLabel) {
        errorLabel.textContent = `请输入 {{node.path}} 模板或有效 JSON：${parsed.error instanceof Error ? parsed.error.message : String(parsed.error)}`
      }
      return
    } else {
      config[key] = parsed.value
      target.classList.remove('invalid')
      if (errorLabel) errorLabel.textContent = ''
    }
  } else {
    config[key] = target.value
  }
  state.dirty = true
  refreshNodeCard(node.id)
  updateDirtyIndicator()
}

function onInput(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.matches('[data-palette-search]')) {
    state.paletteQuery = target.value || ''
    renderPaletteListOnly()
    return
  }
  if (target.matches('[data-resume-input]')) {
    state.resumeText = target.value
    return
  }
  if (target.matches('[data-run-input]')) {
    state.runInputText = target.value
    return
  }
  const node = selectedNode()
  if (!node) return
  if (target.matches('[data-node-title]')) {
    node.title = target.value
    state.dirty = true
    refreshNodeCard(node.id)
    updateDirtyIndicator()
    return
  }
  if (target.matches('[data-config-key]')) {
    parseConfigInput(target, node)
    return
  }
  if (target.matches('[data-config-json]')) {
    const errorLabel = target.parentElement?.querySelector('[data-field-error]')
    try {
      const parsed = JSON.parse(target.value || '{}')
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('config 必须是一个 JSON 对象')
      }
      node.config = parsed
      target.classList.remove('invalid')
      if (errorLabel) errorLabel.textContent = ''
      state.dirty = true
      refreshNodeCard(node.id)
      updateDirtyIndicator()
    } catch (error) {
      target.classList.add('invalid')
      if (errorLabel) errorLabel.textContent = `JSON 无效：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

function onChange(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.matches('[data-workflow-select]')) {
    void selectWorkflow(target.value)
    return
  }
  if (target.matches('[data-history-run-select]')) {
    void switchHistoryRun(target.value)
    return
  }
  if (target.matches('[data-history-occurrence]')) {
    historySelectStep(Number(target.value))
    return
  }
  if (target.matches('[data-history-speed]')) {
    const speed = Number(target.value)
    state.history.speed = Number.isFinite(speed) && speed > 0 ? speed : 1
    if (state.history.playing) scheduleHistoryTick()
    return
  }
  if (target.matches('[data-config-key]')) {
    const node = selectedNode()
    if (!node) return
    parseConfigInput(target, node)
  }
}

// ---------------------------------------------------------------------------
// Click actions
// ---------------------------------------------------------------------------

function updateToolState() {
  const canvas = canvasEl()
  if (canvas) canvas.classList.toggle('hand-mode', state.tool === 'hand')
  const hand = rootEl && rootEl.querySelector('[data-hand]')
  if (hand) hand.classList.toggle('active', state.tool === 'hand')
}

async function onClick(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  const actionEl = target.closest('[data-action]')
  if (!actionEl) return
  const action = actionEl.dataset.action
  if (action === 'open-history') {
    void openHistory(actionEl.dataset.runId || null)
  } else if (action === 'close-history') {
    closeHistory()
  } else if (action === 'refresh-history') {
    await refreshHistoryDetail()
  } else if (action === 'history-select-step') {
    historySelectStep(Number(actionEl.dataset.stepIndex))
  } else if (action === 'history-select-node') {
    selectHistoryNode(actionEl.dataset.nodeId)
  } else if (action === 'history-back') {
    historyClearSelection()
  } else if (action === 'history-overview') {
    historyShowOverview()
  } else if (action === 'history-play') {
    historyTogglePlay()
  } else if (action === 'history-prev') {
    historyPrev()
  } else if (action === 'history-next') {
    historyNext()
  } else if (action === 'save') {
    void saveWorkflow()
  } else if (action === 'run') {
    void runWorkflow()
  } else if (action === 'new-workflow') {
    void createNewWorkflow()
  } else if (action === 'next-step') {
    const card = actionEl.closest('.fx-node')
    const fromPort = actionEl.dataset.fromPort
    const anchor = edgePortAnchor(card, fromPort ? `out:${fromPort}` : 'out')
    openNextStep(card.dataset.nodeId, fromPort, { x: anchor.x + 96, y: anchor.y - 85 })
  } else if (action === 'insert-step') {
    const insert = () => {
      if (!actionEl.isConnected || state.history.open) return
      const edge = state.draft.edges.find((item) => item.id === actionEl.dataset.insertEdge)
      if (!edge) return
      const fromPort = effectiveEdgePort(edge)
      const card = [...worldEl().querySelectorAll('.fx-node')].find((el) => el.dataset.nodeId === edge.from)
      const anchor = edgePortAnchor(card, fromPort ? `out:${fromPort}` : 'out')
      openNextStep(edge.from, fromPort, undefined, anchor)
    }
    // On short edges the button can cover the whole segment. Reserve double-click for deletion.
    window.clearTimeout(pendingInsert)
    if (!event.detail) insert()
    else if (event.detail === 1) pendingInsert = window.setTimeout(insert, 260)
  } else if (action === 'add-node') {
    addNode(actionEl.dataset.type)
  } else if (action === 'add-node-focus') {
    if (state.paletteOpen) return clearSelection()
    state.selectedNodeId = null
    state.selectedEdgeId = null
    state.helpNodeId = null
    state.paletteOpen = true
    state.paletteQuery = ''
    updateSelectionClasses()
    renderSidebarOnly()
    const search = rootEl.querySelector('[data-palette-search]')
    if (search) search.focus()
  } else if (action === 'toggle-help') {
    const id = state.selectedNodeId
    if (!id) return
    state.helpNodeId = state.helpNodeId === id ? null : id
    renderSidebarOnly()
  } else if (action === 'zoom-in') {
    zoomBy(1.18)
  } else if (action === 'zoom-out') {
    zoomBy(1 / 1.18)
  } else if (action === 'fit') {
    fitView()
  } else if (action === 'toggle-hand') {
    state.tool = state.tool === 'hand' ? 'select' : 'hand'
    updateToolState()
  } else if (action === 'toggle-runpanel') {
    state.runPanelOpen = !state.runPanelOpen
    replaceRunPanel()
  } else if (action === 'refresh-runs') {
    await refreshRuns({ forceDetail: true })
  } else if (action === 'cancel-run') {
    await cancelLatestRun()
  } else if (action === 'retry-run') {
    await retryLatestRun()
  } else if (action === 'resume-wait') {
    await resumeLatestWait()
  } else if (action === 'delete-node') {
    deleteSelectedNode()
  } else if (action === 'delete-edge') {
    deleteEdge(selectedEdge())
  } else if (action === 'back') {
    clearSelection()
  } else if (action === 'reload') {
    void loadAll()
  }
}

// ---------------------------------------------------------------------------
// View lifecycle
// ---------------------------------------------------------------------------

function onEditorKeyDown(event) {
  if (event.key !== 'Escape' || event.isComposing || state.history.open ||
    !rootEl?.isConnected || rootEl.querySelector('dialog[open]')) return
  window.clearTimeout(pendingInsert)
  if (connectState) clearConnection()
  else clearSelection()
}

function createView() {
  if (rootEl) return rootEl
  rootEl = h('div', { class: 'fx-editor' })
  rootEl.addEventListener('pointerdown', onPointerDown)
  rootEl.addEventListener('click', onClick)
  rootEl.addEventListener('dblclick', onDoubleClick)
  rootEl.addEventListener('pointerover', onEdgeHover)
  rootEl.addEventListener('pointerout', onEdgeHover)
  rootEl.addEventListener('input', onInput)
  rootEl.addEventListener('change', onChange)
  rootEl.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', onEditorKeyDown)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  renderEditor()
  void loadAll()
  connectEvents()
  pollTimer = window.setInterval(() => {
    if (!document.hidden) void refreshRuns({ silent: true })
  }, POLL_MS)
  return rootEl
}

export function apply(ctx) {
  ctx.effect(() => () => {
    window.clearTimeout(pendingInsert)
    if (pollTimer !== null) window.clearInterval(pollTimer)
    pollTimer = null
    if (runRefreshTimer !== null) window.clearTimeout(runRefreshTimer)
    runRefreshTimer = null
    if (historyPlayTimer !== null) window.clearTimeout(historyPlayTimer)
    historyPlayTimer = null
    state.history.playing = false
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastTimer = null
    if (eventSource !== null) eventSource.close()
    eventSource = null
    if (rootEl) {
      rootEl.removeEventListener('pointerdown', onPointerDown)
      rootEl.removeEventListener('click', onClick)
      rootEl.removeEventListener('dblclick', onDoubleClick)
      rootEl.removeEventListener('pointerover', onEdgeHover)
      rootEl.removeEventListener('pointerout', onEdgeHover)
      rootEl.removeEventListener('input', onInput)
      rootEl.removeEventListener('change', onChange)
      rootEl.removeEventListener('wheel', onWheel)
      rootEl.replaceChildren()
    }
    window.removeEventListener('keydown', onEditorKeyDown)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    dragState = null
    connectState = null
  })
  ctx.slots.register('main', () => createView())
}
