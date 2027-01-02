import { retryPolicySchema, type NodeEffect, type RetryPolicy, type SerializedError } from '@flowx/sdk'

type Decision =
  | { type: 'run/interrupted'; data?: never }
  | { type: 'run/cancelled'; data: { reason: string } }
  | { type: 'run/retry-scheduled'; data: { retryAt: string } }

/** Only a classified execution error can request a new attempt. Crash
 * recovery separately checks the persisted effect and current implementation. */
export function decideFailure(
  error: SerializedError, effect: NodeEffect, attempt: number, policy?: RetryPolicy,
): Decision | undefined {
  if (error.kind === 'cancelled') return { type: 'run/cancelled', data: { reason: error.message } }
  if (error.kind === 'uncertain') return { type: 'run/interrupted' }
  if (error.kind !== 'transient') return
  if (effect !== 'pure' && effect !== 'idempotent') return { type: 'run/interrupted' }
  const { maxAttempts, initialDelayMs, backoff } = retryPolicySchema.parse(policy ?? {})
  if (attempt >= maxAttempts) return
  const delay = Math.max(error.retryAfterMs ?? 0, Math.min(60000, Math.ceil(initialDelayMs * backoff ** (attempt - 1))))
  // Never retry earlier than an upstream deadline, even for an unusable hint.
  if (delay > 2_147_483_647) return { type: 'run/interrupted' }
  return { type: 'run/retry-scheduled', data: { retryAt: new Date(Date.now() + delay).toISOString() } }
}
