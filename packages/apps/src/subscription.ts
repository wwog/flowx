export interface AiQuota {
  plan?: string
  balance?: string
  /** Rolling limits, used in percent and resetAt in Unix milliseconds. */
  windows: { minutes?: number; used: number; resetAt?: number }[]
}

export interface AiSubscription {
  /** Omit for a login that does not provide subscription limits. */
  quota?: AiQuota
  /** Display-only fields for the connected local app's own view. */
  details?: unknown
}

const interval = 30_000

// Drop arbitrary connector fields before a summary can reach the desktop panel.
function summary(quota: AiQuota): AiQuota {
  return {
    plan: typeof quota.plan === 'string' ? quota.plan : undefined,
    balance: typeof quota.balance === 'string' ? quota.balance : undefined,
    windows: quota.windows.filter(w => Number.isFinite(w.used)).map(({ minutes, used, resetAt }) => ({
      minutes: Number.isSafeInteger(minutes) ? minutes : undefined,
      used: Math.max(0, Math.min(100, used)),
      resetAt: Number.isSafeInteger(resetAt) ? resetAt : undefined,
    })),
  }
}

/** One cache per binding. Closing a view never cancels another consumer's refresh. */
export class SubscriptionCache {
  private snapshot?: AiSubscription
  private pending?: Promise<void>
  private controller?: AbortController
  private failed = false
  private updatedAt = 0
  private nextRead = 0

  private readonly fetch: (signal: AbortSignal) => Promise<AiSubscription>

  constructor(fetch: (signal: AbortSignal) => Promise<AiSubscription>) {
    this.fetch = fetch
  }

  dispose() {
    this.controller?.abort()
    this.snapshot = undefined
  }

  private async refresh() {
    const controller = this.controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => controller.abort(), 8000).unref()
    const timeout = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    try {
      const data = await Promise.race([timeout, this.fetch(signal)])
      signal.throwIfAborted()
      this.snapshot = { quota: data.quota && summary(data.quota), details: data.details }
      this.updatedAt = Date.now()
    } catch {
      this.failed = true
    } finally {
      clearTimeout(timer)
      this.controller = undefined
    }
  }

  async read(wait: boolean) {
    const now = Date.now()
    if (!this.pending && now >= this.nextRead) {
      this.nextRead = now + interval
      this.failed = false
      this.pending = this.refresh().finally(() => { this.pending = undefined })
    }
    if (wait || !this.snapshot) await this.pending
    return { data: this.snapshot, updatedAt: this.updatedAt, nextRead: this.nextRead,
      refreshing: !!this.pending, stale: this.failed }
  }
}
