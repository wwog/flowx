import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import {
  FlowxError,
  HandledItemFailure,
  retryPolicySchema,
  deserializeError,
  parseGraphRunTarget,
  restoreGraphUpstream,
  serializeError,
  runWorkflowGraph,
  z,
} from '@flowx/sdk'
import { isValidBlobId, type BlobStore } from '@flowx/blobs'
import type {
  GraphCallInfo,
  JsonValue,
  NodeEffect,
  NodeExecutionContext,
  SerializedError,
  WorkflowGraph,
} from '@flowx/sdk'
import {
  foldRun,
  toRunView,
} from './fold.ts'
import type { RunFold } from './fold.ts'
import { canonicalJson, sha256 } from './json.ts'
import { decideFailure } from './retry.ts'
import type { DefinitionsService } from './definitions.ts'
import type { AnyNodeDefinition, NodesService } from './nodes.ts'
import type {
  JournalEvent,
  ListRunsFilter,
  ListWaitsFilter,
  NewJournalEvent,
  RunStatus,
  RunStore,
  RunSummary,
  RunView,
  StartOptions,
  WaitView,
  WorkflowsService,
} from './types.ts'

class StopDrive extends Error {
  constructor() {
    super('flowx drive stopped')
    this.name = 'StopDrive'
  }
}

class SuspendSignal {
  readonly suspended = true
}

const BLOB_REF_KEY = '$flowxBlob'
const BLOB_SIZE_KEY = '$flowxBlobBytes'

function isBlobRef(value: unknown): value is { [BLOB_REF_KEY]: string; [BLOB_SIZE_KEY]: number } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 2 || !keys.includes(BLOB_REF_KEY) || !keys.includes(BLOB_SIZE_KEY)) {
    return false
  }
  const record = value as Record<string, unknown>
  return isValidBlobId(record[BLOB_REF_KEY]) && typeof record[BLOB_SIZE_KEY] === 'number'
}

interface DriveState {
  callIndex: number
  inFlight: boolean
  stopReason: 'suspended' | 'cancelled' | 'interrupted' | 'retry_wait' | null
  fatalError: FlowxError | undefined
  visited: Set<number>
}

const TERMINAL: ReadonlySet<RunStatus> = new Set<RunStatus>([
  'completed',
  'failed',
  'cancelled',
])

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validationMessage(error: unknown): string {
  if (error && typeof error === 'object' && Array.isArray((error as { issues?: unknown }).issues)) {
    const issues = (error as { issues: Array<{ path?: unknown[]; message?: string }> }).issues
    return issues
      .map((issue) => {
        const path = Array.isArray(issue.path) ? issue.path.join('.') : ''
        return `${path || '(root)'}: ${issue.message ?? 'invalid value'}`
      })
      .join('; ')
  }
  return errorMessage(error)
}

/** Both probes and live runs must be able to journal the parsed value. */
export function validateNodeValue(node: AnyNodeDefinition, kind: 'input' | 'output', value: unknown) {
  const parsed = node[kind].safeParse(value)
  const label = kind === 'input' ? 'input for' : 'output of'
  if (!parsed.success) {
    throw new FlowxError('SCHEMA_VALIDATION',
      `${label} node "${node.name}" failed validation: ${validationMessage(parsed.error)}`)
  }
  try {
    canonicalJson(parsed.data)
  } catch (error) {
    const jsonLabel = kind === 'input' ? 'validated input for' : label
    throw new FlowxError('SCHEMA_VALIDATION',
      `${jsonLabel} node "${node.name}" is not JSON: ${errorMessage(error)}`)
  }
  return parsed.data
}

export function prepareSuspension(node: AnyNodeDefinition, payload: unknown) {
  let normalized: JsonValue
  try {
    normalized = JSON.parse(canonicalJson(payload))
  } catch (error) {
    throw new FlowxError('SCHEMA_VALIDATION', `suspend payload must be JSON: ${errorMessage(error)}`)
  }
  try {
    return { payload: normalized, responseSchema: node.output.toJSONSchema() }
  } catch (error) {
    throw new FlowxError(
      'SCHEMA_VALIDATION',
      `node output schema for "${node.name}" cannot be expressed as JSON Schema: ${errorMessage(error)}`,
    )
  }
}

export interface RuntimeServiceOptions {
  /**
   * Top-level event payload fields whose JSON encoding exceeds this size are
   * stored in ctx.blobs (when a blobs service is present) and referenced
   * from the journal.  0 disables offloading.
   */
  blobThreshold?: number
}

export class RuntimeService implements WorkflowsService {
  readonly ctx: Context
  readonly errors: Array<{ runId: string; error: unknown }> = []

  private readonly store: RunStore
  private readonly definitions: DefinitionsService
  private readonly nodes: NodesService
  private readonly activeDrives = new Set<string>()
  private readonly requestedDrives = new Set<string>()
  private readonly idleWaiters: Array<() => void> = []
  private readonly abortControllers = new Map<string, AbortController>()
  private readonly retryTimers = new Map<string, NodeJS.Timeout>()
  private readonly terminalSummaries = new Map<string, RunSummary>()
  private readonly blobThreshold: number
  private shuttingDown = false

