import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import {
  FlowxError,
  deserializeError,
  serializeError,
  z,
} from '@flowx/sdk'
import { isValidBlobId, type BlobStore } from '@flowx/blobs'
import type {
  GraphCallInfo,
  GraphLoopFrame,
  JsonValue,
  NodeEffect,
  NodeCallOptions,
  NodeExecutionContext,
  SerializedError,
  WorkflowContext,
} from '@flowx/sdk'
import {
  foldRun,
  hasUnusedRetryAuthorization,
  latestStep,
  toRunView,
  waitResolvedEvent,
} from './fold.ts'
import type { RunFold } from './fold.ts'
import { canonicalJson, sha256 } from './json.ts'
import type { DefinitionsService } from './definitions.ts'
import type { AnyNodeDefinition, NodesService } from './nodes.ts'
import type {
  JournalEvent,
  ListRunsFilter,
  ListWaitsFilter,
  NewJournalEvent,
  RunStatus,
  RunStore,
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

/**
 * Validate the optional trace metadata at the ctx.call boundary.  It is
 * stored next to a step's input/output so a canvas history can relate every
 * call to its graph node and enclosing loop iterations.  It never
 * participates in inputHash or replay matching.
 */
function normalizeGraphCallInfo(value: unknown): GraphCallInfo | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FlowxError('SCHEMA_VALIDATION', 'ctx.call options.graph must be an object')
  }
  const record = value as Record<string, unknown>
  if (typeof record.nodeId !== 'string' || record.nodeId.length === 0) {
    throw new FlowxError('SCHEMA_VALIDATION', 'ctx.call options.graph.nodeId must be a non-empty string')
  }
  const info: GraphCallInfo = { nodeId: record.nodeId }
  if (record.loops === undefined) return info
  if (!Array.isArray(record.loops)) {
    throw new FlowxError('SCHEMA_VALIDATION', 'ctx.call options.graph.loops must be an array')
  }
  const loops: GraphLoopFrame[] = []
  for (const [index, raw] of record.loops.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new FlowxError('SCHEMA_VALIDATION', `ctx.call options.graph.loops[${index}] must be an object`)
    }
    const loop = raw as Record<string, unknown>
    if (typeof loop.nodeId !== 'string' || loop.nodeId.length === 0) {
      throw new FlowxError(
        'SCHEMA_VALIDATION',
        `ctx.call options.graph.loops[${index}].nodeId must be a non-empty string`,
      )
    }
    if (loop.kind !== 'loop' && loop.kind !== 'foreach') {
      throw new FlowxError(
        'SCHEMA_VALIDATION',
        `ctx.call options.graph.loops[${index}].kind must be "loop" or "foreach"`,
      )
    }
    if (
      typeof loop.index !== 'number' ||
      !Number.isInteger(loop.index) ||
      loop.index < 0 ||
      typeof loop.total !== 'number' ||
      !Number.isInteger(loop.total) ||
      loop.total < 0 ||
      loop.index >= loop.total
    ) {
      throw new FlowxError(
        'SCHEMA_VALIDATION',
        `ctx.call options.graph.loops[${index}] must have integer index/total with 0 <= index < total`,
      )
    }
    loops.push({
      nodeId: loop.nodeId,
      kind: loop.kind,
      index: loop.index,
      total: loop.total,
    })
  }
  if (loops.length > 0) info.loops = loops
  return info
}

function graphData(graph: GraphCallInfo | undefined): { graph?: GraphCallInfo } {
  return graph === undefined ? {} : { graph }
}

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
  stopReason: 'suspended' | 'cancelled' | 'interrupted' | null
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

