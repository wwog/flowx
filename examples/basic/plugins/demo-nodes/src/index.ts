import type { Context } from '@flowx/kernel'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes']

export function apply(ctx: Context): void {
  ctx.nodes.register(
    defineNode({
      name: 'demo.echo',
      title: '示例：原样返回',
      effect: 'pure',
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string() }),
      execute(input) {
        return { text: input.text }
      },
    }),
  )

  ctx.nodes.register(
    defineNode({
      name: 'demo.confirm',
      title: '示例：发问并等待人工确认',
      description: '挂起运行，等待外部 resume 提交 boolean 应答。',
      effect: 'external',
      input: z.object({ question: z.string() }),
      output: z.boolean(),
      execute(input, exec) {
        exec.suspend({ question: input.question })
      },
    }),
  )

  ctx.nodes.register(
    defineNode({
      name: 'demo.check',
      title: '示例：断言一个布尔条件',
      effect: 'pure',
      input: z.object({ ok: z.boolean(), message: z.string().optional() }),
      output: z.boolean(),
      execute(input) {
        if (!input.ok) {
          throw new Error(input.message ?? 'demo.check failed')
        }
        return true
      },
    }),
  )
}
