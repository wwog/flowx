import type { Model } from '@flowx/agent'
import type { Connection, Payload } from './rpc.ts'

type Tier = NonNullable<Model['serviceTiers']>[number]

// The catalog can call Fast "priority" or use a model-specific ID. Send the
// advertised ID, never a label or an unchecked value from the browser.
export function tierId(tiers: Model['serviceTiers'], value: unknown) {
  if (value == null || value === 'default') return null
  const exact = tiers?.find(t => t.id === value)
  if (exact) return exact.id
  if (value === 'fast' || value === 'priority') return tiers?.find(t => t.kind === 'fast')?.id ?? null
  return null
}

export async function speedPolicy(rpc: Connection, accountType: string, catalog: Payload[]) {
  if (!['chatgpt', 'personalAccessToken', 'amazonBedrock'].includes(accountType) ||
      !catalog.some(m => !m.hidden && m.serviceTiers?.length)) return
  const policy = await rpc.call('configRequirements/read', {}, 5000).catch(() => undefined)
  if (!policy) return
  const features = policy.requirements?.featureRequirements
  const fast = features?.fast_mode !== false
  return { fast, ultrafast: (fast || policy.supportsIndependentSpeedModes === true) && features?.ultrafast_mode !== false }
}

export function modelSpeed(model: Payload, policy: Awaited<ReturnType<typeof speedPolicy>>) {
  if (!policy || !Array.isArray(model.serviceTiers)) return
  const serviceTiers: Tier[] = []
  for (const tier of model.serviceTiers) {
    const id = tier?.id
    if (typeof id !== 'string' || !id || id === 'default') continue
    const name = typeof tier.name === 'string' ? tier.name.trim() : id
    const label = name.toLowerCase()
    const kind = id === 'fast' || id === 'priority' || label === 'fast' || label === 'priority' ? 'fast'
      : id === 'ultrafast' || label === 'ultrafast' ? 'ultrafast' : undefined
    if (id !== 'flex' && !policy[kind ?? 'fast']) continue
    serviceTiers.push({ id, name, kind, description: typeof tier.description === 'string' ? tier.description : undefined })
  }
  if (!serviceTiers.length) return
  return { serviceTiers, defaultServiceTier: tierId(serviceTiers, model.defaultServiceTier) }
}
