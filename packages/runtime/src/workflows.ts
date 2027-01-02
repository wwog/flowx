import { randomUUID } from 'node:crypto'
import { atDeadline, type Context, type Disposer } from '@flowx/kernel'
import {
  FlowxError,
  HandledItemFailure,
  retryPolicySchema,
  deserializeError,
  errorMessage,
  parseGraphRunTarget,
  restoreGraphUpstream,
  serializeError,
  runWorkflowGraph,
  z,
} from '@flowx/sdk'
import { RunJournal, journalJson, triggerKind } from './journal.ts'
import type {
  GraphCallInfo,
  GraphExecutionContext,
  GraphWorkflowSpec,
  JsonValue,
  NodeExecutionContext,
  SerializedError,
  WorkflowGraph,
} from '@flowx/sdk'
import { foldRun, interruptedStep, isTerminalStatus, toRunView, type RunFold } from './fold.ts'
import { canonicalJson, sha256 } from './json.ts'
import { decideFailure } from './retry.ts'
import { affectedSchedules, takeReadyWorkflows } from './editor.ts'
import { canvasTriggerError, nextStep } from './checks.ts'
import type { DefinitionRecord, DefinitionsService, TriggerPause } from './definitions.ts'
import { missingNodeError, type AnyNodeDefinition, type NodesService } from './nodes.ts'
import type {
  JournalEvent,
  ListRunsFilter,
  ListWaitsFilter,
  NewJournalEvent,
  RunRestrictions,
  RunPageQuery,
  RunSummary,
  RunView,
  StartOptions,
  WaitView,
} from './types.ts'

class StopDrive extends Error {}

interface Driver {
  again: boolean
  controller?: AbortController
}

function validationMessage(error: unknown): string {
  const issues = (error as { issues?: { path?: unknown[]; message?: string }[] } | null)?.issues
  if (!Array.isArray(issues)) return errorMessage(error)
  return issues.map(({ path, message }) => {
    const field = Array.isArray(path) && path.join('.')
    return `${field || '(root)'}: ${message ?? 'invalid value'}`
  }).join('; ')
}

/** Both probes and live runs must be able to journal the parsed value. */
export function validateNodeValue(node: AnyNodeDefinition, kind: 'input' | 'output', value: unknown) {
  const parsed = node[kind].safeParse(value)
  const label = kind === 'input' ? 'input for' : 'output of'
  if (!parsed.success) {
    throw new FlowxError('SCHEMA_VALIDATION',
      `${label} node "${node.name}" failed validation: ${validationMessage(parsed.error)}`)
  }
  journalJson(parsed.data, `${label} node "${node.name}"`)
  return parsed.data
}

