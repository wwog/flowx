import { defineWorkflow, z } from '@flowx/sdk'

export default defineWorkflow({
  id: 'bugfix-demo',
  title: '缺陷修复（示例）',
  description: '演示 ctx.call、循环与人工确认（系统节点 human.confirm）。',
  input: z.object({
    project: z.string(),
    bugs: z.array(z.object({ id: z.string(), title: z.string() })),
  }),
  output: z.object({ fixed: z.array(z.string()) }),
  async run(ctx) {
    const fixed: string[] = []
    for (const bug of ctx.input.bugs) {
      const ok = await ctx.call('human.confirm', {
        question: `修复 ${bug.id} ${bug.title}？`,
      })
      if (!ok) continue
      fixed.push(bug.id)
    }
    return { fixed }
  },
})
