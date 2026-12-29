export interface AiQuota {
  plan?: string
  balance?: string
  /** Whether the provider still permits included usage, if known. */
  allowed?: boolean
  /** Provider-localized display text. No links, commands or account metadata. */
  menu?: {
    source: string
    heading: string
    rows: { label: string; value: string; hover?: string }[]
  }
  /** Rolling limits, used in percent and resetAt in Unix milliseconds. */
  windows: { minutes?: number; used: number; resetAt?: number }[]
}

export interface AiSubscription {
  /** Omit for a login that does not provide subscription limits. */
  quota?: AiQuota
  /** Display-only fields for the connected local app's own view. */
  details?: unknown
  /** Optional provider refresh hint for the shared snapshot. Never sent as account data. */
  refreshAfterMs?: number
}

const interval = 30_000
const minimum = 5000

// Drop arbitrary connector fields before a summary can reach the client.
function summary(quota: AiQuota): AiQuota {
  const menu = quota.menu
  return {
    plan: typeof quota.plan === 'string' ? quota.plan : undefined,
    balance: typeof quota.balance === 'string' ? quota.balance : undefined,
    allowed: typeof quota.allowed === 'boolean' ? quota.allowed : undefined,
    menu: menu && typeof menu.source === 'string' && typeof menu.heading === 'string' ? {
      source: menu.source, heading: menu.heading,
      rows: menu.rows.filter(row => typeof row.label === 'string' && typeof row.value === 'string')
        .map(({ label, value, hover }) => ({ label, value, hover: typeof hover === 'string' ? hover : undefined })),
    } : undefined,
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
  private changedWhileReading = false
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

  invalidate() {
    // Coalesce bursts of rolling notifications without losing the last one.
    if (this.pending) {
      this.changedWhileReading = true
      return false
    }
    const due = this.updatedAt + minimum
    if (this.nextRead <= due) return false
    this.nextRead = due
    return true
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
      const delay = this.changedWhileReading ? minimum : data.refreshAfterMs
      if (delay != null && Number.isFinite(delay)) {
        this.nextRead = this.updatedAt + Math.max(minimum, Math.min(interval, delay))
      }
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
      this.changedWhileReading = false
      this.failed = false
      this.pending = this.refresh().finally(() => { this.pending = undefined })
    }
    if (wait || !this.snapshot) await this.pending
    return { data: this.snapshot, updatedAt: this.updatedAt, nextRead: this.nextRead,
      refreshing: !!this.pending, stale: this.failed }
  }
}
