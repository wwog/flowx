import type { Context } from '@flowx/kernel'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes']

/**
 * Official human-in-the-loop node.  It suspends the current call with a
 * question payload; an external resume submits a boolean answer, which becomes
 * the call output.  Because a wait can be resolved by a different process or
 * after a restart, the effect is external (a crash leaves it waiting rather
 * than replaying the node).
 */
export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: 'human.confirm',
      title: '人工确认',
      description: '挂起运行，等待人工确认后继续。',
      help: '调用 exec.suspend({ question }) 挂起当前步骤；外部通过 UI 或 API resume 提交 boolean 后继续。effect=external，适用于审批/确认；崩溃恢复会保留等待。',
      effect: 'external',
      builtin: true,
      input: z.object({
        question: z.string().min(1).describe('展示给操作者的确认问题'),
      }),
      output: z.boolean(),
      execute(input, exec) {
        exec.suspend({ question: input.question })
      },
    }),
  )
}
