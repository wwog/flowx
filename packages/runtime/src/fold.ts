import type { GraphRunTarget, SerializedError } from '@flowx/sdk'
import type {
  JournalEvent,
  RunStatus,
  RunView,
  WaitStatus,
  WaitView,
} from './types.ts'

export interface StepInfo {
  callIndex: number
  latest: JournalEvent
  history: JournalEvent[]
}

export interface RunFold {
  runId: string
  events: JournalEvent[]
  status: RunStatus
  definitionId: string
  revision: string
  input: unknown
  trigger?: unknown
  target?: GraphRunTarget
  upstream?: Record<string, unknown>
  output?: unknown
  error?: SerializedError
  retryAt?: string
  cancellationReason?: string
  createdAt?: string
  updatedAt?: string
  calls: Map<number, StepInfo>
  waitViews: WaitView[]
  openWait?: WaitView
  lastRunEvent?: JournalEvent
  terminalEvent?: JournalEvent
}

export function stepCallIndex(event: JournalEvent): number | undefined {
  return typeof event.data.callIndex === 'number' ? event.data.callIndex : undefined
}

export function isStepEvent(event: JournalEvent): boolean {
  return event.type.startsWith('step/')
}

export function waitResolvedEvent(
  events: readonly JournalEvent[],
  waitId: string,
): JournalEvent | undefined {
  let found: JournalEvent | undefined
  for (const event of events) {
    if (event.type === 'wait/resolved' && event.data.waitId === waitId) found = event
  }
  return found
}

export function buildWaitViews(
  runId: string,
  events: readonly JournalEvent[],
  status: RunStatus,
): WaitView[] {
  const resolvedById = new Map<string, JournalEvent>()
  for (const event of events) {
    if (event.type === 'wait/resolved' && typeof event.data.waitId === 'string') {
      resolvedById.set(event.data.waitId, event)
    }
  }

  const waits: WaitView[] = []
  for (const event of events) {
    if (event.type !== 'step/waiting') continue
    const { waitId, callIndex, node, attempt } = event.data
    if (typeof waitId !== 'string' || typeof callIndex !== 'number' || typeof node !== 'string' ||
        typeof attempt !== 'number') throw new Error('Invalid step/waiting event for run ' + runId)
    const resolved = resolvedById.get(waitId)
    const waitStatus: WaitStatus = resolved
      ? 'resolved'
      : status === 'cancelled'
        ? 'cancelled'
        : 'open'
    const view: WaitView = {
      waitId,
      runId,
      callIndex,
      node,
      attempt,
      payload: event.data.payload,
      responseSchema: event.data.responseSchema,
      ...(event.data.managed === true && { managed: true }),
      status: waitStatus,
      createdAt: event.ts,
    }
    if (resolved) {
      view.resolvedAt = resolved.ts
      view.resolvedPayload = resolved.data.payload
    }
    waits.push(view)
  }
  return waits
}

/**
 * Fold a journal.  This is the single source of truth for a run's state:
 *   terminal events win -> pending retry/interruption -> unresolved wait -> running.
 */
export function foldRun(runId: string, events: readonly JournalEvent[]): RunFold {
  const calls = new Map<number, StepInfo>()
  let terminalEvent: JournalEvent | undefined
  let lastRunEvent: JournalEvent | undefined

  for (const event of events) {
    if (event.type.startsWith('run/')) lastRunEvent = event
    if (
      !terminalEvent &&
      (event.type === 'run/completed' ||
        event.type === 'run/failed' ||
        event.type === 'run/cancelled')
    ) {
      terminalEvent = event
    }
    if (isStepEvent(event)) {
      const index = stepCallIndex(event)
      if (index !== undefined) {
        let info = calls.get(index)
        if (!info) {
          info = { callIndex: index, latest: event, history: [] }
          calls.set(index, info)
        }
        info.latest = event
        info.history.push(event)
      }
    }
  }

  let status: RunStatus = 'running'
  if (terminalEvent) {
    status =
      terminalEvent.type === 'run/completed'
        ? 'completed'
        : terminalEvent.type === 'run/failed'
          ? 'failed'
          : 'cancelled'
  } else if (events.at(-1)?.type === 'run/retry-scheduled') {
    status = 'retry_wait'
  } else if (events.at(-1)?.type === 'run/interrupted') {
    status = 'interrupted'
  } else {
    let lastStep: JournalEvent | undefined
    for (const event of events) if (isStepEvent(event)) lastStep = event
    if (lastStep?.type === 'step/waiting' && typeof lastStep.data.waitId === 'string') {
      if (!waitResolvedEvent(events, lastStep.data.waitId)) status = 'waiting'
    }
  }

  const created = events.find((event) => event.type === 'run/created')
  const waitViews = buildWaitViews(runId, events, status)
  const lastCreatedAt = events.length > 0 ? events[events.length - 1]!.ts : undefined
  const fold: RunFold = {
    runId,
    events: [...events],
    status,
    definitionId: typeof created?.data.definitionId === 'string' ? created.data.definitionId : '',
    revision: typeof created?.data.revision === 'string' ? created.data.revision : '',
    input: created?.data.input,
    createdAt: created?.ts,
    updatedAt: lastCreatedAt,
    calls,
    waitViews,
  }
  if (created && created.data.trigger !== undefined) fold.trigger = created.data.trigger
  if (created?.data.target !== undefined) fold.target = created.data.target as GraphRunTarget
  if (created?.data.upstream !== undefined) fold.upstream = created.data.upstream as Record<string, unknown>
  if (status === 'completed' && terminalEvent) fold.output = terminalEvent.data.output
  if (status === 'failed' && terminalEvent) {
    fold.error = terminalEvent.data.error as SerializedError | undefined
  }
  if (status === 'cancelled' && terminalEvent) {
    fold.cancellationReason =
      typeof terminalEvent.data.reason === 'string' ? terminalEvent.data.reason : undefined
  }
  if (status === 'retry_wait') fold.retryAt = lastRunEvent?.data.retryAt as string
  if (status === 'interrupted' || status === 'retry_wait') {
    fold.error = lastRunEvent?.data.error as SerializedError | undefined
  }
  fold.openWait = waitViews.find((wait) => wait.status === 'open')
  fold.lastRunEvent = lastRunEvent
  fold.terminalEvent = terminalEvent
  return fold
}

export function toRunView(fold: RunFold): RunView {
  const view: RunView = {
    runId: fold.runId,
    definitionId: fold.definitionId,
    revision: fold.revision,
    status: fold.status,
    input: fold.input,
    callCount: fold.calls.size,
  }
  if (fold.output !== undefined) view.output = fold.output
  if (fold.error !== undefined) view.error = fold.error
  if (fold.status === 'failed' && typeof fold.terminalEvent?.data.failedCallIndex === 'number') {
    view.failedCallIndex = fold.terminalEvent.data.failedCallIndex
  }
  if (fold.retryAt !== undefined) view.retryAt = fold.retryAt
  if (fold.createdAt !== undefined) view.createdAt = fold.createdAt
  if (fold.updatedAt !== undefined) view.updatedAt = fold.updatedAt
  if (fold.openWait) view.wait = fold.openWait
  if (fold.trigger !== undefined) view.trigger = fold.trigger
  if (fold.target !== undefined) view.target = fold.target
  return view
}