  constructor(ctx: Context, options: RuntimeServiceOptions = {}) {
    this.ctx = ctx
    this.store = ctx.runStore
    this.definitions = ctx.definitions
    this.nodes = ctx.nodes
    this.blobThreshold = options.blobThreshold ?? 32 * 1024
  }

  private requireReady(): void {
    if (this.shuttingDown || this.ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) {
      throw new FlowxError('INVALID_STATE', 'Host is not ready to run workflows')
    }
  }

  private previousScope(definitionId: string, graph: WorkflowGraph, nodeId: string, sourceId: string) {
    const source = this.readFold(sourceId)
    if (!source || source.definitionId !== definitionId || !TERMINAL.has(source.status)) {
      throw new FlowxError('UPSTREAM_UNAVAILABLE', '请选择当前工作流已结束的运行')
    }
    const record = this.definitions.get(definitionId, source.revision)
    if (!record) throw new FlowxError('UPSTREAM_UNAVAILABLE', '找不到来源运行的画布版本')
    // Reuse the last occurrence in a loop. A run stopped just before this
    // step (including a template error) may also supply its entire prefix.
    const occurrence = [...source.calls.values()].findLast(call =>
      (call.latest.data.graph as GraphCallInfo | undefined)?.nodeId === nodeId)
    const upstream = restoreGraphUpstream(graph, nodeId, {
      graph: this.loadDefinition(record).graph,
      input: source.input,
      target: source.target,
      upstream: source.upstream,
      prefixLength: occurrence ? occurrence.callIndex - 1 : source.calls.size,
      read(index, type, info) {
        const event = source.calls.get(index)?.latest
        if (!event?.data.graph || event.data.node !== type || canonicalJson(event.data.graph) !== canonicalJson(info)) {
          throw new FlowxError('UPSTREAM_UNAVAILABLE', '上游路径已变化，请先选择「运行到此节点」')
        }
        if (event.type === 'step/completed') return event.data.output
        if (event.type === 'step/failed' && event.data.handled && event.data.handled === info.loops?.at(-1)?.onError) {
          return new HandledItemFailure(index, Number(event.data.attempt), event.data.error as SerializedError)
        }
        throw new FlowxError('UPSTREAM_UNAVAILABLE', '上游步骤没有可用的输出，请先选择「运行到此节点」')
      },
    })
    return { upstream, input: source.input }
  }

  async start(
    definitionId: string,
    input?: unknown,
    options?: StartOptions,
  ): Promise<{ runId: string }> {
    this.requireReady()
    const record = this.definitions.get(definitionId)
    if (!record) {
      throw new FlowxError('DEFINITION_NOT_FOUND', `workflow definition "${definitionId}" was not found`)
    }
    const trigger = options?.trigger
    const type = trigger && typeof trigger === 'object' && 'type' in trigger ? trigger.type : undefined
    if (trigger != null && type !== 'manual' && type !== 'workflow' && !this.definitions.triggersEnabled(definitionId)) {
      throw new FlowxError('INVALID_STATE', `automatic triggers for "${definitionId}" are disabled`)
    }
    const definition = this.loadDefinition(record)
    if (definition.incompleteReason) throw new FlowxError('INVALID_GRAPH', definition.incompleteReason)
    const target = options?.target === undefined ? undefined : parseGraphRunTarget(options.target, definition.graph)
    const previous = target?.reuseRunId
      ? this.previousScope(definitionId, definition.graph, target.nodeId, target.reuseRunId) : undefined
    const parsedInput = input === undefined ? previous?.input ?? null : input
    try {
      canonicalJson(parsedInput)
    } catch (error) {
      throw new FlowxError(
        'SCHEMA_VALIDATION',
        `workflow input must be JSON: ${errorMessage(error)}`,
      )
    }

    let runId: string
    if (options?.runId !== undefined) {
      if (typeof options.runId !== 'string' || options.runId.length === 0) {
        throw new FlowxError('SCHEMA_VALIDATION', 'start option runId must be a non-empty string')
      }
      if (this.store.read(options.runId).length > 0) {
        throw new FlowxError('RUN_ALREADY_EXISTS', `run "${options.runId}" already exists`)
      }
      runId = options.runId
    } else {
      runId = randomUUID()
    }
    const data: Record<string, unknown> = {
      definitionId: record.id,
      revision: record.revision,
      input: parsedInput,
    }
    if (options?.trigger !== undefined) data.trigger = options.trigger
    if (target) data.target = target
    if (previous) data.upstream = previous.upstream
    this.appendEvent(runId, { type: 'run/created', data })
    this.requestDrive(runId)
    return { runId }
  }

