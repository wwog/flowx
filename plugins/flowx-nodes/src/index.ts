import type { Context } from '@flowx/kernel'
import { NodesRegistry } from '@flowx/runtime'

export const inject: string[] = []

export function apply(ctx: Context): void {
  ctx.provide('nodes', new NodesRegistry(ctx))
}
