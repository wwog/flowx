export const inject = ['slots']

const STATUS_LABELS = {
  running: '运行中',
  waiting: '等待中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

const openDetails = new Set()
let rootEl = null
let pollTimer = null
let eventSource = null
let sseConnected = false
let refreshing = false
let refreshAgain = false

const state = {
  definitions: [],
  runs: [],
  selectedRunId: null,
  run: null,
  events: [],
  loaded: false,
  error: null,
}

function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') element.className = String(value)
    else if (key === 'text') element.textContent = String(value)
    else if (key === 'dataset') Object.assign(element.dataset, value)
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

function pretty(value) {
  const text = JSON.stringify(value, null, 2)
  return text === undefined ? String(value) : text
}

function shortId(value) {
  const text = String(value || '')
  return text.length > 10 ? `${text.slice(0, 8)}…` : text
}

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString()
}

function badge(status) {
  return h('span', {
    class: `fx-badge ${status}`,
    text: STATUS_LABELS[status] || status,
  })
}

async function api(path, options = {}) {
  const init = {
    method: options.method || 'GET',
    headers: {},
  }
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }
  let response
  try {
    response = await fetch(path, init)
  } catch (error) {
    const networkError = new Error(`无法连接 flowx host：${error?.message ?? error}`)
    networkError.code = 'NETWORK'
    throw networkError
  }
  const text = await response.text()
  let data = null
  if (text.length > 0) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!response.ok) {
    const error = new Error(
      (data && data.error && data.error.message) || `HTTP ${response.status}`,
    )
    error.code = data && data.error && data.error.code
    throw error
  }
  return data
}

function promptJson(message, initial) {
  const text = window.prompt(message, initial)
  if (text === null) return { cancelled: true }
  try {
    return { value: JSON.parse(text) }
  } catch (error) {
    window.alert(`不是合法的 JSON：${error?.message ?? error}`)
    return { cancelled: true }
  }
}

function defaultAnswer(schema) {
  if (!schema || typeof schema !== 'object') return 'null'
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return JSON.stringify(schema.enum[0])
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return defaultAnswer(schema.anyOf[0])
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return defaultAnswer(schema.oneOf[0])
  }
  switch (schema.type) {
    case 'boolean':
      return 'false'
    case 'number':
    case 'integer':
      return '0'
    case 'string':
      return '""'
    case 'array':
      return '[]'
    case 'object':
      return '{}'
    case 'null':
      return 'null'
    default:
      return '{}'
  }
}

async function refreshAll() {
  if (refreshing) {
    refreshAgain = true
    return
  }
  refreshing = true
  try {
    const [definitionResponse, runsResponse] = await Promise.all([
      api('/api/definitions'),
      api('/api/runs'),
    ])
    state.definitions = definitionResponse.definitions || []
    state.runs = runsResponse.runs || []
    if (!state.selectedRunId && state.runs.length > 0) {
      state.selectedRunId = state.runs[0].runId
    }
    if (state.selectedRunId) {
      const detail = await api(`/api/runs/${encodeURIComponent(state.selectedRunId)}`)
      state.run = detail.run
      state.events = detail.events || []
    } else {
      state.run = null
      state.events = []
    }
    state.error = null
  } catch (error) {
    state.error = error?.message ?? String(error)
  } finally {
    state.loaded = true
    refreshing = false
    render()
    if (refreshAgain) {
      refreshAgain = false
      void refreshAll()
    }
  }
}

async function selectRun(runId) {
  state.selectedRunId = runId
  await refreshAll()
}

async function startRun(definitionId) {
  const answer = promptJson(`输入 ${definitionId} 的运行输入（JSON）：`, '{}')
  if (answer.cancelled) return
  try {
    const result = await api('/api/runs', {
      method: 'POST',
      body: { definitionId, input: answer.value },
    })
    state.selectedRunId = result.runId
    await refreshAll()
  } catch (error) {
    state.error = error?.message ?? String(error)
    render()
  }
}

async function cancelRun() {
  if (!state.selectedRunId) return
  const reason = window.prompt('取消原因（可留空）：', '')
  if (reason === null) return
  try {
    await api(`/api/runs/${encodeURIComponent(state.selectedRunId)}/cancel`, {
      method: 'POST',
      body: reason ? { reason } : {},
    })
    await refreshAll()
  } catch (error) {
    state.error = error?.message ?? String(error)
    render()
  }
}

async function retryRun() {
  if (!state.selectedRunId) return
  try {
    await api(`/api/runs/${encodeURIComponent(state.selectedRunId)}/retry`, {
      method: 'POST',
    })
    await refreshAll()
  } catch (error) {
    state.error = error?.message ?? String(error)
    render()
  }
}

async function resumeWait(waitId) {
  const schema = state.run?.wait?.responseSchema
  const answer = promptJson('输入等待应答（JSON）：', defaultAnswer(schema))
  if (answer.cancelled) return
  try {
    await api(`/api/waits/${encodeURIComponent(waitId)}/resume`, {
      method: 'POST',
      body: { payload: answer.value },
    })
    await refreshAll()
  } catch (error) {
    state.error = error?.message ?? String(error)
    render()
  }
}

