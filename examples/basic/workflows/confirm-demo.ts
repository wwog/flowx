import { defineWorkflow, z } from '@flowx/sdk'

export default defineWorkflow({
  id: 'confirm-demo',
  title: '等人工确认',
  description: '调用 demo.confirm 挂起，等 UI / API 提交 boolean 应答后继续。',
  input: z.object({ question: z.string().default('继续吗？') }),
  output: z.object({ approved: z.boolean() }),
  async run(ctx) {
    const approved = await ctx.call('demo.confirm', { question: ctx.input.question })
    return { approved }
  },
})
