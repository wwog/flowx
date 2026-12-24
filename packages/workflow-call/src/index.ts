import { createHash } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { FlowxError, defineNode, z } from '@flowx/sdk'

export const inject = ['nodes', 'workflows']

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function subflowRunId(idempotencyKey: string): string {
  return `sub-${createHash('sha256').update(`flowx-subflow:${idempotencyKey}`).digest('hex').slice(0, 32)}`
}

const limits = z.object({
  maxDepth: z.number().int().min(1).max(128).default(32),
  maxCalls: z.number().int().min(1).max(100000).default(1000),
})

interface Lineage {
  path: string[]
  budget: { calls: number }
}

// On recovery only, reconstruct the current ancestry and the total number
// of descendants, including completed children. New calls use run events.
async function restoreLineage(ctx: Context, parent: string): Promise<Lineage> {
  const runs = await ctx.workflows.listSummaries()
  const byId = new Map(runs.map(run => [run.runId, run]))
  const parents = new Map<string, string>()
  const children = new Map<string, string[]>()
  for (const run of runs) {
    const trigger = run.trigger as { type?: string; parentRunId?: string } | undefined
    if (trigger?.type !== 'workflow' || !trigger.parentRunId) continue
    parents.set(run.runId, trigger.parentRunId)
    if (!children.has(trigger.parentRunId)) children.set(trigger.parentRunId, [])
    children.get(trigger.parentRunId)!.push(run.runId)
  }
  let root = parent
  const path: string[] = []
  for (;;) {
    const run = byId.get(root)
    if (!run || path.length > 128) throw new FlowxError('INVALID_STATE', 'invalid workflow ancestry')
    path.push(run.definitionId)
    if (!parents.has(root)) break
    root = parents.get(root)!
  }
  const tree = new Set([root])
  for (const id of tree) for (const child of children.get(id) ?? []) tree.add(child)
  return { path: path.reverse(), budget: { calls: tree.size - 1 } }
}