  async resume(waitId: string, payload: unknown, key?: symbol): Promise<{ runId: string }> {
    this.requireReady()
    const located = this.locateWait(waitId)
    if (!located) throw new FlowxError('WAIT_NOT_FOUND', `wait "${waitId}" was not found`)
    const { fold, wait } = located

    if (wait.status === 'resolved') {
      throw new FlowxError('WAIT_ALREADY_RESOLVED', `wait "${waitId}" was already resolved`)
    }
    if (fold.status !== 'waiting' || wait.status !== 'open') {
      throw new FlowxError(
        'INVALID_STATE',
        `cannot resume wait "${waitId}": run is ${fold.status}`,
      )
    }

    if (wait.managed && (!key || this.nodes.get(wait.node)?.resumeKey !== key)) {
      throw new FlowxError('INVALID_STATE', '此等待由节点插件自动处理')
    }
    let parsedPayload: unknown
    try {
      const validator = z.fromJSONSchema(wait.responseSchema as never)
      const parsed = validator.safeParse(payload)
      if (!parsed.success) {
        throw new FlowxError(
          'SCHEMA_VALIDATION',
          `resume payload for wait "${waitId}" is invalid: ${validationMessage(parsed.error)}`,
        )
      }
      parsedPayload = parsed.data
    } catch (error) {
      if (error instanceof FlowxError) throw error
      throw new FlowxError(
        'SCHEMA_VALIDATION',
        `cannot validate resume payload against responseSchema: ${errorMessage(error)}`,
      )
    }
    try {
      parsedPayload = JSON.parse(canonicalJson(parsedPayload)) as unknown
    } catch (error) {
      throw new FlowxError('SCHEMA_VALIDATION', `resume payload must be JSON: ${errorMessage(error)}`)
    }

    const appended = this.appendConditional(
      fold.runId,
      (current) =>
        current.status === 'waiting' &&
        current.waitViews.some((item) => item.waitId === waitId && item.status === 'open'),
      { type: 'wait/resolved', data: { waitId, payload: parsedPayload } },
    )
    if (!appended) {
      throw new FlowxError('WAIT_ALREADY_RESOLVED', `wait "${waitId}" is no longer open`)
    }
    this.requestDrive(fold.runId)
    return { runId: fold.runId }
  }

  async cancel(runId: string, reason?: string): Promise<void> {
    const data: Record<string, unknown> = {}
    if (reason !== undefined) data.reason = reason
    const appended = this.appendConditional(
      runId,
      (current, events) => {
        if (!events.length) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
        return !TERMINAL.has(current.status)
      },
      { type: 'run/cancelled', data },
      false,
    )
    if (appended) {
      this.clearRetry(runId)
      this.abortControllers.get(runId)?.abort('cancelled')
    }
  }

  async retry(runId: string, expected: { callIndex: number; attempt: number }): Promise<void> {
    this.requireReady()
    const events = this.readEvents(runId)
    if (events.length === 0) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
    const fold = foldRun(runId, events)
    if (fold.status !== 'interrupted') {
      throw new FlowxError(
        'INVALID_STATE',
        `cannot retry run "${runId}": only interrupted runs can be retried (current: ${fold.status})`,
      )
    }
    const callIndex = fold.lastRunEvent?.data.callIndex
    const started = typeof callIndex === 'number' ? fold.calls.get(callIndex)?.latest : undefined
    if (!expected || started?.type !== 'step/started' || expected.callIndex !== callIndex ||
        expected.attempt !== started.data.attempt) {
      throw new FlowxError('INVALID_STATE', 'the interrupted attempt has changed')
    }
    const nodeName = String(started.data.node)
    if (!this.nodes.get(nodeName)) {
      throw new FlowxError(
        'NODE_NOT_FOUND',
        `node type "${nodeName}" is not installed; install the plugin before retrying`,
      )
    }
    const appended = this.appendConditional(
      runId,
      (current) => current.status === 'interrupted' && current.lastRunEvent?.seq === fold.lastRunEvent?.seq,
      { type: 'run/retried', data: { callIndex, attempt: expected.attempt } },
    )
    if (!appended) {
      throw new FlowxError('INVALID_STATE', `run "${runId}" is no longer interrupted`)
    }
    this.requestDrive(runId)
  }

  async confirm(runId: string, callIndex: number, attempt: number, output: unknown): Promise<void> {
    this.requireReady()
    const fold = this.readFold(runId)
    if (!fold) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
    const started = fold.calls.get(callIndex)?.latest
    if (fold.status !== 'interrupted' || fold.lastRunEvent?.data.callIndex !== callIndex ||
        started?.type !== 'step/started' || started.data.attempt !== attempt || started.data.effect !== 'external') {
      throw new FlowxError('INVALID_STATE', 'expected the interrupted external call and attempt')
    }
    const node = this.nodes.get(String(started.data.node))
    if (!node) throw new FlowxError('NODE_NOT_FOUND', 'install the node before confirming its result')
    if (node.effect !== 'external' || node.resumeKey) {
      throw new FlowxError('INVALID_STATE', 'this node cannot accept a manual result')
    }
    const parsed = validateNodeValue(node, 'output', output)
    const { inputHash, graph } = started.data
    // One atomic event both records the decision and closes the open call.
    const appended = this.appendConditional(runId, current =>
      current.status === 'interrupted' && current.lastRunEvent?.seq === fold.lastRunEvent?.seq, {
      type: 'step/completed',
      data: { callIndex, node: node.name, attempt, inputHash, graph, output: parsed, confirmed: true },
    })
    if (!appended) throw new FlowxError('INVALID_STATE', 'the interruption has changed')
    this.requestDrive(runId)
  }

