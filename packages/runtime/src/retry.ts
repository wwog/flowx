import { retryPolicySchema, type NodeEffect, type RetryPolicy, type SerializedError } from '@flowx/sdk'

type Decision = { action: 'fail' | 'interrupt' | 'cancel' } | { action: 'retry'; retryAt: string }

/** Only a classified execution error can request a new attempt. Crash
 * recovery separately checks the persisted effect and current implementation. */
export function decideFailure(
  error: SerializedError, effect: NodeEffect, attempt: number, policy?: RetryPolicy,
): Decision {
  if (error.kind === 'cancelled') return { action: 'cancel' }
  if (error.kind === 'uncertain') return { action: 'interrupt' }
  if (error.kind !== 'transient') return { action: 'fail' }
  if (effect !== 'pure' && effect !== 'idempotent') return { action: 'interrupt' }
  const { maxAttempts, initialDelayMs, backoff } = retryPolicySchema.parse(policy ?? {})
  if (attempt >= maxAttempts) return { action: 'fail' }
  const delay = Math.max(error.retryAfterMs ?? 0, Math.min(60000, Math.ceil(initialDelayMs * backoff ** (attempt - 1))))
  // Never retry earlier than an upstream deadline, even for an unusable hint.
  if (delay > 2_147_483_647) return { action: 'interrupt' }
  return { action: 'retry', retryAt: new Date(Date.now() + delay).toISOString() }
}
