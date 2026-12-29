import type { Connection, Payload } from './rpc.ts'
import type { AiQuota } from '@flowx/apps'
import { z } from '@flowx/sdk'
import { localLogin } from './login.ts'

// The most depleted window determines the polling interval. A reset prompts a
// fresh read, never a locally assumed refill.
export function refreshDelay({ windows, allowed }: AiQuota, now = Date.now()) {
  const used = allowed === false ? 100 : Math.max(0, ...windows.map(w => w.used))
  let delay = Math.round(30_000 * (1 - used / 100))
  for (const { resetAt } of windows) {
    if (resetAt && resetAt > now) delay = Math.min(delay, resetAt - now + 1000)
  }
  return Math.max(5000, delay)
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 320) : undefined
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function windowInfo(window?: Payload | null) {
  if (!window || !Number.isFinite(window.usedPercent)) return []
  const seconds = count(window.resetsAt)
  return [{
    minutes: count(window.windowDurationMins),
    used: Math.max(0, Math.min(100, window.usedPercent)),
    resetAt: seconds && seconds <= 8640000000000 ? seconds * 1000 : undefined,
  }]
}

function latestDay(usage?: Payload) {
  if (!Array.isArray(usage?.dailyUsageBuckets)) return
  let latest: { date: string; tokens: number } | undefined
  for (const day of usage.dailyUsageBuckets) {
    const tokens = count(day?.tokens)
    const date = text(day?.startDate)
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && tokens != null && (!latest || date > latest.date)) {
      latest = { date, tokens }
    }
  }
  return latest
}

type Limits = AiQuota & { resets?: number }

const label = z.string().trim().min(1).max(320)
const display = z.object({
  source: z.object({ kind: z.enum(['included', 'credits', 'unavailable', 'reserve']), heading: label }),
  menu: z.object({ rows: z.array(z.object({
    label, value: z.object({ text: label }), hover: z.object({ text: label }).nullish(),
  })).min(1).max(12) }),
})

// The desktop read carries localized rows and hover text that the CLI omits.
// Read only the authenticated user's current workspace and never follow a redirect.
async function desktopLimits(rpc: Connection, identity: Payload, signal: AbortSignal): Promise<Limits | undefined> {
  const { userId, workspaceRouting } = identity
  if (!userId || (workspaceRouting?.backendOrigin && new URL(workspaceRouting.backendOrigin).origin !== 'https://chatgpt.com')) return
  const login = await localLogin(rpc, signal, false)
  if (login.type !== 'chatgptAuthTokens' || (workspaceRouting && workspaceRouting.chatgptAccountId !== login.chatgptAccountId)) return
  const response = await fetch('https://chatgpt.com/backend-api/wham/usage', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]), redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + login.accessToken, 'ChatGPT-Account-Id': login.chatgptAccountId,
      'Accept-Language': 'zh-CN', 'OAI-Language': 'zh-CN',
    },
  })
  if (!response.ok) return
  const data = await response.json()
  if (data.user_id !== userId || data.account_id !== login.chatgptAccountId) return
  const limit = data.rate_limit
  if (!limit) return
  const windows = [limit.primary_window, limit.secondary_window].flatMap(w => w ? windowInfo({
    windowDurationMins: w.limit_window_seconds / 60, usedPercent: w.used_percent, resetsAt: w.reset_at,
  }) : [])
  const parsed = display.safeParse(data.ambient_usage?.default)
  if (!windows.length && !parsed.success) return
  return {
    plan: text(data.plan_type), windows,
    allowed: typeof limit.allowed === 'boolean' ? limit.allowed : undefined,
    balance: data.credits?.unlimited === true ? '不限量' : text(data.credits?.balance),
    resets: count(data.rate_limit_reset_credits?.available_count),
    menu: parsed.success ? {
      source: parsed.data.source.kind, heading: parsed.data.source.heading,
      rows: parsed.data.menu.rows.map(({ label, value, hover }) => ({ label, value: value.text, hover: hover?.text })),
    } : undefined,
  }
}

async function readLimits(rpc: Connection, identity: Payload, signal: AbortSignal): Promise<Limits> {
  const desktop = await desktopLimits(rpc, identity, signal).catch(() => undefined)
  signal.throwIfAborted()
  if (desktop) return desktop
  const limits = await rpc.call('account/rateLimits/read', { excludeResetCreditDetails: true }).catch(() => undefined)
  const bucket = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits
  return {
    plan: text(bucket?.planType),
    allowed: typeof limits?.ordinaryUsageAllowed === 'boolean' ? limits.ordinaryUsageAllowed : undefined,
    windows: [...windowInfo(bucket?.primary), ...windowInfo(bucket?.secondary)],
    balance: bucket?.credits?.unlimited === true ? '不限量' : text(bucket?.credits?.balance),
    resets: count(limits?.rateLimitResetCredits?.availableCount),
  }
}

// Only project display fields. Account IDs, reset-credit identifiers, banners and raw RPC errors stay out of Apps.
export async function subscription(rpc: Connection, identity: Payload, signal: AbortSignal) {
  const { account } = identity
  if (account?.type !== 'chatgpt') {
    const login = account?.type === 'apiKey' ? 'API Key' : account?.type === 'amazonBedrock' ? 'Amazon Bedrock'
      : account?.type === 'gcp' ? 'Google Cloud' : '本机配置'
    return { details: { login, windows: [] } }
  }
  const [limits, usage] = await Promise.all([
    readLimits(rpc, identity, signal),
    rpc.call('account/usage/read').catch(() => undefined),
  ])
  const plan = [limits.plan, text(account.planType)].find(value => value && value !== 'unknown')
  const { resets, menu, ...periods } = limits
  const quota = { ...periods, plan }
  return {
    quota: { ...quota, menu },
    details: {
      login: 'ChatGPT', email: text(account.email), workspace: text(account.workspaceName),
      ...quota, resets, daily: latestDay(usage),
    },
  }
}
