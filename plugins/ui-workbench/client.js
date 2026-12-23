import { createWorkbench } from './client.modules/workbench.js'

export const inject = ['slots']

export function apply(ctx) {
  const workbench = createWorkbench(() => ctx.get?.('agent.openStep'), ctx.storage)
  ctx.effect(() => workbench.dispose)
  ctx.slots.register('main', workbench.mount)
}
