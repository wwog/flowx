/** Node plugin API and the canvas graph model and interpreter. */
import { z } from 'zod'

export { z }

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

const ERROR_KINDS = ['transient', 'permanent', 'business', 'uncertain', 'internal', 'cancelled'] as const
export type ErrorKind = (typeof ERROR_KINDS)[number]

export interface SerializedError {
  name: string
  message: string
  code?: string
  kind: ErrorKind
  retryAfterMs?: number
}

export class FlowxError extends Error {
  code: string
  kind: ErrorKind
  retryAfterMs?: number

  constructor(code: string, message: string, options?: Partial<Pick<SerializedError, 'name' | 'kind' | 'retryAfterMs'>>) {
    super(message)
    this.name = options?.name ?? 'FlowxError'
    this.code = code
    this.kind = options?.kind ?? 'permanent'
    this.retryAfterMs = options?.retryAfterMs
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    // Plugins can load their own SDK copy. Accept only known, JSON-safe fields.
    const withCode = error as Error & Partial<SerializedError>
    const serialized: SerializedError = {
      name: error.name,
      message: error.message,
      kind: withCode.kind && ERROR_KINDS.includes(withCode.kind) ? withCode.kind : 'permanent',
    }
    if (typeof withCode.code === 'string') serialized.code = withCode.code
    const delay = withCode.retryAfterMs
    if (typeof delay === 'number' && Number.isSafeInteger(delay) && delay >= 0) serialized.retryAfterMs = delay
    return serialized
  }
  return { name: 'Error', kind: 'permanent', message: errorMessage(error) }
}

