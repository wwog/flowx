export const inject = ['slots']

const NODE_STYLES = {
  'trigger.schedule': { icon: '◷', color: '#f5b24a', bg: 'rgba(245,166,35,.15)' },
  'trigger.manual': { icon: '⚡', color: '#f5b24a', bg: 'rgba(245,166,35,.15)' },
  'human.confirm': { icon: '✓', color: '#f6c06b', bg: 'rgba(246,173,60,.15)' },
  'workflow.call': { icon: '🧩', color: '#a58bff', bg: 'rgba(139,108,255,.16)' },
  'flow.if': { icon: '⑂', color: '#f5b24a', bg: 'rgba(245,166,35,.15)' },
  'flow.foreach': { icon: '⇉', color: '#6fd3c7', bg: 'rgba(111,211,199,.14)' },
  'flow.loop': { icon: '↻', color: '#7fb1ff', bg: 'rgba(76,125,255,.16)' },
  bash: { icon: '›_', color: '#c1d16e', bg: 'rgba(193,209,110,.14)' },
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

function styleFor(type) {
  return NODE_STYLES[type] || { icon: '⚙', color: '#b4b9c8', bg: 'rgba(164,170,188,.14)' }
}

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
}

let rootEl = null
let eventSource = null
let pollTimer = null
let runRefreshTimer = null
let toastTimer = null
let dragState = null
let connectState = null

function selectedNode() {
  return state.draft?.nodes.find((node) => node.id === state.selectedNodeId) || null
}

function selectedEdge() {
  return state.draft?.edges.find((edge) => edge.id === state.selectedEdgeId) || null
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
    state.runs = runs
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
      { class: 'fx-brand' },
      h('span', { class: 'fx-brand-mark', text: '✦' }),
      h('span', { text: 'flowx' }),
      h('span', { class: 'fx-brand-sub', text: 'FLOW STUDIO' }),
    ),
    h('div', { class: 'fx-top-divider' }),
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

