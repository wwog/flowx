import { defineWorkflow, z } from '@flowx/sdk'

export default defineWorkflow({
  id: 'hello',
  title: 'Hello flowx',
  description: '不依赖任何节点的最小工作流。',
  input: z.object({ name: z.string().default('flowx') }),
  output: z.object({ message: z.string() }),
  async run(ctx) {
    return { message: `Hello, ${ctx.input.name}!` }
  },
})
