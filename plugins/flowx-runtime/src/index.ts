import type { Context } from '@flowx/kernel'
import { disableUnavailableSchedules, RuntimeService } from '@flowx/runtime'

export const inject = ['nodes', 'definitions', 'runStore']

export function apply(ctx: Context, rawConfig: unknown): void {
  const config = (rawConfig ?? {}) as { blobThreshold?: number }
  const runtime = new RuntimeService(ctx, {
    blobThreshold: config.blobThreshold,
  })
  ctx.provide('workflows', runtime)
  const checkSchedules = () => disableUnavailableSchedules(ctx)
  ctx.on('flowx/host-ready', checkSchedules)
  ctx.on('flowx/nodes-changed', checkSchedules)
  ctx.on('flowx/bindings-changed', checkSchedules)
  ctx.effect(() => () => runtime.shutdown())
  // Recovery is started by the host after every enabled plugin has applied;
  // node plugins loaded after flowx-runtime must be registered first.
}
