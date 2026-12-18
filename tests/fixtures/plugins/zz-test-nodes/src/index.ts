import type { Context } from '../../../../../packages/kernel/src/index.ts'
import { FlowxError, defineNode, z } from '../../../../../packages/sdk/src/index.ts'

export const inject = ['nodes']

/**
 * Test-only idempotent HTTP fetch used by host recovery/shutdown tests.
 * It is loaded through a temporary test plugin dir, never by the shipped root
 * config, so the product does not depend on a built-in HTTP node.
 */
export function apply(ctx: Context): void {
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
