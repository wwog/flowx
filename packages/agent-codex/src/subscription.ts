import type { Connection, Payload } from './rpc.ts'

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

// Only project display fields. Account IDs, reset-credit identifiers, banners and raw RPC errors stay out of Apps.
export async function subscription(rpc: Connection, account?: Payload | null) {
  if (account?.type !== 'chatgpt') {
    const login = account?.type === 'apiKey' ? 'API Key' : account?.type === 'amazonBedrock' ? 'Amazon Bedrock'
      : account?.type === 'gcp' ? 'Google Cloud' : '本机配置'
    return { login, windows: [] }
  }
  const [limits, usage] = await Promise.all([
    rpc.call('account/rateLimits/read', { excludeResetCreditDetails: true }).catch(() => undefined),
    rpc.call('account/usage/read').catch(() => undefined),
  ])
  const bucket = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits
  const plan = [text(bucket?.planType), text(account.planType)].find(value => value && value !== 'unknown')
  return {
    login: 'ChatGPT', email: text(account.email), workspace: text(account.workspaceName), plan,
    windows: [...windowInfo(bucket?.primary), ...windowInfo(bucket?.secondary)],
    balance: bucket?.credits?.unlimited === true ? '不限量' : text(bucket?.credits?.balance),
    resets: count(limits?.rateLimitResetCredits?.availableCount),
    daily: latestDay(usage),
  }
}
