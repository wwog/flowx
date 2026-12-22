import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { makeTempDir, sleep } from './helpers.ts'
import { startExampleHost, type TestHost } from './host-helpers.ts'

function options() {
  const binary = join(makeTempDir('codex-'), 'codex.mjs')
  writeFileSync(binary, readFileSync('tests/fixtures/agent-server.mjs'), { mode: 0o700 })
  return {
    enabledPlugins: ['flowx-server', 'flowx-agent', 'flowx-agent-codex'],
    plugins: { 'flowx-agent-codex': { binary } },
  }
}

function api(host: TestHost, path = '', body?: unknown) {
  return host.url('/api/agent' + path, body === undefined ? {} :
    { headers: { 'x-flowx-agent': '1' }, method: 'POST', body })
}

async function json(host: TestHost, path = '', body?: unknown) {
  const res = await api(host, path, body)
  const data = await res.json()
  assert.equal(res.status, 200, JSON.stringify(data))
  return data
}

async function until(host: TestHost, id: string, predicate: (snapshot: any) => boolean) {
  const end = Date.now() + 5000
  do {
    const snapshot = await json(host, '/chats/' + id)
    if (predicate(snapshot)) return snapshot
    if (Date.now() > end) assert.fail(JSON.stringify(snapshot))
    await sleep(15)
  } while (true)
}

const prompt = { provider: 'codex', model: 'test', effort: 'high', text: 'approve' }

test('Agent routes require authentication, isolate approvals and resume a persistent Codex thread', async t => {
  const config = options()
  let host = await startExampleHost(config)
  t.after(() => host.host.stop())
  assert.equal((await host.url('/api/agent', { auth: false })).status, 401)
  assert.equal((await host.url('/api/agent/events', { auth: false })).status, 401)
  assert.equal((await host.url('/api/agent/turns', { method: 'POST', body: {} })).status, 403)
  assert.equal((await api(host, '/projects', { cwd: '../' })).status, 400)
  const project = (await json(host)).projects[0].id
  assert.deepEqual((await json(host, '/models/codex'))[0].efforts, ['high'])
  const stream = await api(host, '/events')
  const reader = stream.body!.getReader()
  const { chat } = await json(host, '/turns', { ...prompt, project })
  const path = '/chats/' + chat
  const one = await until(host, chat, s => s.requests.length)
  assert.equal(one.turns[0].items[0].text, 'hello world')
  assert.match(one.requests[0].detail, /echo ok/)
  const chunk = await reader.read()
  assert.match(new TextDecoder().decode(chunk.value), /event: hello/)
  await reader.cancel()
  assert.equal((await api(host, '/turns', { ...prompt, project, chat })).status, 409)
  assert.equal((await api(host, path + '/edit', { archive: true })).status, 409)
  const reply = { request: one.requests[0].id, accept: true }
  assert.equal((await api(host, '/chats/other/reply', reply)).status, 409)
  await json(host, path + '/reply', reply)
  assert.equal((await api(host, path + '/reply', reply)).status, 409)
  const two = await until(host, chat, s => s.requests[0]?.detail.includes('network'))
  await json(host, path + '/reply', { request: two.requests[0].id, accept: false })
  const three = await until(host, chat, s => s.requests[0]?.questions)
  await json(host, path + '/reply', { request: three.requests[0].id, accept: true, answers: { q: 'yes' } })
  await until(host, chat, s => s.turns[0].status === 'completed')
  await host.host.stop()
  host = await startExampleHost({ ...config, dataDir: host.dataDir })
  assert.equal((await json(host)).chats[0].id, chat)
  const other = await json(host, '/projects', { cwd: host.dir })
  assert.equal((await api(host, '/turns', { ...prompt, chat, project: other.id })).status, 400)
  await json(host, '/turns', { ...prompt, chat, project, text: 'next' })
  const result = await until(host, chat, s => s.turns[1]?.status === 'completed')
  assert.equal(result.turns[1].items[0].text, 'continued next')
  assert.equal(result.turns[1].items.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /remote-thread|other|echo ok/)
  await json(host, path + '/edit', { title: 'Changed' })
  assert.equal((await json(host)).chats[0].title, 'Changed')
  await json(host, path + '/edit', { archive: true })
  assert.equal((await json(host)).chats.length, 0)
  assert.equal((await json(host, '/archive'))[0].id, chat)
  await json(host, path + '/restore', {})
  assert.equal((await json(host, path)).turns.length, 2)
})

test('Agent interrupts only the matching turn and handles disconnects, unsafe replies and missing plugins', async t => {
  const host = await startExampleHost(options())
  t.after(() => host.host.stop())
  const project = (await json(host)).projects[0].id
  const { chat, turn } = await json(host, '/turns', { ...prompt, project, text: 'wait' })
  await until(host, chat, s => s.turns[0].items.length === 2)
  await json(host, '/chats/' + chat + '/interrupt', { turn: 'stale' })
  assert.equal((await json(host)).chats[0].running, true)
  await json(host, '/chats/' + chat + '/interrupt', { turn })
  const stopped = await until(host, chat, s => s.turns[0].status === 'interrupted')
  assert.equal(stopped.turns[0].items[1].status, 'stopped')
  for (const item of [{ text: 'disconnect' }, { model: 'bad' }]) {
    const failed = await json(host, '/turns', { ...prompt, ...item, project })
    await until(host, failed.chat, s => s.turns[0].status === 'failed')
  }
  const bare = await startExampleHost({ enabledPlugins: ['flowx-server', 'flowx-agent'] })
  t.after(() => bare.host.stop())
  const data = await json(bare)
  assert.deepEqual(data.providers, [])
  assert.deepEqual(data.sources, [])
  assert.equal((await api(bare, '/turns', { ...prompt, project: data.projects[0].id })).status, 409)
})