export function deserializeError(serialized: SerializedError): Error {
  return Object.assign(new Error(serialized.message), serialized)
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export type NodeEffect = 'pure' | 'idempotent' | 'external'

export interface NodeConnections {
  /** Snapshot of the ordinary, unlabelled exit, for checking adjacent steps. */
  nextStep?(): Pick<WorkflowGraphNode, 'id' | 'type' | 'config'> | undefined
}

export interface NodeLocation extends NodeConnections {
  readonly definitionId: string
  readonly nodeId: string
}

export interface NodeExecutionContext extends NodeConnections {
  /** Output of the previous call if its ordinary exit led here. A single-step
   * run with a matching incoming edge has no path and rejects the lookup. */
  previousOutput?(type: string): unknown
  /** Stable graph node identity, independent of call index and iteration. */
  readonly nodeId?: string
  readonly workflow?: { definitionId: string; workflowTitle?: string }
  /** Identity pinned at run creation. Recreating a deleted workflow gives it a new identity. */
  readonly workflowInstanceId?: string
  /** Enforce the shared command denylist before dispatching commands for this run. */
  readonly guardCommands?: boolean
  /** Snapshot of the current template scope for nodes opting into literal config. */
  readonly graphContext?: Readonly<Record<string, unknown>>
  readonly runId: string
  readonly callIndex: number
  readonly attempt: number
  readonly signal: AbortSignal
  /** Stable across every attempt of this call. */
  readonly idempotencyKey: string
  /**
   * Record `step/waiting` and end this drive.  `suspend` never returns; the
   * node's `execute` does not resume when the wait is resolved.
   */
  suspend(payload: JsonValue): never
}

export interface NodeUnavailable {
  message: string
  /** Persistently switch off schedules that use this node, e.g. after an account is unbound. */
  disableSchedule?: boolean
}

export interface NodeDefinition<Input = unknown, Output = unknown> {
  name: string
  title?: string
  description?: string
  /** Longer usage notes shown behind the unified "?" help affordance. */
  help?: string
  effect: NodeEffect
  /** True for nodes shipped as part of the flowx distribution. */
  builtin?: boolean
  /** Private step of a bundled workflow. Excluded from user authoring. */
  builtinWorkflow?: string
  /** Only the registering plugin can resolve waits with this in-process key. */
  resumeKey?: symbol
  /** Receive literal config and a separate graphContext instead of interpolated config. */
  graphContext?: boolean
  input: z.ZodType<Input>
  output: z.ZodType<Output>
  /** Selector values not listed in cases hide the field. Selector defaults come from input. */
  fieldRules?: Record<string, {
    selector: string
    cases: Record<string, 'required' | 'optional'>
    resetOn?: string[]
  }>
  /** Explain a temporarily unavailable registration. Keep its schema for existing cards. */
  unavailable?(): NodeUnavailable | undefined
  /** Apps connector needed by this step. Return undefined for a runtime-only selection. */
  requiresApp?: string | ((config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>) => string | undefined)
  /** Synchronous, read-only local checks on raw config. Defer dynamic fields to execution. */
  checkConfig?(config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>, location: NodeLocation): string | undefined
  /**
   * Return the node output, or call `exec.suspend(payload)` (which never
   * returns).  `void` is allowed so a suspending execute can look natural.
   */
  execute(input: Input, exec: NodeExecutionContext): Output | Promise<Output> | void
}

export function defineNode<Input = unknown, Output = unknown>(
  definition: NodeDefinition<Input, Output>,
): NodeDefinition<Input, Output> {
  return definition
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

export const itemErrorPolicy = z.enum(['fail', 'skip', 'collect'])
export type ItemErrorPolicy = z.infer<typeof itemErrorPolicy>

/** Only the driver can produce this non-JSON result, after journaling a
 * handled execution failure. Control signals and validation errors propagate. */
export class HandledItemFailure {
  readonly callIndex: number
  readonly attempt: number
  readonly error: SerializedError

  constructor(callIndex: number, attempt: number, error: SerializedError) {
    this.callIndex = callIndex
    this.attempt = attempt
    this.error = error
  }
}

/** One enclosing graph loop / iteration frame at the moment of a node call. */
export interface GraphLoopFrame {
  nodeId: string
  kind: 'loop' | 'foreach'
  /** Zero-based iteration index. */
  index: number
  total: number
  onError?: 'skip' | 'collect'
}

/**
 * Call-site metadata from the graph interpreter. The interpreter
 * passes this to `ctx.call` so the journal can relate each step back to the
 * graph node and loop iteration that produced it.  It is not part of the
 * input hash. Only the innermost frame sets the item failure policy.
 */
export interface GraphCallInfo {
  nodeId: string
  /** Enclosing loops / iterations, outermost first. */
  loops?: GraphLoopFrame[]
}

export interface GraphExecutionContext {
  readonly input: unknown
  /** Captured before the selected step, for a single-node run only. */
  readonly upstream?: Readonly<Record<string, unknown>>
  usesGraphContext?(name: string): boolean
  call(name: string, input: unknown, graph: GraphCallInfo, context?: Record<string, unknown>): Promise<unknown>
}

const graphRunTarget = z.strictObject({
  mode: z.enum(['only', 'through']),
  nodeId: z.string().min(1),
  reuseRunId: z.string().min(1).optional(),
})
export type GraphRunTarget = z.infer<typeof graphRunTarget>

export function parseGraphRunTarget(value: unknown, graph: WorkflowGraph): GraphRunTarget {
  const result = graphRunTarget.safeParse(value)
  if (!result.success) throw new FlowxError('INVALID_TARGET', '请指定运行方式和目标节点')
  if (result.data.reuseRunId && result.data.mode !== 'only') {
    throw new FlowxError('INVALID_TARGET', '只有「运行此节点」可以复用上游数据')
  }
  const node = graph.nodes.find(node => node.id === result.data.nodeId)
  if (!node || isTriggerNodeType(node.type)) throw new FlowxError('INVALID_TARGET', '请选择画布中的步骤')
  if (result.data.mode === 'only' && isLoop(node.type)) {
    throw new FlowxError('INVALID_TARGET', '循环控制节点需要执行循环体，请使用「运行到此节点」')
  }
  return result.data
}

// Never execute an unrelated branch once the requested stop is unreachable.
function pathsToTarget(graph: WorkflowGraph, nodeId: string, stopAt?: string) {
  const incoming = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (edge.from === stopAt) continue
    if (!incoming.has(edge.to)) incoming.set(edge.to, [])
    incoming.get(edge.to)!.push(edge.from)
  }
  const reachable = new Set([nodeId])
  for (const id of reachable) {
    for (const parent of incoming.get(id) ?? []) reachable.add(parent)
  }
  return reachable
}

export interface WorkflowTriggerSpec {
  id: string
  /** Trigger kind, e.g. "schedule" or "manual". */
  type: string
  config: Record<string, unknown>
}

export const retryPolicySchema = z.strictObject({
  maxAttempts: z.number().int().min(1).max(20).default(3),
  initialDelayMs: z.number().int().min(1).max(60000).default(1000),
  backoff: z.number().min(1).max(10).default(2),
})
export type RetryPolicy = z.input<typeof retryPolicySchema>

export interface WorkflowGraphNode {
  id: string
  /** A node type registered with ctx.nodes, or "trigger.<kind>". */
  type: string
  title?: string
  description?: string
  config?: Record<string, unknown>
  /** Runtime metadata, separate from the node's business input. */
  retry?: RetryPolicy
  /** Display-only labels of selected options. Never interpolated or passed to nodes. */
  fieldLabels?: Record<string, { value: string; label: string }>
  position?: { x: number; y: number }
}

export interface WorkflowGraphEdge {
  id: string
  from: string
  to: string
  /**
   * Source port for control-flow nodes: "true"/"false" for flow.if and
   * "body"/"done" for flow.loop.  Ordinary nodes omit it.
   */
  fromPort?: string
}

/**
 * A workflow graph.  Trigger nodes are entry declarations and are never
 * executed as steps.  Ordinary nodes form chains; flow.if nodes branch via
 * true/false ports and flow.loop nodes repeat a body via body/done ports.
 */
export interface WorkflowGraph {
  nodes: WorkflowGraphNode[]
  edges: WorkflowGraphEdge[]
}

/** Official condition/branch node type; its output is { result: boolean }. */
export const CONDITION_NODE_TYPE = 'flow.if'
/** Official loop node type; executed by the graph interpreter via body/done. */
export const LOOP_NODE_TYPE = 'flow.loop'
/** Official array iteration node type; executed by the graph interpreter via body/done. */
export const FOREACH_NODE_TYPE = 'flow.foreach'
export const CONDITION_PORTS = ['true', 'false'] as const
export const LOOP_PORTS = ['body', 'done'] as const

export interface GraphWorkflowSpec {
  id: string
  title?: string
  description?: string
  graph: WorkflowGraph
}

export interface WorkflowDefinition extends GraphWorkflowSpec {
  /** Derived on load for editable canvases that cannot start a run yet. */
  incompleteReason?: string
  incompleteNodes?: { ids: string[]; message: string }
  triggers: WorkflowTriggerSpec[]
}

const RESERVED_GRAPH_IDS = new Set(['input', 'prev', 'loop', 'prototype', ...Object.getOwnPropertyNames(Object.prototype)])

function isLoop(type: string) {
  return type === LOOP_NODE_TYPE || type === FOREACH_NODE_TYPE
}

export function isTriggerNodeType(type: string): boolean {
  return type.startsWith('trigger.')
}

/** Trigger specs derived from the trigger.* nodes of a graph. */
export function collectGraphTriggers(graph: WorkflowGraph): WorkflowTriggerSpec[] {
  return graph.nodes
    .filter((node) => isTriggerNodeType(node.type))
    .map((node) => ({
      id: node.id,
      type: node.type.slice('trigger.'.length),
      config: node.config ?? {},
    }))
}

export interface GraphAnalysis {
  /** The first step node (trigger edges, when present, must point here). */
  startId: string
  triggers: WorkflowTriggerSpec[]
}

export function analyzeWorkflowGraph(graph: WorkflowGraph): GraphAnalysis {
  return { startId: executableGraph(graph).startId, triggers: collectGraphTriggers(graph) }
}

function invalid(message: string): never {
  throw new FlowxError('INVALID_GRAPH', message)
}

function executableGraph(graph: WorkflowGraph) {
  const entry = inspectGraphEntry(graph)
  if ('issue' in entry) invalid(entry.issue)
  return entry
}

function validatePort({ id, type }: WorkflowGraphNode, port: string | undefined) {
  if (type === CONDITION_NODE_TYPE) {
    if (!CONDITION_PORTS.some(value => value === port)) {
      invalid(`condition node "${id}" can only use fromPort "true" or "false"`)
    }
  } else if (isLoop(type)) {
    const label = type === FOREACH_NODE_TYPE ? 'iteration' : 'loop'
    if (!LOOP_PORTS.some(value => value === port)) {
      const action = port === undefined ? 'edges need' : 'can only use'
      invalid(`${label} node "${id}" ${action} fromPort "body" or "done"`)
    }
  } else if (port !== undefined) {
    invalid(`node "${id}" (${type}) does not support edge ports`)
  }
}

interface GraphIndex {
  startId: string
  byId: Map<string, WorkflowGraphNode>
  outgoing: Map<string, WorkflowGraphEdge[]>
}

// Illegal nodes and edges prevent saving. Entry, reachability and loop issues
// prevent execution but remain editable. Reuse the index when interpreting.
function incomplete(issue: string, message: string, ...ids: string[]) {
  return { issue, incompleteNodes: { ids, message } }
}

function inspectGraphEntry(graph: WorkflowGraph): GraphIndex | ReturnType<typeof incomplete> {
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return invalid('graph must have nodes and edges arrays')
  }
  const byId = new Map<string, WorkflowGraphNode>()
  for (const node of graph.nodes) {
    if (!node || typeof node.id !== 'string' || node.id.length === 0) {
      invalid('every graph node needs a non-empty id')
    }
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(node.id) || RESERVED_GRAPH_IDS.has(node.id)) {
      invalid(`invalid or reserved node id "${node.id}"`)
    }
    if (byId.has(node.id)) invalid(`duplicate graph node id "${node.id}"`)
    if (typeof node.type !== 'string' || node.type.length === 0) {
      invalid(`graph node "${node.id}" needs a type`)
    }
    if (isTriggerNodeType(node.type) && node.type.length <= 'trigger.'.length) {
      invalid(`graph node "${node.id}" has an empty trigger type`)
    }
    if (node.config !== undefined && (typeof node.config !== 'object' || node.config === null || Array.isArray(node.config))) {
      invalid(`graph node "${node.id}" config must be an object`)
    }
    if (isLoop(node.type) &&
        node.config?.onError !== undefined && !itemErrorPolicy.safeParse(node.config.onError).success) {
      invalid(`invalid onError for loop "${node.id}": expected fail, skip or collect`)
    }
    if (node.retry !== undefined) {
      if (isTriggerNodeType(node.type) || isLoop(node.type) ||
          !retryPolicySchema.safeParse(node.retry).success) {
        invalid(`invalid retry policy for node "${node.id}"`)
      }
    }
    byId.set(node.id, node)
  }
  const edgeIds = new Set<string>()
  const incoming = new Set<string>()
  const outgoing = new Map<string, WorkflowGraphEdge[]>()
  const triggerTargets = new Set<string>()
  for (const edge of graph.edges) {
    if (!edge || typeof edge.id !== 'string' || typeof edge.from !== 'string' || typeof edge.to !== 'string') {
      invalid('every graph edge needs id, from and to')
    }
    if (edge.fromPort !== undefined && (typeof edge.fromPort !== 'string' || edge.fromPort.length === 0)) {
      invalid(`edge "${edge.id}" fromPort must be a non-empty string when present`)
    }
    if (edgeIds.has(edge.id)) invalid(`duplicate graph edge id "${edge.id}"`)
    edgeIds.add(edge.id)
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from) invalid(`edge "${edge.id}" references unknown node "${edge.from}"`)
    if (!to) invalid(`edge "${edge.id}" references unknown node "${edge.to}"`)
    if (isTriggerNodeType(to.type)) invalid(`trigger node "${to.id}" cannot have incoming edges`)
    if (from.id === to.id) invalid(`edge "${edge.id}" loops back to "${from.id}"`)

    validatePort(from, edge.fromPort)
    const edges = outgoing.get(from.id) ?? []
    if (edges.some(other => other.fromPort === edge.fromPort)) {
      const label = edge.fromPort ? `"${edge.fromPort}"` : 'outgoing'
      invalid(`node "${from.id}" has more than one ${label} edge`)
    }
    edges.push(edge)
    outgoing.set(from.id, edges)
    if (isTriggerNodeType(from.type)) triggerTargets.add(to.id)
    else incoming.add(to.id)
  }

  if (triggerTargets.size > 1) {
    invalid(`all trigger edges must point to the same first step node; found ${[...triggerTargets].join(', ')}`)
  }

  const steps = graph.nodes.filter((node) => !isTriggerNodeType(node.type))
  if (steps.length === 0) return incomplete('graph has no step node', '请添加执行步骤', ...byId.keys())
  for (const step of steps) {
    if (isLoop(step.type)) {
      const hasBody = (outgoing.get(step.id) ?? []).some((edge) => edge.fromPort === 'body')
      const label = step.type === FOREACH_NODE_TYPE ? 'iteration' : 'loop'
      if (!hasBody) return incomplete(`${label} node "${step.id}" needs a "body" edge`, '请连接循环体出口', step.id)
    }
  }

  let [startId] = triggerTargets
  if (!startId) {
    const starts = steps.filter(step => !incoming.has(step.id))
    if (starts.length !== 1) {
      return incomplete(`graph needs exactly one starting step node; found ${starts.length} (connect a trigger node to set the entry)`,
        '无法确定唯一入口，请连接步骤或指定触发器入口', ...(starts.length ? starts : steps).map(s => s.id))
    }
    startId = starts[0]!.id
  }

  const index = { startId, byId, outgoing }
  return pathIssue(index, steps) ?? index
}

