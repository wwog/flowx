import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { refreshDelay } from '../packages/agent-codex/src/subscription.ts'
import { SubscriptionCache } from '../packages/apps/src/subscription.ts'
import { agentJson, codexOptions } from './agent-helpers.ts'
import { hostFor } from './host-helpers.ts'

test('Codex polls according to the higher usage, a blocked account and upcoming resets', () => {
  assert.equal(refreshDelay({ windows: [] }), 30_000)
  assert.equal(refreshDelay({ windows: [{ used: 14 }, { used: 54 }] }), 13_800)
  assert.equal(refreshDelay({ windows: [{ used: 85 }, { used: 55 }] }), 5000)
  assert.equal(refreshDelay({ windows: [{ used: 0 }], allowed: false }), 5000)
  assert.equal(refreshDelay({ windows: [{ used: 0, resetAt: 8000 }] }, 2000), 7000)
  assert.equal(refreshDelay({ windows: [{ used: 0, resetAt: 8000 }] }, 9000), 30_000)
})

test('a notification during a read shortens the next delay without starting another query', async () => {
  const result = Promise.withResolvers<{ refreshAfterMs: number }>()
  let count = 0
  const cache = new SubscriptionCache(() => { count++; return result.promise })
  const first = cache.read(false)
  cache.invalidate()
  const second = cache.read(true)
  result.resolve({ refreshAfterMs: 30_000 })
  const state = await first
  assert.deepEqual(state, await second)
  assert.equal(count, 1)
  assert.equal(state.nextRead - state.updatedAt, 5000)
  cache.dispose()
})

test('a rolling Codex notification coalesces across views and reloads the verified snapshot', async t => {
  const config = codexOptions()
  config.enabledPlugins.push('flowx-apps')
  const h = await hostFor(t, config)
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  const read = () => h.url('/api/apps/quotas', { ...post, body: { id: 'codex', wait: true } })
  const events: string[] = []
  h.host.ctx.on('flowx/client-invalidate', key => events.push(key))
  assert.deepEqual(await (await read()).json(), [])
  assert.ok((await h.url('/api/apps/codex/connect', post)).ok)
  assert.ok(events.includes('app-bindings'))
  let now = 1_790_000_000_000
  t.mock.method(Date, 'now', () => now)
  const response = await read()
  assert.equal(Number(response.headers.get('x-flowx-next-read')), now + 26_400)
  assert.equal((await response.json())[0].quota.windows[0].used, 12)
  writeFileSync(config.plugins['flowx-agent-codex'].binary + '.quota-push', '')
  await agentJson(h, '/models/codex')
  assert.deepEqual(events.filter(key => key.startsWith('app-quota:')), ['app-quota:codex'])
  const pending = await read()
  assert.equal(Number(pending.headers.get('x-flowx-next-read')), now + 5000)
  assert.equal((await pending.json())[0].quota.allowed, undefined)
  now += 5000
  const updated = await read()
  assert.equal(Number(updated.headers.get('x-flowx-next-read')), now + 5000)
  const { quota } = (await updated.json())[0]
  assert.equal(quota.allowed, false)
  assert.equal(quota.windows[0].used, 12, 'a sparse notification never overwrites the account snapshot')
  assert.doesNotMatch(JSON.stringify(quota), /private|exclude-me|refreshAfterMs/)
  assert.deepEqual(await (await h.url('/api/apps/quotas', { ...post, body: { id: 'other' } })).json(), [])
})

test('Codex reads localized usage rows for the selected identity and drops untrusted actions and foreign snapshots', async t => {
  const config = codexOptions()
  config.enabledPlugins.push('flowx-apps')
  const binary = config.plugins['flowx-agent-codex'].binary
  writeFileSync(binary + '.quota-menu', '')
  const h = await hostFor(t, config)
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  const call = (action: string) => h.url('/api/apps/codex/' + action, post)
  const read = async () => (await (await h.url('/api/apps/quotas', post)).json())[0].quota
  const local = globalThis.fetch
  const requests: RequestInit[] = []
  let user = 'exclude-me', workspace = 'fixture-team'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:')) return local(url, init)
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')
    requests.push(init)
    return Response.json({
      user_id: user, account_id: workspace, plan_type: 'plus', credits: { balance: '0' },
      rate_limit: { allowed: true, primary_window: { limit_window_seconds: 18000, used_percent: 59, reset_at: 1800000000 },
        secondary_window: { limit_window_seconds: 604800, used_percent: 16 } },
      rate_limit_reset_credits: { available_count: 2, credits: ['exclude-me'] },
      ambient_usage: { default: { source: { kind: 'included', heading: '来自套餐' }, menu: {
        rows: [{ label: '本周期', value: { text: '剩余 41%', tone: 'neutral' }, hover: { text: '今天重置' } }],
        actions: [{ action: 'external_link', url: 'https://example.org/exclude-me' }],
      } } },
    })
  })
  assert.ok((await call('connect')).ok)
  const quota = await read()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].redirect, 'error')
  assert.equal(requests[0].body, undefined)
  const headers = new Headers(requests[0].headers)
  assert.equal(headers.get('authorization'), 'Bearer fixture')
  assert.equal(headers.get('chatgpt-account-id'), workspace)
  assert.deepEqual(quota, { allowed: true, balance: '0', plan: 'plus',
    windows: [{ minutes: 300, used: 59, resetAt: 1800000000000 }, { minutes: 10080, used: 16 }],
    menu: { source: 'included', heading: '来自套餐', rows: [{ label: '本周期', value: '剩余 41%', hover: '今天重置' }] } })
  const details = await (await call('details')).json()
  assert.equal(details.resets, 2)
  assert.equal(details.menu, undefined)
  assert.equal(requests.length, 1)
  for (const foreign of ['workspace', 'user', 'key']) {
    workspace = foreign === 'workspace' ? 'other' : 'fixture-team'
    user = foreign === 'user' ? 'other' : 'exclude-me'
    if (foreign === 'key') writeFileSync(binary + '.key', '')
    assert.ok((await call('disconnect')).ok)
    assert.ok((await call('connect')).ok)
    const fallback = await read()
    if (foreign === 'key') assert.equal(fallback, null)
    else {
      assert.equal(fallback.menu, undefined)
      assert.equal(fallback.windows[0].used, 12)
    }
  }
  assert.equal(requests.length, 3)
})
