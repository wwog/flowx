import { h } from '@flowx/client-modules/ui'

function terminalText(text) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n')
}

function paintOutput(log, chunks) {
  const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 4
  // SSE sends a bounded snapshot. Most updates just extend its last span.
  let index = 0
  for (const { stream, chunk } of chunks) {
    const value = terminalText(chunk)
    if (!value) continue
    const span = log.children[index++]
    if (!span) {
      log.append(h('span', { class: stream, text: value }))
      continue
    }
    if (span.className !== stream) span.className = stream
    const text = span.firstChild
    if (text.data === value) continue
    if (value.startsWith(text.data)) text.appendData(value.slice(text.length))
    else text.data = value
  }
  while (log.children.length > index) log.lastElementChild.remove()
  if (follow) log.scrollTop = log.scrollHeight
}

function showResult(terminal, step) {
  terminal.removeAttribute('data-live-terminal')
  const stdout = step.output?.stdout || ''
  const stderr = step.output?.stderr || step.error?.message || step.interruptedError?.message || ''
  paintOutput(terminal.querySelector('.fx-terminal-log'), [
    { stream: 'stdout', chunk: stdout.slice(-4096) },
    { stream: 'stderr', chunk: (stdout && stderr && !stdout.endsWith('\n') ? '\n' : '') + stderr.slice(-4096) },
  ])
}

export function renderTerminal(step, run) {
  const running = step.status === 'running'
  const prompt = run.terminalPrompts?.[step.callIndex] || '%'
  const command = step.input?.command || step.output?.command || ''
  const terminal = h('div', { class: 'fx-terminal', 'data-live-terminal': running },
    h('div', { class: 'fx-terminal-line', title: prompt + ' ' + command },
      h('span', { class: 'fx-terminal-prompt', text: prompt }), ' ',
      h('span', { class: 'fx-terminal-command', text: command })),
    h('pre', { class: 'fx-terminal-log', 'aria-label': 'Bash 终端输出' }))
  if (!running) showResult(terminal, step)
  return terminal
}

// Keep streaming on the editor card while a manual run is below the
// threshold for switching to the read-only canvas.
function editorBashStep(state) {
  const run = state.latestRun
  if (!run || !state.workflow || run.revision !== state.workflow.revision ||
      state.workflow.edit || run.runId !== state.latestEventsRunId) return
  const last = state.latestEvents.findLast(event => event.type.startsWith('step/'))
  if (last?.data.node !== 'bash') return
  if (state.pendingRun?.runId === run.runId && run.status === 'running' && last.type === 'step/started') {
    const { graph, input, callIndex, attempt } = last.data
    return { graphNodeId: graph.nodeId, nodeType: 'bash', input, callIndex, attempt, status: 'running' }
  }
  if (last.type !== 'step/completed') return
  if (run.target && last.data.graph.nodeId !== run.target.nodeId) return
  const { graph, output, callIndex, attempt } = last.data
  return { graphNodeId: graph.nodeId, output, callIndex, attempt, status: 'completed' }
}

function syncEditorTerminal(app, step) {
  const { state, rootEl } = app
  const existing = rootEl.querySelector('.fx-terminal')
  const key = step && JSON.stringify([state.latestRun.runId, step.callIndex, step.attempt])
  if (step && existing?.dataset.stepKey === key) {
    if (existing.hasAttribute('data-live-terminal') && step.status === 'completed') showResult(existing, step)
    return
  }
  existing?.remove()
  const card = step && [...rootEl.querySelectorAll('.fx-node')].find(el => el.dataset.nodeId === step.graphNodeId)
  if (!card) return !!existing
  const terminal = renderTerminal(step, state.latestRun)
  terminal.dataset.stepKey = key
  card.append(terminal)
  const log = terminal.querySelector('pre')
  log.scrollTop = log.scrollHeight
  return true
}

export function syncTerminals(app) {
  const { state } = app
  const hist = state.history
  const step = hist.open ? hist.steps.at(-1) : editorBashStep(state)
  const changed = !hist.open && syncEditorTerminal(app, step)
  syncLiveTerminal(app, hist.open ? hist.runId : state.latestRun?.runId, step)
  return changed
}

function syncLiveTerminal(app, runId, step) {
  const logs = app.rootEl.querySelectorAll('[data-live-terminal] .fx-terminal-log, [data-live-output]')
  const key = logs.length && step?.status === 'running' && step.nodeType === 'bash'
    ? JSON.stringify([runId, step.callIndex, step.attempt]) : null
  if (app.terminal?.key !== key) {
    app.terminal?.source.close()
    app.terminal = null
  }
  if (!key) return
  if (app.terminal) {
    app.terminal.logs = logs
    for (const log of logs) paintOutput(log, app.terminal.chunks)
    return
  }
  let source
  try {
    source = new EventSource('/api/runs/' + encodeURIComponent(runId) + '/terminal')
  } catch {
    for (const log of logs) paintOutput(log, [{ stream: 'stderr', chunk: '实时输出不可用，命令完成后可查看结果。' }])
    return
  }
  const live = app.terminal = { key, source, logs, chunks: [] }
  source.addEventListener('terminal', event => {
    if (app.terminal !== live) return
    const data = JSON.parse(event.data)
    if (data.runId !== runId || data.callIndex !== step.callIndex || data.attempt !== step.attempt) return
    live.chunks = data.chunks
    for (const log of live.logs) paintOutput(log, live.chunks)
  })
  source.addEventListener('end', () => source.close())
}