// A body is a region with one return target. Nested loops act as a single
// step on their parent's path. Reverse reachability still allows ordinary
// conditional back edges, but rejects a closed cycle with no way back.
function pathIssue({ startId, byId, outgoing }: GraphIndex, steps: WorkflowGraphNode[]) {
  const owners = new Map<string, string | undefined>()
  const incoming = new Map<string, string[]>()
  const returns: string[] = []
  const pending: [string, string | undefined][] = [[startId, undefined]]
  while (pending.length) {
    const [id, owner] = pending.pop()!
    if (owners.has(id)) {
      if (owners.get(id) !== owner) return incomplete(`node "${id}" crosses loop body boundaries`, '连线跨越了循环体边界', id)
      continue
    }
    owners.set(id, owner)
    const edges = outgoing.get(id) ?? []
    const exits = edges.filter(edge => edge.fromPort !== 'body')
    if (owner && exits.length !== (byId.get(id)!.type === CONDITION_NODE_TYPE ? 2 : 1)) {
      return incomplete(`every branch of "${id}" must return to loop "${owner}"`, `请将每个分支连回循环「${owner}」`, id)
    }
    for (const edge of edges) {
      if (edge.fromPort === 'body') {
        pending.push([edge.to, id])
      } else if (edge.to === owner) {
        returns.push(id)
      } else {
        pending.push([edge.to, owner])
        if (!incoming.has(edge.to)) incoming.set(edge.to, [])
        incoming.get(edge.to)!.push(id)
      }
    }
  }
  const disconnected = steps.filter(step => !owners.has(step.id)).map(step => step.id)
  if (disconnected.length) return incomplete(`graph contains disconnected or unreachable node "${disconnected[0]}"`,
    '从入口无法到达此节点，请检查连线', ...disconnected)
  const reached = new Set<string>()
  while (returns.length) {
    const id = returns.pop()!
    if (reached.has(id)) continue
    reached.add(id)
    for (const from of incoming.get(id) ?? []) returns.push(from)
  }
  for (const [id, owner] of owners) {
    if (owner && !reached.has(id)) return incomplete(`node "${id}" cannot return to loop "${owner}"`, `无法返回循环「${owner}」，请检查连线`, id)
  }
}