  private view(fold: RunFold): RunView {
    const view = toRunView(fold)
    const index = fold.lastRunEvent?.data.callIndex
    if (fold.status === 'interrupted' && typeof index === 'number') {
      const started = fold.calls.get(index)?.latest
      if (started?.type === 'step/started' && typeof started.data.attempt === 'number') {
        const name = String(started.data.node)
        const node = this.nodes.get(name)
        view.interruption = {
          callIndex: index, attempt: started.data.attempt, node: name,
          canConfirm: started.data.effect === 'external' && node?.effect === 'external' && !node.resumeKey,
        }
      }
    }
    return view
  }

  async get(runId: string): Promise<RunView | undefined> {
    const fold = this.readFold(runId)
    return fold ? this.view(fold) : undefined
  }

  async list(filter?: ListRunsFilter): Promise<RunView[]> {
    const views: RunView[] = []
    for (const runId of this.store.listRunIds()) {
      if (filter?.definitionId !== undefined || filter?.status !== undefined) {
        const summary = this.readSummary(runId)
        if (!summary) continue
        if (filter.definitionId !== undefined && filter.definitionId !== summary.definitionId) continue
        if (filter.status !== undefined && filter.status !== summary.status) continue
      }
      const fold = this.readFold(runId)
      if (!fold) continue
      views.push(this.view(fold))
    }
    views.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    return views
  }

  // Terminal journals never change. Keep only immutable list metadata, including
  // the fields that identify the trigger, never the full plugin payload.
  private readSummary(runId: string): RunSummary | undefined {
    const cached = this.terminalSummaries.get(runId)
    if (cached) return cached
    // No input, output or wait payload is needed to decide whether to recover.
    const events = this.store.read(runId)
    if (!events.length) return undefined
    const fold = foldRun(runId, events)
    const { definitionId, revision, status, createdAt, updatedAt } = fold
    let trigger
    const metadata = isBlobRef(fold.trigger) ? events[0]?.data.triggerSummary : fold.trigger
    if (metadata && typeof metadata === 'object') {
      const source = metadata as Record<string, unknown>
      const fields: Record<string, string> = {}
      for (const key of ['type', 'plugin', 'triggerId', 'parentRunId', 'hook']) {
        if (typeof source[key] === 'string') fields[key] = source[key]
      }
      trigger = Object.freeze(fields)
    }
    const summary = Object.freeze({
      runId, definitionId, revision, status, createdAt, updatedAt, trigger, callCount: fold.calls.size,
      ...(fold.target && { target: Object.freeze(fold.target) }),
    })
    if (TERMINAL.has(status)) this.terminalSummaries.set(runId, summary)
    return summary
  }

  private summaries(definitionId?: string): RunSummary[] {
    if (this.store.listSummaries) return this.store.listSummaries(definitionId)
    const summaries: RunSummary[] = []
    for (const runId of this.store.listRunIds()) {
      const summary = this.readSummary(runId)
      if (!summary) continue
      if (definitionId !== undefined && summary.definitionId !== definitionId) continue
      summaries.push(summary)
    }
    return summaries
  }