function renderNodeCard(node) {
  const style = styleFor(node.type)
  const meta = nodeMetaFor(node.type)
  const isTrigger = node.type.startsWith('trigger.')
  const effectLabel = isTrigger ? '触发器' : EFFECT_LABELS[meta?.effect] || ''
  const icon = h('div', {
    class: 'fx-node-icon',
    text: style.icon,
    style: { color: style.color, background: style.bg },
  })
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
        : [{ port: 'out', edgePort: undefined, label: '', title: '从这里拖线到下一个节点' }]
  const isControl = node.type === 'flow.if' || isLoopNodeType(node.type)
  const card = h(
    'div',
    {
      class: `fx-node${isTrigger ? ' trigger-node' : ''}${isControl ? ' control-node' : ''}${node.id === state.selectedNodeId ? ' selected' : ''}`,
      'data-node-id': node.id,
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
    nodeDisplayDescription(node)
      ? h('div', { class: 'fx-node-desc', text: nodeDisplayDescription(node) })
      : null,
    h('div', { class: 'fx-node-config', text: configSummary(node) }),
  )
  if (!isTrigger) card.appendChild(h('div', { class: 'fx-port in', 'data-port': 'in', title: '输入端口' }))
  outputPorts.forEach((output, index) => {
    const top = outputPorts.length > 1 ? (index === 0 ? '36%' : '68%') : '50%'
    card.appendChild(
      h('div', {
        class: 'fx-port out',
        'data-port': output.port,
        title: output.title,
        style: { top },
      }),
    )
    if (output.label) {
      card.appendChild(
        h('span', {
          class: 'fx-port-label',
          text: output.label,
          style: { top },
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
    for (const node of draft.nodes) world.appendChild(renderNodeCard(node))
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
      h(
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
      ),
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

function renderEditor() {
  if (!rootEl) return
  const wasScrolled = rootEl.querySelector('[data-sidebar]')?.scrollTop || 0
  rootEl.replaceChildren(
    renderTopbar(),
    h(
      'div',
      { class: 'fx-main' },
      renderCanvasArea(),
      h('aside', { class: 'fx-sidebar' }, h('div', { 'data-sidebar': '', class: 'fx-sidebar-inner', style: { display: 'flex', flexDirection: 'column', minHeight: '0', height: '100%' } }, renderSidebar())),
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
  if (world) world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`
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
  state.zoom = zoom
  state.panX = px - worldX * zoom
  state.panY = py - worldY * zoom
  applyTransform()
}

function zoomBy(factor) {
  setZoom(state.zoom * factor)
}

function fitView() {
  const canvas = canvasEl()
  if (!canvas || !state.draft || state.draft.nodes.length === 0) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 10 || height < 10) return
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const nodeEls = new Map([...rootEl.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  for (const node of state.draft.nodes) {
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
  const paddingX = Math.max(70, Math.min(160, width * 0.11))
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
  if (config) config.textContent = configSummary(node)
}

function drawEdges() {
  const svg = rootEl && rootEl.querySelector('[data-edges]')
  const world = worldEl()
  if (!svg || !world) return
  const nodeEls = new Map([...world.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  const parts = [
    '<defs>',
    '<linearGradient id="fx-edge-gradient" x1="0" y1="0" x2="1" y2="0">',
    '<stop offset="0%" stop-color="#6f6ab5"/><stop offset="55%" stop-color="#9a7d9a"/><stop offset="100%" stop-color="#d9a45e"/>',
    '</linearGradient>',
    '</defs>',
  ]
  for (const edge of state.draft?.edges || []) {
    const source = nodeEls.get(edge.from)
    const target = nodeEls.get(edge.to)
    if (!source || !target) continue
    const sourcePort = edgePortAnchor(source, edge.fromPort ? `out:${edge.fromPort}` : 'out') || {
      x: source.offsetLeft + source.offsetWidth,
      y: source.offsetTop + source.offsetHeight / 2,
    }
    const targetPort = edgePortAnchor(target, 'in') || {
      x: target.offsetLeft,
      y: target.offsetTop + target.offsetHeight / 2,
    }
    const sx = sourcePort.x
    const sy = sourcePort.y
    const tx = targetPort.x
    const ty = targetPort.y
    const offset = Math.max(46, Math.abs(tx - sx) * 0.45)
    const d = `M ${sx} ${sy} C ${sx + offset} ${sy}, ${tx - offset} ${ty}, ${tx} ${ty}`
    const selected = edge.id === state.selectedEdgeId
    if (selected) parts.push(`<path class="fx-edge-glow" d="${d}"></path>`)
    parts.push(
      `<path class="fx-edge-line${selected ? ' selected' : ''}" data-edge-line="${escapeAttr(edge.id)}" d="${d}"${selected ? '' : ' stroke="url(#fx-edge-gradient)"'}></path>`,
    )
    parts.push(`<path class="fx-edge-hit" data-edge-id="${escapeAttr(edge.id)}" d="${d}"></path>`)
  }
  parts.push('<path id="fx-edge-temp" class="fx-edge-temp" d=""></path>')
  svg.innerHTML = parts.join('')
}

function edgePortAnchor(nodeEl, portName) {
  const port = [...nodeEl.querySelectorAll('.fx-port')].find((element) => element.dataset.port === portName)
  if (!port) return null
  return {
    x: nodeEl.offsetLeft + port.offsetLeft + port.offsetWidth / 2,
    y: nodeEl.offsetTop + port.offsetTop + port.offsetHeight / 2,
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
  const style = styleFor(entry.type)
  const kindText = entry.kind === 'trigger' ? '触发器' : EFFECT_LABELS[entry.effect] || '节点'
  return h(
    'div',
    { class: 'fx-palette-card', 'data-palette-card': entry.type },
    h('div', {
      class: 'fx-palette-icon',
      text: style.icon,
      style: { color: style.color, background: style.bg },
    }),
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
      ),
      h('div', { class: 'fx-side-hint', text: '点 + 添加节点，拖动右侧端口连接。条件判断有「是 / 否」两个输出，迭代 / 循环有「循环体 / 完成」两个输出；普通节点最多一个输出，允许多条线汇合。节点标出 [built-in] 和插件名，详细说明点标题旁的 ? 查看。' }),
      h('input', {
        class: 'fx-search',
        type: 'search',
        placeholder: '搜索节点，例如 定时、HTTP、日志…',
        'data-palette-search': '',
        value: state.paletteQuery,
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
  const style = styleFor(node.type)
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
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn', 'data-action': 'back', text: '← 返回节点列表' }),
      h(
        'div',
        { class: 'fx-inspector-head' },
        h('div', {
          class: 'fx-inspector-icon',
          text: style.icon,
          style: { color: style.color, background: style.bg },
        }),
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
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn', 'data-action': 'back', text: '← 返回节点列表' }),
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
      h('div', { class: 'fx-inspector-note', text: '连线表示执行顺序：从输出端口连到下一个节点的输入端口。普通节点最多一个出边；条件判断和循环各有两路分支；多条线可以汇合到同一个节点。' }),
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

function renderSidebarOnly() {
  const sidebar = rootEl && rootEl.querySelector('[data-sidebar]')
  if (sidebar) setChildren(sidebar, renderSidebar())
}

function clearSelection() {
  if (state.selectedNodeId === null && state.selectedEdgeId === null) return
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  updateSelectionClasses()
  drawEdges()
  renderSidebarOnly()
}

function updateSelectionClasses() {
  if (!rootEl) return
  for (const el of rootEl.querySelectorAll('.fx-node')) {
    el.classList.toggle('selected', el.dataset.nodeId === state.selectedNodeId)
  }
}

function selectNode(id) {
  if (state.selectedNodeId === id && state.selectedEdgeId === null) return
  state.selectedNodeId = id
  state.selectedEdgeId = null
  state.helpNodeId = null
  updateSelectionClasses()
  drawEdges()
  renderSidebarOnly()
}

function selectEdge(id) {
  state.selectedEdgeId = id
  state.selectedNodeId = null
  state.helpNodeId = null
  updateSelectionClasses()
  drawEdges()
  renderSidebarOnly()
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
  const slot = rootEl.querySelector('[data-run-slot]')
  if (slot) setChildren(slot, renderRunPanel())
  else renderEditor()
}

// ---------------------------------------------------------------------------
// Mutations: add/delete/save/run/resume/cancel
// ---------------------------------------------------------------------------

function defaultPosition() {
  const canvas = canvasEl()
  const nodes = state.draft?.nodes || []
  let cx = 470
  let cy = 330
  if (canvas && canvas.clientWidth > 0) {
    cx = (canvas.clientWidth / 2 - state.panX) / state.zoom - 132
    cy = (canvas.clientHeight / 2 - state.panY) / state.zoom - 50
  }
  if (nodes.length === 0) return { x: Math.round(cx), y: Math.round(cy) }
  const steps = nodes.length % 4
  return { x: Math.round(cx + steps * 34), y: Math.round(cy + steps * 32) }
}

function addNode(type) {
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
    position: defaultPosition(),
  }
  state.draft.nodes.push(node)
  state.selectedNodeId = node.id
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.dirty = true
  renderEditor()
  showToast(`已添加「${node.title}」，可拖右侧端口连接下一步`)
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

function deleteSelectedEdge() {
  const edge = selectedEdge()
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
  const source = nodeById(edge.from)
  if (source?.type === 'flow.if') return edge.fromPort ?? 'true'
  return edge.fromPort
}

function validateNewEdge(fromId, toId, fromPort) {
  if (fromId === toId) return '不能连接到节点自身'
  const from = nodeById(fromId)
  const to = nodeById(toId)
  if (!from || !to) return '节点不存在'
  if (to.type.startsWith('trigger.')) return '触发器节点没有输入端口'

  if (from.type.startsWith('trigger.')) {
    const outgoing = state.draft.edges.filter((edge) => edge.from === fromId)
    if (outgoing.length > 0) return '触发器只能连接一个入口节点'
    const otherTriggerTargets = state.draft.edges
      .filter((edge) => {
        const source = nodeById(edge.from)
        return source?.type.startsWith('trigger.') && edge.from !== fromId
      })
      .map((edge) => edge.to)
    if (otherTriggerTargets.some((target) => target !== toId)) {
      return '所有触发器的连线必须指向同一个第一个步骤节点'
    }
    // 入口由触发器的目标决定；循环/迭代入口本身会有 body 回边，
    // 所以这里不要求目标没有步骤入边，交给服务端做完整的可达性校验。
    return null
  }

  const outgoing = state.draft.edges.filter((edge) => edge.from === fromId)
  if (from.type === 'flow.if') {
    if (fromPort !== 'true' && fromPort !== 'false') return '条件判断只能从「是」或「否」端口连线'
    if (outgoing.some((edge) => effectiveEdgePort(edge) === fromPort)) {
      return `条件判断的「${fromPort === 'true' ? '是' : '否'}」分支已经有连线了`
    }
    return null
  }
  if (isLoopNodeType(from.type)) {
    const loopLabel = from.type === 'flow.foreach' ? '迭代' : '循环'
    if (fromPort !== 'body' && fromPort !== 'done') return `${loopLabel}节点只能从「循环体」或「完成」端口连线`
    if (fromPort === 'body' && toId === fromId) return `循环体分支不能指向${loopLabel}节点自身`
    if (outgoing.some((edge) => effectiveEdgePort(edge) === fromPort)) {
      return `${loopLabel}节点的「${fromPort === 'body' ? '循环体' : '完成'}」分支已经有连线了`
    }
    return null
  }
  if (fromPort !== undefined) return '普通节点只有一个输出端口'
  if (outgoing.length > 0) {
    return '普通节点只能有一个出边；需要分支请使用「条件判断」「迭代」或「循环」节点'
  }
  return null
}

function createEdge(fromId, toId, fromPort) {
  const problem = validateNewEdge(fromId, toId, fromPort)
  if (problem) {
    showToast(problem, 'error')
    return false
  }
  const edge = {
    id: uniqueEdgeId(),
    from: fromId,
    to: toId,
    ...(fromPort === undefined ? {} : { fromPort }),
  }
  state.draft.edges.push(edge)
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

function nodeAtPoint(clientX, clientY) {
  if (typeof document.elementFromPoint !== 'function') return null
  const element = document.elementFromPoint(clientX, clientY)
  return element && element.closest ? element.closest('.fx-node') : null
}

function updateTempEdge(clientX, clientY) {
  if (!connectState) return
  const sourceEl = [...rootEl.querySelectorAll('.fx-node')].find((el) => el.dataset.nodeId === connectState.fromId)
  const temp = rootEl.querySelector('#fx-edge-temp')
  if (!sourceEl || !temp) return
  const point = canvasPoint({ clientX, clientY })
  const sourceAnchor = edgePortAnchor(sourceEl, connectState.fromPort ? `out:${connectState.fromPort}` : 'out') || {
    x: sourceEl.offsetLeft + sourceEl.offsetWidth,
    y: sourceEl.offsetTop + sourceEl.offsetHeight / 2,
  }
  const sx = sourceAnchor.x
  const sy = sourceAnchor.y
  const tx = point.wx
  const ty = point.wy
  const offset = Math.max(40, Math.abs(tx - sx) * 0.45)
  temp.setAttribute('d', `M ${sx} ${sy} C ${sx + offset} ${sy}, ${tx - offset} ${ty}, ${tx} ${ty}`)
  const hover = nodeAtPoint(clientX, clientY)
  for (const el of rootEl.querySelectorAll('.fx-node')) {
    el.style.outline = hover === el && el.dataset.nodeId !== connectState.fromId ? '1px solid rgba(245,166,35,.75)' : ''
  }
}

function beginConnect(fromId, portEl) {
  if (!state.draft) return
  const fromNode = state.draft.nodes.find((node) => node.id === fromId)
  if (!fromNode) return
  const rawPort = portEl.dataset.port || 'out'
  const fromPort = rawPort.startsWith('out:') ? rawPort.slice('out:'.length) : undefined
  connectState = { fromId, fromPort }
  portEl.classList.add('connecting')
  const temp = rootEl.querySelector('#fx-edge-temp')
  if (temp) temp.setAttribute('d', '')
}

function endConnect(event) {
  if (!connectState) return
  const { fromId, fromPort } = connectState
  const hovered = nodeAtPoint(event.clientX, event.clientY)
  const toId = hovered ? hovered.dataset.nodeId : null
  for (const el of rootEl.querySelectorAll('.fx-node')) el.style.outline = ''
  for (const el of rootEl.querySelectorAll('.fx-port.connecting')) el.classList.remove('connecting')
  connectState = null
  if (!toId || toId === fromId) {
    drawEdges()
    return
  }
  createEdge(fromId, toId, fromPort)
}

function onPointerDown(event) {
  if (!state.draft || !rootEl) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('[data-action]')) return
  if (target.closest('.fx-topbar') || target.closest('.fx-sidebar') || target.closest('.fx-runpanel') || target.closest('.fx-zoom-bar') || target.closest('.fx-fab')) return

  const portEl = target.closest('[data-port]')
  if (portEl && typeof portEl.dataset.port === 'string' && portEl.dataset.port.startsWith('out')) {
    const nodeEl = portEl.closest('.fx-node')
    if (!nodeEl) return
    event.preventDefault()
    event.stopPropagation()
    beginConnect(nodeEl.dataset.nodeId, portEl)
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
    selectEdge(edgeEl.dataset.edgeId)
    return
  }
  const nodeEl = target.closest('.fx-node')
  if (nodeEl) {
    const node = state.draft.nodes.find((item) => item.id === nodeEl.dataset.nodeId)
    if (!node) return
    event.preventDefault()
    selectNode(node.id)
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
    }
  } else if (current.kind === 'pan') {
    if (state.canvasEl) state.canvasEl.classList.remove('panning')
    if (!current.moved) clearSelection()
  }
}

function onWheel(event) {
  if (!state.draft || !rootEl) return
  const target = event.target
  if (!(target instanceof Element) || !target.closest('.fx-canvas')) return
  if (target.closest('.fx-runpanel') || target.closest('.fx-sidebar')) return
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
  if (action === 'save') {
    void saveWorkflow()
  } else if (action === 'run') {
    void runWorkflow()
  } else if (action === 'new-workflow') {
    void createNewWorkflow()
  } else if (action === 'add-node') {
    addNode(actionEl.dataset.type)
  } else if (action === 'add-node-focus') {
    clearSelection()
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
    deleteSelectedEdge()
  } else if (action === 'back') {
    clearSelection()
  } else if (action === 'reload') {
    void loadAll()
  }
}

// ---------------------------------------------------------------------------
// View lifecycle
// ---------------------------------------------------------------------------

function createView() {
  if (rootEl) return rootEl
  rootEl = h('div', { class: 'fx-editor' })
  rootEl.addEventListener('pointerdown', onPointerDown)
  rootEl.addEventListener('click', onClick)
  rootEl.addEventListener('input', onInput)
  rootEl.addEventListener('change', onChange)
  rootEl.addEventListener('wheel', onWheel, { passive: false })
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
    if (pollTimer !== null) window.clearInterval(pollTimer)
    pollTimer = null
    if (runRefreshTimer !== null) window.clearTimeout(runRefreshTimer)
    runRefreshTimer = null
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastTimer = null
    if (eventSource !== null) eventSource.close()
    eventSource = null
    if (rootEl) {
      rootEl.removeEventListener('pointerdown', onPointerDown)
      rootEl.removeEventListener('click', onClick)
      rootEl.removeEventListener('input', onInput)
      rootEl.removeEventListener('change', onChange)
      rootEl.removeEventListener('wheel', onWheel)
      rootEl.replaceChildren()
    }
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    dragState = null
    connectState = null
  })
  ctx.slots.register('main', () => createView())
}
