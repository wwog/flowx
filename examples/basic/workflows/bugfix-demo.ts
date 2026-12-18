import { defineWorkflow, z } from '@flowx/sdk'

export default defineWorkflow({
  id: 'bugfix-demo',
  title: '缺陷修复（示例）',
  description: '演示 ctx.call、分支、循环与等待确认。',
  input: z.object({
    project: z.string(),
    bugs: z.array(z.object({ id: z.string(), title: z.string() })),
  }),
  output: z.object({ fixed: z.array(z.string()) }),
  async run(ctx) {
    const fixed: string[] = []
    for (const bug of ctx.input.bugs) {
      const ok = await ctx.call('demo.confirm', {
        question: `修复 ${bug.id} ${bug.title}？`,
      })
      if (!ok) continue
      await ctx.call('demo.check', { ok: true })
      const echoed = await ctx.call('demo.echo', { text: bug.id })
      fixed.push(echoed.text)
    }
    return { fixed }
  },
})
