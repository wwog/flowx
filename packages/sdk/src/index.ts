/**
 * The public authoring surface for flowx nodes and workflows.
 *
 * `zod` is re-exported on purpose: node and workflow schemas are the single
 * source of both runtime validation and TypeScript types.
 */
import { z } from 'zod'
import type { Disposer } from '@flowx/kernel'

export { z }

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

export interface SerializedError {
  name: string
  message: string
  code?: string
}

export class FlowxError extends Error {
  code: string

  constructor(code: string, message: string, options?: { name?: string }) {
    super(message)
    this.name = options?.name ?? 'FlowxError'
    this.code = code
  }
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const withCode = error as Error & { code?: unknown }
    const serialized: SerializedError = { name: error.name, message: error.message }
    if (typeof withCode.code === 'string') serialized.code = withCode.code
    return serialized
  }
  return { name: 'Error', message: typeof error === 'string' ? error : String(error) }
}

export function deserializeError(serialized: SerializedError): Error {
  const error = new Error(serialized.message)
  error.name = serialized.name
  if (serialized.code !== undefined) {
    ;(error as Error & { code?: string }).code = serialized.code
  }
  return error
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export type NodeEffect = 'pure' | 'idempotent' | 'external'

export interface NodeExecutionContext {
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

/**
 * Augmented by node plugins through declaration merging:
 *
 *   declare module '@flowx/sdk' {
 *     interface NodeCalls {
 *       'tapd.fetch': { input: FetchInput; output: FetchOutput }
 *     }
 *   }
 */
export interface NodeCalls {}

export type NodeCallInput<K extends string> = K extends keyof NodeCalls
  ? NodeCalls[K] extends { input: infer I }
    ? I
    : never
  : unknown

export type NodeCallOutput<K extends string> = K extends keyof NodeCalls
  ? NodeCalls[K] extends { output: infer O }
    ? O
    : never
  : unknown

/** One enclosing graph loop / iteration frame at the moment of a node call. */
export interface GraphLoopFrame {
  nodeId: string
  kind: 'loop' | 'foreach'
  /** Zero-based iteration index. */
  index: number
  total: number
}

/**
 * Optional call-site metadata for graph executors.  The graph interpreter
 * passes this to `ctx.call` so the journal can relate each step back to the
 * graph node and loop iteration that produced it.  It is not part of the
 * input hash and has no effect on execution semantics.
 */
export interface GraphCallInfo {
  nodeId: string
  /** Enclosing loops / iterations, outermost first. */
  loops?: GraphLoopFrame[]
}

export interface NodeCallOptions {
  graph?: GraphCallInfo
}

export interface WorkflowContext<Input = unknown> {
  readonly input: Input
  /**
   * Typed for declared node names.  A node without a declaration (or a
   * dynamic name typed as string) falls back to unknown.
   */
  call<K extends string>(
    name: K,
    input: NodeCallInput<K>,
    options?: NodeCallOptions,
  ): Promise<NodeCallOutput<K>>
}

export interface WorkflowTriggerSpec {
  id?: string
  /** Trigger kind, e.g. "schedule" or "manual". */
  type: string
  config?: unknown
}

export interface WorkflowGraphNode {
  id: string
  /** A node type registered with ctx.nodes, or "trigger.<kind>". */
  type: string
  title?: string
  description?: string
  config?: Record<string, unknown>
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
 * executed by run().  Ordinary nodes form chains; flow.if nodes branch via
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

export interface WorkflowDefinition<Input = unknown, Output = unknown> {
  id: string
  title?: string
  description?: string
  input?: z.ZodType<Input>
  output?: z.ZodType<Output>
  /** Attached by defineGraphWorkflow(); editable by the visual editor. */
  graph?: WorkflowGraph
  /** Triggers declared by the definition (derived from trigger.* graph nodes). */
  triggers?: WorkflowTriggerSpec[]
  run(ctx: WorkflowContext<Input>): Output | Promise<Output>
}

export function defineWorkflow<Input = unknown, Output = unknown>(
  definition: WorkflowDefinition<Input, Output>,
): WorkflowDefinition<Input, Output> {
  return definition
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
 *   "true"/"false" (missing fromPort means "true").
 * - flow.loop (count) and flow.foreach (items) nodes have a required "body"
 *   edge and an optional "done" edge.  Body edges back to the node are normal;
 *   other cycles are allowed and guarded at runtime by a step budget.
 * - Every step node must be reachable from the entry; trigger targets must be
 *   step nodes, and trigger nodes cannot have incoming edges.
 */
export function analyzeWorkflowGraph(graph: WorkflowGraph): GraphAnalysis {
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
    let port: string | undefined = edge.fromPort
    if (from!.type === CONDITION_NODE_TYPE) {
      if (port === undefined) port = 'true'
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

  const steps = graph.nodes.filter((node) => !isTriggerNodeType(node.type))
  if (steps.length === 0) invalid('graph has no step node')
  for (const step of steps) {
    if (step.type === LOOP_NODE_TYPE || step.type === FOREACH_NODE_TYPE) {
      const hasBody = (outgoing.get(step.id) ?? []).some((edge) => edge.fromPort === 'body')
      const label = step.type === FOREACH_NODE_TYPE ? 'iteration' : 'loop'
      if (!hasBody) invalid(`${label} node "${step.id}" needs a "body" edge`)
    }
  }

  let startId: string
  if (triggerTargets.length > 0) {
    const distinct = [...new Set(triggerTargets)]
    if (distinct.length > 1) {
      invalid(
        `all trigger edges must point to the same first step node; found ${distinct
          .map((id) => `"${id}"`)
          .join(', ')}`,
      )
    }
    startId = distinct[0]!
  } else {
    const starts = steps.filter((step) => (incoming.get(step.id) ?? 0) === 0)
    if (starts.length !== 1) {
      invalid(
        `graph needs exactly one starting step node; found ${starts.length} (connect a trigger node to set the entry)`,
      )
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
      invalid(`graph contains disconnected or unreachable node "${step.id}"`)
    }
  }
  return { startId, triggers: collectGraphTriggers(graph) }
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

function resolveGraphTemplate(value: unknown, scope: Record<string, unknown>): unknown {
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
  maxIterations: number
}

const DEFAULT_LOOP_LIMIT = 1000
const MAX_LOOP_LIMIT = 100000
const MAX_GRAPH_STEPS = 100000

function loopVariables(frame: LoopFrame): Record<string, unknown> {
  return {
    index: frame.index,
    ...(frame.mode === 'items' ? { item: frame.items?.[frame.index] } : {}),
    results: [...frame.results],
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
 * then executed with ctx.call(node.type, config).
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
 * Missing branch edges end the workflow with the last step result as output.
 */
export async function runWorkflowGraph(
  ctx: WorkflowContext<unknown>,
  graph: WorkflowGraph,
): Promise<unknown> {
  const { startId } = analyzeWorkflowGraph(graph)
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const outgoing = new Map<string, WorkflowGraphEdge[]>()
  for (const edge of graph.edges) {
    const list = outgoing.get(edge.from) ?? []
    list.push(edge)
    outgoing.set(edge.from, list)
  }
  const edgeForPort = (nodeId: string, port: string | undefined): WorkflowGraphEdge | undefined =>
    (outgoing.get(nodeId) ?? []).find((edge) => edge.fromPort === port)
  const loopFrames = new Map<string, LoopFrame>()
  const scope: Record<string, unknown> = { input: ctx.input, prev: null }
  let pc: string | undefined = startId
  let steps = 0

  const graphCallOptions = (nodeId: string): NodeCallOptions => {
    const loops: GraphLoopFrame[] = []
    for (const [loopId, frame] of loopFrames) {
      if (frame.index < 0 || frame.index >= frame.total) continue
      loops.push({
        nodeId: loopId,
        kind: frame.mode === 'items' ? 'foreach' : 'loop',
        index: frame.index,
        total: frame.total,
      })
    }
    return loops.length > 0 ? { graph: { nodeId, loops } } : { graph: { nodeId } }
  }

  const restoreOuterLoop = (): void => {
    const active = [...loopFrames.values()]
    const outer = active[active.length - 1]
    if (outer) scope.loop = loopVariables(outer)
    else delete scope.loop
  }

  while (pc !== undefined) {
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

    if (node.type === LOOP_NODE_TYPE || node.type === FOREACH_NODE_TYPE) {
      let frame = loopFrames.get(node.id)
      if (!frame) {
        const config = resolveGraphTemplate(node.config ?? {}, scope) as Record<string, unknown>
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
            mode: 'items',
            items: config.items as unknown[],
            total: config.items.length,
            index: -1,
            results: [],
            maxIterations,
          }
        } else {
          if (config.items !== undefined) {
            throw new FlowxError(
              'GRAPH_CONFIG_ERROR',
              `loop node "${node.id}" no longer supports items; use flow.foreach for array iteration`,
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
            mode: 'count',
            total: count,
            index: -1,
            results: [],
            maxIterations,
          }
        }
        loopFrames.set(node.id, frame)
      } else {
        // Arriving back at the loop node means the body iteration finished.
        frame.results.push(scope.prev)
      }
      frame.index += 1
      if (frame.index >= frame.total) {
        loopFrames.delete(node.id)
        const loopResult = { results: frame.results, count: frame.results.length }
        scope[node.id] = loopResult
        scope.prev = loopResult
        restoreOuterLoop()
        const doneEdge = edgeForPort(node.id, 'done')
        if (!doneEdge) return loopResult
        pc = doneEdge.to
        continue
      }
      scope.loop = loopVariables(frame)
      const bodyEdge = edgeForPort(node.id, 'body')
      if (!bodyEdge) {
        // analyzeWorkflowGraph requires a body edge; this is a defensive fallback.
        loopFrames.delete(node.id)
        throw new FlowxError('INVALID_GRAPH', `loop/iteration node "${node.id}" has no "body" edge`)
      }
      pc = bodyEdge.to
      continue
    }

    const input = resolveGraphTemplate(node.config ?? {}, scope)
    const result = await ctx.call(node.type, input, graphCallOptions(node.id))
    scope[node.id] = result
    scope.prev = result

    if (node.type === CONDITION_NODE_TYPE) {
      const conditionResult = (result as { result?: unknown } | null)?.result
      if (typeof conditionResult !== 'boolean') {
        throw new FlowxError(
          'GRAPH_CONFIG_ERROR',
          `condition node "${node.id}" must return { result: boolean }; check that ${CONDITION_NODE_TYPE} is registered`,
        )
      }
      const wantedPort = conditionResult ? 'true' : 'false'
      const edge = (outgoing.get(node.id) ?? []).find(
        (candidate) => (candidate.fromPort ?? 'true') === wantedPort,
      )
      if (!edge) return result
      pc = edge.to
      continue
    }

    const edge = (outgoing.get(node.id) ?? [])[0]
    if (!edge) return result
    pc = edge.to
  }
  return scope.prev
}

export interface GraphWorkflowSpec<Input = unknown, Output = unknown> {
  id: string
  title?: string
  description?: string
  input?: z.ZodType<Input>
  output?: z.ZodType<Output>
  graph: WorkflowGraph
  /** Usually derived from trigger.* nodes; explicit extras are supported. */
  triggers?: WorkflowTriggerSpec[]
}

export function defineGraphWorkflow<Input = unknown, Output = unknown>(
  spec: GraphWorkflowSpec<Input, Output>,
): WorkflowDefinition<Input, Output> {
  analyzeWorkflowGraph(spec.graph)
  const triggers = [...collectGraphTriggers(spec.graph), ...(spec.triggers ?? [])]
  return {
    id: spec.id,
    ...(spec.title === undefined ? {} : { title: spec.title }),
    ...(spec.description === undefined ? {} : { description: spec.description }),
    ...(spec.input === undefined ? {} : { input: spec.input }),
    ...(spec.output === undefined ? {} : { output: spec.output }),
    triggers,
    graph: spec.graph,
    async run(ctx: WorkflowContext<Input>) {
      return (await runWorkflowGraph(ctx as WorkflowContext<unknown>, spec.graph)) as Output
    },
  }
}

/** Helper type for node plugin declaration files. */
export type NodeCallSpec = { input: unknown; output: unknown }

/** Re-exported for convenience in .d.ts declaration merging. */
export type DisposerLike = Disposer
