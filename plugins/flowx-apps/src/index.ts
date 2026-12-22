import { apply as applyApps } from '@flowx/apps'

export { inject } from '@flowx/apps'

export function apply(ctx: Parameters<typeof applyApps>[0], config: unknown) {
  return applyApps(ctx, config, new URL('../oauth-clients.json', import.meta.url))
}
