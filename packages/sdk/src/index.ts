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
  return { name: 'Error', kind: 'permanent', message: typeof error === 'string' ? error : String(error) }
}

export function deserializeError(serialized: SerializedError): Error {
  return Object.assign(new Error(serialized.message), serialized)
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export type NodeEffect = 'pure' | 'idempotent' | 'external'

export interface NodeExecutionContext {
  readonly workflow?: { definitionId: string; workflowTitle?: string }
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

export interface NodeDefinition<Input = unknown, Output = unknown> {
  name: string
  title?: string
  description?: string
  /** Longer usage notes shown behind the unified "?" help affordance. */
  help?: string
  effect: NodeEffect
  /** True for nodes shipped as part of the flowx distribution. */
  builtin?: boolean
  /** Only the registering plugin can resolve waits with this in-process key. */
  resumeKey?: symbol
  /** Receive literal config and a separate graphContext instead of interpolated config. */
  graphContext?: boolean
  input: z.ZodType<Input>
  output: z.ZodType<Output>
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
  if (result.data.mode === 'only' && (node.type === LOOP_NODE_TYPE || node.type === FOREACH_NODE_TYPE)) {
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
  id?: string
  /** Trigger kind, e.g. "schedule" or "manual". */
  type: string
  config?: unknown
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
  triggers: WorkflowTriggerSpec[]
}

const RESERVED_GRAPH_IDS = new Set([
  'input',
  'prev',
  'loop',
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'toLocaleString',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
])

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

/**
 * Validate a workflow graph and return its entry step and trigger metadata.
 *
 * Supported topology:
 * - Trigger nodes only declare entries (at most one outgoing edge each).
 *   When a trigger has an outgoing edge, every trigger edge must target the
 *   same first step node.  With no trigger edges, the unique step node with
 *   no incoming step edge is the entry.
 * - Ordinary nodes have at most one outgoing edge (an omitted target ends the
 *   workflow).  Multiple incoming edges (merges) are allowed.
 * - flow.if nodes have up to two outgoing edges selected by fromPort
 *   "true"/"false".
 * - flow.loop (count) and flow.foreach (items) nodes have a required "body"
 *   edge and an optional "done" edge.  Body edges back to the node are normal;
 *   other cycles are allowed and guarded at runtime by a step budget.
 * - Every step node must be reachable from the entry; trigger targets must be
 *   step nodes, and trigger nodes cannot have incoming edges.
 */
export function analyzeWorkflowGraph(graph: WorkflowGraph): GraphAnalysis {
  const entry = inspectGraphEntry(graph)
  if ('issue' in entry) throw new FlowxError('INVALID_GRAPH', entry.issue)
  return { startId: entry.startId, triggers: collectGraphTriggers(graph) }
}

// Malformed nodes and illegal edges always throw. Only after checking every
// edge can we distinguish an unfinished canvas from an executable graph.
function inspectGraphEntry(graph: WorkflowGraph): { startId: string } | { issue: string } {
  const invalid = (message: string): never => {
    throw new FlowxError('INVALID_GRAPH', message)
  }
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
    if ((node.type === LOOP_NODE_TYPE || node.type === FOREACH_NODE_TYPE) &&
        node.config?.onError !== undefined && !itemErrorPolicy.safeParse(node.config.onError).success) {
      invalid(`invalid onError for loop "${node.id}": expected fail, skip or collect`)
    }
    if (node.retry !== undefined) {
      if (isTriggerNodeType(node.type) || node.type === LOOP_NODE_TYPE || node.type === FOREACH_NODE_TYPE ||
          !retryPolicySchema.safeParse(node.retry).success) {
        invalid(`invalid retry policy for node "${node.id}"`)
      }
    }
    byId.set(node.id, node)
  }
  const edgeIds = new Set<string>()
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, WorkflowGraphEdge[]>()
  const usedPorts = new Set<string>()
  const triggerTargets: string[] = []
  const addOutgoing = (fromId: string, edge: WorkflowGraphEdge): void => {
    const list = outgoing.get(fromId) ?? []
    list.push(edge)
    outgoing.set(fromId, list)
  }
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
    if (isTriggerNodeType(to!.type)) invalid(`trigger node "${to!.id}" cannot have incoming edges`)

    if (isTriggerNodeType(from!.type)) {
      if (edge.fromPort !== undefined) invalid(`trigger node "${from!.id}" edges cannot use fromPort`)
      if ((outgoing.get(from!.id)?.length ?? 0) > 0) {
        invalid(`trigger node "${from!.id}" may connect to at most one node`)
      }
      triggerTargets.push(to!.id)
      addOutgoing(from!.id, edge)
      continue
    }

    if (from!.id === to!.id) invalid(`edge "${edge.id}" loops back to "${from!.id}"`)
    const port = edge.fromPort
    if (from!.type === CONDITION_NODE_TYPE) {
      if (port !== 'true' && port !== 'false') {
        invalid(`condition node "${from!.id}" can only use fromPort "true" or "false"`)
      }
    } else if (from!.type === LOOP_NODE_TYPE || from!.type === FOREACH_NODE_TYPE) {
      const label = from!.type === FOREACH_NODE_TYPE ? 'iteration' : 'loop'
      if (port === undefined) {
        invalid(`${label} node "${from!.id}" edges need fromPort "body" or "done"`)
      }
      if (port !== 'body' && port !== 'done') {
        invalid(`${label} node "${from!.id}" can only use fromPort "body" or "done"`)
      }
      if (port === 'body' && to!.id === from!.id) {
        invalid(`${label} node "${from!.id}" cannot use itself as its body`)
      }
    } else {
      if (port !== undefined) {
        invalid(`node "${from!.id}" (${from!.type}) does not support edge ports`)
      }
      if ((outgoing.get(from!.id)?.length ?? 0) > 0) {
        invalid(
          `node "${from!.id}" has more than one outgoing edge; only flow.if / flow.loop / flow.foreach nodes can branch`,
        )
      }
    }
    if (
      from!.type === CONDITION_NODE_TYPE ||
      from!.type === LOOP_NODE_TYPE ||
      from!.type === FOREACH_NODE_TYPE
    ) {
      const portKey = `${from!.id}:${port}`
      if (usedPorts.has(portKey)) {
        invalid(`node "${from!.id}" has more than one "${port}" edge`)
      }
      usedPorts.add(portKey)
    }
    addOutgoing(from!.id, edge)
    incoming.set(to!.id, (incoming.get(to!.id) ?? 0) + 1)
  }

  const distinct = [...new Set(triggerTargets)]
  if (distinct.length > 1) {
    invalid(`all trigger edges must point to the same first step node; found ${distinct.map((id) => `"${id}"`).join(', ')}`)
  }

  const steps = graph.nodes.filter((node) => !isTriggerNodeType(node.type))
  if (steps.length === 0) return { issue: 'graph has no step node' }
  for (const step of steps) {
    if (step.type === LOOP_NODE_TYPE || step.type === FOREACH_NODE_TYPE) {
      const hasBody = (outgoing.get(step.id) ?? []).some((edge) => edge.fromPort === 'body')
      const label = step.type === FOREACH_NODE_TYPE ? 'iteration' : 'loop'
      if (!hasBody) return { issue: `${label} node "${step.id}" needs a "body" edge` }
    }
  }

  let startId: string
  if (distinct.length > 0) {
    startId = distinct[0]!
  } else {
    const starts = steps.filter((step) => (incoming.get(step.id) ?? 0) === 0)
    if (starts.length !== 1) {
      return { issue: `graph needs exactly one starting step node; found ${starts.length} (connect a trigger node to set the entry)` }
    }
    startId = starts[0]!.id
  }

  // Every step node must be reachable from the entry via step edges (cycles
  // through flow.loop bodies are traversed normally).
  const reachable = new Set<string>()
  const stack = [startId]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (reachable.has(id)) continue
    reachable.add(id)
    for (const edge of outgoing.get(id) ?? []) {
      const target = byId.get(edge.to)!
      if (!isTriggerNodeType(target.type)) stack.push(target.id)
    }
  }
  for (const step of steps) {
    if (!reachable.has(step.id)) {
      return { issue: `graph contains disconnected or unreachable node "${step.id}"` }
    }
  }
  const issue = loopIssue(startId, byId, outgoing)
  return issue ? { issue } : { startId }
}