/**
 * `workflow.call` runs another workflow synchronously (from the caller's point
 * of view) and returns its output.  It is the "workflow calls workflow" entry:
 * the child is started directly with trigger.type="workflow", so none of the
 * child's triggers are activated.
 *
 * The child run id is derived from the parent's stable idempotencyKey, so a
 * crashed/recovered parent re-attaches to the same child instead of starting a
 * duplicate.  The node is therefore idempotent.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = limits.parse(rawConfig ?? {})
  const wake = new Map<string, () => void>()
  const active = new Map<string, Lineage>()
  ctx.on('flowx/run-event', ({ runId, event }) => {
    if (event.type === 'run/created') {
      const { definitionId, trigger } = event.data
      if (trigger?.type !== 'workflow' || !trigger.parentRunId) {
        active.set(runId, { path: [definitionId], budget: { calls: 0 } })
      } else {
        const parent = active.get(trigger.parentRunId)
        if (!parent) return // A recovered run reconstructs its ancestry on demand.
        parent.budget.calls++
        active.set(runId, { path: [...parent.path, definitionId], budget: parent.budget })
      }
    } else if (['run/completed', 'run/failed', 'run/cancelled'].includes(event.type)) {
      active.delete(runId)
      wake.get(runId)?.()
    }
  })
  ctx.nodes.register(
    defineNode({
      name: 'workflow.call',
      title: '调用工作流',
      description: '调用另一个工作流并等待结果。',
      help: '同步调用 definitionId 指定的工作流，子工作流不会执行自己的触发器；input 会传给子工作流。返回 { runId, status, output }。恢复时重接同一子运行。子运行中断时请先核实并处理子运行，父运行会自动继续。取消父运行也会取消未完成的子运行。',
      effect: 'idempotent',
      builtin: true,
      checkConfig({ definitionId }, dynamic) {
        if (!dynamic.has('definitionId') && typeof definitionId === 'string' && definitionId && !ctx.definitions.get(definitionId)) {
          return '本机找不到子工作流，请导入后填写本机的工作流 ID'
        }
      },
      input: z.object({
        definitionId: z.string().min(1).describe('被调用工作流的 definition id'),
        input: z.unknown().optional().describe('传给被调用工作流的 input'),
      }),
      output: z.object({
        runId: z.string(),
        status: z.literal('completed'),
        output: z.unknown(),
      }),
      async execute(input, exec) {
        const childRunId = subflowRunId(exec.idempotencyKey)

        const { promise, resolve } = Promise.withResolvers<void>()
        wake.set(childRunId, resolve)
        const abort = () => {
          if (exec.signal.reason !== 'shutdown') {
            void ctx.workflows.cancel(childRunId, 'parent workflow was cancelled').catch(error => {
              if (error?.code !== 'RUN_NOT_FOUND') console.error('[flowx] cannot cancel child', error)
            })
          }
          resolve()
        }
        exec.signal.addEventListener('abort', abort, { once: true })
        try {
          exec.signal.throwIfAborted()
          let view = await ctx.workflows.get(childRunId)
          if (!view) {
            const parent = active.get(exec.runId) ?? await restoreLineage(ctx, exec.runId)
            exec.signal.throwIfAborted()
            active.set(exec.runId, parent)
            if (parent.path.includes(input.definitionId)) {
              throw new FlowxError('WORKFLOW_RECURSION', `recursive workflow call to "${input.definitionId}"`)
            }
            if (parent.path.length > config.maxDepth) throw new FlowxError('WORKFLOW_DEPTH_LIMIT', 'workflow call depth exceeded')
            if (parent.budget.calls >= config.maxCalls) throw new FlowxError('WORKFLOW_CALL_LIMIT', 'root workflow call budget exhausted')
            try {
              await ctx.workflows.start(input.definitionId, input.input, {
                runId: childRunId,
                trigger: {
                  type: 'workflow',
                  definitionId: input.definitionId,
                  parentRunId: exec.runId,
                  parentCallIndex: exec.callIndex,
                  node: 'workflow.call',
                },
              })
            } catch (error) {
              if (!(error instanceof FlowxError && error.code === 'RUN_ALREADY_EXISTS')) throw error
            }
            exec.signal.throwIfAborted()
            view = await ctx.workflows.get(childRunId)
          }

          // Install the listener before reading the snapshot, so even an
          // immediate completion cannot race the transition into waiting.
          if (view && !['completed', 'cancelled', 'failed'].includes(view.status)) {
            await promise
            exec.signal.throwIfAborted()
            view = await ctx.workflows.get(childRunId)
          }
          if (!view) throw new FlowxError('RUN_NOT_FOUND', 'child run missing')
          if (view.status === 'completed') {
            return { runId: childRunId, status: 'completed' as const, output: view.output ?? null }
          }
          if (view.status === 'cancelled') {
            throw new FlowxError('SUBFLOW_CANCELLED', `subflow "${input.definitionId}" (run ${childRunId}) was cancelled`)
          }
          throw new FlowxError(
            'SUBFLOW_FAILED',
            `subflow "${input.definitionId}" (run ${childRunId}) failed: ${view.error?.code ?? 'ERROR'}: ${view.error?.message ?? 'unknown error'}`,
            { kind: view.failedCallIndex !== undefined ? 'business' : 'internal' },
          )
        } catch (error) {
          // Child cancellation, invalid definitions and recursion limits must
          // never be interpreted as a bad item by the enclosing loop.
          if (error instanceof FlowxError && error.code === 'SUBFLOW_FAILED') throw error
          throw new FlowxError(error instanceof FlowxError ? error.code : 'SUBFLOW_ERROR', errorText(error), { kind: 'internal' })
        } finally {
          exec.signal.removeEventListener('abort', abort)
          wake.delete(childRunId)
        }
      },
    }),
  )
}
