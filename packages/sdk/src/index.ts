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
  effect: NodeEffect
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

export interface WorkflowContext<Input = unknown> {
  readonly input: Input
  /**
   * Typed for declared node names.  A node without a declaration (or a
   * dynamic name typed as string) falls back to unknown.
   */
  call<K extends string>(name: K, input: NodeCallInput<K>): Promise<NodeCallOutput<K>>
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
}

/**
 * A simple linear workflow graph.  Trigger nodes are entry declarations and
 * are never executed by run(); the remaining nodes form one chain connected
 * by edges.  See defineGraphWorkflow().
 */
export interface WorkflowGraph {
  nodes: WorkflowGraphNode[]
  edges: WorkflowGraphEdge[]
}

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
  /** Non-trigger nodes in execution order (does not include trigger nodes). */
  order: WorkflowGraphNode[]
  triggers: WorkflowTriggerSpec[]
}

/**
 * Validate a linear graph and return its step nodes in execution order.
 * Trigger nodes are allowed at the entry only; branching/loops are rejected
 * with an INVALID_GRAPH FlowxError instead of being executed incorrectly.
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
  const outgoing = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (!edge || typeof edge.id !== 'string' || typeof edge.from !== 'string' || typeof edge.to !== 'string') {
      invalid('every graph edge needs id, from and to')
    }
    if (edgeIds.has(edge.id)) invalid(`duplicate graph edge id "${edge.id}"`)
    edgeIds.add(edge.id)
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from) invalid(`edge "${edge.id}" references unknown node "${edge.from}"`)
    if (!to) invalid(`edge "${edge.id}" references unknown node "${edge.to}"`)
    if (from!.id === to!.id) invalid(`edge "${edge.id}" loops back to "${from!.id}"`)
    if (isTriggerNodeType(to!.type)) invalid(`trigger node "${to!.id}" cannot have incoming edges`)
    if (!isTriggerNodeType(from!.type)) {
      incoming.set(to!.id, (incoming.get(to!.id) ?? 0) + 1)
      const list = outgoing.get(from!.id) ?? []
      list.push(to!.id)
      outgoing.set(from!.id, list)
    } else {
      const list = outgoing.get(from!.id) ?? []
      list.push(to!.id)
      outgoing.set(from!.id, list)
    }
  }
  for (const node of graph.nodes) {
    if (isTriggerNodeType(node.type) && (outgoing.get(node.id)?.length ?? 0) > 1) {
      invalid(`trigger node "${node.id}" may connect to at most one node`)
    }
  }
  const steps = graph.nodes.filter((node) => !isTriggerNodeType(node.type))
  if (steps.length === 0) invalid('graph has no step node')
  for (const step of steps) {
    if ((outgoing.get(step.id)?.length ?? 0) > 1) {
      invalid(`node "${step.id}" has more than one outgoing edge; branching is not supported yet`)
    }
    if ((incoming.get(step.id) ?? 0) > 1) {
      invalid(`node "${step.id}" has more than one incoming edge; merging is not supported yet`)
    }
  }
  for (const node of graph.nodes) {
    if (isTriggerNodeType(node.type)) continue
    for (const target of outgoing.get(node.id) ?? []) {
      if (isTriggerNodeType(byId.get(target)!.type)) invalid(`step node "${node.id}" cannot point to a trigger`)
    }
  }

  const starts = steps.filter((step) => (incoming.get(step.id) ?? 0) === 0)
  if (starts.length !== 1) {
    invalid(`graph must have exactly one linear chain; found ${starts.length} starting nodes`)
  }
  const order: WorkflowGraphNode[] = []
  const seen = new Set<string>()
  let current: string | undefined = starts[0]!.id
  while (current !== undefined) {
    if (seen.has(current)) invalid(`graph contains a cycle at "${current}"`)
    seen.add(current)
    order.push(byId.get(current)!)
    const next: string[] = outgoing.get(current) ?? []
    current = next[0]
  }
  if (order.length !== steps.length) {
    invalid('graph contains disconnected or unreachable nodes; only one linear chain is supported')
  }
  const firstStepId = starts[0]!.id
  for (const node of graph.nodes) {
    if (!isTriggerNodeType(node.type)) continue
    for (const target of outgoing.get(node.id) ?? []) {
      if (target !== firstStepId) {
        invalid(
          `trigger node "${node.id}" must connect to the first step node "${firstStepId}", not "${target}"`,
        )
      }
    }
  }
  return { order, triggers: collectGraphTriggers(graph) }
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

/**
 * Run a linear graph as a workflow.  Trigger nodes are skipped: the first
 * step node is the one with no incoming step edge.  Each step's config is
 * resolved against `{{input}}`, `{{prev}}` and `{{<nodeId>...}}` from earlier
 * step outputs, then executed with ctx.call(step.type, config).  The last
 * step's output is the workflow output.
 */
export async function runWorkflowGraph(
  ctx: WorkflowContext<unknown>,
  graph: WorkflowGraph,
): Promise<unknown> {
  const { order } = analyzeWorkflowGraph(graph)
  const outputs: Record<string, unknown> = Object.create(null)
  let previous: unknown = null
  for (const node of order) {
    const scope: Record<string, unknown> = {
      ...outputs,
      input: ctx.input,
      prev: previous,
    }
    const input = resolveGraphTemplate(node.config ?? {}, scope)
    const result = await ctx.call(node.type, input)
    outputs[node.id] = result
    previous = result
  }
  return previous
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