// A body is a region with one return target. Nested loops act as a single
// step on their parent's path. Reverse reachability still allows ordinary
// conditional back edges, but rejects a closed cycle with no way back.
function loopIssue(start: string, nodes: Map<string, WorkflowGraphNode>, outgoing: Map<string, WorkflowGraphEdge[]>) {
  const owners = new Map<string, string | undefined>()
  const incoming = new Map<string, string[]>()
  const returns: string[] = []
  const pending: [string, string | undefined][] = [[start, undefined]]
  while (pending.length) {
    const [id, owner] = pending.pop()!
    if (owners.has(id)) {
      if (owners.get(id) !== owner) return `node "${id}" crosses loop body boundaries`
      continue
    }
    owners.set(id, owner)
    const edges = outgoing.get(id) ?? []
    const exits = edges.filter(edge => edge.fromPort !== 'body')
    if (owner && exits.length !== (nodes.get(id)!.type === CONDITION_NODE_TYPE ? 2 : 1)) {
      return `every branch of "${id}" must return to loop "${owner}"`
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
  const reached = new Set<string>()
  while (returns.length) {
    const id = returns.pop()!
    if (reached.has(id)) continue
    reached.add(id)
    for (const from of incoming.get(id) ?? []) returns.push(from)
  }
  for (const [id, owner] of owners) {
    if (owner && !reached.has(id)) return `node "${id}" cannot return to loop "${owner}"`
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
    if (!Object.prototype.hasOwnProperty.call(current, part)) {
      throw new FlowxError('GRAPH_TEMPLATE_ERROR', `template path "${expression}" does not exist`)
    }
    current = (current as Record<string, unknown>)[part]
  }
  if (current === undefined) {
    throw new FlowxError('GRAPH_TEMPLATE_ERROR', `template path "${expression}" is undefined`)
  }
  return current
}

export function resolveGraphTemplate(value: unknown, scope: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const whole = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(value)
    if (whole) return templatePath(scope, whole[1]!)
    return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, expression: string) => {
      const resolved = templatePath(scope, expression)
      if (typeof resolved === 'string') return resolved
      const serialized = JSON.stringify(resolved)
      return serialized === undefined ? String(resolved) : serialized
    })
  }
  if (Array.isArray(value)) return value.map((item) => resolveGraphTemplate(item, scope))
  if (value && typeof value === 'object') {
    const resolved: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      Object.defineProperty(resolved, key, {
        value: resolveGraphTemplate(item, scope),
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    return resolved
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

const DEFAULT_LOOP_LIMIT = 1000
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

function parseLoopCount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : undefined
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

/**
 * Run a workflow graph.
 *
 * Trigger nodes are skipped.  Execution starts at the first step node:
 * config is resolved against `{{input}}`, `{{prev}}`, `{{<nodeId>...}}`,
 * and (inside a loop) `{{loop.index}}` / `{{loop.item}}` / `{{loop.results}}`,
 * then executed with ctx.call(node.type, config, graph).
 *
 * - flow.if: executes like a normal node (its plugin returns `{ result }`);
 *   the interpreter follows the "true"/"false" edge.
 * - flow.loop: handled by the interpreter.  It resolves `count` on first entry
 *   (number or `{{...}}` variable, default 1), runs the "body" edge count
 *   times and then follows the "done" edge with `{ results, count }` stored
 *   under the loop node id and as `prev`.
 * - flow.foreach: handled by the interpreter.  It resolves `items` (JSON array
 *   or `{{...}}` variable) on first entry and runs the "body" edge once per
 *   item, then follows the "done" edge with the same `{ results, count }`
 *   result.  Every body path must return to the loop/iteration node.
 *
 * Cycles that do not use flow.loop / flow.foreach are allowed too (for
 * example a flow.if edge jumping back); a step budget protects against
 * runaway graphs.
 *
 * Outside a loop, missing branch edges end the workflow with the last result.
 */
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
      ? await ctx.call(node.type, config, info, structuredClone(scope))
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
  const { startId } = analyzeWorkflowGraph(graph)
  let reachable = target?.mode === 'through' ? pathsToTarget(graph, target.nodeId) : undefined
  const missedTarget = () => new FlowxError('TARGET_NOT_REACHED', `当前路径未到达目标节点「${target?.nodeId}」`)
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const changedPath = () => new FlowxError('UPSTREAM_UNAVAILABLE', '上游路径已变化，请先选择「运行到此节点」')
  const previous = original !== graph ? original : undefined
  if (fromSingle && !byId.has(fromSingle)) throw changedPath()
  if (previous && !fromSingle && analyzeWorkflowGraph(previous).startId !== startId) throw changedPath()
  const previousNodes = previous ? new Map(previous.nodes.map(node => [node.id, node])) : byId
  // The final edge into the target has no corresponding call in a run
  // stopped just before it. Check the selected ports against the pinned graph.
  const previousEdges = previous
    ? new Map(previous.edges.map(edge => [edge.from + ':' + (edge.fromPort ?? ''), edge.to])) : undefined
  const outgoing = new Map<string, WorkflowGraphEdge[]>()
  for (const edge of graph.edges) {
    const list = outgoing.get(edge.from) ?? []
    list.push(edge)
    outgoing.set(edge.from, list)
  }
  const edgeForPort = (nodeId: string, port?: string): WorkflowGraphEdge | undefined => {
    const edge = outgoing.get(nodeId)?.find(edge => edge.fromPort === port)
    if (previousEdges && previousEdges.get(nodeId + ':' + (port ?? '')) !== edge?.to) throw changedPath()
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

    if (node.type === LOOP_NODE_TYPE || node.type === FOREACH_NODE_TYPE) {
      let frame = loopFrames.get(node.id)
      if (!frame) {
        if (!written.has(node.id)) written.set(node.id, new Set())
        for (const id of written.get(node.id)!) delete scope[id]
        delete scope[node.id]
        if (fromSingle && pathsToTarget(graph, fromSingle, node.id).has(edgeForPort(node.id, 'body')!.to)) {
          // A single step has no enclosing control frame to advance on a back edge.
          throw new FlowxError('UPSTREAM_UNAVAILABLE', '单步记录无法恢复下一轮循环，请先选择「运行到此节点」')
        }
        const controller = previousNodes.get(node.id)!
        const config = resolveGraphTemplate(controller.config ?? {}, scope) as Record<string, unknown>
        const onError = itemErrorPolicy.parse(config.onError ?? 'fail')
        const policy = { onError, failedCount: 0, errors: onError === 'collect' ? [] : undefined }
        const isForEach = node.type === FOREACH_NODE_TYPE
        const label = isForEach ? 'iteration' : 'loop'
        const rawLimit = config.maxIterations
        let maxIterations = DEFAULT_LOOP_LIMIT
        if (rawLimit !== undefined) {
          if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LOOP_LIMIT) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `${label} node "${node.id}" maxIterations must be an integer between 1 and ${MAX_LOOP_LIMIT}`,
            )
          }
          maxIterations = rawLimit
        }
        if (isForEach) {
          if (config.count !== undefined) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `iteration node "${node.id}" uses items, not count; use flow.loop for a fixed count`,
            )
          }
          if (!Array.isArray(config.items)) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `iteration node "${node.id}" items must be an array (use a JSON array or a {{...}} variable)`,
            )
          }
          if (config.items.length > maxIterations) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `iteration node "${node.id}" items (${config.items.length}) exceed maxIterations (${maxIterations})`,
            )
          }
          frame = {
            ...policy,
            mode: 'items',
            items: config.items as unknown[],
            total: config.items.length,
            index: -1,
            results: [],
            entryPrev: scope.prev,
          }
        } else {
          if (config.items !== undefined) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `loop node "${node.id}" does not accept items; use flow.foreach for array iteration`,
            )
          }
          const count = parseLoopCount(config.count === undefined ? 1 : config.count)
          if (count === undefined) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `loop node "${node.id}" count must be a non-negative integer (use a number or a {{...}} variable)`,
            )
          }
          if (count > maxIterations) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `loop node "${node.id}" count (${count}) exceeds maxIterations (${maxIterations})`,
            )
          }
          frame = {
            ...policy,
            mode: 'count',
            total: count,
            index: -1,
            results: [],
            entryPrev: scope.prev,
          }
        }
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
      const bodyEdge = edgeForPort(node.id, 'body')
      if (!bodyEdge) {
        // analyzeWorkflowGraph requires a body edge; this is a defensive fallback.
        loopFrames.delete(node.id)
        throw new FlowxError('INVALID_GRAPH', `loop/iteration node "${node.id}" has no "body" edge`)
      }
      pc = bodyEdge.to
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

    if (node.type === CONDITION_NODE_TYPE) {
      const conditionResult = (result as { result?: unknown } | null)?.result
      if (typeof conditionResult !== 'boolean') {
        throw new FlowxError(
          'GRAPH_CONFIG_ERROR',
          `condition node "${node.id}" must return { result: boolean }; check that ${CONDITION_NODE_TYPE} is registered`,
        )
      }
      const wantedPort = conditionResult ? 'true' : 'false'
      if (node.id === target?.nodeId) return result
      const edge = edgeForPort(node.id, wantedPort)
      if (!edge) return finish(result)
      pc = edge.to
      continue
    }

    if (node.id === target?.nodeId) return result
    const edge = edgeForPort(node.id)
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
    ...('issue' in entry ? { incompleteReason: entry.issue } : {}),
  }
}