function templatePath(scope: Record<string, unknown>, expression: string): unknown {
  const parts = expression.trim().split('.').filter((part) => part.length > 0)
  if (parts.length === 0) throw new FlowxError('GRAPH_TEMPLATE_ERROR', 'empty template expression')
  let current: unknown = scope
  for (const part of parts) {
    if (current === null || current === undefined) {
      throw new FlowxError('GRAPH_TEMPLATE_ERROR', `template path "${expression}" does not exist`)
    }
    if (typeof current !== 'object') {
      throw new FlowxError('GRAPH_TEMPLATE_ERROR', `template path "${expression}" traverses a primitive`)
    }
    if (!Object.hasOwn(current, part)) {
      throw new FlowxError('GRAPH_TEMPLATE_ERROR', `template path "${expression}" does not exist`)
    }
    current = (current as Record<string, unknown>)[part]
  }
  if (current === undefined) {
    throw new FlowxError('GRAPH_TEMPLATE_ERROR', `template path "${expression}" is undefined`)
  }
  return current
}

export function hasGraphTemplate(value: unknown): boolean {
  if (typeof value === 'string') return /\{\{\s*([^{}]+?)\s*\}\}/.test(value)
  return !!value && typeof value === 'object' && Object.values(value).some(hasGraphTemplate)
}

