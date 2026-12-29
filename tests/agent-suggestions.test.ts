import assert from 'node:assert/strict'
import { globSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { agentJson as read, agentRequest, codexOptions } from './agent-helpers.ts'
import { startExampleHost } from './host-helpers.ts'
import { waitFor } from './helpers.ts'

const suggestion = '为这个改动补上测试。'

async function fixture(t: TestContext, overrides = {}) {
  const options = codexOptions()
  const binary = options.plugins['flowx-agent-codex'].binary
  function flag(name: string, set = true) {
    const path = binary + '.' + name
    if (set) writeFileSync(path, '')
    else unlinkSync(path)
  }
  flag('predictions')
  const samples = () => globSync(binary + '.sample-*').map(path => JSON.parse(readFileSync(path, 'utf8')))
  const fetchLocal = globalThis.fetch
  let configs = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:')) return fetchLocal(url, init)
    configs++
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/predictions/config')
    assert.equal(init.body, undefined)
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('authorization'), 'Bearer fixture')
    assert.equal(headers.get('chatgpt-account-id'), 'fixture-team')
    return Response.json({ is_enabled: true, live_sample_rate: 1, catch_up_sample_rate: 1,
      prompt: 'Predict', prompt_with_schema: 'Predict or return null', prediction_model: 'small',
      prediction_reasoning_effort: 'low', ...overrides })
  })
  let host = await startExampleHost(options)
  t.after(() => host.host.stop())
  const { projects, settings, providers } = await read(host)
  const project = projects[0].id
  assert.ok(settings.promptSuggestions)
  assert.ok(providers[0].canSuggestPrompt)
  async function turn(text = 'first', chat?: string, bound = true) {
    const result = await read(host, '/turns', { provider: 'codex', project: bound ? project : '', model: 'test', effort: 'high', text, chat })
    await waitFor(async () => {
      const latest = (await read(host, '/chats/' + result.chat)).turns.at(-1)
      if (latest.id !== result.turn || latest.status === 'running') return false
      assert.equal(latest.status, 'completed', latest.error)
      return true
    })
    return result
  }
  const predict = ({ chat, turn }: { chat: string; turn: string }) =>
    read(host, '/chats/' + chat + '/prompt-suggestion', { turn, session: 'untrusted', threadId: 'untrusted' })
  return {
    get host() { return host }, project, turn, predict, flag, samples, configs: () => configs,
    toggle: (promptSuggestions: boolean) => read(host, '/settings', { ...settings, promptSuggestions }),
    async restart() {
      await host.host.stop()
      host = await startExampleHost({ ...options, dataDir: host.dataDir })
    },
  }
}

test('Codex predictions share a live sample, never add history, and validate the source again on catch-up', async t => {
  const f = await fixture(t)
  const first = await f.turn()
  const expected = { turn: first.turn, suggestion }
  assert.deepEqual(await Promise.all([f.predict(first), f.predict(first)]), [expected, expected])
  assert.deepEqual(f.samples(), [{ trigger: 'live', prompt: 'Predict or return null', model: 'small', effort: 'low' }])
  assert.equal(f.configs(), 1)
  const path = '/chats/' + first.chat
  assert.equal((await f.host.url('/api/agent' + path + '/prompt-suggestion', { method: 'POST', body: first })).status, 403)
  assert.equal((await agentRequest(f.host, path + '/prompt-suggestion', {})).status, 400)
  const history = await read(f.host, path)
  assert.equal(history.turns.length, 1)
  assert.ok(!JSON.stringify(history).includes(suggestion))
  const branch = await read(f.host, path + '/branch', { turn: first.turn })
  const copy = (await read(f.host, '/chats/' + branch.chat)).turns[0]
  assert.equal((await f.predict({ chat: branch.chat, turn: copy.id })).suggestion, null)
  await f.restart()
  assert.deepEqual(await f.predict(first), expected)
  assert.deepEqual(f.samples().map(s => s.trigger).sort(), ['catch_up', 'live'])
  const next = await f.turn('show-history', first.chat)
  assert.equal((await f.predict(first)).suggestion, null)
  assert.deepEqual(JSON.parse((await read(f.host, path)).turns[1].items[0].text), [['user', 'first'], ['assistant', 'new first']])
  assert.equal((await f.predict(next)).suggestion, suggestion)
  assert.equal(f.configs(), 2)
})

test('Codex honors distinct live and catch-up sampling rates, including a negative cached decision', async t => {
  const f = await fixture(t, { live_sample_rate: 0, prompt_with_schema: '' })
  const first = await f.turn()
  for (let i = 0; i < 2; i++) assert.equal((await f.predict(first)).suggestion, null)
  assert.equal(f.samples().length, 0)
  await f.restart()
  assert.equal((await f.predict(first)).suggestion, suggestion)
  assert.match(f.samples()[0].prompt, /Predict.*"suggestion".*"null"/s)
})

test('Skip temporary threads, questions, compaction, unsupported sources and non-ChatGPT logins', async t => {
  const f = await fixture(t)
  for (const result of [await f.turn('first', undefined, false), await f.turn('finished questions'), await f.turn('compact only')]) {
    assert.equal((await f.predict(result)).suggestion, null)
  }
  assert.equal(f.configs(), 0)
  for (const name of ['key', 'plan', 'other-provider', 'foreign-turn', 'moved']) {
    f.flag(name)
    assert.equal((await f.predict(await f.turn())).suggestion, null, name)
    f.flag(name, false)
  }
  assert.equal(f.samples().length, 0)
  for (const name of ['empty-suggestion', 'wrong-source']) {
    f.flag(name)
    assert.equal((await f.predict(await f.turn())).suggestion, null, name)
    f.flag(name, false)
  }
  assert.equal(f.samples().length, 2)
})

test('Turning suggestions off cancels an in-flight sample without blocking the next turn', async t => {
  const f = await fixture(t)
  f.flag('waiting')
  const first = await f.turn()
  await waitFor(() => f.samples().length === 1)
  const pending = f.predict(first)
  await f.toggle(false)
  assert.equal((await pending).suggestion, null)
  const second = await f.turn('next', first.chat)
  assert.equal((await f.predict(second)).suggestion, null)
  assert.equal(f.samples().length, 1)
  f.flag('waiting', false)
  await f.toggle(true)
  assert.equal((await f.predict(second)).suggestion, suggestion)
  assert.equal(f.samples().length, 2)
})

test('A disabled policy, unavailable model or invalid sampling rate never starts a prediction', async t => {
  for (const policy of [{ is_enabled: false }, { unsupported_models: ['test'] }, { live_sample_rate: 2 }]) {
    await t.test(JSON.stringify(policy), async t => {
      const f = await fixture(t, policy)
      assert.equal((await f.predict(await f.turn())).suggestion, null)
      assert.equal(f.configs(), 1)
      assert.equal(f.samples().length, 0)
    })
  }
})

test('A new turn supersedes a pending prediction without awaiting it or reusing its result', async t => {
  const f = await fixture(t)
  f.flag('waiting')
  const first = await f.turn()
  await waitFor(() => f.samples().length === 1)
  const pending = f.predict(first)
  f.flag('waiting', false)
  const second = await f.turn('second', first.chat)
  assert.equal((await pending).suggestion, null)
  assert.deepEqual(await f.predict(second), { turn: second.turn, suggestion })
  assert.equal(f.samples().length, 2)
})
