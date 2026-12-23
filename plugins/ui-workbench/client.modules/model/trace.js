// Build one immutable view of a response for the editor, terminals and replay.
// Only the latest attempt determines a step's result. A scheduled retry is
// different: the attempt failed, but the logical call is still pending.
export function runSnapshot({ run, events = [], workflow = null }) {
  const calls = new Map()
  for (const { type, data, ts } of events) {
    const callIndex = data?.callIndex
    if (typeof callIndex !== 'number') continue
    let call = calls.get(callIndex)
    if (type === 'run/retry-scheduled' && call) {
      finish(call.attempts.at(-1), 'failed', ts, { error: data.error })
      call.retryAt = data.retryAt
    } else if (type === 'run/interrupted' && call) {
      const attempt = call.attempts.at(-1)
      if (attempt.status === 'running') {
        attempt.status = 'interrupted'
        attempt.interruptedError = data.error
      }
    } else if (type.startsWith('step/')) {
      if (!call) {
        call = { callIndex, nodeType: data.node, graphNodeId: data.graph.nodeId,
          loops: data.graph.loops ?? [], attempts: [] }
        calls.set(callIndex, call)
      }
      let attempt = call.attempts.at(-1)
      if (!attempt || attempt.attempt !== data.attempt) {
        attempt = { attempt: data.attempt, status: 'running' }
        call.attempts.push(attempt)
      }
      call.retryAt = undefined
      switch (type) {
        case 'step/started':
          attempt.startedAt = ts
          attempt.input = data.input
          break
        case 'step/waiting':
          attempt.status = 'waiting'
          attempt.waiting = data
          break
        case 'step/completed':
          finish(attempt, 'completed', ts, { output: data.output, confirmed: data.confirmed })
          break
        case 'step/failed':
          finish(attempt, 'failed', ts, { error: data.error, handled: data.handled })
          break
      }
    }
  }

  const byNode = new Map()
  const steps = []
  for (const call of calls.values()) {
    const last = call.attempts.at(-1)
    const cancelled = run.status === 'cancelled'
    if (cancelled && ['running', 'waiting'].includes(last.status)) last.status = 'cancelled'
    const step = { ...call, ...last, index: steps.length }
    if (call.retryAt) step.status = cancelled ? 'cancelled' : 'retry_wait'
    steps.push(step)
    // Loop controllers have no events of their own. Index each enclosing loop.
    for (const id of [step.graphNodeId, ...step.loops.map(frame => frame.nodeId)]) {
      if (!byNode.has(id)) byNode.set(id, [])
      byNode.get(id).push(step)
    }
  }
  return { run, events, workflow, steps, byNode }
}

function finish(attempt, status, ts, result) {
  const duration = Date.parse(ts) - Date.parse(attempt.startedAt)
  Object.assign(attempt, result, { status, waiting: undefined, durationMs: duration >= 0 ? duration : null })
}