export function resolveGraphTemplate(value: unknown, scope: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const whole = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(value)
    if (whole) {
      // A whole-value substitution can otherwise hand a parser the actual
      // workflow input or a prior step's output and change later calls.
      const resolved = templatePath(scope, whole[1]!)
      return resolved && typeof resolved === 'object' ? structuredClone(resolved) : resolved
    }
    return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, expression: string) => {
      const resolved = templatePath(scope, expression)
      if (typeof resolved === 'string') return resolved
      const serialized = JSON.stringify(resolved)
      return serialized === undefined ? String(resolved) : serialized
    })
  }
  if (Array.isArray(value)) return value.map((item) => resolveGraphTemplate(item, scope))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveGraphTemplate(item, scope)]))
  }
  return value
}

interface LoopFrame {
  mode: 'items' | 'count'
  items?: unknown[]
  total: number
  index: number
  results: unknown[]
  entryPrev: unknown
  onError: ItemErrorPolicy
  failedCount: number
  errors?: unknown[]
  skipped?: boolean
}

export const DEFAULT_LOOP_LIMIT = 1000
const MAX_LOOP_LIMIT = 100000
const MAX_GRAPH_STEPS = 100000

function loopVariables(frame: LoopFrame): Record<string, unknown> {
  // Most calls read only item/index. Copy the growing arrays only when a
  // template or a graphContext snapshot actually reads them.
  const length = frame.results.length
  const failures = frame.failedCount
  const variables: Record<string, unknown> = {
    index: frame.index,
    ...(frame.mode === 'items' ? { item: frame.items?.[frame.index] } : {}),
    get results() { return frame.results.slice(0, length) },
  }
  if (frame.onError !== 'fail') variables.failedCount = failures
  if (frame.errors) Object.defineProperty(variables, 'errors', {
    enumerable: true, get: () => frame.errors!.slice(0, failures),
  })
  return variables
}

