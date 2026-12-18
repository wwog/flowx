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
  // Recovery is started by the host after every enabled plugin has applied;
  // node plugins loaded after flowx-runtime must be registered first.
}