export function prepareSuspension(node: AnyNodeDefinition, payload: unknown) {
  const normalized = JSON.parse(journalJson(payload, 'suspend payload')) as JsonValue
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

function newestSummary(a: RunSummary, b: RunSummary) {
  return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.runId.localeCompare(b.runId)
}

export class RuntimeService {
  readonly ctx: Context
  readonly errors: Array<{ runId: string; error: unknown }> = []

  private readonly journal: RunJournal
  private readonly definitions: DefinitionsService
  private readonly nodes: NodesService
  private readonly drives = new Map<string, Driver>()
  private readonly idleWaiters = new Set<() => void>()
  private readonly retryTimers = new Map<string, Disposer>()
  private shuttingDown = false

  constructor(ctx: Context, options: RuntimeServiceOptions = {}) {
    this.ctx = ctx
    this.journal = new RunJournal(ctx, options.blobThreshold)
    this.definitions = ctx.definitions
    this.nodes = ctx.nodes
  }

  private requireReady(): void {
    if (this.shuttingDown || this.ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) {
      throw new FlowxError('INVALID_STATE', 'Host is not ready to run workflows')
    }
  }

  private previousScope(definitionId: string, graph: WorkflowGraph, nodeId: string, sourceId: string) {
    const source = this.readFold(sourceId)
    if (!source || source.definitionId !== definitionId ||
        source.workflowInstanceId !== this.definitions.instanceId(definitionId) || !isTerminalStatus(source.status)) {
      throw new FlowxError('UPSTREAM_UNAVAILABLE', '请选择当前工作流已结束的运行')
    }
    const record = this.definitions.get(definitionId, source.revision)
    if (!record) throw new FlowxError('UPSTREAM_UNAVAILABLE', '找不到来源运行的画布版本')
    // Reuse the last occurrence in a loop. A run stopped just before this
    // step (including a template error) may also supply its entire prefix.
    const occurrence = [...source.calls].findLast(([, event]) =>
      (event.data.graph as GraphCallInfo | undefined)?.nodeId === nodeId)
    const upstream = restoreGraphUpstream(graph, nodeId, {
      graph: this.loadDefinition(record).graph,
      input: source.input,
      target: source.target,
      upstream: source.upstream,
      prefixLength: occurrence ? occurrence[0] - 1 : source.calls.size,
      read(index, type, info) {
        const event = source.calls.get(index)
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
    const workflowInstanceId = this.definitions.instanceId(definitionId)
    if (!record || !workflowInstanceId) {
      throw new FlowxError('DEFINITION_NOT_FOUND', `workflow definition "${definitionId}" was not found`)
    }
    return this.startRevision(record, workflowInstanceId, input, options)
  }

  /** Host-only start capability bound to this immutable, bundled graph. */
  builtin(spec: GraphWorkflowSpec) {
    const record = this.definitions.archiveBuiltin(spec)
    return {
      revision: record.revision,
      start: async (input?: unknown, options?: Pick<StartOptions, 'trigger' | 'runId'>) => {
        this.requireReady()
        return this.startRevision(record, record.id, input, options)
      },
    }
  }

  async startTemporary(graph: WorkflowGraph, input?: unknown, restrictions?: RunRestrictions) {
    this.requireReady()
    journalJson(input ?? null, 'workflow input')
    const record = this.definitions.archiveTemporary(graph)
    return this.startRevision(record, randomUUID(), input, {
      trigger: { type: 'manual', source: 'temporary' }, guardCommands: restrictions?.guardCommands,
    })
  }

  private startRevision(record: DefinitionRecord, workflowInstanceId: string, input: unknown, options?: StartOptions) {
    const definitionId = record.id
    const trigger = options?.trigger
    const type = trigger && typeof trigger === 'object' && 'type' in trigger ? trigger.type : undefined
    if (trigger != null && type !== 'manual' && type !== 'workflow' && !this.definitions.triggersEnabled(definitionId)) {
      throw new FlowxError('INVALID_STATE', `automatic triggers for "${definitionId}" are disabled`)
    }
    const definition = this.loadDefinition(record)
    if (definition.incompleteReason) throw new FlowxError('INVALID_GRAPH', definition.incompleteReason)
    if (typeof type === 'string' && !['manual', 'schedule', 'workflow'].includes(type) &&
        (this.nodes.entry('trigger.' + type) || definition.triggers.some(t => t.type === type))) {
      const id = trigger && typeof trigger === 'object' && 'triggerId' in trigger ? trigger.triggerId : undefined
      if (!definition.triggers.some(t => t.type === type && t.id === id)) {
        throw new FlowxError('INVALID_GRAPH', '自动触发入口已变更')
      }
      const error = canvasTriggerError(this.nodes, definition)
      if (error) throw error
    }
    const target = options?.target === undefined ? undefined : parseGraphRunTarget(options.target, definition.graph)
    const previous = target?.reuseRunId
      ? this.previousScope(definitionId, definition.graph, target.nodeId, target.reuseRunId) : undefined
    const parsedInput = input === undefined ? previous?.input ?? null : input
    journalJson(parsedInput, 'workflow input')
    if (trigger !== undefined) journalJson(trigger, 'workflow trigger')
    const runId = options?.runId === undefined ? randomUUID() : options.runId
    if (typeof runId !== 'string' || !runId) {
      throw new FlowxError('SCHEMA_VALIDATION', 'start option runId must be a non-empty string')
    }
    const data: Record<string, unknown> = {
      definitionId: record.id,
      workflowInstanceId,
      revision: record.revision,
      workflowTitle: record.title || record.id,
      input: parsedInput,
    }
    if (trigger !== undefined) data.trigger = trigger
    if (options?.guardCommands) data.guardCommands = true
    if (target) data.target = target
    if (previous) data.upstream = previous.upstream
    return this.advance(runId, 0, { type: 'run/created', data })
  }

  async resume(waitId: string, payload: unknown, key?: symbol, restrictions?: RunRestrictions): Promise<{ runId: string }> {
    this.requireReady()
    const located = this.locateWait(waitId)
    if (!located) throw new FlowxError('WAIT_NOT_FOUND', `wait "${waitId}" was not found`)
    const { fold, wait } = located

    if (wait.status === 'resolved') {
      throw new FlowxError('WAIT_ALREADY_RESOLVED', `wait "${waitId}" was already resolved`)
    }
    if (fold.status !== 'waiting' || wait.status !== 'open') {
      throw new FlowxError('INVALID_STATE', `cannot resume wait "${waitId}": run is ${fold.status}`)
    }

    if (wait.managed && (!key || this.nodes.get(wait.node)?.resumeKey !== key)) {
      throw new FlowxError('INVALID_STATE', '此等待由节点插件自动处理')
    }
    let parsed
    try {
      parsed = z.fromJSONSchema(wait.responseSchema as never).safeParse(payload)
    } catch (error) {
      if (error instanceof FlowxError) throw error
      throw new FlowxError('SCHEMA_VALIDATION',
        `cannot validate resume payload against responseSchema: ${errorMessage(error)}`)
    }
    if (!parsed.success) throw new FlowxError('SCHEMA_VALIDATION',
      `resume payload for wait "${waitId}" is invalid: ${validationMessage(parsed.error)}`)
    const answer = JSON.parse(journalJson(parsed.data, 'resume payload'))
    return this.advance(fold.runId, fold.tail!.seq, {
      type: 'wait/resolved', data: { waitId, payload: answer, ...restrictions?.guardCommands && { guardCommands: true } },
    })
  }

  async cancel(runId: string, reason?: string): Promise<void> {
    const events = this.ctx.runStore.read(runId)
    if (!events.length) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
    if (isTerminalStatus(foldRun(runId, events).status)) return
    const data = reason === undefined ? {} : { reason }
    if (this.journal.append(runId, events.at(-1)!.seq, { type: 'run/cancelled', data })) {
      this.clearRetry(runId)
      this.drives.get(runId)?.controller?.abort('cancelled')
    }
  }

  private interrupted(runId: string, expected: { callIndex: number; attempt: number }) {
    this.requireReady()
    const fold = this.readFold(runId)
    if (!fold) throw new FlowxError('RUN_NOT_FOUND', `run "${runId}" was not found`)
    const step = interruptedStep(fold)
    if (!step || step.callIndex !== expected?.callIndex || step.attempt !== expected.attempt) {
      throw new FlowxError('INVALID_STATE', 'the interrupted attempt has changed')
    }
    const name = String(step.started.node)
    const node = this.nodes.get(name)
    if (!node) throw missingNodeError(this.nodes, name)
    return { node, started: step.started, seq: step.seq }
  }

  // No command may schedule work unless it owns the new journal tail.
  private advance(runId: string, seq: number, event: NewJournalEvent) {
    if (this.journal.append(runId, seq, event)) void this.requestDrive(runId)
    else if (event.type !== 'run/retrying') {
      if (event.type === 'run/created') throw new FlowxError('RUN_ALREADY_EXISTS', `run "${runId}" already exists`)
      if (event.type === 'wait/resolved') throw new FlowxError('WAIT_ALREADY_RESOLVED', `wait "${event.data.waitId}" is no longer open`)
      throw new FlowxError('INVALID_STATE', 'the interruption has changed')
    }
    return { runId }
  }

  /** Only valid for a run in state `interrupted`. */
  async retry(runId: string, expected: { callIndex: number; attempt: number }, restrictions?: RunRestrictions): Promise<void> {
    const { seq } = this.interrupted(runId, expected)
    const { callIndex, attempt } = expected
    this.advance(runId, seq, { type: 'run/retried', data: { callIndex, attempt, ...restrictions?.guardCommands && { guardCommands: true } } })
  }

  /** Supply a verified external result without re-executing the action. */
  async confirm(runId: string, callIndex: number, attempt: number, output: unknown): Promise<void> {
    const { node, started, seq } = this.interrupted(runId, { callIndex, attempt })
    if (started.effect !== 'external' || node.effect !== 'external' || node.resumeKey) {
      throw new FlowxError('INVALID_STATE', 'this node cannot accept a manual result')
    }
    const parsed = validateNodeValue(node, 'output', output)
    const { inputHash, graph } = started
    this.advance(runId, seq, {
      type: 'step/completed',
      data: { callIndex, node: node.name, attempt, inputHash, graph, output: parsed, confirmed: true },
    })
  }

  async get(runId: string): Promise<RunView | undefined> {
    const fold = this.readFold(runId)
    return fold ? toRunView(fold, this.nodes) : undefined
  }

  // Run and wait queries both narrow the candidate IDs before hydrating payloads.
  private *folds(filter?: ListRunsFilter, runId?: string) {
    const ids = runId !== undefined ? [runId]
      : filter?.definitionId !== undefined || filter?.status !== undefined
        ? this.filteredSummaries(filter).map(run => run.runId)
        : this.ctx.runStore.listRunIds()
    for (const id of ids) {
      const fold = this.readFold(id)
      if (fold) yield fold
    }
  }

  async list(filter?: ListRunsFilter): Promise<RunView[]> {
    return Array.from(this.folds(filter), fold => toRunView(fold, this.nodes))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  }

  private filteredSummaries(filter?: ListRunsFilter, unfinishedOnly = false) {
    return this.journal.summaries(filter?.definitionId, unfinishedOnly)
      .filter(run => filter?.status === undefined || filter.status === run.status)
  }

  async listSummaries(filter?: ListRunsFilter, unfinishedOnly = false): Promise<RunSummary[]> {
    return this.filteredSummaries(filter, unfinishedOnly).sort(newestSummary)
  }

  // Save confirmation and editor history must agree even after a direct store write.
  activeRuns(definitionId: string, instanceId: string | undefined) {
    if (instanceId === undefined) return []
    return this.journal.summaries(definitionId, true).filter(run => run.workflowInstanceId === instanceId &&
      (run.status === 'running' || run.status === 'waiting' || run.status === 'retry_wait')).sort(newestSummary)
  }

  async summaryPage(query: RunPageQuery) {
    const store = this.ctx.runStore
    if (store.summaryPage) return store.summaryPage(query)
    const { instanceId, trigger, search, offset, limit } = query
    const matches = (await this.listSummaries(query)).filter(run =>
      (instanceId === undefined || run.workflowInstanceId === instanceId) &&
      (!trigger || triggerKind(run.trigger) === trigger) && (!search || run.runId.toLowerCase().includes(search)))
    return { runs: matches.slice(offset, offset + limit), total: matches.length }
  }

  async listWaits(filter?: ListWaitsFilter): Promise<WaitView[]> {
    const waits: WaitView[] = []
    const scope = filter?.onlyOpen ? { status: 'waiting' as const } : undefined
    for (const fold of this.folds(scope, filter?.runId)) {
      for (const wait of fold.waits.values()) {
        if (!filter?.onlyOpen || wait.status === 'open') waits.push(wait)
      }
    }
    return waits.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async getWait(waitId: string): Promise<WaitView | undefined> {
    return this.locateWait(waitId)?.wait
  }

  async getEvents(runId: string): Promise<JournalEvent[]> {
    return this.journal.read(runId)
  }

  /** Enabled canvas automations that will be turned off when this app is disconnected. */
  schedulesUsingApp(id: string) {
    return affectedSchedules(this.ctx, id)
  }

  takeReadyWorkflows(restored: TriggerPause) {
    return takeReadyWorkflows(this.ctx, { restored })
  }

  /** Pinned revisions that can still call one of these types. Unknown revisions block unloading. */
  runsUsingNodes(types: ReadonlySet<string>): RunSummary[] | undefined {
    const affected: RunSummary[] = []
    for (const run of this.journal.summaries(undefined, !this.drives.size)) {
      // A cancelled node can still be cleaning up after receiving its abort signal.
      if (isTerminalStatus(run.status) && !this.drives.has(run.runId)) continue
      const record = this.definitions.get(run.definitionId, run.revision)
      if (!record) return undefined
      if (this.definitions.load(record).graph.nodes.some(node => types.has(node.type))) affected.push(run)
    }
    return affected
  }

  // Only unloading has a fixed set of node types. A replacement can introduce new types.
  canChangePlugins(unloading?: ReadonlySet<string>): boolean {
    if (unloading?.size) return !this.shuttingDown && this.runsUsingNodes(unloading)?.length === 0
    if (this.shuttingDown || this.drives.size) return false
    return this.journal.summaries(undefined, true).every(run => isTerminalStatus(run.status))
  }

  /** Wait for all drivers, or just the specified runs, to finish. */
  waitForIdle(runIds?: ReadonlySet<string>, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!signal?.aborted && !this.shuttingDown &&
            (runIds ? [...runIds].some(id => this.drives.has(id)) : this.drives.size)) return
        this.idleWaiters.delete(check)
        signal?.removeEventListener('abort', check)
        if (signal?.aborted) reject(signal.reason)
        else resolve()
      }
      this.idleWaiters.add(check)
      signal?.addEventListener('abort', check)
      check()
    })
  }

  activity() {
    return this.journal.activity()
  }

  unfinished() {
    return this.journal.unfinished()
  }

  running(): Pick<RunSummary, 'runId' | 'definitionId' | 'createdAt'>[] {
    return this.journal.running()
  }

  /** Schedule every run that can make progress after a host restart. */
  recover(): void {
    for (const { runId, status } of this.journal.recover()) {
      if (status === 'running') void this.requestDrive(runId)
      if (status === 'retry_wait') {
        const tail = this.ctx.runStore.read(runId).at(-1)
        if (tail?.type === 'run/retry-scheduled') this.armRetry(runId, tail.seq, tail.data)
      }
    }
  }

  private clearRetry(runId: string): void {
    this.retryTimers.get(runId)?.()
    this.retryTimers.delete(runId)
  }

  private armRetry(runId: string, seq: number, { retryAt, callIndex, attempt }: JournalEvent['data']): void {
    if (this.shuttingDown || this.retryTimers.has(runId)) return
    const deadline = Date.parse(String(retryAt))
    if (!Number.isFinite(deadline)) throw new FlowxError('INVALID_STATE', 'invalid retry deadline')
    const cancel = atDeadline(deadline, () => {
      this.retryTimers.delete(runId)
      if (this.shuttingDown) return
      try {
        this.advance(runId, seq, { type: 'run/retrying', data: { callIndex, attempt } })
      } catch (error) {
        this.errors.push({ runId, error })
        console.error(`[flowx] retry failed for run ${runId}:`, error)
      }
    })
    this.retryTimers.set(runId, cancel)
  }

  shutdown(): void {
    this.shuttingDown = true
    for (const id of this.retryTimers.keys()) this.clearRetry(id)
    for (const drive of this.drives.values()) drive.controller?.abort('shutdown')
    for (const check of this.idleWaiters) check()
  }

  private readFold(runId: string): RunFold | undefined {
    const events = this.journal.read(runId)
    if (events.length === 0) return undefined
    return foldRun(runId, events)
  }

  private loadDefinition(record: DefinitionRecord) {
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
    const runId = this.journal.findWaitRun(waitId)
    if (!runId) return undefined
    const fold = this.readFold(runId)
    const wait = fold?.waits.get(waitId)
    if (fold && wait) return { fold, wait }
  }

  // A synchronous resume or retry queues one pass on the existing owner.
  private async requestDrive(runId: string): Promise<void> {
    if (this.shuttingDown) return
    const active = this.drives.get(runId)
    if (active) {
      active.again = true
      return
    }
    const drive: Driver = { again: false }
    this.drives.set(runId, drive)
    try {
      do {
        drive.again = false
        try {
          await this.driveOnce(runId, drive)
        } catch (error) {
          if (!(error instanceof StopDrive)) throw error
        }
      } while (!this.shuttingDown && drive.again)
    } catch (error) {
      this.errors.push({ runId, error })
      console.error(`[flowx] drive failed for run ${runId}:`, error)
    } finally {
      this.drives.delete(runId)
      for (const check of this.idleWaiters) check()
    }
  }

  private async driveOnce(runId: string, drive: Driver): Promise<void> {
    const initialFold = this.readFold(runId)
    if (!initialFold || initialFold.status !== 'running') return

    // Any other writer (including a synchronous cancellation listener)
    // invalidates the cursor. A stale driver cannot publish a result.
    const tail = initialFold.tail!
    let seq = tail.seq
    let stopped = false
    function stop(): never {
      stopped = true
      throw new StopDrive()
    }
    const append = (event: NewJournalEvent) => {
      if (this.shuttingDown || stopped) stop()
      const next = this.journal.append(runId, seq, event)
      if (next === undefined) stop()
      seq = next
    }
    const failRun = (error: unknown, index?: number) => {
      append({ type: 'run/failed', data: { error: serializeError(error), ...(index && { failedCallIndex: index }) } })
    }

    // Check for gaps before a missing record can cause a new side effect.
    let recorded = 0
    for (const index of initialFold.calls.keys()) {
      if (index !== ++recorded) {
        return failRun(new FlowxError('DETERMINISM_VIOLATION',
          `expected callIndex ${recorded}, found ${index}`, { kind: 'internal' }))
      }
    }

    const { definitionId, revision } = initialFold
    const record = this.definitions.get(definitionId, revision)
    if (!record) {
      return failRun(new FlowxError('DEFINITION_NOT_FOUND',
        `definition ${definitionId}@${revision} was not found`, { kind: 'internal' }))
    }
    let workflow
    try {
      workflow = this.loadDefinition(record)
    } catch (error) {
      return failRun(error)
    }
    const policies = new Map(workflow.graph.nodes.map(node => [node.id, node.retry]))
    let callIndex = 0
    let previous: { nodeId: string; type: string; output: unknown } | undefined
    let inFlight = false
    let failedCallIndex: number | undefined

    // A call has one identity from replay validation through settlement.
    const executeNode = async (meta: { callIndex: number; node: string; attempt: number; inputHash: string; graph: GraphCallInfo },
      rawInput: unknown, context?: Record<string, unknown>) => {
      const { callIndex: index, node: name, attempt, graph } = meta
      const failStep = (error: unknown): never => {
        append({ type: 'step/failed', data: { ...meta, error: serializeError(error) } })
        throw error
      }
      const node = this.nodes.get(name) ?? failStep(missingNodeError(this.nodes, name))
      const validate = (kind: 'input' | 'output', value: unknown) => {
        try {
          return validateNodeValue(node, kind, value)
        } catch (error) {
          return failStep(error)
        }
      }
      const parsedInput = validate('input', rawInput)
      const controller = new AbortController()
      const prior = previous
      const exec: NodeExecutionContext = {
        nextStep: () => nextStep(workflow.graph, graph.nodeId),
        previousOutput(type) {
          if (initialFold.target?.mode === 'only') {
            // A standalone call has no actual incoming path, even with saved template values.
            const sources = new Set(workflow.graph.edges.filter(e => !e.fromPort && e.to === graph.nodeId).map(e => e.from))
            if (workflow.graph.nodes.some(n => n.type === type && sources.has(n.id))) {
              throw new FlowxError('INVALID_TARGET', '需要先执行上游节点「' + type + '」，请使用「运行到此节点」')
            }
          }
          if (prior?.type === type && workflow.graph.edges.some(e => !e.fromPort && e.from === prior.nodeId && e.to === graph.nodeId)) {
            return structuredClone(prior.output)
          }
        },
        nodeId: graph.nodeId,
        workflow: { definitionId: record.id, workflowTitle: initialFold.workflowTitle },
        workflowInstanceId: initialFold.workflowInstanceId,
        ...initialFold.guardCommands && { guardCommands: true },
        graphContext: context,
        runId,
        callIndex: index,
        attempt,
        signal: controller.signal,
        idempotencyKey: `${runId}:${index}`,
        suspend: (payload: JsonValue): never => {
          if (drive.controller !== controller || controller.signal.aborted) throw new StopDrive()
          const { payload: normalized, responseSchema } = prepareSuspension(node, payload)
          append({
            type: 'step/waiting',
            data: {
              ...meta, waitId: randomUUID(), payload: normalized, responseSchema,
              ...(node.resumeKey && { managed: true }),
            },
          })
          stop()
        },
      }

      // A synchronous step/started listener can cancel or stop the host.
      const effect = node.effect
      drive.controller = controller
      let result: unknown
      try {
        append({ type: 'step/started', data: { ...meta, effect, ...(context && { graphContext: true }), input: parsedInput } })
        if (controller.signal.aborted || this.shuttingDown) stop()
        try {
          result = await node.execute(parsedInput, exec)
        } catch (error) {
          if (stopped || controller.signal.aborted || this.shuttingDown) stop()
          const serialized = serializeError(error)
          const decision = decideFailure(serialized, effect, attempt, policies.get(graph.nodeId))
          if (decision) {
            const step = { callIndex: index, attempt, ...decision.data }
            append({ type: decision.type, data: { ...step, node: name, error: serialized, graph } })
            if (decision.type === 'run/retry-scheduled' && !controller.signal.aborted) this.armRetry(runId, seq, step)
            stop()
          }
          // Only execution failures can be handled. A rejected input, invalid
          // output, engine error or unconfirmed effect never reaches this path.
          const itemFailure = serialized.kind !== 'internal' && serialized.code !== 'SCHEMA_VALIDATION'
          const handled = itemFailure && initialFold.target?.nodeId !== graph.nodeId ? graph.loops?.at(-1)?.onError : undefined
          append({ type: 'step/failed', data: { ...meta, error: serialized,
            ...(itemFailure && { itemFailure }), ...(handled && { handled }) } })
          if (handled) return new HandledItemFailure(index, attempt, serialized)
          if (itemFailure) failedCallIndex = index
          throw deserializeError(serialized)
        }
      } finally {
        drive.controller = undefined
      }

      if (stopped || controller.signal.aborted || this.shuttingDown) stop()
      const output = validate('output', result)
      append({ type: 'step/completed', data: { ...meta, output } })
      return output
    }

    const interruptOpenStep = (index: number, error: FlowxError): never => {
      append({ type: 'run/interrupted', data: { callIndex: index, error: serializeError(error) } })
      stop()
    }

    const executeCall: GraphExecutionContext['call'] = async (name, rawInput, graph, context) => {
      const index = ++callIndex
      const inputHash = sha256(journalJson(context ? { input: rawInput, context } : rawInput, 'ctx.call input'))
      const meta = { callIndex: index, node: name, inputHash, graph, attempt: 1 }
      const record = initialFold.calls.get(index)
      if (!record) return executeNode(meta, rawInput, context)
      const { attempt } = record.data
      if (record.data.node !== name || record.data.inputHash !== inputHash ||
          typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1 ||
          !record.data.graph || canonicalJson(record.data.graph) !== canonicalJson(graph)) {
        throw new FlowxError(
          'DETERMINISM_VIOLATION',
          `replay mismatch at callIndex ${index}: node, input, attempt or graph location mismatch`,
          { kind: 'internal' },
        )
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
        const wait = initialFold.waits.get(String(record.data.waitId))
        if (wait?.status !== 'resolved') stop()
        append({ type: 'step/completed', data: { ...meta, attempt, output: wait.resolvedPayload } })
        return wait.resolvedPayload
      }
      if (record.type !== 'step/started') {
        throw new FlowxError('INVALID_STATE',
          `unknown step record type "${record.type}" at callIndex ${index}`, { kind: 'internal' })
      }
      const node = this.nodes.get(name)
      if (!node) return interruptOpenStep(index, missingNodeError(this.nodes, name))
      // Only the immediately preceding decision authorizes this exact attempt.
      const authorized = tail.type === 'run/retried' && tail.data.callIndex === index && tail.data.attempt === attempt
      if (!authorized) {
        const { effect } = record.data
        if ((effect !== 'pure' && effect !== 'idempotent') || node.effect === 'external') {
          interruptOpenStep(index, new FlowxError('INTERRUPTED',
            `run was interrupted while external node "${name}" was executing`, { kind: 'uncertain' }))
        }
        if (attempt >= retryPolicySchema.parse(policies.get(graph.nodeId) ?? {}).maxAttempts) {
          interruptOpenStep(index, new FlowxError('RETRY_LIMIT',
            `automatic attempt limit reached for "${name}"`, { kind: 'internal' }))
        }
      }
      return executeNode({ ...meta, attempt: attempt + 1 }, rawInput, context)
    }

    const call: GraphExecutionContext['call'] = async (name, input, graph, context) => {
      if (stopped || this.shuttingDown) stop()
      if (inFlight) throw new FlowxError('CONCURRENT_CALL', 'ctx.call is already in flight', { kind: 'internal' })
      inFlight = true
      try {
        const output = await executeCall(name, input, graph, context)
        // Rebuild this on replay as well. Only the latest completed call can supply a value.
        previous = output instanceof HandledItemFailure ? undefined : { nodeId: graph.nodeId, type: name, output }
        return output
      } finally {
        inFlight = false
      }
    }

    let output: unknown
    let failure: unknown
    try {
      output = await runWorkflowGraph({
        input: initialFold.input, upstream: initialFold.upstream, call,
        usesGraphContext: name => {
          const call = initialFold.calls.get(callIndex + 1)
          // A finished call must use the input mode it was hashed with, even
          // if the plugin was removed or has changed since it ran.
          const installed = this.nodes.get(name)
          if (call && (!installed || call.type !== 'step/started')) {
            return initialFold.contextCalls.has(callIndex + 1)
          }
          return installed?.graphContext === true
        },
      }, workflow.graph, initialFold.target)
      if (!stopped && !this.shuttingDown) journalJson(output, 'workflow output')
    } catch (error) {
      failure = error ?? new Error('graph execution failed')
    }

    if (this.shuttingDown || stopped || failure instanceof StopDrive) return
    if (callIndex < recorded) {
      return failRun(new FlowxError('DETERMINISM_VIOLATION',
        `replay did not consume recorded callIndex ${callIndex + 1}`, { kind: 'internal' }))
    }
    if (failure !== undefined) return failRun(failure, failedCallIndex)
    append({ type: 'run/completed', data: { output } })
  }
}