function loopOutput(frame: LoopFrame) {
  return {
    results: frame.results,
    count: frame.total,
    ...(frame.onError !== 'fail' && { failedCount: frame.failedCount }),
    ...(frame.errors && { errors: frame.errors }),
  }
}

export function parseLoopCount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : undefined
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

function newLoopFrame(node: WorkflowGraphNode, scope: Record<string, unknown>): LoopFrame {
  const config = resolveGraphTemplate(node.config ?? {}, scope) as Record<string, unknown>
  const onError = itemErrorPolicy.parse(config.onError ?? 'fail')
  const each = node.type === FOREACH_NODE_TYPE
  function bad(message: string): never {
    throw new FlowxError('GRAPH_CONFIG_ERROR', `${each ? 'iteration' : 'loop'} node "${node.id}" ${message}`)
  }
  const limit = config.maxIterations === undefined ? DEFAULT_LOOP_LIMIT : config.maxIterations
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_LOOP_LIMIT) {
    bad(`maxIterations must be an integer between 1 and ${MAX_LOOP_LIMIT}`)
  }
  let items: unknown[] | undefined
  let total: number
  if (each) {
    if (config.count !== undefined) bad('uses items, not count; use flow.loop for a fixed count')
    if (!Array.isArray(config.items)) bad('items must be an array (use a JSON array or a {{...}} variable)')
    items = config.items
    total = items.length
  } else {
    if (config.items !== undefined) bad('does not accept items; use flow.foreach for array iteration')
    const count = parseLoopCount(config.count === undefined ? 1 : config.count)
    if (count === undefined) bad('count must be a non-negative integer (use a number or a {{...}} variable)')
    total = count
  }
  if (total > limit) bad(`${each ? 'items' : 'count'} (${total}) exceeds maxIterations (${limit})`)
  return {
    mode: each ? 'items' : 'count', items, total, index: -1, entryPrev: scope.prev, results: [],
    onError, failedCount: 0, errors: onError === 'collect' ? [] : undefined,
  }
}

/** The interpreter handles loop controllers. Only ordinary steps and conditions invoke plugins. */
export async function runWorkflowGraph(
  ctx: GraphExecutionContext,
  graph: WorkflowGraph,
  requestedTarget?: GraphRunTarget,
): Promise<unknown> {
  const target = requestedTarget === undefined ? undefined : parseGraphRunTarget(requestedTarget, graph)
  if (target?.reuseRunId && !ctx.upstream) throw new FlowxError('INVALID_TARGET', '缺少复用的上游数据')
  const steps = graphSteps(graph, ctx.input, { target, upstream: target?.reuseRunId ? ctx.upstream : undefined })
  let next = steps.next()
  while (!next.done) {
    const { node, info, scope } = next.value
    const config = node.config ?? {}
    const result = ctx.usesGraphContext?.(node.type)
      ? await ctx.call(node.type, structuredClone(config), info, structuredClone(scope))
      : await ctx.call(node.type, resolveGraphTemplate(config, scope), info)
    next = steps.next(result)
  }
  return next.value
}

interface GraphStep {
  node: WorkflowGraphNode
  info: GraphCallInfo
  scope: Record<string, unknown>
}

// Follow the same branches and loop frames as a live run, feeding only saved
// results. Stop before resolving the edited target's configuration.
export function restoreGraphUpstream(
  graph: WorkflowGraph,
  nodeId: string,
  source: {
    graph: WorkflowGraph
    input: unknown
    target?: GraphRunTarget
    upstream?: Record<string, unknown>
    prefixLength: number
    read(index: number, type: string, info: GraphCallInfo): unknown
  },
): Record<string, unknown> {
  const fromSingle = source.target?.mode === 'only' ? source.target.nodeId : undefined
  if (fromSingle === nodeId && !source.upstream) {
    throw new FlowxError('UPSTREAM_UNAVAILABLE', '上次单步运行没有上游数据，请先选择「运行到此节点」')
  }
  const steps = graphSteps(graph, source.input, { fromSingle, upstream: source.upstream, original: source.graph })
  let next = steps.next()
  for (let index = 1; index <= source.prefixLength && !next.done; index++) {
    const { node, info } = next.value
    next = steps.next(source.read(index, node.type, info))
  }
  if (next.done || next.value.node.id !== nodeId) {
    throw new FlowxError('UPSTREAM_UNAVAILABLE', '上次运行的路径未到达此节点，请先选择「运行到此节点」')
  }
  const { input: _input, ...upstream } = next.value.scope
  return structuredClone(upstream)
}

