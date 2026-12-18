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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isShutdownAbort(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason === 'shutdown'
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
export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: 'workflow.call',
      title: '调用工作流',
      description: '调用另一个工作流并等待结果。',
      help: '同步调用 definitionId 指定的工作流，子工作流不会执行自己的触发器；input 会传给子工作流。返回 { runId, status, output }。崩溃恢复会重接同一个子 run；父 run 取消会取消等待中的子 run。',
      effect: 'idempotent',
      builtin: true,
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

        const cancelChild = async (): Promise<void> => {
          try {
            await ctx.workflows.cancel(childRunId, 'parent workflow was cancelled')
          } catch {
            // The child may not exist yet or may already be terminal.
          }
        }

        if (exec.signal.aborted) {
          // A host shutdown must leave the child run in the journal so the
          // restarted host can recover and re-attach to it.  A user
          // cancellation, on the other hand, propagates to the child.
          if (!isShutdownAbort(exec.signal)) await cancelChild()
          throw new FlowxError(
            'ABORTED',
            isShutdownAbort(exec.signal)
              ? 'host is shutting down; subflow left for recovery'
              : 'workflow.call was aborted',
          )
        }

        let existing = await ctx.workflows.get(childRunId)
        if (!existing) {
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
            // A concurrent/recovered attempt may have created the child
            // between our get() and start(); re-read it below.
            if (!(error instanceof FlowxError && error.code === 'RUN_ALREADY_EXISTS')) {
              throw error
            }
          }
          existing = await ctx.workflows.get(childRunId)
        }

        for (;;) {
          if (exec.signal.aborted) {
            if (!isShutdownAbort(exec.signal)) await cancelChild()
            throw new FlowxError(
              'ABORTED',
              isShutdownAbort(exec.signal)
                ? 'host is shutting down; subflow left for recovery'
                : 'workflow.call was aborted',
            )
          }
          const view = existing ?? (await ctx.workflows.get(childRunId))
          if (!view) {
            // The start is synchronous in the current runtime, so this only
            // happens if the store is temporarily inconsistent.
            await delay(20)
            existing = undefined
            continue
          }
          if (view.status === 'completed') {
            return {
              runId: childRunId,
              status: 'completed' as const,
              output: view.output === undefined ? null : view.output,
            }
          }
          if (view.status === 'failed') {
            throw new FlowxError(
              'SUBFLOW_FAILED',
              `subflow "${input.definitionId}" (run ${childRunId}) failed: ${
                view.error?.code ?? 'ERROR'
              }: ${view.error?.message ?? 'unknown error'}`,
            )
          }
          if (view.status === 'cancelled') {
            throw new FlowxError(
              'SUBFLOW_CANCELLED',
              `subflow "${input.definitionId}" (run ${childRunId}) was cancelled`,
            )
          }
          if (view.status === 'interrupted') {
            throw new FlowxError(
              'SUBFLOW_INTERRUPTED',
              `subflow "${input.definitionId}" (run ${childRunId}) is interrupted; retry it first`,
            )
          }
          // running or waiting: keep waiting.  A waiting child can be resumed
          // through the normal wait API while the parent remains in-flight.
          existing = undefined
          await delay(20)
        }
      },
    }),
  )
}