function numberField(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringField(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function jsonSchemaOf(definition: AnyNodeDefinition): unknown {
  try {
    return definition.output.toJSONSchema()
  } catch (error) {
    throw new FlowxError(
      'SCHEMA_VALIDATION',
      `node output schema for "${definition.name}" cannot be expressed as JSON Schema: ${errorMessage(error)}`,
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
  private readonly blobThreshold: number
  private shuttingDown = false

  constructor(ctx: Context, options: RuntimeServiceOptions = {}) {
    this.ctx = ctx
    this.store = ctx.runStore
    this.definitions = ctx.definitions
    this.nodes = ctx.nodes
    this.blobThreshold = options.blobThreshold ?? 32 * 1024
  }

  async start(
    definitionId: string,
    input?: unknown,
    options?: StartOptions,
  ): Promise<{ runId: string }> {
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

    const rawInput = input === undefined ? null : input
    let parsedInput: unknown = rawInput
    if (definition.input) {
      const parsed = definition.input.safeParse(rawInput)
      if (!parsed.success) {
        throw new FlowxError(
          'SCHEMA_VALIDATION',
          `workflow "${definitionId}" input is invalid: ${validationMessage(parsed.error)}`,
        )
      }
      parsedInput = parsed.data
    }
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
    this.appendEvent(runId, { type: 'run/created', data })
    this.requestDrive(runId)
    return { runId }
  }

  async resume(waitId: string, payload: unknown): Promise<{ runId: string }> {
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

    let parsedPayload: unknown = payload
    if (wait.responseSchema !== undefined && wait.responseSchema !== null) {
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
    const fold = this.readFold(runId)
    if (!fold) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
    if (TERMINAL.has(fold.status)) return
    const data: Record<string, unknown> = {}
    if (reason !== undefined) data.reason = reason
    const appended = this.appendConditional(
      runId,
      (current) => !TERMINAL.has(current.status),
      { type: 'run/cancelled', data },
    )
    if (appended) {
      this.abortControllers.get(runId)?.abort('cancelled')
    }
  }

  async retry(runId: string): Promise<void> {
    const events = this.readEvents(runId)
    if (events.length === 0) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
    const fold = foldRun(runId, events)
    if (fold.status !== 'interrupted') {
      throw new FlowxError(
        'INVALID_STATE',
        `cannot retry run "${runId}": only interrupted runs can be retried (current: ${fold.status})`,
      )
    }
    const interruption = [...events].reverse().find((event) => event.type === 'run/interrupted')
    const callIndex = interruption?.data.callIndex
    if (typeof callIndex !== 'number') {
      throw new FlowxError('INVALID_STATE', `run "${runId}" has no interrupted call to retry`)
    }
    const started = latestStep(events, callIndex)
    const nodeName = stringField(started?.data.node, '')
    if (!this.nodes.get(nodeName)) {
      throw new FlowxError(
        'NODE_NOT_FOUND',
        `node type "${nodeName}" is not installed; install the plugin before retrying`,
      )
    }
    const appended = this.appendConditional(
      runId,
      (current) => current.status === 'interrupted',
      { type: 'run/retried', data: { callIndex } },
    )
    if (!appended) {
      throw new FlowxError('INVALID_STATE', `run "${runId}" is no longer interrupted`)
    }
    this.requestDrive(runId)
  }

  async get(runId: string): Promise<RunView | undefined> {
    const fold = this.readFold(runId)
    return fold ? toRunView(fold) : undefined
  }

  async list(filter?: ListRunsFilter): Promise<RunView[]> {
    const views: RunView[] = []
    for (const runId of this.store.listRunIds()) {
      const fold = this.readFold(runId)
      if (!fold) continue
      if (filter?.definitionId !== undefined && fold.definitionId !== filter.definitionId) continue
      if (filter?.status !== undefined && fold.status !== filter.status) continue
      views.push(toRunView(fold))
    }
    views.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    return views
  }

  async listWaits(filter?: ListWaitsFilter): Promise<WaitView[]> {
    const waits: WaitView[] = []
    for (const runId of this.store.listRunIds()) {
      if (filter?.runId !== undefined && filter.runId !== runId) continue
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

  waitForIdle(): Promise<void> {
    if (this.activeDrives.size === 0) return Promise.resolve()
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }

  /** Schedule every run that can make progress after a host restart. */
  recover(): void {
    for (const runId of this.store.listRunIds()) {
      const fold = this.readFold(runId)
      if (fold?.status === 'running') this.requestDrive(runId)
    }
  }

  shutdown(): void {
    this.shuttingDown = true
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
    for (const runId of this.store.listRunIds()) {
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
  ): JournalEvent | undefined {
    const events = this.readEvents(runId)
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
    const state: DriveState = {
      callIndex: 0,
      inFlight: false,
      stopReason: null,
      fatalError: undefined,
      visited: new Set(),
    }

    const failRun = (error: unknown): void => {
      this.appendConditional(
        runId,
        (fold) => fold.status === 'running',
        { type: 'run/failed', data: { error: serializeError(error) } },
      )
    }

    const stillSameStarted = (
      events: JournalEvent[],
      index: number,
      name: string,
      attempt: number,
    ): boolean => {
      const latest = latestStep(events, index)
      return (
        latest?.type === 'step/started' &&
        latest.data.node === name &&
        numberField(latest.data.attempt, 0) === attempt
      )
    }

    const appendIfRunningAndSameStarted = (
      index: number,
      name: string,
      attempt: number,
      event: NewJournalEvent,
    ): JournalEvent | undefined =>
      this.appendConditional(
        runId,
        (fold, events) =>
          fold.status === 'running' && stillSameStarted(events, index, name, attempt),
        event,
      )

    const executeNode = async (
      index: number,
      name: string,
      rawInput: unknown,
      inputHash: string,
      attempt: number,
      graph?: GraphCallInfo,
    ): Promise<unknown> => {
      const traced = graphData(graph)
      const node = this.nodes.get(name)
      if (!node) {
        const error = new FlowxError('NODE_NOT_FOUND', `node type "${name}" is not installed`)
        const appended = this.appendConditional(
          runId,
          (fold) => fold.status === 'running',
          {
            type: 'step/failed',
            data: {
              callIndex: index,
              node: name,
              attempt,
              inputHash,
              error: serializeError(error),
              ...traced,
            },
          },
        )
        if (!appended) {
          state.stopReason = 'cancelled'
          throw new StopDrive()
        }
        throw error
      }

      const parsedInput = node.input.safeParse(rawInput)
      if (!parsedInput.success) {
        const error = new FlowxError(
          'SCHEMA_VALIDATION',
          `input for node "${name}" failed validation: ${validationMessage(parsedInput.error)}`,
        )
        const appended = this.appendConditional(
          runId,
          (fold) => fold.status === 'running',
          {
            type: 'step/failed',
            data: {
              callIndex: index,
              node: name,
              attempt,
              inputHash,
              error: serializeError(error),
              ...traced,
            },
          },
        )
        if (!appended) {
          state.stopReason = 'cancelled'
          throw new StopDrive()
        }
        throw error
      }
      try {
        canonicalJson(parsedInput.data)
      } catch (error) {
        const validationError = new FlowxError(
          'SCHEMA_VALIDATION',
          `validated input for node "${name}" is not JSON: ${errorMessage(error)}`,
        )
        this.appendConditional(
          runId,
          (fold) => fold.status === 'running',
          {
            type: 'step/failed',
            data: {
              callIndex: index,
              node: name,
              attempt,
              inputHash,
              error: serializeError(validationError),
              ...traced,
            },
          },
        )
        throw validationError
      }

      const started = this.appendConditional(
        runId,
        (fold) => fold.status === 'running',
        {
          type: 'step/started',
          data: {
            callIndex: index,
            node: name,
            effect: node.effect,
            input: parsedInput.data,
            inputHash,
            attempt,
            ...traced,
          },
        },
      )
      if (!started) {
        state.stopReason = 'cancelled'
        throw new StopDrive()
      }

      const controller = new AbortController()
      this.abortControllers.set(runId, controller)
      let suspended = false
      let suspendPayload: JsonValue | undefined

      const exec: NodeExecutionContext = {
        runId,
        callIndex: index,
        attempt,
        signal: controller.signal,
        idempotencyKey: `${runId}:${index}`,
        suspend: (payload: JsonValue): never => {
          let normalized: unknown
          try {
            normalized = JSON.parse(canonicalJson(payload)) as unknown
          } catch (error) {
            throw new FlowxError(
              'SCHEMA_VALIDATION',
              `suspend payload must be JSON: ${errorMessage(error)}`,
            )
          }
          const responseSchema = jsonSchemaOf(node)
          const waitId = randomUUID()
          const appended = appendIfRunningAndSameStarted(index, name, attempt, {
            type: 'step/waiting',
            data: {
              callIndex: index,
              node: name,
              attempt,
              inputHash,
              waitId,
              payload: normalized,
              responseSchema,
              ...traced,
            },
          })
          if (!appended) {
            state.stopReason = 'cancelled'
            suspended = true
            throw new StopDrive()
          }
          suspended = true
          suspendPayload = payload
          state.stopReason = 'suspended'
          throw new SuspendSignal()
        },
      }

      let result: unknown
      try {
        result = await node.execute(parsedInput.data, exec)
      } catch (error) {
        if (suspended) {
          void suspendPayload
          throw new StopDrive()
        }
        if (error instanceof SuspendSignal) throw new StopDrive()
        if (error instanceof StopDrive) throw error
        if (this.shuttingDown) throw new StopDrive()
        if (!this.isRunning(runId)) {
          state.stopReason = 'cancelled'
          throw new StopDrive()
        }
        const serialized = serializeError(error)
        const appended = appendIfRunningAndSameStarted(index, name, attempt, {
          type: 'step/failed',
          data: {
            callIndex: index,
            node: name,
            attempt,
            inputHash,
            error: serialized,
            ...traced,
          },
        })
        if (!appended) {
          state.stopReason = 'cancelled'
          throw new StopDrive()
        }
        throw deserializeError(serialized)
      } finally {
        if (this.abortControllers.get(runId) === controller) {
          this.abortControllers.delete(runId)
        }
      }

      if (suspended) throw new StopDrive()
      if (this.shuttingDown) throw new StopDrive()
      if (state.stopReason) throw new StopDrive()
      if (!this.isRunning(runId)) {
        state.stopReason = 'cancelled'
        throw new StopDrive()
      }

      const parsedOutput = node.output.safeParse(result)
      if (!parsedOutput.success) {
        const error = new FlowxError(
          'SCHEMA_VALIDATION',
          `output of node "${name}" failed validation: ${validationMessage(parsedOutput.error)}`,
        )
        const appended = appendIfRunningAndSameStarted(index, name, attempt, {
          type: 'step/failed',
          data: {
            callIndex: index,
            node: name,
            attempt,
            inputHash,
            error: serializeError(error),
            ...traced,
          },
        })
        if (!appended) {
          state.stopReason = 'cancelled'
          throw new StopDrive()
        }
        throw error
      }
      try {
        canonicalJson(parsedOutput.data)
      } catch (error) {
        const validationError = new FlowxError(
          'SCHEMA_VALIDATION',
          `output of node "${name}" is not JSON: ${errorMessage(error)}`,
        )
        this.appendConditional(
          runId,
          (fold, events) =>
            fold.status === 'running' && stillSameStarted(events, index, name, attempt),
          {
            type: 'step/failed',
            data: {
              callIndex: index,
              node: name,
              attempt,
              inputHash,
              error: serializeError(validationError),
              ...traced,
            },
          },
        )
        throw validationError
      }

      const completed = appendIfRunningAndSameStarted(index, name, attempt, {
        type: 'step/completed',
        data: {
          callIndex: index,
          node: name,
          attempt,
          inputHash,
          output: parsedOutput.data,
          ...traced,
        },
      })
      if (!completed) {
        state.stopReason = 'cancelled'
        throw new StopDrive()
      }
      return parsedOutput.data
    }

    const interruptOpenStep = (
      index: number,
      startedSeq: number,
      error: FlowxError,
    ): never => {
      const appended = this.appendConditional(
        runId,
        (fold, events) => {
          const latest = latestStep(events, index)
          return (
            fold.status === 'running' &&
            latest?.type === 'step/started' &&
            latest.seq === startedSeq
          )
        },
        {
          type: 'run/interrupted',
          data: { callIndex: index, error: serializeError(error) },
        },
      )
      state.stopReason = appended ? 'interrupted' : 'cancelled'
      throw new StopDrive()
    }

    const executeCall = async (
      index: number,
      name: string,
      rawInput: unknown,
      graph?: GraphCallInfo,
    ): Promise<unknown> => {
      const events = this.readEvents(runId)
      const fold = foldRun(runId, events)
      if (fold.status !== 'running') {
        state.stopReason = fold.status === 'waiting' ? 'suspended' : 'cancelled'
        throw new StopDrive()
      }

      let inputHash: string
      try {
        inputHash = sha256(canonicalJson(rawInput))
      } catch (error) {
        const invalid = new FlowxError(
          'SCHEMA_VALIDATION',
          `ctx.call input must be JSON: ${errorMessage(error)}`,
        )
        state.fatalError = invalid
        throw invalid
      }

      const record = latestStep(events, index)
      if (record) {
        if (record.data.node !== name || record.data.inputHash !== inputHash) {
          const violation = new FlowxError(
            'DETERMINISM_VIOLATION',
            `replay mismatch at callIndex ${index}: recorded node ${String(record.data.node)} differs from ${name} or its input changed`,
          )
          state.fatalError = violation
          throw violation
        }

        if (record.type === 'step/completed') return record.data.output
        if (record.type === 'step/failed') {
          throw deserializeError(record.data.error as SerializedError)
        }
        if (record.type === 'step/waiting') {
          const waitId = stringField(record.data.waitId, '')
          const resolved = waitResolvedEvent(events, waitId)
          if (!resolved) {
            state.stopReason = 'suspended'
            throw new StopDrive()
          }
          const appended = this.appendConditional(
            runId,
            (current, currentEvents) =>
              current.status === 'running' &&
              latestStep(currentEvents, index)?.seq === record.seq,
            {
              type: 'step/completed',
              data: {
                callIndex: index,
                node: name,
                attempt: record.data.attempt,
                inputHash: record.data.inputHash,
                output: resolved.data.payload,
                ...(record.data.graph !== undefined ? { graph: record.data.graph } : graphData(graph)),
              },
            },
          )
          if (!appended) {
            state.stopReason = 'cancelled'
            throw new StopDrive()
          }
          return resolved.data.payload
        }
        if (record.type === 'step/started') {
          const attempt = numberField(record.data.attempt, 1)
          const node = this.nodes.get(name)
          const authorized = hasUnusedRetryAuthorization(events, index)
          if (!authorized) {
            if (!node) {
              interruptOpenStep(index, record.seq, new FlowxError(
                'NODE_NOT_FOUND',
                `node type "${name}" is not installed`,
              ))
            }
            const recordedEffect = record.data.effect as NodeEffect
            const snapshotRetryable =
              recordedEffect === 'pure' || recordedEffect === 'idempotent'
            if (!snapshotRetryable || node!.effect === 'external') {
              interruptOpenStep(index, record.seq, new FlowxError(
                'INTERRUPTED',
                `run was interrupted while external node "${name}" was executing`,
              ))
            }
          } else if (!node) {
            interruptOpenStep(index, record.seq, new FlowxError(
              'NODE_NOT_FOUND',
              `node type "${name}" is not installed`,
            ))
          }
          return executeNode(index, name, rawInput, inputHash, attempt + 1, graph)
        }
        const corruption = new FlowxError(
          'INVALID_STATE',
          `unknown step record type "${record.type}" at callIndex ${index}`,
        )
        state.fatalError = corruption
        throw corruption
      }

      return executeNode(index, name, rawInput, inputHash, 1, graph)
    }

    const handled = <T>(promise: Promise<T>): Promise<T> => {
      // An un-awaited ctx.call must not crash the host with an unhandled
      // rejection: the run is failed explicitly via state.fatalError, and
      // awaiters still observe the rejection.
      promise.catch(() => undefined)
      return promise
    }

    const call = ((name: string, input: unknown, options?: NodeCallOptions): Promise<unknown> => {
      if (state.fatalError) return handled(Promise.reject(state.fatalError))
      if (state.stopReason) return handled(Promise.reject(new StopDrive()))
      if (state.inFlight) {
        const error = new FlowxError(
          'CONCURRENT_CALL',
          'ctx.call is already in flight; await the previous call before starting another',
        )
        state.fatalError = error
        return handled(Promise.reject(error))
      }
      let graph: GraphCallInfo | undefined
      try {
        graph = normalizeGraphCallInfo(options?.graph)
      } catch (error) {
        const invalid =
          error instanceof FlowxError
            ? error
            : new FlowxError('SCHEMA_VALIDATION', `ctx.call options.graph is invalid: ${errorMessage(error)}`)
        state.fatalError = invalid
        return handled(Promise.reject(invalid))
      }
      state.callIndex += 1
      const index = state.callIndex
      state.visited.add(index)
      state.inFlight = true
      return handled(
        executeCall(index, name, input, graph).finally(() => {
          state.inFlight = false
        }),
      )
    }) as WorkflowContext<unknown>['call']

    const workflowContext: WorkflowContext<unknown> = {
      input: initialFold.input,
      call,
    }

    let returned: unknown
    let scriptThrew = false
    let scriptError: unknown
    try {
      returned = await workflow.run(workflowContext)
    } catch (error) {
      scriptThrew = true
      scriptError = error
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
        ),
      )
      return
    }
    for (const index of initiallyRecorded) {
      if (!state.visited.has(index)) {
        failRun(
          new FlowxError(
            'DETERMINISM_VIOLATION',
            `replay did not consume recorded callIndex ${index}; the script took a different path`,
          ),
        )
        return
      }
    }
    if (scriptThrew) {
      if (scriptError instanceof StopDrive) return
      failRun(scriptError)
      return
    }

    let output = returned
    if (workflow.output) {
      const parsed = workflow.output.safeParse(returned)
      if (!parsed.success) {
        failRun(
          new FlowxError(
            'SCHEMA_VALIDATION',
            `workflow output is invalid: ${validationMessage(parsed.error)}`,
          ),
        )
        return
      }
      output = parsed.data
    }
    try {
      canonicalJson(output)
    } catch (error) {
      failRun(
        new FlowxError('SCHEMA_VALIDATION', `workflow output must be JSON: ${errorMessage(error)}`),
      )
      return
    }

    this.appendConditional(
      runId,
      (fold) => fold.status === 'running',
      { type: 'run/completed', data: { output } },
    )
  }

  private isRunning(runId: string): boolean {
    const fold = this.readFold(runId)
    return fold?.status === 'running'
  }
}

export function isTerminalStatus(status: RunStatus): boolean {
  return TERMINAL.has(status)
}