  async listSummaries(filter?: ListRunsFilter): Promise<RunSummary[]> {
    const summaries = this.summaries(filter?.definitionId)
      .filter(run => filter?.status === undefined || filter.status === run.status)
    return summaries.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.runId.localeCompare(b.runId))
  }

  async listWaits(filter?: ListWaitsFilter): Promise<WaitView[]> {
    const waits: WaitView[] = []
    const ids = filter?.runId !== undefined ? [filter.runId] : filter?.onlyOpen
      ? this.summaries().filter(run => run.status === 'waiting').map(run => run.runId)
      : this.store.listRunIds()
    for (const runId of ids) {
      const fold = this.readFold(runId)
      if (!fold) continue
      for (const wait of fold.waitViews) {
        if (filter?.onlyOpen && wait.status !== 'open') continue
        waits.push(wait)
      }
    }
    waits.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return waits
  }

  async getWait(waitId: string): Promise<WaitView | undefined> {
    return this.locateWait(waitId)?.wait
  }

  async getEvents(runId: string): Promise<JournalEvent[]> {
    return this.readEvents(runId)
  }

  // Called in the same synchronous turn as the plugin switch. A suspended or
  // interrupted run may still dispatch a node from its pinned definition.
  canChangePlugins(): boolean {
    if (this.shuttingDown || this.activeDrives.size || this.requestedDrives.size) return false
    return this.summaries().every(run => TERMINAL.has(run.status))
  }

  waitForIdle(): Promise<void> {
    if (this.activeDrives.size === 0) return Promise.resolve()
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }

  /** Schedule every run that can make progress after a host restart. */
  recover(): void {
    for (const { runId, status } of this.summaries()) {
      if (status === 'running') this.requestDrive(runId)
      if (status === 'retry_wait') this.armRetry(runId)
    }
  }

  private clearRetry(runId: string): void {
    clearTimeout(this.retryTimers.get(runId))
    this.retryTimers.delete(runId)
  }

  private armRetry(runId: string): void {
    if (this.shuttingDown || this.retryTimers.has(runId)) return
    const tail = this.store.read(runId).at(-1)
    if (tail?.type !== 'run/retry-scheduled') return
    const deadline = Date.parse(String(tail.data.retryAt))
    if (!Number.isFinite(deadline)) throw new FlowxError('INVALID_STATE', 'invalid retry deadline')
    const timer = setTimeout(() => {
      this.retryTimers.delete(runId)
      if (this.shuttingDown) return
      if (Date.now() < deadline) return this.armRetry(runId)
      try {
        const appended = this.appendConditional(runId,
          fold => fold.status === 'retry_wait' && fold.lastRunEvent?.seq === tail.seq,
          { type: 'run/retrying', data: { callIndex: tail.data.callIndex, attempt: tail.data.attempt } })
        if (appended) this.requestDrive(runId)
      } catch (error) {
        this.errors.push({ runId, error })
        console.error(`[flowx] retry failed for run ${runId}:`, error)
      }
    }, Math.min(2_147_483_647, Math.max(0, deadline - Date.now())))
    this.retryTimers.set(runId, timer.unref())
  }

  shutdown(): void {
    this.shuttingDown = true
    for (const id of this.retryTimers.keys()) this.clearRetry(id)
    for (const controller of this.abortControllers.values()) controller.abort('shutdown')
    this.abortControllers.clear()
    this.requestedDrives.clear()
    for (const resolve of this.idleWaiters.splice(0)) resolve()
  }

  /**
   * Store large top-level payload fields as blobs, replacing each with a
   * small marker object.  Only runs when a blobs service is available.
   */
  private encodeEventData(data: Record<string, unknown>): Record<string, unknown> {
    const blobs = this.ctx.get<BlobStore>('blobs')
    if (!blobs || this.blobThreshold <= 0) return data
    let encoded: Record<string, unknown> | undefined
    for (const [key, value] of Object.entries(data)) {
      if (!['input', 'output', 'payload', 'responseSchema', 'trigger', 'error', 'upstream'].includes(key)) continue
      if (value === undefined || isBlobRef(value)) continue
      let text: string
      try {
        text = JSON.stringify(value)
      } catch {
        continue
      }
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') <= this.blobThreshold) {
        continue
      }
      const record = blobs.put(text)
      if (!encoded) encoded = { ...data }
      encoded[key] = { [BLOB_REF_KEY]: record.id, [BLOB_SIZE_KEY]: record.size }
      if (key === 'trigger' && value && typeof value === 'object') {
        encoded.triggerSummary = Object.fromEntries(Object.entries(value)
          .filter(([k, v]) => ['type', 'plugin', 'triggerId', 'parentRunId', 'hook'].includes(k) && typeof v === 'string'))
      }
    }
    return encoded ?? data
  }

  /**
   * Read a run's journal, transparently resolving blob markers written by
   * encodeEventData.  Runs with no blob markers are returned unchanged.
   */
  private readEvents(runId: string): JournalEvent[] {
    const events = this.store.read(runId)
    let hasRefs = false
    for (const event of events) {
      for (const value of Object.values(event.data)) {
        if (isBlobRef(value)) {
          hasRefs = true
          break
        }
      }
      if (hasRefs) break
    }
    if (!hasRefs) return events
    const blobs = this.ctx.get<BlobStore>('blobs')
    if (!blobs) {
      throw new FlowxError(
        'BLOB_STORE_UNAVAILABLE',
        `run "${runId}" references blobs, but no ctx.blobs service is enabled`,
        { kind: 'internal' },
      )
    }
    return events.map((event) => ({
      ...event,
      data: this.decodeEventData(runId, event.data, blobs),
    }))
  }

  private decodeEventData(
    runId: string,
    data: Record<string, unknown>,
    blobs: BlobStore,
  ): Record<string, unknown> {
    let decoded: Record<string, unknown> | undefined
    for (const [key, value] of Object.entries(data)) {
      if (!isBlobRef(value)) continue
      let resolved: unknown
      try {
        resolved = JSON.parse(blobs.getText(value[BLOB_REF_KEY])) as unknown
      } catch (error) {
        throw new FlowxError(
          'BLOB_UNAVAILABLE',
          `cannot read blob ${value[BLOB_REF_KEY]} for run "${runId}": ${errorMessage(error)}`,
          { kind: 'internal' },
        )
      }
      if (!decoded) decoded = { ...data }
      decoded[key] = resolved
    }
    return decoded ?? data
  }

  private readFold(runId: string): RunFold | undefined {
    const events = this.readEvents(runId)
    if (events.length === 0) return undefined
    return foldRun(runId, events)
  }

  private loadDefinition(record: NonNullable<ReturnType<DefinitionsService['get']>>) {
    try {
      return this.definitions.load(record)
    } catch (error) {
      throw new FlowxError(
        'DEFINITION_LOAD_FAILED',
        `cannot load workflow "${record.id}@${record.revision}": ${errorMessage(error)}`,
      )
    }
  }

  private locateWait(waitId: string): { fold: RunFold; wait: WaitView } | undefined {
    const indexed = this.store.findWaitRun?.(waitId)
    if (this.store.findWaitRun && indexed === undefined) return undefined
    for (const runId of indexed ? [indexed] : this.store.listRunIds()) {
      if (!indexed && !this.store.read(runId).some(e => e.type === 'step/waiting' && e.data.waitId === waitId)) continue
      const fold = this.readFold(runId)
      if (!fold) continue
      const wait = fold.waitViews.find((item) => item.waitId === waitId)
      if (wait) return { fold, wait }
    }
    return undefined
  }

  private appendEvent(runId: string, event: NewJournalEvent): JournalEvent {
    const data = this.encodeEventData(event.data)
    const appended = this.store.append(runId, [{ type: event.type, data }])[0]
    if (!appended) throw new Error(`run store did not return the appended event for ${runId}`)
    const hydrated: JournalEvent = { ...appended, data: event.data }
    this.ctx.emit('flowx/run-event', { runId, event: hydrated })
    return hydrated
  }

  private appendConditional(
    runId: string,
    predicate: (fold: RunFold, events: JournalEvent[]) => boolean,
    event: NewJournalEvent,
    hydrate = true,
  ): JournalEvent | undefined {
    const events = hydrate ? this.readEvents(runId) : this.store.read(runId)
    const fold = foldRun(runId, events)
    if (!predicate(fold, events)) return undefined
    return this.appendEvent(runId, event)
  }

  private requestDrive(runId: string): void {
    if (this.shuttingDown) return
    this.requestedDrives.add(runId)
    if (this.activeDrives.has(runId)) return
    this.activeDrives.add(runId)
    void this.driveLoop(runId)
  }

  private async driveLoop(runId: string): Promise<void> {
    try {
      while (!this.shuttingDown && this.requestedDrives.delete(runId)) {
        try {
          await this.driveOnce(runId)
        } catch (error) {
          if (error instanceof StopDrive) continue
          this.errors.push({ runId, error })
          console.error(`[flowx] drive failed for run ${runId}:`, error)
          this.requestedDrives.delete(runId)
          break
        }
      }
    } finally {
      this.activeDrives.delete(runId)
      if (!this.shuttingDown && this.requestedDrives.has(runId)) {
        this.requestDrive(runId)
      }
      this.notifyIdle()
    }
  }

  private notifyIdle(): void {
    if (this.activeDrives.size > 0) return
    for (const resolve of this.idleWaiters.splice(0)) resolve()
  }

  private async driveOnce(runId: string): Promise<void> {
    const initialEvents = this.readEvents(runId)
    if (initialEvents.length === 0) return
    const initialFold = foldRun(runId, initialEvents)
    if (initialFold.status !== 'running') return

    const record = this.definitions.get(initialFold.definitionId, initialFold.revision)
    if (!record) {
      this.appendConditional(
        runId,
        (fold) => fold.status === 'running',
        {
          type: 'run/failed',
          data: {
            error: {
              name: 'FlowxError',
              code: 'DEFINITION_NOT_FOUND',
              kind: 'internal',
              message: `definition ${initialFold.definitionId}@${initialFold.revision} was not found`,
            } satisfies SerializedError,
          },
        },
      )
      return
    }

    let workflow
    try {
      workflow = this.loadDefinition(record)
    } catch (error) {
      this.appendConditional(
        runId,
        (fold) => fold.status === 'running',
        {
          type: 'run/failed',
          data: {
            error: serializeError(
              error instanceof FlowxError
                ? error
                : new FlowxError('DEFINITION_LOAD_FAILED', errorMessage(error)),
            ),
          },
        },
      )
      return
    }

    const initiallyRecorded = [...initialFold.calls.keys()]
    const policies = new Map(workflow.graph.nodes.map(node => [node.id, node.retry]))
    const state: DriveState = {
      callIndex: 0,
      inFlight: false,
      stopReason: null,
      fatalError: undefined,
      visited: new Set(),
    }

    // One fold per drive. Every write advances our private journal cursor.
    // Any other writer (including a synchronous cancellation listener) makes
    // that cursor stale, so the driver can no longer publish a result.
    let seq = initialEvents.at(-1)!.seq
    const resolved = new Map(initialFold.waitViews.map(wait => [wait.waitId, wait]))
    const append = (event: NewJournalEvent): number => {
      if (this.shuttingDown || state.stopReason) throw new StopDrive()
      const data = this.encodeEventData(event.data)
      const encoded = { type: event.type, data }
      const written = this.store.appendIfSeq
        ? this.store.appendIfSeq(runId, seq, encoded)
        : this.store.read(runId).at(-1)?.seq === seq && this.store.append(runId, [encoded])[0]
      if (!written) {
        state.stopReason = 'cancelled'
        throw new StopDrive()
      }
      seq = written.seq
      this.ctx.emit('flowx/run-event', { runId, event: { ...written, data: event.data } })
      return written.seq
    }
    let failedCallIndex: number | undefined
    const failRun = (error: unknown, index?: number): void => {
      append({ type: 'run/failed', data: { error: serializeError(error), ...(index && { failedCallIndex: index }) } })
    }

    const executeNode = async (
      index: number,
      name: string,
      rawInput: unknown,
      inputHash: string,
      attempt: number,
      graph: GraphCallInfo,
      context?: Record<string, unknown>,
    ): Promise<unknown> => {
      const meta = { callIndex: index, node: name, attempt, inputHash, graph }
      const node = this.nodes.get(name)
      let parsedInput: JsonValue
      try {
        if (!node) throw new FlowxError('NODE_NOT_FOUND', `node type "${name}" is not installed`)
        parsedInput = validateNodeValue(node, 'input', rawInput)
      } catch (error) {
        append({ type: 'step/failed', data: { ...meta, error: serializeError(error) } })
        throw error
      }

      const effect = node.effect
      const controller = new AbortController()
      let startedSeq: number | undefined
      let suspended = false
      const settle = (event: NewJournalEvent) => {
        if (seq !== startedSeq || controller.signal.aborted) throw new StopDrive()
        append(event)
      }
      const exec: NodeExecutionContext = {
        workflow: { definitionId: record.id, workflowTitle: record.title },
        graphContext: context,
        runId,
        callIndex: index,
        attempt,
        signal: controller.signal,
        idempotencyKey: `${runId}:${index}`,
        suspend: (payload: JsonValue): never => {
          if (this.abortControllers.get(runId) !== controller) throw new StopDrive()
          const { payload: normalized, responseSchema } = prepareSuspension(node, payload)
          settle({
            type: 'step/waiting',
            data: {
              ...meta, waitId: randomUUID(), payload: normalized, responseSchema,
              ...(node.resumeKey && { managed: true }),
            },
          })
          suspended = true
          state.stopReason = 'suspended'
          throw new SuspendSignal()
        },
      }

      let result: unknown
      // A synchronous step/started listener can cancel or stop the host.
      this.abortControllers.set(runId, controller)
      try {
        startedSeq = append({
          type: 'step/started',
          data: { ...meta, effect, ...(context ? { graphContext: true } : {}), input: parsedInput },
        })
        if (controller.signal.aborted || this.shuttingDown) throw new StopDrive()
        result = await node.execute(parsedInput, exec)
      } catch (error) {
        if (!startedSeq || error instanceof StopDrive) throw error
        if (suspended || error instanceof SuspendSignal || controller.signal.aborted || this.shuttingDown) {
          throw new StopDrive()
        }
        const serialized = serializeError(error)
        const decision = decideFailure(serialized, effect, attempt, policies.get(graph.nodeId))
        const data = { callIndex: index, attempt, node: name, error: serialized, graph }
        if (decision.action === 'retry') {
          settle({ type: 'run/retry-scheduled', data: { ...data, retryAt: decision.retryAt } })
          state.stopReason = 'retry_wait'
          this.armRetry(runId)
          throw new StopDrive()
        }
        if (decision.action === 'interrupt') {
          settle({ type: 'run/interrupted', data })
          state.stopReason = 'interrupted'
          throw new StopDrive()
        }
        if (decision.action === 'cancel') {
          settle({ type: 'run/cancelled', data: { ...data, reason: serialized.message } })
          state.stopReason = 'cancelled'
          throw new StopDrive()
        }
        // Only execution failures can be handled. A rejected input, invalid
        // output, engine error or unconfirmed effect never reaches this path.
        const itemFailure = serialized.kind !== 'internal' && serialized.code !== 'SCHEMA_VALIDATION'
        const handled = itemFailure && initialFold.target?.nodeId !== graph.nodeId ? graph.loops?.at(-1)?.onError : undefined
        settle({ type: 'step/failed', data: { ...meta, error: serialized,
          ...(itemFailure && { itemFailure }), ...(handled && { handled }) } })
        if (handled) return new HandledItemFailure(index, attempt, serialized)
        if (itemFailure) failedCallIndex = index
        throw deserializeError(serialized)
      } finally {
        if (this.abortControllers.get(runId) === controller) {
          this.abortControllers.delete(runId)
        }
      }

      if (suspended || controller.signal.aborted || this.shuttingDown || state.stopReason) throw new StopDrive()
      let parsedOutput: JsonValue
      try {
        parsedOutput = validateNodeValue(node, 'output', result)
      } catch (error) {
        settle({ type: 'step/failed', data: { ...meta, error: serializeError(error) } })
        throw error
      }

      settle({ type: 'step/completed', data: { ...meta, output: parsedOutput } })
      return parsedOutput
    }

    const interruptOpenStep = (index: number, error: FlowxError): never => {
      append({ type: 'run/interrupted', data: { callIndex: index, error: serializeError(error) } })
      state.stopReason = 'interrupted'
      throw new StopDrive()
    }

    const executeCall = async (
      index: number,
      name: string,
      rawInput: unknown,
      graph: GraphCallInfo,
      context?: Record<string, unknown>,
    ): Promise<unknown> => {
      if (this.shuttingDown) throw new StopDrive()
      let inputHash: string
      try {
        inputHash = sha256(canonicalJson(context ? { input: rawInput, context } : rawInput))
      } catch (error) {
        const invalid = new FlowxError(
          'SCHEMA_VALIDATION',
          `ctx.call input must be JSON: ${errorMessage(error)}`,
        )
        state.fatalError = invalid
        throw invalid
      }

      const record = initialFold.calls.get(index)?.latest
      if (record) {
        const { attempt } = record.data
        if (record.data.node !== name || record.data.inputHash !== inputHash ||
            typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1 ||
            !record.data.graph || canonicalJson(record.data.graph) !== canonicalJson(graph)) {
          const violation = new FlowxError(
            'DETERMINISM_VIOLATION',
            `replay mismatch at callIndex ${index}: node, input, attempt or graph location mismatch`,
            { kind: 'internal' },
          )
          state.fatalError = violation
          throw violation
        }

        if (record.type === 'step/completed') return record.data.output
        if (record.type === 'step/failed') {
          const error = record.data.error as SerializedError
          if (!record.data.handled) {
            if (record.data.itemFailure === true) failedCallIndex = index
            throw deserializeError(error)
          }
          if (record.data.handled !== graph.loops?.at(-1)?.onError) {
            throw new FlowxError('DETERMINISM_VIOLATION', `item failure mismatch at callIndex ${index}`, { kind: 'internal' })
          }
          return new HandledItemFailure(index, attempt, error)
        }
        if (record.type === 'step/waiting') {
          const wait = resolved.get(String(record.data.waitId))
          if (wait?.status !== 'resolved') {
            state.stopReason = 'suspended'
            throw new StopDrive()
          }
          append({
            type: 'step/completed',
            data: { callIndex: index, node: name, attempt, inputHash,
              output: wait.resolvedPayload, graph },
          })
          return wait.resolvedPayload
        }
        if (record.type === 'step/started') {
          const node = this.nodes.get(name)
          // The next step/started consumes the decision, even if the host then crashes.
          const tail = initialEvents.at(-1)!
          const authorized = tail.type === 'run/retried' && tail.data.callIndex === index && tail.data.attempt === attempt
          if (!authorized) {
            if (!node) {
              interruptOpenStep(index, new FlowxError(
                'NODE_NOT_FOUND',
                `node type "${name}" is not installed`,
              ))
            }
            const recordedEffect = record.data.effect as NodeEffect
            const snapshotRetryable =
              recordedEffect === 'pure' || recordedEffect === 'idempotent'
            if (!snapshotRetryable || node!.effect === 'external') {
              interruptOpenStep(index, new FlowxError(
                'INTERRUPTED',
                `run was interrupted while external node "${name}" was executing`,
                { kind: 'uncertain' },
              ))
            }
            if (attempt >= retryPolicySchema.parse(policies.get(graph.nodeId) ?? {}).maxAttempts) {
              interruptOpenStep(index, new FlowxError(
                'RETRY_LIMIT', `automatic attempt limit reached for "${name}"`, { kind: 'internal' },
              ))
            }
          } else if (!node) {
            interruptOpenStep(index, new FlowxError(
              'NODE_NOT_FOUND',
              `node type "${name}" is not installed`,
            ))
          }
          return executeNode(index, name, rawInput, inputHash, attempt + 1, graph, context)
        }
        const corruption = new FlowxError(
          'INVALID_STATE',
          `unknown step record type "${record.type}" at callIndex ${index}`,
          { kind: 'internal' },
        )
        state.fatalError = corruption
        throw corruption
      }

      return executeNode(index, name, rawInput, inputHash, 1, graph, context)
    }

    const call = async (name: string, input: unknown, graph: GraphCallInfo, context?: Record<string, unknown>): Promise<unknown> => {
      if (state.fatalError) throw state.fatalError
      if (state.stopReason) throw new StopDrive()
      if (state.inFlight) throw new FlowxError('CONCURRENT_CALL', 'ctx.call is already in flight', { kind: 'internal' })
      const index = ++state.callIndex
      state.visited.add(index)
      state.inFlight = true
      try {
        return await executeCall(index, name, input, graph, context)
      } finally {
        state.inFlight = false
      }
    }

    let output: unknown
    let failure: unknown
    try {
      output = await runWorkflowGraph({
        input: initialFold.input, upstream: initialFold.upstream, call,
        usesGraphContext: name => {
          const call = initialFold.calls.get(state.callIndex + 1)
          // A finished call must use the input mode it was hashed with, even
          // if the plugin was removed or has changed since it ran.
          const installed = this.nodes.get(name)
          if (call && (!installed || call.latest.type !== 'step/started')) {
            return call.history.some(event => event.data.graphContext === true)
          }
          return installed?.graphContext === true
        },
      }, workflow.graph, initialFold.target)
    } catch (error) {
      failure = error ?? new Error('graph execution failed')
    }

    // A host shutdown aborts in-flight nodes but must not append failures or
    // cancellations after the store is disposed; the journal stays recoverable.
    if (this.shuttingDown) return
    if (state.stopReason) return
    if (state.fatalError) {
      failRun(state.fatalError)
      return
    }
    if (state.inFlight) {
      failRun(
        new FlowxError(
          'CONCURRENT_CALL',
          'workflow finished before its last ctx.call settled',
          { kind: 'internal' },
        ),
      )
      return
    }
    for (const index of initiallyRecorded) {
      if (!state.visited.has(index)) {
        failRun(
          new FlowxError(
            'DETERMINISM_VIOLATION',
            `replay did not consume recorded callIndex ${index}; the graph took a different path`,
            { kind: 'internal' },
          ),
        )
        return
      }
    }
    if (failure !== undefined) {
      if (failure instanceof StopDrive) return
      failRun(failure, failedCallIndex)
      return
    }
    try {
      canonicalJson(output)
    } catch (error) {
      failRun(
        new FlowxError('SCHEMA_VALIDATION', `workflow output must be JSON: ${errorMessage(error)}`),
      )
      return
    }

    append({ type: 'run/completed', data: { output } })
  }
}

export function isTerminalStatus(status: RunStatus): boolean {
  return TERMINAL.has(status)
}
