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
export function normalizeHistorySteps(events, runStatus) {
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
      if (event.type === 'run/retry-scheduled') {
        const step = byCall.get(event.data.callIndex)
        if (step) {
          step.status = 'retry_wait'
          step.retryAt = event.data.retryAt
          step.error = event.data.error
          const attempt = step.attempts.at(-1)
          if (attempt) Object.assign(attempt, { status: 'failed', error: step.error, finishedAt: event.ts })
        }
      }
      if (event.type === 'run/interrupted' && typeof event.data?.callIndex === 'number') {
        const interrupted = byCall.get(event.data.callIndex)
        if (interrupted && ['running', 'retry_wait'].includes(interrupted.status)) {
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
      step.retryAt = undefined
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
      step.confirmed = event.data?.confirmed === true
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
      step.handled = event.data.handled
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
    if (runStatus === 'cancelled' && ['running', 'waiting', 'retry_wait'].includes(step.status)) {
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
