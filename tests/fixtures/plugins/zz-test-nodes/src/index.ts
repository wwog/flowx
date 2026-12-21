import type { Context } from '../../../../../packages/kernel/src/index.ts'
import { FlowxError, defineNode, z } from '../../../../../packages/sdk/src/index.ts'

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
  // Test-only idempotent fetch for host recovery and shutdown.
  ctx.nodes.register(
    defineNode({
      name: 'test.fetch',
      title: 'Test fetch',
      description: 'Test-only idempotent fetch.',
      effect: 'idempotent',
      input: z.object({
        url: z.string().min(1),
        timeoutMs: z.number().int().positive().optional(),
      }),
      output: z.object({ text: z.string() }),
      async execute(input, exec) {
        const timeout = AbortSignal.timeout(input.timeoutMs ?? 15000)
        const signal = AbortSignal.any([exec.signal, timeout])
        try {
          const response = await fetch(input.url, { signal })
          return { text: await response.text() }
        } catch (error) {
          if (exec.signal.aborted) {
            throw new FlowxError('ABORTED', 'test.fetch was aborted')
          }
          throw new FlowxError(
            'TEST_FETCH_FAILED',
            `GET ${input.url} failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      },
    }),
  )
}
