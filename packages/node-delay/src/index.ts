import timers from 'node:timers/promises'
import type { Context } from '@flowx/kernel'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes', 'workflows']

const duration = z.number().int().min(0).max(2_147_483_647)

export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: 'delay',
      title: '延迟',
      description: '等待指定毫秒数后继续。',
      help: 'durationMs 为 0 到 2147483647 的整数。1000 表示等待 1 秒，0 表示立即继续。取消运行会终止计时，重启后只等待剩余时间。输出为设定的 { durationMs }。',
      effect: 'idempotent',
      builtin: true,
      input: z.object({ durationMs: duration.describe('延迟时长（毫秒）') }),
      output: z.object({ durationMs: duration }),
      async execute({ durationMs }, exec) {
        let remaining = durationMs
        if (exec.attempt > 1) {
          const events = await ctx.workflows.getEvents(exec.runId)
          const first = events.find(
            (event) => event.type === 'step/started' && event.data.callIndex === exec.callIndex,
          )
          if (first) remaining -= Math.max(0, Date.now() - Date.parse(first.ts))
        }
        exec.signal.throwIfAborted()
        if (remaining > 0) await timers.setTimeout(remaining, undefined, { signal: exec.signal })
        return { durationMs }
      },
    }),
  )
}
