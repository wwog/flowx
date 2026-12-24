import assert from 'node:assert/strict'
import { existsSync, globSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { agentStore } from '../packages/agent/src/store.ts'
import { runtimeTools } from '../packages/agent/src/context.ts'
import type { Prompt } from '../packages/agent/src/provider.ts'
import { codexEnvironment } from '../packages/agent-codex/src/rpc.ts'
import { channelHome } from '../packages/agent-codex/src/channel.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'
import { BASE_ENABLED, hostFor, startExampleHost, type TestHost } from './host-helpers.ts'

function options(fixture = 'agent-server') {
  const binary = join(makeTempDir('codex-'), 'codex.mjs')
  writeFileSync(binary, readFileSync('tests/fixtures/' + fixture + '.mjs'), { mode: 0o700 })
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

test('Codex bypasses loopback without changing inherited proxies or the host environment', () => {
  const proxies = {
    HTTP_PROXY: 'http://proxy.example:8080', https_proxy: 'http://secure.example:8080',
    ALL_PROXY: 'socks5://proxy.example:1080',
  }
  const source = Object.freeze({
    ...proxies, NO_PROXY: '.example.org, 127.0.0.1', no_proxy: '10.0.0.0/8,localhost:8080,::1',
  })
  const child = codexEnvironment(source)
  assert.deepEqual(child, {
    ...proxies, NO_PROXY: '.example.org, 127.0.0.1,localhost,::1',
    no_proxy: '10.0.0.0/8,localhost:8080,::1,127.0.0.1,localhost',
  })
  assert.deepEqual(codexEnvironment(child), child)
})

test('Codex gets explicit loopback exclusions while curl keeps a standalone wildcard', () => {
  const local = '127.0.0.1,localhost,::1'
  assert.deepEqual(codexEnvironment({}), { NO_PROXY: local, no_proxy: local })
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const expected = 'internal.example,' + local
    assert.deepEqual(codexEnvironment({ [key]: 'internal.example' }), { NO_PROXY: expected, no_proxy: expected })
    const proxy = { http_proxy: 'http://proxy.example:8080', HTTPS_PROXY: 'http://proxy.example:8080' }
    const child = codexEnvironment({ ...proxy, [key]: '*' })
    assert.deepEqual(child, { ...proxy, NO_PROXY: '*,' + local, no_proxy: '*' })
    assert.deepEqual(codexEnvironment(child), child)
  }
})

test('Codex passes image data to the current turn and reports a text-only model before sending', async t => {
  const config = options()
  const host = await hostFor(t, config)
  const project = (await json(host)).projects[0].id
  const url = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const input = { ...prompt, project, text: 'inspect-image', images: [url] }
  const first = await json(host, '/turns', input)
  const finished = await until(host, first.chat, s => s.turns[0].status === 'completed')
  assert.deepEqual(JSON.parse(finished.turns[0].items.at(-1).text), [{ type: 'image', url }])
  writeFileSync(config.plugins['flowx-agent-codex'].binary + '.text-only', '')
  const second = await json(host, '/turns', input)
  const failed = await until(host, second.chat, s => s.turns[0].status === 'failed')
  assert.match(failed.turns[0].error, /当前模型不支持图片/)
  assert.deepEqual(failed.turns[0].items, [])
})

test('Agent routes check the write header, isolate approvals and restore history into an ephemeral Codex thread', async t => {
  const config = options()
  let host = await startExampleHost(config)
  t.after(() => host.host.stop())
  assert.equal((await host.url('/api/agent/turns', { method: 'POST', body: {} })).status, 403)
  assert.equal((await api(host, '/projects', { cwd: '../' })).status, 400)
  const project = (await json(host)).projects[0].id
  assert.deepEqual((await json(host)).commands.map((c: { name: string }) => c.name), ['/创建插件'])
  assert.deepEqual((await json(host, '/models/codex'))[0].efforts, ['high'])
  const stream = await api(host, '/events')
  assert.equal(stream.status, 200)
  const reader = stream.body!.getReader()
  const { chat } = await json(host, '/turns', { ...prompt, project })
  const path = '/chats/' + chat
  const one = await until(host, chat, s => s.requests.length)
  assert.equal(one.turns[0].items[0].text, 'hello world')
  const summary = await json(host, path + '/summary')
  assert.equal(summary.messageCount, 2)
  assert.ok(summary.startedAt > 0 && summary.lastMessageAt >= summary.startedAt)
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
  assert.equal((await api(host, path + '/reply', { request: three.requests[0].id, accept: true,
    scope: 'session', answers: { q: 'yes' } })).status, 400)
  await json(host, path + '/reply', { request: three.requests[0].id, accept: true, answers: { q: 'yes' } })
  await until(host, chat, s => s.turns[0].status === 'completed')
  await host.host.stop()
  host = await startExampleHost({ ...config, dataDir: host.dataDir })
  assert.equal((await json(host)).chats[0].id, chat)
  const other = await json(host, '/projects', { cwd: host.dir })
  assert.equal((await api(host, '/turns', { ...prompt, chat, project: other.id })).status, 400)
  await json(host, '/turns', { ...prompt, chat, project, text: 'next' })
  const result = await until(host, chat, s => s.turns[1]?.status === 'completed')
  const resumed = await json(host, path + '/summary')
  assert.equal(resumed.startedAt, summary.startedAt)
  assert.ok(resumed.lastMessageAt > summary.lastMessageAt)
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

test('Agent grants only matching approvals in one live chat, across ephemeral Codex threads', async t => {
  const host = await hostFor(t, options())
  const project = (await json(host)).projects[0].id
  const start = async (text: string, chat?: string, mode = 'ask') =>
    (await json(host, '/turns', { ...prompt, text, project, chat, mode })).chat
  const chat = await start('session')
  const path = '/chats/' + chat
  const pending = async (id = chat) => (await until(host, id, s => s.requests.length)).requests[0]
  const finished = () => until(host, chat, s => s.turns.at(-1).status === 'completed')
  for (const kind of ['command', 'network', 'edit']) {
    const request = await pending()
    assert.equal(request.kind, kind)
    assert.ok(request.sessionHint)
    assert.equal(request.session, undefined)
    if (kind === 'command') assert.equal(request.reason, 'Verify output')
    if (kind === 'network') assert.equal(request.summary, '访问互联网')
    if (kind === 'edit') assert.match(request.detail, /notes.md\n\+hello/)
    const answer = { request: request.id, accept: true, scope: 'session' }
    assert.equal((await api(host, path + '/reply', { ...answer, scope: 'always' })).status, 400)
    await json(host, path + '/reply', answer)
  }
  await finished()
  await start('session', chat)
  assert.equal((await finished()).turns.length, 2)
  for (let i = 0; i < 2; i++) {
    await start('different', chat)
    const request = await pending()
    assert.match(request.detail, /echo different/)
    await json(host, path + '/reply', { request: request.id, accept: true, scope: 'once' })
    await finished()
  }
  // The same command now has a restricted decision list. The existing grant must not apply.
  await start('restricted-command', chat)
  const restricted = await pending()
  assert.equal(restricted.sessionHint, undefined)
  assert.equal(restricted.once, false)
  assert.equal((await api(host, path + '/reply', { request: restricted.id, accept: true, scope: 'session' })).status, 400)
  await json(host, path + '/reply', { request: restricted.id, accept: false })
  await finished()
  const other = await start('session')
  assert.equal((await pending(other)).kind, 'command')
  await start('stream', chat, 'read-only')
  await finished()
  await start('session', chat)
  for (const kind of ['command', 'network', 'edit']) {
    const request = await pending()
    assert.equal(request.kind, kind)
    await json(host, path + '/reply', { request: request.id, accept: true, scope: 'session' })
  }
  await finished()
  await json(host, path + '/edit', { archive: true })
  await json(host, path + '/restore', {})
  await start('session', chat)
  assert.equal((await pending()).kind, 'command')
})

test('Flowx can remember a command in this chat when Codex only offers accept, without amending policy', async t => {
  const host = await hostFor(t, options())
  const project = (await json(host)).projects[0].id
  const input = { ...prompt, text: 'weather-approval', project }
  const { chat } = await json(host, '/turns', input)
  const path = '/chats/' + chat
  const pending = async (id = chat) => (await until(host, id, s => s.requests.length)).requests[0]
  const finished = () => until(host, chat, s => s.turns.at(-1).status === 'completed')
  const once = await pending()
  assert.match(once.detail, /curl -fsS/)
  assert.match(once.sessionHint, /同一目录运行相同命令/)
  await json(host, path + '/reply', { request: once.id, accept: true, scope: 'once' })
  await finished()

  await json(host, '/turns', { ...input, chat })
  const session = await pending()
  await json(host, path + '/reply', { request: session.id, accept: true, scope: 'session' })
  await finished()
  await json(host, '/turns', { ...input, chat })
  assert.equal((await finished()).turns.length, 3)

  await json(host, '/turns', { ...input, chat, text: 'weather-approval-other' })
  assert.match((await pending()).detail, /\/other$/)
  const other = await json(host, '/turns', input)
  assert.equal((await pending(other.chat)).detail, once.detail)
})

test('Agent merges command output, preserves parsed actions and separates final answers', async t => {
  const host = await hostFor(t, options())
  const project = (await json(host)).projects[0].id
  const { chat } = await json(host, '/turns', { ...prompt, text: 'stream', project })
  const { turns } = await until(host, chat, s => s.turns[0].status === 'completed')
  const items = turns[0].items
  assert.deepEqual(items.map((item: { id: string }) => item.id), ['a', 'cmd', 'search', 'final'])
  assert.deepEqual(items[1].action, { type: 'read', target: 'package.json', path: '/repo/package.json' })
  assert.equal(items[1].detail, 'first line')
  assert.equal(items[1].status, 'completed')
  assert.equal(items[1].exitCode, 0)
  assert.deepEqual(items[2].action, { type: 'search', target: 'hello' })
  assert.equal(items[3].phase, 'final_answer')
})

test('Agent interrupts only the matching turn and handles disconnects, unsafe replies and missing plugins', async t => {
  const host = await hostFor(t, options())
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
  const bare = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const data = await json(bare)
  assert.deepEqual(data.providers, [])
  assert.deepEqual(data.sources, [])
  assert.equal((await api(bare, '/turns', { ...prompt, project: data.projects[0].id })).status, 409)
})

test('TAPD and Jira projects are verified, tied to their grant and issue, and shared with chat without credentials', async t => {
  const config = options()
  config.enabledPlugins.push('flowx-apps', 'flowx-app-jira', 'flowx-app-tapd')
  const host = await hostFor(t, {
    ...config, plugins: { ...config.plugins, 'flowx-app-jira': { allowToken: true } },
  })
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
    if (url === 'https://api.tapd.cn/users/info') return Response.json({ status: 1, data: { nick: 'Alice' } })
    if (url === 'https://api.tapd.cn/workspaces/user_participant_projects?nick=Alice') {
      return Response.json({ status: 1, data: [{ Workspace: { id: '42', name: 'Mobile' } }] })
    }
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
  assert.ok((await host.url('/api/apps/tapd/bind', { ...post, body: { token } })).ok)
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
  const host = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const project = (await json(host)).projects[0].id
  let stopped = false
  const register = (name: string) => host.host.ctx.plugin({
    name, inject: ['agents'],
    apply(ctx) {
      ctx.agents.register({
        id: 'another', name, modes: [{ id: 'default', name: 'Default' }],
        async models() { return [] },
        async run(_input, sink) {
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

async function runtimeHost(t: TestContext) {
  const config = options()
  config.enabledPlugins.push('flowx-definitions', 'flowx-run-store-sqlite')
  const workflowDir = makeTempDir('agent-workflows-')
  for (let i = 1; i <= 8; i++) writeSteps(workflowDir, 'f' + i, ['bash', { command: 'private-command' }])
  const host = await hostFor(t, { ...config, workflowDir })
  const { definitions, runStore } = host.host.ctx
  definitions.setDisplayTitle('f1', '日报')
  definitions.setTriggersEnabled('f1', false)
  for (let i = 0; i < 64; i++) runStore.append('private-run-' + i, [
    { type: 'run/created', data: { definitionId: 'f1', input: 'private-input', trigger: { params: 'private-meta' } } },
    i % 2 ? { type: 'run/failed', data: { error: { message: 'private-error' } } }
      : { type: 'run/completed', data: { output: 'private-output' } },
  ])
  runStore.append('private-other', [
    { type: 'run/created', data: { definitionId: 'f2' } },
    { type: 'step/waiting', data: { callIndex: 1, attempt: 1, node: 'ask', graph: { nodeId: 'step1' },
      inputHash: 'test', waitId: 'private-wait', payload: 'private-payload', responseSchema: {} } },
  ])
  return host
}

test('Codex checks full access on resume and ignores legacy speed settings', async t => {
  const host = await hostFor(t, options())
  const meta = await json(host)
  const project = meta.projects[0].id
  assert.equal('fastTier' in (await json(host, '/models/codex'))[0], false)
  assert.equal(meta.providers[0].modes[0].id, 'ask')
  assert.equal(meta.providers[0].defaultChatMode, 'auto')
  assert.ok(meta.providers[0].modes.find((m: { id: string }) => m.id === 'full-access').confirmation)
  const full = { ...prompt, project, mode: 'full-access', serviceTier: 'priority', text: 'full' }
  const { chat } = await json(host, '/turns', full)
  await until(host, chat, s => s.turns[0].status === 'completed')
  assert.equal('serviceTier' in (await json(host)).chats[0], false)
  await json(host, '/turns', { ...prompt, project, chat, text: 'restricted again' })
  await until(host, chat, s => s.turns[1]?.status === 'completed')
  assert.equal((await json(host)).chats[0].mode, 'auto')
  const mismatch = await json(host, '/turns', { ...full, model: 'restricted' })
  const failed = await until(host, mismatch.chat, s => s.turns[0].status === 'failed')
  assert.match(failed.turns[0].error, /权限不匹配/)
})

test('a failed unsubscribe retires the shared server without blocking new turns or cancelling pending approvals', async t => {
  const config = options()
  const host = await hostFor(t, config)
  const project = (await json(host)).projects[0].id
  const pending = await json(host, '/turns', { ...prompt, project })
  const path = '/chats/' + pending.chat
  const [request] = (await until(host, pending.chat, s => s.requests.length)).requests
  writeFileSync(config.plugins['flowx-agent-codex'].binary + '.unsubscribe-failed', '')
  for (const text of ['first', 'second']) {
    const { chat } = await json(host, '/turns', { ...prompt, project, text })
    const [turn] = (await until(host, chat, s => s.turns[0].status !== 'running')).turns
    assert.equal(turn.status, 'completed', turn.error)
  }
  assert.equal((await json(host, path)).requests[0].id, request.id)
  await json(host, path + '/interrupt', { turn: pending.turn })
  await until(host, pending.chat, s => s.turns[0].status === 'interrupted')
})

test('channels use independent Codex servers and interrupts while project turns share one server', async t => {
  const config = options()
  const host = await hostFor(t, { ...config, workflowDir: makeTempDir(),
    enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex', 'flowx-apps'] })
  const project = (await json(host)).projects[0].id
  const { agents } = host.host.ctx
  const chat = agents.prepareChannel({ name: '微信', title: '微信 · OpenClaw', project, provider: 'codex', mode: 'read-only' })()
  const sent: string[] = []
  function attach() {
    const connection = new AbortController()
    const channel = agents.attachChannel(chat, connection.signal, { async send(text) { sent.push(text) } })
    return { connection, channel }
  }
  async function closed(pid: number) {
    const path = config.plugins['flowx-agent-codex'].binary + '.closed-' + pid
    for (let i = 0; i < 200 && !existsSync(path); i++) await sleep(15)
    assert.ok(existsSync(path), 'server did not exit')
  }
  const info = async (id?: string) => {
    const result = await json(host, '/turns', { ...prompt, project, chat: id, text: 'process info', channel: { name: 'forged' } })
    const state = await until(host, result.chat, s => s.turns.at(-1).status !== 'running')
    const turn = state.turns.at(-1)
    assert.equal(turn.status, 'completed', turn.error)
    assert.equal(turn.items.length, 1)
    return JSON.parse(turn.items[0].text)
  }
  const { connection, channel } = attach()
  const first = await info(chat)
  assert.equal(first.sandbox, 'read-only')
  assert.deepEqual(first.tools, ['flowx_workflows', 'flowx_run_history'])
  const ordinary = await info()
  assert.notEqual(ordinary.pid, first.pid)
  assert.equal(ordinary.sandbox, 'workspace-write')
  assert.ok(ordinary.tools.includes('flowx_workflow'))
  assert.equal((await info()).pid, ordinary.pid)
  await channel.receive({ id: 'from-phone', text: 'process info' })
  assert.equal(sent.length, 2)
  assert.deepEqual(JSON.parse(sent[1]), { ...first, threads: 2, released: 1, previous: ['process info'] })
  const pending = await json(host, '/turns', { ...prompt, project, text: 'approve' })
  const request = (await until(host, pending.chat, s => s.requests.length)).requests[0]
  const other = agents.prepareChannel({ name: 'Telegram', title: 'Telegram', project, provider: 'codex', mode: 'read-only' })()
  const telegram = new AbortController()
  agents.attachChannel(other, telegram.signal, { async send() {} })
  const waiting = await json(host, '/turns', { ...prompt, project, chat, text: 'wait' })
  await until(host, chat, s => s.turns.at(-1).items.length > 0 && s.turns.at(-1).status === 'running')
  const [second, parallel] = await Promise.all([info(other), info()])
  assert.notEqual(second.pid, first.pid)
  assert.notEqual(second.pid, ordinary.pid)
  assert.deepEqual(second.previous, [])
  assert.equal(parallel.pid, ordinary.pid)
  connection.abort()
  await until(host, chat, s => s.turns.at(-1).id === waiting.turn && s.turns.at(-1).status === 'interrupted')
  await closed(first.pid)
  assert.equal((await info(other)).pid, second.pid)
  telegram.abort()
  await closed(second.pid)
  assert.equal((await json(host, '/chats/' + pending.chat)).requests[0].id, request.id)
  await json(host, '/chats/' + pending.chat + '/interrupt', { turn: pending.turn })
  await until(host, pending.chat, s => s.turns[0].status === 'interrupted')
  assert.equal((await info()).pid, ordinary.pid)

  const next = attach()
  const resumed = await info(chat)
  assert.notEqual(resumed.pid, first.pid)
  assert.equal(resumed.threads, 1)
  assert.deepEqual(resumed.previous, ['process info', 'process info'])
  await next.channel.receive({ id: 'crash', text: 'disconnect' })
  await closed(resumed.pid)
  const recovered = await info(chat)
  assert.notEqual(recovered.pid, resumed.pid)
  assert.equal(recovered.previous.length, 3)
  assert.equal((await host.url('/api/apps/codex/disconnect', { method: 'POST', headers: { 'x-flowx-apps': '1' } })).status, 200)
  await closed(recovered.pid)
  await closed(ordinary.pid)
  next.connection.abort()
})

async function clawProject(t: test.TestContext, turns = 2) {
  const config = options('agent-project')
  const plugin = config.plugins['flowx-agent-codex']
  const file = plugin.binary + '.json'
  writeFileSync(file, '{}')
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
  const states = (space: string) => globSync(join(host.dataDir, 'codex', 'messaging', space, '*', 'fixture.json')).map(read)
  const state = () => states('wechat_claw')[0] ?? {}
  function update({ threads, refreshed, ...flags }: Record<string, unknown>) {
    writeFileSync(file, JSON.stringify({ ...read(file), ...flags }))
    if (threads === undefined && refreshed === undefined) return
    const current = state()
    if (threads !== undefined) current.threads = threads
    if (refreshed !== undefined) current.refreshed = refreshed
    writeFileSync(join(current.home, 'fixture.json'), JSON.stringify(current))
  }
  const start = (dataDir?: string) => startExampleHost({ ...config, dataDir, plugins: {
    'flowx-agent-codex': { ...plugin, channelThreadTurns: turns, channelThreadKeep: 1 },
  } })
  let host = await start()
  const project = (await json(host)).projects[0].id
  const create = () => host.host.ctx.agents.prepareChannel({ name: '微信', title: '微信 · OpenClaw',
    project, provider: 'codex', mode: 'read-only' })()
  let controller: AbortController
  function attach(chat: string) {
    controller = new AbortController()
    return host.host.ctx.agents.attachChannel(chat, controller.signal, { space: 'wechat_claw', spaceOwner: 'owner', async send() {} })
  }
  let chat = create()
  let channel = attach(chat)
  t.after(() => { controller.abort(); return host.host.stop() })
  return {
    state, states, update, project, get host() { return host }, get chat() { return chat },
    async receive(text: string, expected = 'completed') {
      await channel.receive({ id: text, text })
      const last = (await json(host, '/chats/' + chat)).turns.at(-1)
      assert.equal(last.status, expected, last.error)
      return last
    },
    async restart() {
      controller.abort()
      await host.host.stop()
      host = await start(host.dataDir)
      channel = attach(chat)
    },
    rebind() { controller.abort(); chat = create(); channel = attach(chat) },
  }
}

test('Weixin and Telegram keep separate Codex processes, native memories and threads in the same working directory', async t => {
  const f = await clawProject(t)
  const { agents } = f.host.host.ctx
  const controller = new AbortController()
  t.after(() => controller.abort())
  const chat = agents.prepareChannel({ name: 'Telegram', title: 'Telegram', project: f.project,
    provider: 'codex', mode: 'read-only' })()
  const replies: string[] = []
  const telegram = agents.attachChannel(chat, controller.signal, {
    space: 'telegram', spaceOwner: 'bot:person', async send(text) { replies.push(text) },
  })
  await Promise.all([f.receive('weixin'), telegram.receive({ id: 'first', text: 'telegram' })])
  const wx = f.state()
  const [tg] = f.states('telegram')
  assert.notEqual(wx.home, tg.home)
  assert.notEqual(wx.project.pid, tg.project.pid)
  assert.deepEqual(wx.project.roots, tg.project.roots)
  assert.notEqual(wx.project.metadata.flowx, tg.project.metadata.flowx)
  assert.doesNotMatch(JSON.stringify(tg.project) + tg.home, /bot:person/)
  assert.deepEqual(replies, ['answer telegram'])
  await Promise.all([f.receive('next'), telegram.receive({ id: 'second', text: 'next telegram' })])
  assert.deepEqual(replies, ['answer telegram', 'answer next telegram'])
  for (const [scope, expected] of [[f.state(), ['weixin', 'next']], [f.states('telegram')[0], ['telegram', 'next telegram']]]) {
    assert.equal(scope.threads.length, 1)
    const [thread] = scope.threads
    assert.equal(thread.memory, 'enabled')
    assert.deepEqual(thread.turns.map((turn: any) => turn.text), expected)
    assert.deepEqual(thread.turns.map((turn: any) => turn.pid), [scope.project.pid, scope.project.pid])
  }
})

test('native memory home survives restart and rebinding only for the same channel, account and project', async t => {
  const f = await clawProject(t)
  await f.receive('orchard preference weixin-only')
  const original = f.state()
  await f.restart()
  const { agents } = f.host.host.ctx
  const telegram = async (owner: string, text: string, project = f.project) => {
    const chat = agents.prepareChannel({ name: 'Telegram', title: 'Telegram', project,
      provider: 'codex', mode: 'read-only' })()
    const controller = new AbortController()
    const channel = agents.attachChannel(chat, controller.signal, {
      space: 'telegram', spaceOwner: owner, async send() {},
    })
    await channel.receive({ id: 'one', text })
    controller.abort()
    assert.throws(() => agents.attachChannel(chat, new AbortController().signal, {
      space: 'telegram', spaceOwner: 'wrong', async send() {},
    }), /账号不匹配/)
    const saved = f.states('telegram').find(s => s.threads.at(-1).turns.at(-1).text === text)
    assert.deepEqual(saved.threads.at(-1).history, [])
    return saved.home
  }
  const first = await telegram('one', 'orchard preference telegram-only')
  const second = await telegram('two', 'orchard preference other-account')
  const other = await json(f.host, '/projects', { cwd: makeTempDir() })
  const third = await telegram('one', 'orchard preference other-project', other.id)
  assert.equal(new Set([first, second, third, original.home]).size, 4)
  assert.equal(await telegram('one', 'orchard preference?'), first)
  f.rebind()
  await f.receive('orchard preference?')
  assert.equal(f.state().home, original.home)
  assert.equal(f.state().project.id, original.project.id)
  assert.deepEqual(f.state().threads.at(-1).history, [])
})

test('channel refuses to send when Codex cannot enable thread memory on resume', async t => {
  const f = await clawProject(t)
  await f.receive('first')
  f.update({ rejectMode: true })
  const failed = await f.receive('do not send', 'failed')
  assert.match(failed.error, /memory mode rejected/)
  assert.equal(f.state().threads[0].turns.length, 1)
})

test('ClawBot resumes its native project after restart, rotates with context and archives only old owned threads', async t => {
  const f = await clawProject(t)
  const list = await json(f.host, '/models/codex?channel=' + f.chat)
  assert.equal(list.length, 3)
  assert.equal(list.find((m: any) => m.default).id, 'gpt-6.10-astra')
  assert.equal(list.find((m: any) => m.default).defaultEffort, 'medium')
  const normal = (await json(f.host, '/models/codex')).find((m: any) => m.default)
  assert.equal(normal.id, 'gpt-6.9')
  assert.equal(normal.defaultEffort, 'low')
  assert.equal((await api(f.host, '/models/codex?channel=foreign')).status, 400)
  await f.receive('first')
  assert.equal(f.state().project.name, 'wechat_claw')
  assert.equal(f.state().threads[0].memory, 'enabled')
  assert.equal(f.state().threads[0].turns[0].model, 'gpt-6.10-astra')
  assert.equal(f.state().threads[0].turns[0].effort, 'medium')
  await f.restart()
  await json(f.host, '/turns', { project: f.project, chat: f.chat, provider: 'codex', text: 'second',
    model: 'gpt-6.9', effort: 'high', threadId: 'foreign', channel: { space: 'forged' } })
  const local = await until(f.host, f.chat, s => s.turns.at(-1).status !== 'running')
  assert.equal(local.turns.at(-1).status, 'completed', local.turns.at(-1).error)
  assert.equal(f.state().threads.length, 1)
  assert.equal(f.state().threads[0].turns.length, 2)
  assert.deepEqual(f.state().threads[0].history, [])
  f.update({ failArchive: true })
  await f.receive('third')
  assert.deepEqual(f.state().threads[1].history, ['first', 'answer first', 'second', 'answer second'])
  assert.equal(f.state().threads[1].turns[0].model, 'gpt-6.9')
  assert.equal(f.state().threads[1].turns[0].effort, 'high')
  assert.deepEqual(f.state().archives, [])
  f.update({ failArchive: false })
  await f.receive('fourth')
  assert.deepEqual(f.state().archives, ['thread-0'])
  assert.equal((await json(f.host, '/chats/' + f.chat)).turns.length, 4)
  assert.deepEqual((await json(f.host)).chats, [])
  f.rebind()
  await f.receive('new phone')
  assert.deepEqual(f.state().threads[2].history, [])
  assert.deepEqual(f.state().archives, ['thread-0', 'thread-1'])
  assert.equal(f.state().threads[2].turns[0].effort, 'medium')
})

test('ClawBot uses a private home, refreshes through local Codex and refuses a stale login', async t => {
  const f = await clawProject(t)
  await f.receive('first')
  const { home } = f.state()
  assert.ok(home.startsWith(join(realpathSync(f.host.dataDir), 'codex', 'messaging', 'wechat_claw')))
  assert.notEqual(home, process.env.CODEX_HOME)
  assert.equal(existsSync(join(home, 'auth.json')), false)
  f.update({ refresh: 'workspace' })
  await f.receive('second')
  assert.ok(f.state().refreshed)
  f.update({ loggedOut: true })
  assert.match((await f.receive('logged out', 'failed')).error, /复用本机 Codex 登录/)
  f.update({ loggedOut: false, refresh: 'wrong-account', refreshed: false })
  assert.match((await f.receive('wrong account', 'failed')).error, /登录状态/)
  assert.equal(f.state().refreshed, false)
  f.update({ refresh: null, loginError: true })
  assert.match((await f.receive('login error', 'failed')).error, /内存登录/)
  assert.doesNotMatch(JSON.stringify(await json(f.host, '/chats/' + f.chat)), /fixture-secret|accessToken/)
  f.update({ loginError: false, apiKey: true })
  await f.receive('restored')
  assert.equal(f.state().home, home)
  assert.equal(f.state().threads[1].memory, 'enabled')
  assert.deepEqual(f.state().threads[1].history, ['first', 'answer first', 'second', 'answer second'])
})

test('ClawBot fails closed before login if isolation or memory cannot be verified', async t => {
  const f = await clawProject(t)
  for (const field of ['wrongHome', 'wrongSqlite', 'fileAuth', 'noMemory', 'noRead', 'noWrite', 'denyExternal']) {
    f.update({ [field]: true })
    assert.match((await f.receive(field, 'failed')).error, /已停止发送/)
    assert.equal(f.state().home, undefined)
    assert.equal(f.state().project, undefined)
    f.update({ [field]: false })
  }
  await f.receive('ready')
  assert.equal(f.state().threads.length, 1)
  assert.equal(f.state().threads[0].turns.length, 1)
})

test('native channel homes reject invalid scopes and redirected storage', () => {
  const data = makeTempDir()
  const binding = { space: 'telegram', memoryScope: 'a'.repeat(64) }
  const home = channelHome(data, binding)
  assert.equal(home, join(realpathSync(data), 'codex', 'messaging', 'telegram', binding.memoryScope))
  assert.throws(() => channelHome(data, { ...binding, space: '..' }), /无效/)
  assert.throws(() => channelHome(data, { ...binding, memoryScope: '../other' }), /无效/)
  symlinkSync(makeTempDir(), join(home, 'memories_v2'), 'dir')
  assert.throws(() => channelHome(data, binding), /不能共用/)
  const redirected = makeTempDir()
  symlinkSync(data, join(redirected, 'codex'), 'dir')
  assert.throws(() => channelHome(redirected, binding), /独立/)
})

test('ClawBot skips moved or busy threads, rejects a wrong project and never resumes failed messages', async t => {
  const f = await clawProject(t, 8)
  await f.receive('one')
  const [first] = f.state().threads
  f.update({ threads: [{ ...first, projectId: 'elsewhere' }] })
  await f.receive('two')
  assert.deepEqual(f.state().archives, [])
  const threads = f.state().threads
  threads[1].status.type = 'active'
  f.update({ threads })
  await f.receive('three')
  assert.deepEqual(f.state().archives, [])
  f.update({ mismatch: true })
  assert.match((await f.receive('wrong', 'failed')).error, /持久线程/)
  f.update({ mismatch: false })
  await f.receive('fail', 'failed')
  await f.receive('recover')
  const stored = f.state()
  assert.equal(stored.threads.length, 4)
  assert.deepEqual(stored.threads[3].history, ['one', 'answer one', 'two', 'answer two', 'three', 'answer three'])
  assert.deepEqual(stored.archives, ['thread-2'])
  assert.doesNotMatch(JSON.stringify(stored.threads), /wrong/)
})

test('Codex discovers and calls read-only runtime MCP tools on new and resumed threads', async t => {
  const host = await runtimeHost(t)
  const project = (await json(host)).projects[0].id
  let chat
  for (let i = 0; i < 2; i++) {
    const result = await json(host, '/turns', { ...prompt, chat, project, text: 'query tools' })
    chat = result.chat
    const { turns } = await until(host, result.chat, s => s.turns[i]?.status !== 'running')
    assert.equal(turns[i].status, 'completed', JSON.stringify(turns[i]))
    assert.match(JSON.stringify(turns[i].items), /查询工作流数量和匹配项/)
  }
})

test('new Codex chats use automatic review and save a new workflow without a separate prompt', async t => {
  const host = await hostFor(t, { ...options(), workflowDir: makeTempDir(),
    enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex', 'flowx-node-agent'] })
  const project = (await json(host)).projects[0].id
  const { chat } = await json(host, '/turns', { ...prompt, project, text: 'manage workflow' })
  const result = await until(host, chat, s => s.requests.length || s.turns[0].status !== 'running')
  assert.deepEqual(result.requests, [])
  assert.equal(result.turns[0].status, 'completed')
  assert.equal((await json(host)).chats[0].mode, 'auto')
  assert.equal(host.host.ctx.definitions.get('approval-demo')?.title, '早报')
  assert.equal(host.host.ctx.definitions.triggersEnabled('approval-demo'), true)
  await host.host.ctx.workflows.waitForIdle()
  assert.equal((await host.host.ctx.workflows.list())[0].status, 'completed')
})

test('automatic review still delivers Codex escalations and respects a refusal before MCP dispatch', async t => {
  const host = await hostFor(t, { ...options(), workflowDir: makeTempDir(),
    enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex'] })
  const project = (await json(host)).projects[0].id
  const input = { ...prompt, project, text: 'review workflow' }
  const mismatch = await json(host, '/turns', { ...input, model: 'manual-review' })
  const failed = await until(host, mismatch.chat, s => s.turns[0].status === 'failed')
  assert.match(failed.turns[0].error, /权限不匹配/)
  for (const accept of [false, true]) {
    const { chat } = await json(host, '/turns', input)
    const [question] = (await until(host, chat, s => s.requests.length)).requests
    assert.match(question.detail, /approval-demo/)
    assert.equal(host.host.ctx.definitions.get('approval-demo'), undefined)
    await json(host, '/chats/' + chat + '/reply', { request: question.id, accept })
    const result = await until(host, chat, s => s.requests.length || s.turns[0].status === 'completed')
    assert.deepEqual(result.requests, [])
    assert.equal(!!host.host.ctx.definitions.get('approval-demo'), accept)
  }
})

test('Codex reads node parameters and waits for a single Flowx approval before saving a workflow', async t => {
  const host = await hostFor(t, { ...options(), workflowDir: makeTempDir(),
    enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex', 'flowx-node-agent'] })
  const project = (await json(host)).projects[0].id
  const { definitions } = host.host.ctx
  let chat
  for (const accept of [false, true]) {
    const response = await json(host, '/turns', { ...prompt, project, chat, mode: 'ask', text: 'manage workflow' })
    chat = response.chat
    const pending = await until(host, chat, s => s.requests.length || s.turns.at(-1).status !== 'running')
    assert.equal(pending.requests.length, 1, JSON.stringify(pending))
    const [request] = pending.requests
    assert.equal(request.title, '创建工作流')
    assert.match(request.detail, /approval-demo/)
    assert.equal(request.sessionHint, undefined)
    const lookup = pending.turns.at(-1).items.find((i: { id: string }) => i.id === 'lookup')
    assert.equal(lookup.status, 'completed')
    assert.equal(lookup.detail, undefined)
    assert.equal(definitions.get('approval-demo'), undefined)
    await json(host, '/chats/' + chat + '/reply', { request: request.id, accept })
    const finished = await until(host, chat, s => s.turns.at(-1).status !== 'running')
    const turn = finished.turns.at(-1)
    assert.equal(turn.status, 'completed')
    assert.equal(turn.items.at(-1).status, accept ? 'completed' : 'failed')
    assert.equal(turn.items.at(-1).detail, accept ? undefined : '用户未批准操作')
    assert.equal(!!definitions.get('approval-demo'), accept)
    assert.doesNotMatch(JSON.stringify(finished), /Bearer |inputSchema|proceed\?/)
  }
})

test('Codex MCP confirmations require an explicit single decision, including requests with ID zero', async t => {
  const host = await runtimeHost(t)
  const project = (await json(host)).projects[0].id
  const { chat } = await json(host, '/turns', { ...prompt, project, text: 'mcp approval' })
  const path = '/chats/' + chat + '/reply'
  const [first] = (await until(host, chat, s => s.requests.length)).requests
  assert.equal(first.kind, 'permissions')
  assert.match(first.detail, /flowx_runtime · flowx_workflow/)
  assert.match(first.detail, /agent\.call/)
  assert.equal(first.sessionHint, undefined)
  assert.equal((await api(host, path, { request: first.id, accept: true, scope: 'session' })).status, 400)
  await json(host, path, { request: first.id, accept: true, scope: 'once' })
  const [next] = (await until(host, chat, s => s.requests[0]?.detail.includes('other ·'))).requests
  await json(host, path, { request: next.id, accept: false })
  const result = await until(host, chat, s => s.turns[0].status !== 'running')
  assert.equal(result.turns[0].status, 'completed')
  assert.deepEqual(result.requests, [])
})

test('Cross-provider plugin command and scoped MCP access expose only bounded metadata on demand', async t => {
  const host = await runtimeHost(t)
  const { definitions, runStore } = host.host.ctx
  const fullReads = [
    t.mock.method(runStore, 'read'), t.mock.method(runStore, 'listRunIds'),
    t.mock.method(definitions, 'list'), t.mock.method(definitions, 'load'),
  ]
  const history = t.mock.method(runStore as Required<typeof runStore>, 'recentRuns')
  const catalog = t.mock.method(definitions as Required<typeof definitions>, 'catalog')
  const prompts: Prompt[] = []
  host.host.ctx.plugin({
    name: 'fixture-adapter', inject: ['agents'],
    apply(ctx) {
      ctx.agents.register({
        id: 'fixture', name: 'Fixture', supportsMcp: true, modes: [{ id: 'default', name: 'Default' }],
        async models() { return [] },
        async run(input) {
          prompts.push(input)
          if (input.text !== 'try tools') return
          const { url, headers } = input.mcp!
          assert.equal((await fetch(url)).status, 401)
          assert.equal((await fetch(url, { headers })).status, 405)
          assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://example.com' } })).status, 403)
          const call = async (name: string, args: object) => {
            const res = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } }) })
            const { result } = await res.json()
            assert.doesNotMatch(JSON.stringify(result), /private-|waitId|payload|input|output|trigger:/)
            return result
          }
          const stats = JSON.parse((await call('flowx_run_history', {})).content[0].text)
          assert.equal(stats.sampled, 20)
          assert.equal(stats.counts.waiting, 1)
          assert.equal(stats.recent.length, 3)
          const filtered = JSON.parse((await call('flowx_run_history', { definitionId: 'f1', limit: 50 })).content[0].text)
          assert.equal(filtered.sampled, 50)
          assert.equal(filtered.counts.completed, 25)
          const match = JSON.parse((await call('flowx_workflows', { query: '日报' })).content[0].text)
          assert.equal(match.total, 1)
          assert.equal(match.workflows[0].triggersEnabled, false)
          assert.equal((await call('flowx_run_history', { fields: ['input'] })).isError, true)
          assert.equal((await call('flowx_workflows', {})).isError, true)
        },
      })
    },
  })
  const meta = await json(host)
  assert.deepEqual(meta.commands.map((c: { name: string }) => c.name), ['/创建插件'])
  const data = { provider: 'fixture', project: meta.projects[0].id }
  async function send(text: string) {
    const { chat } = await json(host, '/turns', { ...data, text })
    const { turns } = await until(host, chat, s => s.turns[0].status !== 'running')
    assert.equal(turns[0].status, 'completed', turns[0].error)
    assert.equal(turns[0].input.text, text)
    assert.doesNotMatch(JSON.stringify(turns[0]), /plugin.json|private-|meanCompletedMs/)
    return prompts.at(-1)!.text
  }
  assert.equal(await send('介绍 /创建插件'), '介绍 /创建插件')
  assert.equal(await send('/tmp/foo'), '/tmp/foo')
  const guide = await send('/创建插件 新增导航页')
  assert.ok(guide.includes(join(host.dataDir, 'plugin-dev')))
  assert.ok(guide.includes(join(host.dataDir, 'plugins')))
  assert.doesNotMatch(guide, /packages\/|plugins\/flowx-|\.flowx\//)
  assert.match(guide, /ctx\.nodes\.register\(\{/)
  assert.match(guide, /plugin.json/)
  assert.match(guide, /shell.registerPage/)
  assert.match(guide, /运行时 ctx\.storage/)
  assert.match(guide, /禁止 localStorage、sessionStorage、IndexedDB/)
  assert.match(guide, /插件测试代码只能放在该插件自己的源码目录内/)
  assert.match(guide, /新增导航页$/)
  assert.ok(Buffer.byteLength(guide) < 4096)
  assert.equal(catalog.mock.callCount() + history.mock.callCount(), 0)
  assert.equal(await send('/工作流'), '/工作流')
  assert.equal(await send('/执行历史'), '/执行历史')
  assert.equal(catalog.mock.callCount() + history.mock.callCount(), 0)
  assert.equal(await send('try tools'), 'try tools')
  const { url, headers } = prompts.at(-1)!.mcp!
  await assert.rejects(fetch(url, { headers }))
  assert.notEqual(prompts[0]!.mcp!.headers.Authorization, headers.Authorization)
  for (const read of fullReads) assert.equal(read.mock.callCount(), 0)
  assert.equal(history.mock.callCount(), 2)
})

test('Only the Flowx project gets management tools and command expansion in manual chats', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const prompts: Prompt[] = []
  h.host.ctx.plugin({
    name: 'fixture-project', inject: ['agents'],
    apply(ctx) {
      ctx.agents.register({
        id: 'fixture', name: 'Fixture', supportsMcp: true, modes: [{ id: 'default', name: 'Default' }],
        async models() { return [] },
        async run(input) { prompts.push(input) },
      })
    },
  })
  const [self] = (await json(h)).projects
  assert.equal(self.self, true)
  const cwd = join(makeTempDir(), 'flowx')
  mkdirSync(cwd)
  const other = await json(h, '/projects', { cwd })
  await json(h, '/projects/' + self.id + '/hide', {})
  assert.equal((await json(h)).projects[0].self, false)
  const text = '/创建插件 example'
  async function send(project: string) {
    const { chat } = await json(h, '/turns', { project, text, provider: 'fixture', self: true })
    await until(h, chat, s => s.turns[0].status === 'completed')
    return prompts.at(-1)!
  }
  const plain = await send(other.id)
  assert.equal(plain.text, text)
  assert.equal(plain.cwd, realpathSync(cwd))
  assert.equal(plain.mcp, undefined)
  assert.equal((await json(h, '/projects', { cwd: self.cwd })).id, self.id)
  const managed = await send(self.id)
  assert.match(managed.text, /plugin.json/)
  assert.ok(managed.mcp?.labels.flowx_workflow)
})

test('MCP queries share a per-turn byte budget and stop immediately on cancellation', async t => {
  const host = await runtimeHost(t)
  const ctx = host.host.ctx
  const catalog = t.mock.method(ctx.definitions as Required<typeof ctx.definitions>, 'catalog', () => ({
    total: 50, workflows: Array.from({ length: 5 }, () => ({
      id: '甲'.repeat(128), title: '乙'.repeat(64), triggersEnabled: true,
    })),
  }))
  let live = true
  const tools = runtimeTools(ctx, () => live)
  const query = tools[0]!
  assert.equal(query.execute({ limit: 5 }).success, true)
  assert.equal(query.execute({ limit: 5 }).success, true)
  assert.match(query.execute({ limit: 5 }).text, /摘要过长/)
  assert.equal(query.execute({}).success, true)
  assert.equal(query.execute({}).success, false)
  const next = runtimeTools(ctx, () => live)
  live = false
  assert.equal(next[0]!.execute({}).success, false)
  assert.equal(catalog.mock.callCount(), 4)
})

test('SQLite recent history follows waiting, resumed, interrupted and retried runs without reading payloads', async t => {
  const host = await runtimeHost(t)
  const store = host.host.ctx.runStore
  const status = () => store.recentRuns!(1, 'f2')[0]!.status
  assert.equal(status(), 'waiting')
  for (const [event, expected] of [['wait/resolved', 'running'], ['run/interrupted', 'interrupted'],
    ['run/retried', 'running'], ['run/cancelled', 'cancelled']] as const) {
    store.append('private-other', [{ type: event, data: { waitId: 'private-wait' } }])
    assert.equal(status(), expected)
  }
  assert.throws(() => store.recentRuns!(-1))
  assert.throws(() => host.host.ctx.definitions.catalog!('', -1))
})

test('Agent workflow nodes associate tasks across runs, resume local chats and respect project boundaries', async t => {
  const workflowDir = makeTempDir('agent-nodes-')
  const config = options()
  const enabledPlugins = [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex', 'flowx-node-agent']
  const scope = { project: '{{input.project}}', taskKey: 'tapd:42:bug:{{input.id}}:fix' }
  const call = { ...scope, model: 'test', effort: 'high', text: '{{input.text}}' }
  writeSteps(workflowDir, 'find', ['agent.sessions', scope])
  writeSteps(workflowDir, 'fix', ['agent.call', { ...call, strategy: 'reuse' }])
  writeSteps(workflowDir, 'fresh', ['agent.call', call])
  writeSteps(workflowDir, 'resume', ['agent.call', { ...call, strategy: 'resume', chat: '{{input.chat}}' }])
  writeSteps(workflowDir, 'confirm', ['agent.call', { ...call, strategy: 'reuse' }],
    ['human.confirm', { question: '{{step1.text}}' }])
  const start = (dataDir?: string) => startExampleHost({ ...config, enabledPlugins, workflowDir, dataDir })
  let h = await start()
  t.after(() => h.host.stop())
  const meta = (await (await h.url('/api/nodes')).json()).nodes.filter((n: { name: string }) => n.name.startsWith('agent.'))
  assert.equal(meta.length, 2)
  assert.ok(meta.every((n: any) => n.builtin && n.plugin === 'flowx-node-agent'))
  assert.equal(meta.find((n: any) => n.name === 'agent.call').effect, 'external')
  const project = (await json(h)).projects[0].id
  const other = (await json(h, '/projects', { cwd: workflowDir })).id
  const input = { project, id: '9', text: 'fix' }
  async function run(name: string, fields = {}, status = 'completed') {
    const { workflows } = h.host.ctx
    const { runId } = await workflows.start(name, { ...input, ...fields })
    await workflows.waitForIdle()
    const result = (await workflows.get(runId))!
    assert.equal(result.status, status, JSON.stringify(result.error))
    return result.output as any
  }
  assert.deepEqual(await run('find'), { found: false, chat: '', running: false, items: [] })
  const first = await run('fix')
  assert.equal(first.text, 'new fix')
  assert.equal((await json(h)).chats[0].mode, 'ask')
  assert.equal(first.reused, false)
  assert.equal(existsSync(join(h.dataDir, 'codex')), false)
  const snapshot = await json(h, '/chats/' + first.chat)
  assert.equal(snapshot.turns[0].taskKey, 'tapd:42:bug:9:fix')
  assert.equal(snapshot.turns[0].id, first.turn)
  assert.ok(snapshot.turns[0].runId)
  assert.equal((await run('find', { project: other })).found, false)
  assert.equal((await run('find', { id: '10' })).found, false)
  await run('resume', { project: other, chat: first.chat }, 'failed')
  await run('resume', { chat: 'remote-thread' }, 'failed')
  await h.host.stop()
  h = await start(h.dataDir)
  const reopened = await run('fix', { text: 'reopened' })
  assert.equal(reopened.chat, first.chat)
  assert.equal(reopened.reused, true)
  assert.equal(reopened.text, 'continued reopened')
  const fresh = await run('fresh')
  assert.notEqual(fresh.chat, first.chat)
  assert.equal(fresh.text, 'new fix')
  const found = await run('find')
  assert.deepEqual(found.items.map((item: any) => item.chat), [fresh.chat, first.chat])
  assert.equal(found.chat, fresh.chat)
  assert.doesNotMatch(JSON.stringify([found, first, snapshot, await json(h)]), /remote-thread/)
  await json(h, '/chats/' + fresh.chat + '/edit', { archive: true })
  assert.equal((await run('find')).chat, first.chat)
  await run('resume', { chat: fresh.chat }, 'failed')
  const manual = await json(h, '/turns', { ...prompt, project, text: 'manual', session: 'untrusted' })
  await until(h, manual.chat, s => s.turns[0].status === 'completed')
  assert.equal((await run('resume', { chat: manual.chat })).text, 'continued fix')
  assert.equal((await run('find')).chat, manual.chat)
  const { workflows } = h.host.ctx
  const { runId } = await workflows.start('confirm', input)
  await workflows.waitForIdle()
  const waiting = (await workflows.get(runId))!
  assert.equal(waiting.status, 'waiting')
  await workflows.resume(waiting.wait!.waitId, true)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))!.status, 'completed')
  assert.equal((await json(h, '/chats/' + manual.chat)).turns.length, 3)
})

test('Agent task reuse fails when busy, cancellation interrupts the matching workflow turn', async t => {
  const workflowDir = makeTempDir('agent-interrupt-')
  const config = options()
  const enabledPlugins = [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex', 'flowx-node-agent']
  writeSteps(workflowDir, 'wait', ['agent.call', { ...prompt, project: '{{input.project}}', strategy: 'reuse',
    taskKey: 'case', text: 'wait' }])
  const h = await hostFor(t, { ...config, enabledPlugins, workflowDir })
  const project = (await json(h)).projects[0].id
  const { agents, workflows } = h.host.ctx
  const { runId } = await workflows.start('wait', { project })
  const query = { project, provider: 'codex', taskKey: 'case' }
  const end = Date.now() + 3000
  while (!agents.sessions(query).length && Date.now() < end) await sleep(10)
  const [entry] = agents.sessions(query)
  assert.ok(entry?.running)
  await until(h, entry.chat, s => s.turns[0].items.length === 2)
  await assert.rejects(agents.call({ ...query, strategy: 'reuse', text: 'same' },
    { runId: 'busy', callIndex: 1 }, new AbortController().signal), /正在运行/)
  assert.equal((await api(h, '/turns', { ...prompt, project, chat: entry.chat })).status, 409)
  await workflows.cancel(runId)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))!.status, 'cancelled')
  assert.deepEqual(agents.sessions(query), []) // A cancelled first turn has no restorable context.
  const { turns } = await json(h, '/chats/' + entry.chat)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].status, 'interrupted')
})

test('chat summaries track messages independently of activity, retries, archive and restore', async t => {
  const host = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const store = agentStore(host.dataDir, host.dir)
  const entry = { id: 'one', project: store.projects()[0].id, provider: 'test', owner: 'plugin', title: 'private', mode: 'ask', updated: 100 }
  const input = { text: 'private', images: [] }
  const turn = { id: 'turn', chat: 'one', status: 'running' as const, items: [] }
  const summary = () => json(host, '/chats/one/summary')
  assert.equal((await api(host, '/chats/one/summary')).status, 404)
  store.start(entry, turn, input)
  assert.deepEqual(await summary(), { startedAt: 100, lastMessageAt: 100, messageCount: 1 })
  const message = { id: 'answer', type: 'message' as const, text: 'a' }
  store.save({ ...turn, items: [message] }, 200)
  store.save({ ...turn, items: [{ ...message, text: 'abc' }] }, 300)
  store.save({ ...turn, status: 'completed', items: [
    { ...message, text: 'abc' }, { id: 'tool', type: 'activity', text: 'private' },
    { id: 'plan', type: 'plan', text: 'private' }, { id: 'empty', type: 'message', text: '' },
  ] })
  store.save(turn, 400)
  store.edit('one', 'renamed', true)
  assert.equal((await api(host, '/chats/one/summary')).status, 404)
  store.restore('one')
  assert.deepEqual(await summary(), { startedAt: 100, lastMessageAt: 300, messageCount: 2 })
  store.start({ ...entry, updated: 500 }, { ...turn, id: 'next' }, input)
  store.save({ ...turn, id: 'next', status: 'interrupted' })
  assert.deepEqual(await summary(), { startedAt: 100, lastMessageAt: 500, messageCount: 3 })
  const channel = { ...entry, id: 'channel', updated: 600 }
  store.createChannel(channel, 'demo')
  assert.deepEqual(await json(host, '/chats/channel/summary'), { startedAt: 600, lastMessageAt: null, messageCount: 0 })
})

test('Agent bounds restored history to recent completed turns in the selected chat', () => {
  const dir = makeTempDir('agent-history-')
  const store = agentStore(dir, dir)
  const project = store.projects()[0].id
  function add(id: string, n: number, text: string, reply: string) {
    const entry = { id, project, provider: 'test', owner: 'plugin', title: id, mode: 'ask', updated: n }
    const turn = { id: id + n, chat: id }
    store.start(entry, { ...turn, items: [], status: 'running' }, { text, images: ['private'] })
    store.save({ ...turn, status: 'completed', items: [{ id: 'm', type: 'message', text: reply }] })
  }
  for (let n = 1; n <= 33; n++) add('a', n, 'q' + n, 'answer' + n)
  add('b', 34, 'separate chat', 'other')
  const messages = store.messages('a')
  assert.equal(messages.length, 64)
  assert.deepEqual(messages[0], { role: 'user', text: 'q2' })
  assert.deepEqual(messages.at(-1), { role: 'assistant', text: 'answer33' })
  add('a', 35, 'x' + '🎉'.repeat(40000), 'latest')
  const clipped = store.messages('a')
  assert.equal(clipped.length, 2)
  assert.equal(clipped[0].text.length + clipped[1].text.length, 64000)
  assert.doesNotMatch(clipped[0].text, /[\uD800-\uDFFF]/u)
  assert.equal(clipped[1].text, 'latest')
})

test('Codex isolates independent data directories and never resumes legacy shared thread IDs', async t => {
  const config = options()
  const h = await hostFor(t, config)
  const project = (await json(h)).projects[0].id
  const store = agentStore(h.dataDir, h.dir)
  store.start({ id: 'legacy', project, provider: 'codex', owner: 'flowx-agent-codex', title: 'old', mode: 'ask', updated: 1 },
    { id: 'old-turn', chat: 'legacy', items: [], status: 'running' }, { text: 'old', images: [] })
  store.save({ id: 'old-turn', chat: 'legacy', items: [
    { id: 'a', type: 'activity', text: 'tool', detail: 'private' },
    { id: 'm', type: 'message', text: 'old answer' },
  ], status: 'completed' })
  store.session('legacy', 'remote-thread')
  assert.equal((await json(h)).chats[0].resumable, true)
  const first = await h.host.ctx.agents.call({ ...prompt, text: 'continue', project, chat: 'legacy', strategy: 'resume' },
    { runId: 'legacy', callIndex: 1 }, new AbortController().signal)
  assert.equal(first.text, 'continued continue')
  await json(h, '/turns', { ...prompt, text: 'show-history', project, chat: 'legacy',
    session: 'external', history: [{ role: 'user', text: 'injected' }] })
  const snapshot = await until(h, 'legacy', s => s.turns[2]?.status === 'completed')
  assert.equal(snapshot.turns[0].input.text, 'old')
  assert.deepEqual(JSON.parse(snapshot.turns[2].items.at(-1).text), [
    ['user', 'old'], ['assistant', 'old answer'], ['user', 'continue'], ['assistant', 'continued continue'],
  ])
  assert.equal((await json(h)).chats[0].resumable, true)
  assert.equal(existsSync(join(h.dataDir, 'codex')), false)
  const other = await hostFor(t, config)
  await json(other, '/models/codex')
  assert.equal(existsSync(join(other.dataDir, 'codex')), false)
  assert.deepEqual((await json(other)).chats, [])
  assert.equal((await api(other, '/chats/legacy')).status, 404)
})

test('local Codex app checks access, never stores credentials and keeps Agent nodes available after disconnect', async t => {
  const config = options()
  const enabledPlugins = [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex', 'flowx-apps', 'flowx-node-agent']
  const workflowDir = makeTempDir('codex-app-')
  writeSteps(workflowDir, 'chat', ['agent.call', { ...prompt, project: '{{input.project}}', text: 'work' }])
  const timer: [string, Record<string, string>] = ['trigger.schedule', { cron: '0 9 29 2 *' }]
  writeSteps(workflowDir, 'scheduled', timer, ['agent.call', { text: 'work' }])
  writeSteps(workflowDir, 'explicit', timer, ['agent.call', prompt])
  writeSteps(workflowDir, 'dynamic', timer, ['agent.call', { provider: '{{input.provider}}', text: 'work' }])
  writeSteps(workflowDir, 'lookup', timer, ['agent.sessions', { provider: 'codex', taskKey: 'lookup' }])
  const start = (dataDir?: string) => startExampleHost({ ...config, enabledPlugins, workflowDir, dataDir })
  let h = await start()
  t.after(() => h.host.stop())
  const project = (await json(h)).projects[0].id
  const post = (action: string) => h.url('/api/apps/codex/' + action, { method: 'POST', headers: { 'x-flowx-apps': '1' } })
  const state = async () => (await (await h.url('/api/apps')).json())[0]
  const enable = () => h.url('/api/workflows/scheduled/triggers', { method: 'PUT', body: { enabled: true } })
  const enabled = (id: string) => h.host.ctx.definitions.triggersEnabled(id)
  async function run() {
    const { workflows } = h.host.ctx
    const { runId } = await workflows.start('chat', { project })
    await workflows.waitForIdle()
    return (await workflows.get(runId))!
  }
  assert.equal((await state()).name, 'ChatGPT-Codex')
  assert.equal((await state()).method, 'local')
  assert.equal((await state()).status, 'disconnected')
  assert.equal((await h.url('/api/apps/codex/connect', { method: 'POST' })).status, 403)
  assert.deepEqual(await (await post('connect')).json(), { ok: true })
  assert.equal((await state()).status, 'connected')
  assert.doesNotMatch(JSON.stringify(await state()), /private@example|accessToken|CODEX_HOME/)
  assert.equal(await h.host.ctx.apps.connection('codex'), undefined)
  assert.equal(existsSync(join(h.dataDir, 'apps.key')), false)
  assert.equal((await json(h)).chats.length, 0)
  assert.equal((await run()).status, 'completed')
  assert.ok((await enable()).ok)
  assert.equal(enabled('explicit'), true)
  assert.deepEqual((await (await post('disconnect-preview')).json()).workflows, [
    { id: 'explicit', title: 'explicit' }, { id: 'scheduled', title: 'scheduled' },
  ])
  assert.equal((await post('disconnect')).status, 200)
  assert.equal(enabled('scheduled'), false)
  assert.equal(enabled('explicit'), false)
  for (const id of ['chat', 'lookup', 'dynamic']) assert.equal(enabled(id), true, id)
  assert.match((await (await enable()).json()).error.message, /ChatGPT-Codex 已断开/)
  await h.host.stop()
  h = await start(h.dataDir)
  assert.equal((await state()).status, 'disconnected')
  assert.equal((await api(h, '/models/codex')).status, 503)
  assert.ok(h.host.ctx.nodes.get('agent.call'))
  assert.match((await run()).error!.message, /已断开/)
  assert.equal((await post('connect')).status, 200)
  assert.equal(enabled('scheduled'), false)
  assert.ok((await enable()).ok)
  assert.equal(enabled('scheduled'), true)
  assert.equal(enabled('explicit'), false)
  assert.equal((await post('probe')).status, 200)
  const binary = config.plugins['flowx-agent-codex'].binary
  writeFileSync(binary + '.empty', '')
  assert.equal((await post('probe')).status, 503)
  assert.equal((await state()).status, 'unverified')
  assert.equal(enabled('scheduled'), true)
  assert.match((await run()).error!.message, /没有可用模型/)
  writeFileSync(binary + '.offline', '')
  assert.match(await (await post('connect')).text(), /尚未登录/)
  assert.match((await run()).error!.message, /尚未登录/)
  assert.ok(h.host.ctx.nodes.get('agent.call'))
})

test('Codex details are opt-in, handle missing quota data and never return raw account or credit identifiers', async t => {
  const config = options()
  config.enabledPlugins.push('flowx-apps')
  const h = await hostFor(t, config)
  const binary = config.plugins['flowx-agent-codex'].binary
  const call = (action = 'details') => h.url('/api/apps/codex/' + action, { method: 'POST', headers: { 'x-flowx-apps': '1' } })
  const quotas = async () => (await h.url('/api/apps/quotas', { method: 'POST', headers: { 'x-flowx-apps': '1' } })).json()
  assert.deepEqual(await quotas(), [])
  assert.equal((await call()).status, 409)
  assert.equal((await call('connect')).status, 200)
  assert.equal((await h.url('/api/apps/codex/details', { method: 'POST' })).status, 403)
  const list = await (await h.url('/api/apps')).json()
  assert.equal(list[0].view, 'codex')
  assert.doesNotMatch(JSON.stringify(list), /private@example|codex\.mjs|prolite/)
  assert.deepEqual(await quotas(), [{ id: 'codex', name: 'ChatGPT-Codex', quota: {
    plan: 'prolite', balance: '0', windows: [{ minutes: 300, used: 12, resetAt: 1800000000000 }, { minutes: 10080, used: 0 }],
  } }])
  const result = await call()
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result.json(), {
    version: '0.179.0', location: binary, login: 'ChatGPT', email: 'private@example.org', workspace: 'Test team',
    plan: 'prolite', windows: [{ minutes: 300, used: 12, resetAt: 1800000000000 }, { minutes: 10080, used: 0 }],
    balance: '0', resets: 0, daily: { date: '2026-12-22', tokens: 12345 },
  })
  writeFileSync(binary + '.no-limits', '')
  assert.equal((await (await call()).json()).windows.length, 2, 'the panel and details share the same snapshot')
  assert.equal((await call('disconnect')).status, 200)
  assert.equal((await call('connect')).status, 200)
  const partial = await (await call()).json()
  assert.equal(partial.plan, 'prolite')
  assert.deepEqual(partial.windows, [])
  assert.equal(partial.daily.tokens, 12345)
  assert.doesNotMatch(JSON.stringify(partial), /exclude-me/)
  writeFileSync(binary + '.key', '')
  assert.equal((await call('disconnect')).status, 200)
  assert.equal((await call('connect')).status, 200)
  assert.equal((await quotas())[0].quota, null)
  assert.deepEqual(await (await call()).json(), {
    version: '0.179.0', location: binary, login: 'API Key', windows: [],
  })
  assert.deepEqual((await json(h)).chats, [])
  assert.equal((await call('disconnect')).status, 200)
  assert.equal((await call()).status, 409)
})

test('Codex refuses non-ephemeral threads and cannot silently drop local context', async t => {
  const config = options()
  config.enabledPlugins.push('flowx-apps')
  const h = await hostFor(t, config)
  const project = (await json(h)).projects[0].id
  const { chat } = await json(h, '/turns', { ...prompt, project, text: 'first' })
  await until(h, chat, s => s.turns[0].status === 'completed')
  assert.equal((await (await h.url('/api/apps')).json())[0].status, 'connected')
  assert.equal(agentStore(h.dataDir, h.dir).chat(chat)?.session, null)
  for (const [model, pattern] of [['persistent', /临时会话/], ['no-history', /恢复/]] as const) {
    await json(h, '/turns', { ...prompt, model, chat, project, text: 'omit' })
    const snapshot = await until(h, chat, s => s.turns.at(-1).status === 'failed')
    assert.match(snapshot.turns.at(-1).error, pattern)
    assert.deepEqual(snapshot.turns.at(-1).items, [])
  }
  await json(h, '/turns', { ...prompt, chat, project, text: 'show-history' })
  const { turns } = await until(h, chat, s => s.turns[3]?.status === 'completed')
  assert.deepEqual(JSON.parse(turns[3].items[0].text), [['user', 'first'], ['assistant', 'new first']])
})