function* graphSteps(
  graph: WorkflowGraph,
  input: unknown,
  options: {
    target?: GraphRunTarget
    upstream?: Readonly<Record<string, unknown>>
    fromSingle?: string
    original?: WorkflowGraph
  },
): Generator<GraphStep, unknown, unknown> {
  const { target, upstream, fromSingle, original } = options
  const { startId, byId, outgoing } = executableGraph(graph)
  let reachable = target?.mode === 'through' ? pathsToTarget(graph, target.nodeId) : undefined
  const missedTarget = () => new FlowxError('TARGET_NOT_REACHED', `当前路径未到达目标节点「${target?.nodeId}」`)
  const changedPath = () => new FlowxError('UPSTREAM_UNAVAILABLE', '上游路径已变化，请先选择「运行到此节点」')
  const previous = original && original !== graph ? executableGraph(original) : undefined
  if (fromSingle && !byId.has(fromSingle)) throw changedPath()
  if (previous && !fromSingle && previous.startId !== startId) throw changedPath()
  const previousNodes = previous?.byId ?? byId
  // The final edge into the target has no call of its own to verify.
  const edgeForPort = (nodeId: string, port?: string) => {
    const edge = outgoing.get(nodeId)?.find(edge => edge.fromPort === port)
    if (previous && previous.outgoing.get(nodeId)?.find(edge => edge.fromPort === port)?.to !== edge?.to) {
      throw changedPath()
    }
    return edge
  }
  const loopFrames = new Map<string, LoopFrame>()
  // Keep the last iteration visible on done, but never on the next entry.
  const written = new Map<string, Set<string>>()
  const scope: Record<string, unknown> = { input, prev: null, ...upstream }
  const publish = (id: string, result: unknown) => {
    for (const owner of loopFrames.keys()) written.get(owner)!.add(id)
    scope[id] = scope.prev = result
  }
  const finish = (result: unknown) => {
    if (loopFrames.size) throw new FlowxError('INVALID_GRAPH', 'execution ended inside a loop body')
    if (target) throw missedTarget()
    return result
  }
  let pc: string | undefined = target?.mode === 'only' ? target.nodeId : fromSingle ?? startId
  let steps = 0

  const graphCallInfo = (nodeId: string): GraphCallInfo => {
    const loops: GraphLoopFrame[] = []
    for (const [loopId, frame] of loopFrames) {
      if (frame.index < 0 || frame.index >= frame.total) continue
      loops.push({
        nodeId: loopId,
        kind: frame.mode === 'items' ? 'foreach' : 'loop',
        index: frame.index,
        total: frame.total,
        ...(frame.onError !== 'fail' && { onError: frame.onError }),
      })
    }
    return loops.length > 0 ? { nodeId, loops } : { nodeId }
  }

  const restoreOuterLoop = (): void => {
    const active = [...loopFrames.values()]
    const outer = active[active.length - 1]
    if (outer) scope.loop = loopVariables(outer)
    else delete scope.loop
  }

  while (pc !== undefined) {
    if (reachable && !reachable.has(pc)) throw missedTarget()
    steps += 1
    if (steps > MAX_GRAPH_STEPS) {
      throw new FlowxError(
        'GRAPH_STEP_LIMIT',
        `graph exceeded ${MAX_GRAPH_STEPS} node executions (possible infinite loop)`,
      )
    }
    const node = byId.get(pc)
    if (!node) {
      throw new FlowxError('INVALID_GRAPH', `graph execution reached unknown node "${pc}"`)
    }
    if (isTriggerNodeType(node.type)) {
      throw new FlowxError('INVALID_GRAPH', `graph execution reached trigger node "${node.id}"`)
    }
    if (previous && previousNodes.get(node.id)?.type !== node.type) throw changedPath()

    if (isLoop(node.type)) {
      let frame = loopFrames.get(node.id)
      if (!frame) {
        if (!written.has(node.id)) written.set(node.id, new Set())
        for (const id of written.get(node.id)!) delete scope[id]
        delete scope[node.id]
        if (fromSingle && pathsToTarget(graph, fromSingle, node.id).has(edgeForPort(node.id, 'body')!.to)) {
          // A single step has no enclosing control frame to advance on a back edge.
          throw new FlowxError('UPSTREAM_UNAVAILABLE', '单步记录无法恢复下一轮循环，请先选择「运行到此节点」')
        }
        frame = newLoopFrame(previousNodes.get(node.id)!, scope)
        loopFrames.set(node.id, frame)
      } else if (frame.skipped) {
        // A failed last item must not expose partial branch outputs on done.
        for (const id of written.get(node.id)!) delete scope[id]
        frame.skipped = false
      } else {
        // Arriving back at the loop node means the body iteration finished.
        frame.results.push(scope.prev)
      }
      frame.index += 1
      if (frame.index >= frame.total) {
        loopFrames.delete(node.id)
        const loopResult = loopOutput(frame)
        if (node.id === target?.nodeId) return loopResult
        publish(node.id, loopResult)
        restoreOuterLoop()
        const doneEdge = edgeForPort(node.id, 'done')
        if (!doneEdge) return finish(loopResult)
        pc = doneEdge.to
        continue
      }
      if (frame.index > 0) {
        for (const id of written.get(node.id)!) delete scope[id]
        scope.prev = frame.entryPrev
      }
      scope.loop = loopVariables(frame)
      if (reachable && target && node.id !== target.nodeId && frame.index + 1 === frame.total) {
        const done = edgeForPort(node.id, 'done')
        if (!done || !reachable.has(done.to)) {
          // The last return exits this loop. The target must be reached
          // before that return, unless a later path can re-enter the loop.
          reachable = pathsToTarget(graph, target.nodeId, node.id)
        }
      }
      pc = edgeForPort(node.id, 'body')!.to
      continue
    }

    const info = graphCallInfo(node.id)
    const result = yield { node, info, scope }
    if (result instanceof HandledItemFailure) {
      if (node.id === target?.nodeId) throw deserializeError(result.error)
      const owner = info.loops?.at(-1)
      if (!owner?.onError) throw new FlowxError('INVALID_STATE', 'unexpected handled item failure', { kind: 'internal' })
      const frame = loopFrames.get(owner.nodeId)!
      frame.failedCount++
      frame.skipped = true
      frame.errors?.push({
        index: frame.index,
        ...(frame.items && { item: frame.items[frame.index] }),
        nodeId: node.id, node: node.type, callIndex: result.callIndex, attempt: result.attempt, error: result.error,
      })
      pc = owner.nodeId
      continue
    }
    publish(node.id, result)

    let port: string | undefined
    if (node.type === CONDITION_NODE_TYPE) {
      const conditionResult = (result as { result?: unknown } | null)?.result
      if (typeof conditionResult !== 'boolean') {
        throw new FlowxError(
          'GRAPH_CONFIG_ERROR',
          `condition node "${node.id}" must return { result: boolean }; check that ${CONDITION_NODE_TYPE} is registered`,
        )
      }
      port = conditionResult ? 'true' : 'false'
    }
    if (node.id === target?.nodeId) return result
    const edge = edgeForPort(node.id, port)
    if (!edge) return finish(result)
    pc = edge.to
  }
  return scope.prev
}

