import { t } from '../locale.js'
import { isLoopNodeType, nodeDisplayTitle } from './graph.js'
import { truncate } from '../shared/format.js'

export const RECENT_RUNS = 5
export const LIVE_VIEW_DELAY_MS = 2000

export function clearPendingRun(state) {
  if (!state.pendingRun) return
  window.clearTimeout(state.pendingRun.timer)
  state.pendingRun = null
}

export function isLiveRun(run) {
  return run?.status === 'running' || run?.status === 'waiting' || run?.status === 'retry_wait'
}

export function activeRun(runs, preferredId) {
  if (preferredId) return runs.find(run => run.runId === preferredId && isLiveRun(run))
  return runs.find((run) => run.status === 'running') || runs.find(isLiveRun)
}

function currentHistoryStep(hist) {
  if (hist.currentStepIndex !== null) return hist.steps[hist.currentStepIndex]
  return isLiveRun(hist.run) ? hist.steps.at(-1) : null
}

export function historyGraphNodes(state) {
  return state.history.workflow?.graph?.nodes || []
}

export function historyNodeById(state, id) {
  return historyGraphNodes(state).find((node) => node.id === id) || null
}

export function stepNodeTitle(state, step, nodes) {
  const node = nodes.find((item) => item.id === step.graphNodeId)
  if (node) return nodeDisplayTitle(state, node)
  return step.nodeType || t('步骤 #{index}', { index: step.callIndex })
}

export function summarizeValue(value, max = 96) {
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

export function historyStepOutcomeText(step) {
  if (!step) return ''
  if (step.status === 'failed') {
    const action = step.handled === 'collect' ? t('已收集失败项 · ') : step.handled === 'skip' ? t('已跳过 · ') : ''
    return `${action}${step.error?.code || 'ERROR'} · ${step.error?.message || ''}`
  }
  if (step.status === 'waiting') {
    return step.waiting?.payload !== undefined
      ? t('等待应答：{payload}', { payload: summarizeValue(step.waiting.payload, 110) })
      : t('等待应答')
  }
  if (step.status === 'completed') return summarizeValue(step.output, 110) || t('（无输出）')
  if (step.status === 'running') return t('执行中…')
  if (step.status === 'retry_wait') return t('等待自动重试 · ') + new Date(step.retryAt).toLocaleString()
  if (step.status === 'interrupted') return t('执行中断，等待人工处理')
  if (step.status === 'cancelled') return t('已取消')
  return ''
}

export function historyLoopLabel(state, step, nodes, short = false) {
  if (!Array.isArray(step.loops) || step.loops.length === 0) return ''
  return step.loops
    .map((frame) => {
      const node = nodes.find((item) => item.id === frame.nodeId)
      const title = node ? nodeDisplayTitle(state, node) : frame.nodeId
      if (short) return `${title} ${frame.index + 1}/${frame.total}`
      const kind = frame.kind === 'foreach' ? t('迭代') : t('循环')
      const prefix = title.startsWith(kind) ? '' : `${kind} `
      return t('{prefix}{title} · 第 {index}/{total} 轮', { prefix, title, index: frame.index + 1, total: frame.total })
    })
    .join(' · ')
}

export function historyTriggerMatches(node, run) {
  if (run?.target?.mode === 'only') return false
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

export function historyNodeInfo(state, node) {
  const hist = state.history
  const steps = hist.byNode.get(node.id) ?? []
  const count = steps.findLastIndex(step => step.index < hist.revealedCount) + 1
  const latest = steps[count - 1]
  const isLoop = isLoopNodeType(node.type)
  const isTrigger = node.type.startsWith('trigger.')
  const currentStep = currentHistoryStep(hist)
  let current = currentStep?.graphNodeId === node.id
  let stateKey = latest?.status ?? (steps.length ? 'future' : 'unexecuted')
  let loop = null
  if (isTrigger && historyTriggerMatches(node, hist.run)) stateKey = 'entry'
  if (isLoop && latest) {
    const frame = latest.loops.find(frame => frame.nodeId === node.id)
    const atTail = latest === hist.steps.at(-1)
    loop = {
      iterations: frame.index + 1,
      total: frame.total,
      kind: frame.kind,
      active: count < steps.length || (isLiveRun(hist.run) && atTail),
    }
    stateKey = loop.active ? 'running' : 'completed'
    if (atTail && latest.status !== 'completed' && !latest.handled) {
      stateKey = hist.run.status === 'cancelled' ? 'cancelled' : latest.status
    } else if (atTail && loop.iterations < loop.total && ['failed', 'cancelled'].includes(hist.run.status)) {
      // Graph/template errors can stop an iteration before its next step starts.
      stateKey = hist.run.status
    }
    const marker = currentStep ?? hist.steps[hist.revealedCount - 1]
    current = loop.active && marker?.loops.some(frame => frame.nodeId === node.id)
  }
  return { node, isLoop, isTrigger, state: stateKey, steps, visibleCount: count,
    latest, count: loop?.iterations ?? count, loop, current }
}

export function historyActiveEdgeIds(state) {
  const hist = state.history
  const graph = hist.workflow?.graph
  if (!graph) return new Set()
  const present = new Set()
  for (const node of graph.nodes) {
    if (node.type.startsWith('trigger.') ? historyTriggerMatches(node, hist.run)
        : hist.byNode.get(node.id)?.[0].index < hist.revealedCount) present.add(node.id)
  }
  const active = new Set()
  for (const edge of graph.edges) {
    if (!present.has(edge.from) || !present.has(edge.to)) continue
    const fromNode = graph.nodes.find((node) => node.id === edge.from)
    if (!fromNode) continue
    if (fromNode.type === 'flow.if') {
      const wantedPort = edge.fromPort
      const matched = hist.byNode.get(fromNode.id).some(step => {
        if (step.index >= hist.revealedCount || step.status !== 'completed') return false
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

export function historyStepRevealed(state, index) {
  return index >= 0 && index < state.history.revealedCount
}

function historyEntryNodeId(graph, run) {
  if (run?.target?.mode === 'only') return run.target.nodeId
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
    const source = hist.byNode.get(node.id)?.findLast(
      step => step.index < targetStep.index && step.status === 'completed',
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
export function historyFlowEdgesForStep(state, step) {
  const hist = state.history
  const graph = hist.workflow?.graph
  if (!graph || !step || !step.graphNodeId) return null
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  if (!byId.has(step.graphNodeId)) return null
  const previous = step.index > 0 ? hist.steps[step.index - 1] : null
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
        if (edge.fromPort !== port) continue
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

export function syncHistoryFlow(state) {
  const hist = state.history
  const step = currentHistoryStep(hist)
  hist.flow = step ? historyFlowEdgesForStep(state, step) : null
}
