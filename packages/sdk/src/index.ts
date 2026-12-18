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

export interface WorkflowDefinition<Input = unknown, Output = unknown> {
  id: string
  title?: string
  description?: string
  input?: z.ZodType<Input>
  output?: z.ZodType<Output>
  run(ctx: WorkflowContext<Input>): Output | Promise<Output>
}

export function defineWorkflow<Input = unknown, Output = unknown>(
  definition: WorkflowDefinition<Input, Output>,
): WorkflowDefinition<Input, Output> {
  return definition
}

/** Helper type for node plugin declaration files. */
export type NodeCallSpec = { input: unknown; output: unknown }

/** Re-exported for convenience in .d.ts declaration merging. */
export type DisposerLike = Disposer