export function defineGraphWorkflow(spec: GraphWorkflowSpec): WorkflowDefinition {
  const definition = parseWorkflowCanvas(spec)
  if (definition.incompleteReason) throw new FlowxError('INVALID_GRAPH', definition.incompleteReason)
  return definition
}

/** Validate stored canvas data, including intermediate states between edits. */
export function parseWorkflowCanvas(spec: GraphWorkflowSpec): WorkflowDefinition {
  if (
    !spec || typeof spec !== 'object' || Array.isArray(spec) ||
    Object.keys(spec).some((key) => !['id', 'title', 'description', 'graph'].includes(key))
  ) {
    throw new FlowxError('INVALID_GRAPH', 'expected a canvas workflow with id, optional title/description and graph')
  }
  const { id, title, description, graph } = spec
  if (typeof id !== 'string' || !id.trim()) throw new FlowxError('INVALID_GRAPH', 'workflow id is required')
  if (title !== undefined && typeof title !== 'string') throw new FlowxError('INVALID_GRAPH', 'workflow title must be a string')
  if (description !== undefined && typeof description !== 'string') throw new FlowxError('INVALID_GRAPH', 'workflow description must be a string')
  const entry = inspectGraphEntry(graph)
  return {
    id,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    graph,
    triggers: collectGraphTriggers(graph),
    ...('issue' in entry ? { incompleteReason: entry.issue, incompleteNodes: entry.incompleteNodes } : {}),
  }
}
