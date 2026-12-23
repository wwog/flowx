import type { Context } from '../../../../../packages/kernel/src/index.ts'
import { defineNode, z } from '../../../../../packages/sdk/src/index.ts'

export const inject = ['nodes']

export const upperNode = defineNode({
  name: 'test.upper',
  effect: 'pure',
  input: z.object({ text: z.string() }),
  output: z.object({ upper: z.string() }),
  execute(input) { return { upper: input.text.toUpperCase() } },
})

export function apply(ctx: Context): void {
  ctx.nodes.register(upperNode)
  ctx.nodes.register(defineNode({
    name: 'test.fetch', effect: 'idempotent',
    input: z.object({ url: z.string() }), output: z.object({ text: z.string() }),
    async execute({ url }, { signal }) {
      const response = await fetch(url, { signal })
      return { text: await response.text() }
    },
  }))
}
