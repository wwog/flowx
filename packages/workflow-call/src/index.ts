import type { Context } from '@flowx/kernel'
import { isTerminalStatus, setWorkflowTriggers, sha256, statusFromTail } from '@flowx/runtime'
import { FlowxError, defineNode, errorMessage, z } from '@flowx/sdk'

export const inject = ['nodes', 'workflows', 'definitions']

const limits = z.object({
  maxDepth: z.number().int().min(1).max(128).default(32),
  maxCalls: z.number().int().min(1).max(100000).default(1000),
})

interface Lineage {
  path: string[]
  budget: { calls: number }
}

function parentOf(trigger: unknown) {
  const source = trigger as { type?: string; parentRunId?: string } | undefined
  return source?.type === 'workflow' ? source.parentRunId : undefined
}

// On recovery only, reconstruct the current ancestry and the total number
// of descendants, including completed children. New calls use run events.
async function restoreLineage(ctx: Context, parent: string): Promise<Lineage> {
  const runs = await ctx.workflows.listSummaries()
  const byId = new Map(runs.map(run => [run.runId, run]))
  const children = new Map<string, string[]>()
  for (const run of runs) {
    const id = parentOf(run.trigger)
    if (!id) continue
    if (!children.has(id)) children.set(id, [])
    children.get(id)!.push(run.runId)
  }
  let root = parent
  const path: string[] = []
  for (;;) {
    const run = byId.get(root)
    if (!run || path.length > 128) throw new FlowxError('INVALID_STATE', 'invalid workflow ancestry')
    path.push(run.definitionId)
    const id = parentOf(run.trigger)
    if (!id) break
    root = id
  }
  const tree = new Set([root])
  for (const id of tree) for (const child of children.get(id) ?? []) tree.add(child)
  return { path: path.reverse(), budget: { calls: tree.size - 1 } }
}

// Idempotent calls reattach by the parent's stable call key. A child runs
// directly, independently of its own automatic triggers.
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = limits.parse(rawConfig ?? {})
  const wake = new Map<string, () => void>()
  const active = new Map<string, Lineage>()
  ctx.on('flowx/run-event', ({ runId, event }) => {
    if (event.type === 'run/created') {
      const { definitionId, trigger } = event.data
      const parentId = parentOf(trigger)
      if (!parentId) {
        active.set(runId, { path: [definitionId], budget: { calls: 0 } })
      } else {
        const parent = active.get(parentId)
        if (!parent) return // A recovered run reconstructs its ancestry on demand.
        parent.budget.calls++
        active.set(runId, { path: [...parent.path, definitionId], budget: parent.budget })
      }
    } else if (isTerminalStatus(statusFromTail(event.type))) {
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
        const childRunId = 'sub-' + sha256('flowx-subflow:' + exec.idempotencyKey).slice(0, 32)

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
                guardCommands: exec.guardCommands,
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
          if (view && !isTerminalStatus(view.status)) {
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
          throw new FlowxError(error instanceof FlowxError ? error.code : 'SUBFLOW_ERROR', errorMessage(error), { kind: 'internal' })
        } finally {
          exec.signal.removeEventListener('abort', abort)
          wake.delete(childRunId)
        }
      },
    }),
  )

  ctx.nodes.register(
    defineNode({
      name: 'workflow.disableTriggers',
      title: '关闭自动触发',
      description: '关闭当前工作流的自动触发，适合一次性定时任务。',
      help: '接在定时触发器后，本次运行会继续执行，后续定时、插件和 Webhook 触发都将关闭。手动运行或作为子工作流运行时，执行到这里也会关闭自身的自动触发。可在工作流列表重新开启。',
      effect: 'idempotent',
      builtin: true,
      input: z.strictObject({}),
      output: z.object({
        definitionId: z.string(),
        triggersEnabled: z.literal(false).nullable(),
        skipped: z.literal(true).optional(),
      }),
      execute(_input, exec) {
        const definitionId = exec.workflow?.definitionId
        if (!definitionId) throw new FlowxError('INVALID_STATE', '缺少当前工作流信息，无法关闭自动触发')
        if (!exec.workflowInstanceId || exec.workflowInstanceId !== ctx.definitions.instanceId(definitionId)) {
          return { definitionId, triggersEnabled: null, skipped: true as const }
        }
        if (ctx.definitions.triggersEnabled(definitionId)) setWorkflowTriggers(ctx, definitionId, false)
        return { definitionId, triggersEnabled: false as const }
      },
    }),
  )
}
