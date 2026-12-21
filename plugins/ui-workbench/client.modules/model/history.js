import { isLoopNodeType, nodeDisplayTitle } from './graph.js'
import { truncate } from '../shared/format.js'

export function historyGraphNodes(state) {
  return state.history.workflow?.graph?.nodes || []
}

export function historyNodeById(state, id) {
  return historyGraphNodes(state).find((node) => node.id === id) || null
}

export function stepNodeTitle(state, step, nodes) {
  const node = step.graphNodeId ? nodes.find((item) => item.id === step.graphNodeId) : null
  if (node) return nodeDisplayTitle(state, node)
  return step.nodeType || `步骤 #${step.callIndex}`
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

export function historyLoopLabel(state, step, nodes, short = false) {
  if (!Array.isArray(step.loops) || step.loops.length === 0) return ''
  return step.loops
    .map((frame) => {
      const node = nodes.find((item) => item.id === frame.nodeId)
      const title = node ? nodeDisplayTitle(state, node) : frame.nodeId
      if (short) return `${title} ${frame.index + 1}/${frame.total}`
      const kind = frame.kind === 'foreach' ? '迭代' : '循环'
      const prefix = title.startsWith(kind) ? '' : `${kind} `
      return `${prefix}${title} · 第 ${frame.index + 1}/${frame.total} 轮`
    })
    .join(' · ')
}

export function historyTriggerMatches(node, run) {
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

export function historyActiveEdgeIds(state) {
  const hist = state.history
  const graph = hist.workflow?.graph
  if (!graph) return new Set()
  const present = new Set()
  for (const node of graph.nodes) {
    const info = historyNodeInfo(state, node)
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

export function historyRunOptions(state) {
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

export function historyStepRevealed(state, index) {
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
export function historyFlowEdgesForStep(state, step) {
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

export function syncHistoryFlow(state) {
  const hist = state.history
  const step =
    hist.currentStepIndex !== null ? hist.steps[hist.currentStepIndex] : null
  hist.flow = step ? historyFlowEdgesForStep(state, step) : null
}
