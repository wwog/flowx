import type { Context } from '@flowx/kernel'
import { RuntimeService } from '@flowx/runtime'

export const inject = ['nodes', 'definitions', 'runStore']

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as { blobThreshold?: number }
  const runtime = new RuntimeService(ctx, {
    blobThreshold: config.blobThreshold,
  })
  ctx.provide('workflows', runtime)
  ctx.effect(() => () => runtime.shutdown())
  runtime.recover()
}