test('TAPD and Jira projects are verified, tied to their grant and issue, and shared with chat without credentials', async t => {
  const config = options()
  config.enabledPlugins.push('flowx-apps', 'flowx-app-jira', 'flowx-app-tapd')
  const host = await startExampleHost(config)
  t.after(() => host.host.stop())
  const project = (await json(host)).projects[0].id
  const path = '/projects/' + project
  const site = 'https://test.atlassian.net'
  const token = 'never-visible-123'
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(host.base)) return original(url, init)
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token)
    const jira = { key: 'APP', name: 'Application' }
    if (url === site + '/rest/api/2/myself') return Response.json({ displayName: 'Alice' })
    if (url.startsWith(site + '/rest/api/2/project/search?')) return Response.json({ values: [jira], isLast: true })
    if (url === site + '/rest/api/2/project/APP') return Response.json(jira)
    if (url.startsWith(site + '/rest/api/2/issue/APP-1?')) return Response.json({ key: 'APP-1', fields: { project: jira, summary: 'Task' } })
    if (url.startsWith('https://api.tapd.cn/bugs?workspace_id=42&')) {
      return Response.json({ status: 1, data: [{ Bug: { id: '9', workspace_id: '42', title: 'Bug' } }] })
    }
    if (url.includes('workspaces/get_workspace_info?workspace_id=42')) {
      return Response.json({ status: 1, data: { Workspace: { id: '42', name: 'Mobile' } } })
    }
    throw new Error('Unexpected upstream ' + url)
  })
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  assert.equal((await api(host, '/sources/jira')).status, 409)
  assert.ok((await host.url('/api/apps/jira/bind', { ...post, body: { url: site, token } })).ok)
  assert.ok((await host.url('/api/apps/tapd/bind', { ...post, body: { project: '42', token } })).ok)
  const binding = path + '/binding'
  assert.equal((await api(host, binding, { app: 'jira', site: 'https://wrong.example', key: 'APP' })).status, 400)
  assert.equal((await api(host, binding, { app: 'tapd', key: 'invalid' })).status, 400)
  for (const app of ['jira', 'tapd']) {
    const [choice] = await json(host, '/sources/' + app)
    const saved = await json(host, binding, { app, ...choice })
    assert.deepEqual(saved.bindings[app], choice)
  }
  assert.equal((await json(host, path + '/issue', { app: 'jira', id: 'APP-1' })).title, 'Task')
  assert.equal((await api(host, path + '/issue', { app: 'jira', id: 'OTHER-1' })).status, 400)
  assert.equal((await json(host, path + '/issue', { app: 'tapd', id: '9' })).title, 'Bug')
  const { chat } = await json(host, '/turns', { ...prompt, project, text: 'test' })
  const snapshot = await until(host, chat, s => s.turns[0].status === 'completed')
  assert.match(snapshot.turns[0].items[0].text, /APP.*42/)
  assert.doesNotMatch(JSON.stringify([snapshot, await json(host)]), /never-visible/)
  await host.url('/api/apps/jira/disconnect', post)
  assert.equal((await api(host, path + '/issue', { app: 'jira', id: 'APP-1' })).status, 409)
  await json(host, binding, { app: 'tapd', key: null })
  assert.equal((await api(host, path + '/issue', { app: 'tapd', id: '9' })).status, 400)
})

test('A provider belongs to its registering plugin, including cancellation and session ownership', async t => {
  const host = await startExampleHost({ enabledPlugins: ['flowx-server', 'flowx-agent'] })
  t.after(() => host.host.stop())
  const project = (await json(host)).projects[0].id
  let stopped = false
  const register = (name: string) => host.host.ctx.plugin({
    name, inject: ['agents'],
    apply(ctx) {
      ctx.agents.register({
        id: 'another', name, modes: [{ id: 'default', name: 'Default' }],
        async models() { return [] },
        async run(input, sink) {
          sink.session('provider-private-session')
          await new Promise<void>(resolve => sink.signal.addEventListener('abort', () => {
            stopped = true
            resolve()
          }))
        },
      })
    },
  })
  const original = register('original-provider')
  const input = { provider: 'another', project, text: 'one' }
  const { chat } = await json(host, '/turns', input)
  original.dispose()
  assert.equal(stopped, true)
  assert.deepEqual((await json(host)).providers, [])
  assert.equal((await json(host, '/chats/' + chat)).turns[0].status, 'interrupted')
  register('different-provider')
  assert.equal((await api(host, '/turns', { ...input, chat })).status, 400)
})