function onClick(event) {
  const target = event.target instanceof Element
    ? event.target.closest('[data-action]')
    : null
  if (!target) return
  const action = target.dataset.action
  if (action === 'refresh') void refreshAll()
  else if (action === 'start') void startRun(target.dataset.definition || '')
  else if (action === 'select-run') void selectRun(target.dataset.run || '')
  else if (action === 'cancel') void cancelRun()
  else if (action === 'retry') void retryRun()
  else if (action === 'resume') void resumeWait(target.dataset.wait || '')
}

function onToggle(event) {
  const target = event.target
  if (!(target instanceof HTMLDetailsElement)) return
  const key = target.dataset.detailKey
  if (!key) return
  if (target.open) openDetails.add(key)
  else openDetails.delete(key)
}

function renderToolbar() {
  return h(
    'div',
    { class: 'fx-toolbar' },
    h('h2', { text: '工作台' }),
    h('span', {
      class: 'fx-muted fx-small',
      text: `${state.definitions.length} 个定义 · ${state.runs.length} 个运行 · ${
        refreshing ? '刷新中' : sseConnected ? 'SSE 实时 + 轮询兜底' : '每 1.5 秒轮询'
      }`,
    }),
    h('span', { class: 'fx-spacer' }),
    h('button', { class: 'fx-btn', dataset: { action: 'refresh' }, text: '立即刷新' }),
  )
}

function renderDefinitions() {
  const section = h('section')
  section.appendChild(h('div', { class: 'fx-section-title', text: '工作流定义' }))
  if (state.definitions.length === 0) {
    section.appendChild(
      h('div', {
        class: 'fx-muted',
        text: '还没有定义。把工作流 .ts 文件放进 workflows 目录后重启 host。',
      }),
    )
    return section
  }
  const defs = h('div', { class: 'fx-defs' })
  for (const definition of state.definitions) {
    defs.appendChild(
      h(
        'div',
        { class: 'fx-def' },
        h(
          'div',
          {},
          h('div', { class: 'fx-def-name', text: definition.title || definition.id }),
          h(
            'div',
            { class: 'fx-def-meta' },
            `${definition.id} · ${shortId(definition.revision || '')}`,
          ),
          definition.description
            ? h('div', { class: 'fx-small fx-muted', text: definition.description })
            : null,
        ),
        h('button', {
          class: 'fx-btn fx-btn-primary',
          dataset: { action: 'start', definition: definition.id },
          text: '运行',
        }),
      ),
    )
  }
  section.appendChild(defs)
  return section
}

function renderRuns() {
  const panel = h('section', { class: 'fx-panel' })
  panel.appendChild(h('div', { class: 'fx-panel-title' }, h('span', { text: '运行' })))
  if (state.runs.length === 0) {
    panel.appendChild(h('div', { class: 'fx-empty', text: '暂无运行。' }))
    return panel
  }
  const list = h('div', { class: 'fx-runs' })
  for (const run of state.runs) {
    list.appendChild(
      h(
        'button',
        {
          class: `fx-run-row${run.runId === state.selectedRunId ? ' active' : ''}`,
          dataset: { action: 'select-run', run: run.runId },
        },
        h(
          'div',
          { class: 'fx-run-title' },
          badge(run.status),
          h('span', { text: run.definitionId }),
        ),
        h('div', { class: 'fx-run-id', text: shortId(run.runId) }),
        h('div', { class: 'fx-small fx-muted', text: formatTime(run.updatedAt) }),
      ),
    )
  }
  panel.appendChild(list)
  return panel
}

function renderValueBlock(title, value) {
  return h(
    'div',
    {},
    h('div', { class: 'fx-section-title', text: title }),
    h('pre', { class: 'fx-json', text: pretty(value) }),
  )
}

function renderWaitCard(run) {
  const wait = run.wait
  if (!wait) return null
  return h(
    'div',
    { class: 'fx-waitcard' },
    h('h3', { text: `等待人工应答 · ${wait.node} · call #${wait.callIndex}` }),
    h('div', { class: 'fx-small fx-muted', text: `waitId: ${wait.waitId}` }),
    h('div', { class: 'fx-section-title', text: '展示给等待视图的 payload' }),
    h('pre', { class: 'fx-json', text: pretty(wait.payload) }),
    h('div', { class: 'fx-section-title', text: '应答 schema' }),
    h('pre', { class: 'fx-json', text: pretty(wait.responseSchema) }),
    h(
      'button',
      {
        class: 'fx-btn fx-btn-primary',
        dataset: { action: 'resume', wait: wait.waitId },
        text: '提交应答…',
      },
    ),
  )
}

