import type { Context } from '@flowx/kernel'
import { foldRun } from '@flowx/runtime'
import type { Args, Approve } from '../types.ts'
import { id, index, page, preview, runOutput } from './helpers.ts'
import { outputPage, readMetadata } from '../privacy.ts'
import { start } from './workflows.ts'

export async function run(ctx: Context, action: string, args: Args, approve: Approve, guardCommands: boolean) {
  const workflows = ctx.workflows
  if (action === 'recent') {
    const limit = index(args.limit, 10)
    if (limit < 1 || limit > 50) throw new Error('limit must be between 1 and 50')
    const key = args.id === undefined ? undefined : id(args.id, 'id')
    return readMetadata(() => ctx.runStore.recentRuns!(limit, key))
  }
  if (action === 'start') return start(ctx, id(args.id, 'id'), args.input, approve, guardCommands)
  const runId = id(args.runId, 'runId')
  if (action === 'inspect') {
    const events = await workflows.getEvents(runId)
    if (!events.length) throw new Error('Run not found')
    const fold = foldRun(runId, events)
    const { definitionId, revision, status, input, output, error, wait, callCount } = fold
    if (args.outputOffset !== undefined) {
      if (args.callIndex !== undefined || args.offset !== undefined) throw new Error('Use outputOffset alone with runId')
      return { runId, status, ...outputPage(output, index(args.outputOffset)) }
    }
    const summary = { runId, definitionId, revision, status, callCount, error: preview(error, 2048),
      input: preview(input), output: runOutput(runId, output), reason: preview(fold.cancellationReason),
      wait: wait && { ...wait, payload: preview(wait.payload), responseSchema: preview(wait.responseSchema) } }
    if (args.callIndex !== undefined) {
      const callIndex = index(args.callIndex)
      if (!fold.calls.has(callIndex)) throw new Error('Call not found')
      const history = events.filter(event => event.type.startsWith('step/') && event.data.callIndex === callIndex)
      const result = page(history, index(args.offset), 3)
      const items = result.items.map(({ seq, ts, type, data }) => ({
        seq, ts, type, node: data.node, graph: data.graph, attempt: data.attempt, effect: data.effect,
        input: preview(data.input, 4096), output: preview(data.output, 4096), error: preview(data.error, 2048),
      }))
      return { ...summary, callIndex, events: { ...result, items } }
    }
    const result = page([...fold.calls].reverse(), index(args.offset), 20)
    const items = result.items.map(([callIndex, { type, data, ts }]) => ({
      callIndex, type, ts, node: data.node, graph: data.graph, attempt: data.attempt, error: preview(data.error, 512),
    }))
    return { ...summary, steps: { ...result, items } }
  }
  const view = await workflows.get(runId)
  if (!view) throw new Error('Run not found')
  const target = view.definitionId + ' · ' + runId
  if (action === 'resume') {
    if (!view.wait || view.wait.waitId !== args.waitId || args.input === undefined) throw new Error('Provide the current waitId and input')
    await approve('答复并继续工作流', target + '\n' + JSON.stringify({ wait: view.wait.payload, response: args.input }),
      target + '\n答复内容请在 Flowx 核对。')
    return workflows.resume(view.wait.waitId, args.input, undefined, { guardCommands })
  }
  if (action === 'retry') {
    if (view.status !== 'interrupted' || !view.interruption) throw new Error('Only interrupted runs can retry. Start a new run after failure.')
    const warning = target + '\n可能重复外部副作用。'
    await approve('重试中断的工作流', warning, warning)
    await workflows.retry(runId, view.interruption, { guardCommands })
  } else if (action === 'cancel') {
    await approve('取消运行', target, target)
    await workflows.cancel(runId, 'cancelled by agent')
  } else throw new Error('Unsupported operation')
  return { runId, ok: true }
}