function renderJournal() {
  if (state.events.length === 0) return null
  const section = h('div', {})
  section.appendChild(
    h('div', {
      class: 'fx-section-title',
      text: `Journal（${state.events.length} 条事件）`,
    }),
  )
  const list = h('div', { class: 'fx-steps' })
  for (const event of state.events) {
    const key = `${state.selectedRunId}:${event.seq}`
    const details = h(
      'details',
      { class: 'fx-step', dataset: { detailKey: key } },
      h(
        'summary',
        {},
        h('span', { class: 'fx-mono', text: `#${event.seq}` }),
        h('span', { text: event.type }),
        event.data && event.data.callIndex !== undefined
          ? h('span', { class: 'fx-muted fx-small', text: `call ${event.data.callIndex}` })
          : null,
        event.data && event.data.node
          ? h('span', { class: 'fx-muted fx-small', text: event.data.node })
          : null,
      ),
      h('pre', { class: 'fx-json', text: pretty(event.data) }),
    )
    details.open = openDetails.has(key)
    list.appendChild(details)
  }
  section.appendChild(list)
  return section
}

function renderDetail() {
  if (!state.run) {
    return h('section', {
      class: 'fx-panel fx-empty',
      text: '从左侧选择一个运行，或点「运行」启动一个工作流。',
    })
  }
  const run = state.run
  const panel = h('section', { class: 'fx-panel' })
  const actions = h('div', { class: 'fx-row' })
  if (['running', 'waiting', 'interrupted'].includes(run.status)) {
    actions.appendChild(
      h('button', { class: 'fx-btn fx-btn-danger', dataset: { action: 'cancel' }, text: '取消运行' }),
    )
  }
  if (run.status === 'interrupted') {
    actions.appendChild(
      h('button', { class: 'fx-btn fx-btn-primary', dataset: { action: 'retry' }, text: '人工重试' }),
    )
  }
  panel.appendChild(
    h(
      'div',
      { class: 'fx-detail-head' },
      badge(run.status),
      h('strong', { text: run.definitionId }),
      h('span', { class: 'fx-run-id', text: shortId(run.runId) }),
      h('span', { class: 'fx-spacer' }),
      actions,
    ),
  )
  const body = h('div', { class: 'fx-detail-body' })
  body.appendChild(
    h(
      'dl',
      { class: 'fx-kv' },
      h('dt', { text: 'runId' }),
      h('dd', { class: 'fx-mono', text: run.runId }),
      h('dt', { text: 'definition' }),
      h('dd', { text: `${run.definitionId} @ ${shortId(run.revision)}` }),
      h('dt', { text: 'created' }),
      h('dd', { text: formatTime(run.createdAt) }),
      h('dt', { text: 'updated' }),
      h('dd', { text: formatTime(run.updatedAt) }),
      h('dt', { text: 'calls' }),
      h('dd', { text: String(run.callCount ?? 0) }),
    ),
  )
  body.appendChild(renderValueBlock('输入', run.input))
  if (run.error) body.appendChild(renderValueBlock('错误', run.error))
  if (run.output !== undefined) body.appendChild(renderValueBlock('输出', run.output))
  const waitCard = renderWaitCard(run)
  if (waitCard) body.appendChild(waitCard)
  const journal = renderJournal()
  if (journal) body.appendChild(journal)
  panel.appendChild(body)
  return panel
}

function render() {
  if (!rootEl) return
  const children = [renderToolbar()]
  if (state.error) children.push(h('div', { class: 'fx-error', text: state.error }))
  if (!state.loaded) {
    children.push(h('div', { class: 'fx-empty', text: '加载中…' }))
  } else {
    children.push(renderDefinitions())
    children.push(
      h('div', { class: 'fx-columns' }, renderRuns(), renderDetail()),
    )
  }
  appendReplace(rootEl, children)
}

function appendReplace(container, children) {
  container.replaceChildren()
  appendChildren(container, children)
}

function createView() {
  if (rootEl) return rootEl
  rootEl = h('div', { class: 'fx-wb' })
  rootEl.addEventListener('click', onClick)
  rootEl.addEventListener('toggle', onToggle, true)
  void refreshAll()
  if (typeof EventSource !== 'undefined') {
    try {
      eventSource = new EventSource('/api/events')
      eventSource.addEventListener('hello', () => {
        sseConnected = true
        render()
      })
      eventSource.addEventListener('run-event', () => {
        if (!document.hidden) void refreshAll()
      })
      eventSource.onerror = () => {
        sseConnected = false
        // EventSource reconnects automatically; polling remains the fallback.
      }
    } catch {
      eventSource = null
    }
  }
  pollTimer = window.setInterval(() => {
    if (!document.hidden) void refreshAll()
  }, 1500)
  return rootEl
}

export function apply(ctx) {
  ctx.effect(() => () => {
    if (pollTimer !== null) window.clearInterval(pollTimer)
    pollTimer = null
    if (eventSource !== null) eventSource.close()
    eventSource = null
    sseConnected = false
  })
  ctx.slots.register('main', () => createView())
}
