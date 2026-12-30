import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { Context } from '@flowx/kernel'
import type { DiscoverySession, SessionOptions } from '../packages/discovery/src/types.ts'
import { development } from '../packages/discovery/src/providers/plugins.ts'
import { withRuntimeMcp } from '../packages/agent/src/mcp.ts'
import { probePlugin } from '../packages/host/src/index.ts'
import { BASE_ENABLED, hostFor, startExampleHost } from './host-helpers.ts'
import { makeTempDir, sleep } from './helpers.ts'

function open(ctx: Context, options: Partial<SessionOptions> = {}) {
  const session = ctx.discovery!.session({ signal: new AbortController().signal, scope: 'manage',
    async approve() { assert.fail('unexpected approval') }, ...options })
  const [search, read, call] = session.tools
  async function invoke(tool: typeof read, data: object, success = true) {
    const result = await tool.execute(data)
    assert.equal(result.success, success, result.text)
    return success ? JSON.parse(result.text) : result.text
  }
  return {
    session,
    search: (args = {}) => invoke(search, args),
    read: (id: string, ok = true, args = {}) => invoke(read, { id, args }, ok),
    call: (id: string, args = {}, ok = true) => invoke(call, { id: 'action:' + id, args }, ok),
  }
}

test('discovery is independent of Agent and initialization never enumerates the runtime or reads skills', async t => {
  const { host: { ctx } } = await hostFor(t)
  assert.equal(ctx.agents, undefined)
  const spies = [t.mock.method(ctx.kernel, 'pluginServices'), t.mock.method(ctx.nodes, 'entries'),
    t.mock.method(development(ctx)!, 'catalog'), t.mock.method(ctx.definitions, 'list')]
  async function definitions() {
    const { session } = open(ctx)
    assert.ok(Buffer.byteLength(session.instructions) <= 650)
    assert.match(session.instructions, /flowx_read id=workflows or id=runs directly/)
    assert.match(session.instructions, /zh\/en.*reference:i18n/)
    assert.doesNotMatch(session.instructions, /skill:app-usage first/)
    await withRuntimeMcp(session, async server => {
      const rpc = async (method: string) => {
        const res = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }) })
        return (await res.json()).result
      }
      const info = await rpc('initialize')
      assert.equal(info.instructions, session.instructions)
      const { tools } = await rpc('tools/list')
      assert.deepEqual(tools.map((tool: any) => tool.name), ['flowx_search', 'flowx_read', 'flowx_call'])
      assert.ok(Buffer.byteLength(JSON.stringify(tools)) < 1600)
      assert.doesNotMatch(JSON.stringify([info, tools]), /\p{Script=Han}|Bearer |private|injected|ctx\.nodes|plugin\.json/u)
    })
    return JSON.stringify([session.instructions, session.tools])
  }
  const initial = await definitions()
  for (let index = 0; index < 100; index++) ctx.plugin({
    name: 'injected-' + index, inject: ['discovery'], apply(api) {
      api.discovery!.register({ name: 'example', description: 'injected' })
    },
  })
  assert.equal(await definitions(), initial)
  assert.ok(spies.every(spy => !spy.mock.callCount()))
  const d = open(ctx, { scope: 'read' })
  const result = await d.search({ kind: 'capability', offset: 30 })
  assert.equal(result.total, 100)
  assert.equal(result.nextOffset, 60)
  assert.equal((await d.read('plugin:flowx-runtime')).host[0].provides[0], 'workflows')
  assert.equal((await d.read('node:human.confirm')).inputSchema.required[0], 'question')
  assert.equal((await d.read('trigger:trigger.schedule')).available, false)
  assert.equal((await d.read('action:workflow.validate')).inputSchema.properties.graph.type, 'object')
  assert.ok(!(await d.read('skill:workflow-development')).operations.some((s: string) => s.includes('create')))
  await d.read('skill:../../config', false)
  await d.call('workflow.create', {}, false)
})

test('real plugin install and removal refresh nodes, manifests and registered actions in an open session', async t => {
  const { host: { ctx }, dataDir, url } = await hostFor(t, { enabledPlugins: null })
  const name = 'fixture-upper'
  const dir = join(dataDir, 'plugin-dev', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', entry: './index.mjs', hotReload: true }))
  writeFileSync(join(dir, 'index.mjs'), `
    export const inject = ['nodes', 'discovery']
    export function apply(ctx) {
      if (ctx.discovery.session) throw Error('hot plugin gained a session')
      const z = ctx.nodes.z
      const input = z.strictObject({ text: z.string() })
      ctx.nodes.register({name:'fixture.upper',effect:'pure',input,output:input,execute: v => v})
      ctx.discovery.register({ name: 'upper', description: 'uppercase', operation: {
        input, execute: ({text}) => ({ text: text.toUpperCase(), apiKey: 'private-value' }),
      } })
    }`)
  const approvals: string[] = []
  const d = open(ctx, { approval: 'provider', async approve(title) { approvals.push(title); return true } })
  const key = name + '/upper'
  await d.read('node:fixture.upper', false)
  const probe = await d.call('plugin.test', { name, node: 'fixture.upper', input: { text: 'hi' } })
  assert.deepEqual(probe.output, { text: 'hi' })
  assert.match(probe.next, /Omit verify/)
  assert.deepEqual(approvals.splice(0), ['测试插件'])
  await d.call('plugin.install', { name })
  assert.equal((await d.read('plugin:' + name)).active, true)
  const features = (await d.read('plugin:' + name)).capabilities
  assert.deepEqual(features.map((feature: { id: string }) => feature.id), ['node:fixture.upper', 'capability:' + key])
  assert.equal(features[1].action, 'action:' + key)
  assert.equal((await d.read('node:fixture.upper')).plugin, name)
  assert.equal((await d.search({ query: 'uppercase', kind: 'capability' })).total, 1)
  assert.deepEqual((await d.read('action:' + key)).inputSchema.required, ['text'])
  await d.call(key, { bad: true }, false)
  const result = await d.call(key, { text: 'hi' })
  assert.equal(result.text, 'HI')
  assert.doesNotMatch(JSON.stringify(result), /private-value/)
  assert.equal(approvals.length, 2)
  await open(ctx, { scope: 'read' }).call(key, {}, false)
  const full = open(ctx, { approval: 'full-access' })
  assert.equal((await full.call(key, { text: 'hello' })).text, 'HELLO')
  assert.equal((await full.call('plugin.reload', { name, verify: true })).tested, true)
  const response = await url('/api/plugins/remove', { method: 'POST', body: { name } })
  assert.equal(response.status, 200, await response.text())
  for (const id of ['node:fixture.upper', 'plugin:' + name, 'capability:' + key, 'action:' + key]) await d.read(id, false)
  await d.call(key, { text: 'hi' }, false)
  assert.equal(approvals.length, 2)
})

test('bound sends use only live private chats, pin the approved connection and never echo transport errors', async t => {
  const { host: { ctx } } = await hostFor(t)
  const sent: string[] = []
  const original = new AbortController()
  let blocked: string | undefined = '请先给 ClawBot 发消息'
  const weixin = { name: '微信', current: false, signal: original.signal, sendBlocked: () => blocked,
    async send(text: string) { sent.push(text); return ['private-id'] } }
  const next = { ...weixin, signal: new AbortController().signal }
  let live = [weixin]
  ctx.provide('agents', { boundChannels: () => live })
  const args = { channel: 'WeChat', text: '通知我' }
  const read = open(ctx, { scope: 'read' })
  assert.equal((await read.read('capability:channel.send')).action, undefined)
  await read.call('channel.send', args, false)
  const normal = open(ctx, { approval: 'provider', async approve() { return false } })
  assert.match(await normal.call('channel.send', args, false), /ClawBot/)
  blocked = undefined
  assert.match(await normal.call('channel.send', args, false), /declined/)
  const full = open(ctx, { approval: 'full-access' })
  for (const invalid of [{ ...args, recipient: 'another' }, { ...args, text: '  ' }, { ...args, channel: 'tg' }]) {
    await full.call('channel.send', invalid, false)
  }
  live = [weixin, next]
  assert.match(await full.call('channel.send', args, false), /Ambiguous/)
  live = [weixin]
  const changes = open(ctx, { async approve() { original.abort(); live = [next]; return true } })
  assert.match(await changes.call('channel.send', args, false), /disconnected/)
  assert.deepEqual(sent, [])
  assert.deepEqual(await full.call('channel.send', args), { sent: true, channel: '微信' })
  live = [{ ...next, name: 'Another', async send() { throw new Error('private-network') } }]
  assert.match((await full.search({ kind: 'capability', query: 'Another' })).items[0].id, /channel.send/)
  const error = await full.call('channel.send', { ...args, channel: 'Another' }, false)
  assert.doesNotMatch(error, /private-/)
  assert.match(error, /Do not resend/)
  assert.deepEqual(sent, ['通知我'])
})

test('release guides and templates load on demand and pass isolated plugin checks', async t => {
  const { host: { ctx }, dataDir } = await hostFor(t)
  const d = open(ctx)
  for (const entry of (await d.search({ kind: 'skill' })).items) {
    const guide = await d.read(entry.id)
    assert.doesNotMatch(guide.content, /\p{Script=Han}/u)
    assert.match(guide.content, /^---\nname: /)
    if (entry.id === 'skill:plugin-development') assert.equal(guide.sourceRoot, join(dataDir, 'plugin-dev'))
    if (entry.id === 'skill:workflow-development') {
      const example = JSON.parse(guide.content.match(/^    (\{.*\})$/m)![1])
      const { id, graph } = example.args
      const [start, end] = graph.nodes
      assert.ok(end.position.x - start.position.x >= 320)
      assert.deepEqual((await d.call('workflow.validate', { id, graph })).issues, [])
    }
  }
  for (const kind of ['reference', 'action']) {
    for (const entry of (await d.search({ kind })).items) {
      const resource = await d.read(entry.id)
      if (kind === 'reference') assert.ok(resource.content.length)
      const { navigationLabels, ...instructions } = resource
      if (entry.id !== 'reference:i18n') assert.equal(navigationLabels, undefined)
      assert.doesNotMatch(JSON.stringify(instructions), /\p{Script=Han}/u)
    }
  }
  for (const template of ['node-plugin', 'page-plugin', 'mixed-plugin']) {
    const dir = makeTempDir()
    const { files } = await d.read('template:' + template)
    for (const [file, text] of Object.entries(files)) {
      const source = String(text)
      // Only the Chinese dictionary contains translated literals.
      const code = file === 'client.js' ? source.replace(/^  zh: \{.*\},$/m, '') : source
      assert.doesNotMatch(code, /\p{Script=Han}/u)
      writeFileSync(join(dir, file), source)
    }
    assert.ok((await probePlugin(dir, 'check')).ok)
    const result = await probePlugin(dir, 'test', template === 'node-plugin' ? { node: 'my.upper', input: { text: 'hi' } } : {})
    assert.ok(result.ok, result.error)
    if (template === 'node-plugin') assert.deepEqual(result.output, { text: 'HI' })
    if (template === 'mixed-plugin') assert.deepEqual(result.routes, ['GET /api/my-greeting'])
  }
})

test('discovery explains incompatible hosts for configured and marketplace plugins and withholds install approval', async t => {
  const name = 'restricted-demo'
  const dir = makeTempDir()
  const platforms = [process.platform === 'darwin' ? 'linux-x64' : 'macos-arm64']
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1', entry: 'index.mjs', platforms }))
  writeFileSync(join(dir, 'index.mjs'), 'throw new Error("unexpected import")')
  const { host: { ctx } } = await hostFor(t, { externalPluginDirs: [dir] })
  const d = open(ctx)
  const item = (await d.search({ kind: 'plugin', query: name })).items[0]
  assert.deepEqual(item.platforms, platforms)
  assert.match(item.platformError, /当前主机/)
  assert.equal((await d.read('plugin:' + name)).platformError, item.platformError)
  assert.deepEqual((await d.read('skill:plugin-development', true, { name })).existing.platforms, platforms)
  ctx.provide('marketplaceSearch', async () => ({ markets: 1, stale: 0, unavailable: 0, matches: [{
    name: 'market-demo', repositoryId: 'flowx', revision: '1', description: 'market', platforms, platformError: item.platformError,
  }] }))
  ctx.provide('marketplaceRequestInstall', async () => assert.fail('must not request installation'))
  const market = open(ctx)
  const match = (await market.search({ kind: 'marketplace', query: 'market-demo' })).items[0]
  assert.equal(match.platformError, item.platformError)
  assert.match(await market.call('marketplace.requestInstall', { repositoryId: 'flowx', name: 'market-demo' }, false), /Search/)
})

test('plugin development reads exactly the requested live plugin and template without scanning nodes', async t => {
  const { host: { ctx } } = await hostFor(t)
  const dev = t.mock.method(development(ctx)!, 'catalog')
  const nodes = t.mock.method(ctx.nodes, 'entries')
  const d = open(ctx, { scope: 'read' })
  const key = 'skill:plugin-development'
  const basic = await d.read(key)
  assert.match(basic.hostPlatform, /^[a-z0-9]+-[a-z0-9]+$/)
  assert.match(basic.content, /platforms.*macos-arm64/)
  assert.match(basic.content, /reference:i18n.*defineMessages.*locale\/change.*translate\(source\)/)
  assert.deepEqual(basic.navigationLabels.apps, { zh: '应用', en: 'Apps' })
  assert.deepEqual(basic.navigationLabels.agent, { zh: '智能体', en: 'Agent' })
  const matches = await d.search({ kind: 'reference', query: 'i18n' })
  assert.equal(matches.items[0].id, 'reference:i18n')
  const i18n = await d.read('reference:i18n')
  assert.deepEqual(i18n.navigationLabels, basic.navigationLabels)
  for (const term of ['@flowx/client-modules/i18n', 'ctx.locale.current', 'locale/change', 't.label', 'translate(source)', 'enum values']) {
    assert.ok(i18n.content.includes(term), term)
  }
  const lifecycle = (await d.read('reference:lifecycle')).content
  assert.match(lifecycle, /4000 files and 32 MiB/)
  assert.match(lifecycle, /CI generates listings\/ and index\.jsonl/)
  assert.match(basic.content, /cache 'default'.*8 views.*'disposable'.*'pinned'/)
  assert.match(basic.content, /7 permanent pins.*4 are reserved.*share 3.*default LRU/)
  const client = await d.read('reference:client')
  for (const term of ['LRU', 'activate(', 'deactivate()', 'dispose()', 'page.pin()', 'page.setCache']) {
    assert.ok(client.content.includes(term), term)
  }
  assert.equal(basic.files, undefined)
  assert.equal(basic.existing, undefined)
  assert.equal(dev.mock.callCount(), 0)
  for (const type of ['node', 'page', 'mixed']) {
    const guide = await d.read(key, true, { name: 'new-plugin', type })
    assert.equal(guide.existing, null)
    assert.deepEqual(guide.files, (await d.read('template:' + type + '-plugin')).files)
    if (type !== 'node') assert.match(guide.files['client.js'], /cache: 'default'/)
    if (type === 'page') assert.match(guide.files['client.js'], /page\.pin\(\)[\s\S]+finally.*release\(\)/)
    assert.deepEqual(guide.operations, [])
  }
  const system = await d.read(key, true, { name: 'flowx-runtime' })
  assert.equal(system.existing.source, 'system')
  assert.equal(system.existing.sourceDir, undefined)
  assert.equal(system.files, undefined)
  assert.equal(dev.mock.callCount(), 4)
  assert.equal(nodes.mock.callCount(), 0)
  await d.read(key, false, { type: '../../page' })
  await d.read(key, false, { path: 'plugin.json' })
  await d.read('skill:workflow-development', false, { type: 'page' })
})

test('workflow skill resolves requested schemas once and distinguishes missing types from an existing graph', async t => {
  const { host: { ctx } } = await hostFor(t)
  const d = open(ctx, { scope: 'read' })
  const key = 'skill:workflow-development'
  const name = 'sample'
  const args = { name, nodes: ['human.confirm', 'node:human.confirm', 'trigger.manual', 'not-present'] }
  const spy = t.mock.method(ctx.nodes, 'entries')
  const guide = await d.read(key, true, args)
  assert.equal(guide.existing, null)
  assert.equal(spy.mock.callCount(), 1)
  assert.equal(guide.schemas.length, 3)
  assert.deepEqual(guide.schemas[0].inputSchema.required, (await d.read('node:human.confirm')).inputSchema.required)
  const brief = await d.read(key, true, { nodes: ['manual', 'foreach', 'flow.foreach', 'if', 'delay'] })
  assert.deepEqual(brief.schemas.map((s: any) => s.type), ['trigger.manual', 'flow.foreach', 'flow.if', 'delay'])
  assert.doesNotMatch(JSON.stringify(brief), /\p{Script=Han}/u)
  assert.equal(brief.schemas[2].inputSchema.properties.operator.default, 'truthy')
  assert.equal(brief.schemas[3].inputSchema.properties.durationMs.minimum, 0)
  ctx.plugin({ name: 'fixture-names', inject: ['nodes'], apply(api) {
    for (const name of ['other.if', 'other.delay']) {
      const input = api.nodes.z.object({ title: api.nodes.z.string().describe('保留原文') })
      api.nodes.register({ name, effect: 'pure', input, output: input, execute: v => v })
    }
  } })
  const ambiguous = await d.read(key, true, { nodes: ['if', 'delay', 'other.if'] })
  assert.deepEqual(ambiguous.schemas[0], { type: 'if', available: false })
  assert.equal(ambiguous.schemas[1].type, 'delay')
  assert.equal(ambiguous.schemas[2].inputSchema.properties.title.description, '保留原文')
  assert.deepEqual(guide.schemas[1].configSchema, (await d.read('trigger:trigger.manual')).configSchema)
  assert.deepEqual(guide.schemas[2], { type: 'not-present', available: false })
  assert.equal((await d.read(key)).schemas, undefined)
  await d.read(key, false, { nodes: 'flow.if' })
  await d.read(key, false, { nodes: Array(13).fill('delay') })
  const record = ctx.definitions.saveGraph({ id: name, nodes: [{ id: 'step', type: 'delay', config: { durationMs: 1 } }], edges: [] })
  assert.deepEqual((await d.read(key, true, args)).existing, { id: name, revision: record.revision })
})

test('progressive discovery follows live TAPD bindings and executes the documented single node and graph', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-tapd', 'flowx-node-js'] })
  const { ctx } = h.host
  const approvals: string[] = []
  const d = open(ctx, { async approve(title) { approvals.push(title); return true } })
  assert.match(d.session.instructions, /skill:app-usage/)
  const guide = await d.read('skill:app-usage')
  assert.ok(Buffer.byteLength(guide.content) < 2048)
  assert.equal(guide.apps[0].id, 'app:tapd')
  assert.equal(guide.apps[0].bound, false)
  assert.ok(guide.timeZone && Date.parse(guide.now))
  assert.ok(guide.operations.includes('action:run.node(type,config?)'))
  assert.match(guide.content, /actor and timestamp/)
  const app = await d.read(guide.apps[0].id)
  assert.equal(app.guide, 'skill:app-usage')
  assert.ok(app.nodes.find((n: any) => n.id === 'node:tapd.projects' && n.effect === 'idempotent'))
  assert.ok(app.nodes.find((n: any) => n.id === 'node:tapd.assign' && n.effect === 'external'))
  assert.deepEqual(app.nodes.find((n: any) => n.id === 'node:tapd.list').configKeys, ['project', 'kind', 'cursor?'])
  assert.match(app.usage, /Connect in Apps/)
  assert.doesNotMatch(JSON.stringify(app), /inputSchema|outputSchema/)
  assert.equal((await d.search({ kind: 'node', query: '按名称或编号搜索' })).items[0].id, 'node:tapd.projects')
  const args = { type: 'tapd.projects', config: { limit: 10 } }
  const invalid = JSON.parse(await d.call('run.node', args, false))
  assert.equal(invalid.issues[0].kind, 'local')
  assert.deepEqual(approvals, [])
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    const { pathname, searchParams } = new URL(url)
    const ok = (data: unknown) => Response.json({ status: 1, data })
    if (pathname === '/users/info') return ok({ nick: 'sam' })
    if (pathname === '/workspaces/get_workspace_info') return ok({ Workspace: { id: '42', name: 'Demo' } })
    assert.equal(pathname, '/bugs')
    assert.match(searchParams.get('fields')!, /fixer,resolved,resolution/)
    const bug = { workspace_id: '42', title: 'test', fixer: 'sam;', resolved: '2026-12-29 08:00:00', resolution: 'fixed' }
    return ok([{ Bug: { ...bug, id: '1' } }, { Bug: { ...bug, id: '2', fixer: 'alex;', current_owner: 'sam;' } },
      { Bug: { ...bug, id: '3', resolution: 'duplicate' } }, { Bug: { ...bug, id: '4', resolved: '2026-12-28 23:59:59' } }])
  })
  assert.ok((await h.url('/api/apps/tapd/bind', { method: 'POST', headers: { 'x-flowx-apps': '1' },
    body: { token: 'synthetic-token' } })).ok)
  const node = await d.read('node:tapd.projects')
  const connected = await d.read('app:tapd')
  assert.match(connected.usage, /action:run.node/)
  assert.equal((await open(ctx, { scope: 'read' }).read('app:tapd')).usage, undefined)
  assert.ok(Buffer.byteLength(JSON.stringify(connected)) < 2300)
  assert.equal(node.app, 'app:tapd')
  assert.equal(node.bound, true)
  assert.equal(node.invoke.id, 'action:run.node')
  assert.equal(node.inputSchema.properties.limit.maximum, 100)
  const single = await d.call('run.node', args)
  assert.equal(single.status, 'completed')
  assert.equal(single.output.total, 0)
  const example = JSON.parse(guide.content.match(/^    (\{.*\})$/m)![1])
  const result = await d.call(example.id.slice(7), example.args)
  assert.equal(result.status, 'completed')
  assert.equal(result.output.total, single.output.total)
  const stats = await d.call('run.temporary', { input: { day: '2026-12-29' }, graph: { nodes: [
    { id: 'bugs', type: 'tapd.list', config: { project: '42', kind: 'bug' } },
    { id: 'stats', type: 'js', config: { code: `const fixes = ctx.prev.items.filter(b =>
      b.resolution === "fixed" && b.fixerMatchesAccount && b.resolvedAt.startsWith(ctx.input.day))
      return { count: new Set(fixes.map(b => b.id)).size, next: ctx.prev.next }` } },
  ], edges: [{ id: 'e', from: 'bugs', to: 'stats' }] } })
  assert.deepEqual(stats.output, { count: 1, next: '' })
  assert.doesNotMatch(JSON.stringify([result, single, node, await d.read('app:tapd')]), /synthetic-token/)
  assert.deepEqual(approvals, ['运行节点', '运行临时工作流', '运行临时工作流'])
  const changed = open(ctx, { async approve() {
    const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
    assert.ok((await h.url('/api/apps/tapd/disconnect', post)).ok)
    assert.ok((await h.url('/api/apps/tapd/bind', { ...post, body: { token: 'replacement' } })).ok)
    return true
  } })
  assert.match(await changed.call('run.node', args, false), /binding changed/)
  assert.equal((await ctx.workflows.list()).length, 3)
})

test('a temporary graph counts distinct fixes for the requested person and day and retains only run history', async t => {
  const { host: { ctx }, dataDir } = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-node-js'] })
  const files = () => readdirSync(join(dataDir, 'workflows')).filter(name => name.endsWith('.flowx.json'))
  const before = files()
  let calls = 0
  ctx.plugin({ name: 'fixture-tracker', inject: ['apps'], apply(api) {
    api.apps.register({ id: 'tracker', name: 'Tracker', description: 'Bug history', category: 'test', view: 'tracker', async local() {} })
  } })
  ctx.plugin({ name: 'fixture-history', inject: ['nodes'], apply(api) {
    const { z } = api.nodes
    api.nodes.register({
      name: 'tracker.fixes', title: 'Fixes', requiresApp: 'tracker', effect: 'idempotent',
      input: z.object({ project: z.string() }), output: z.array(z.object({ id: z.string(), by: z.string(), at: z.number() })),
      execute({ project }) {
        calls++
        assert.equal(project, 'DEMO')
        return [{ id: 'a', by: 'me', at: 100 }, { id: 'a', by: 'me', at: 110 }, { id: 'b', by: 'me', at: 150 },
          { id: 'c', by: 'other', at: 120 }, { id: 'd', by: 'me', at: 99 }, { id: 'e', by: 'me', at: 200 }]
      },
    })
  } })
  const d = open(ctx, { async approve(_, detail, _signal, channel) {
    assert.match(detail, /DEMO/)
    assert.match(channel!, /tracker.fixes.*js/)
    assert.doesNotMatch(channel!, /DEMO|ctx.prev/)
    return true
  } })
  const app = await d.read('app:tracker')
  assert.equal(app.nodes[0].plugin, 'fixture-history')
  const graph = { nodes: [
    { id: 'fixes', type: 'tracker.fixes', config: { project: '{{input.project}}' } },
    { id: 'count', type: 'js', config: { code: 'const {me,start,end}=ctx.input; return {count:new Set(ctx.prev.filter(e=>e.by===me && e.at>=start && e.at<end).map(e=>e.id)).size}' } },
  ], edges: [{ id: 'next', from: 'fixes', to: 'count' }] }
  const result = await d.call('run.temporary', { graph, input: { project: 'DEMO', me: 'me', start: 100, end: 200 } })
  assert.deepEqual(result.output, { count: 2 })
  const inspect = await d.call('run.inspect', { runId: result.runId })
  assert.equal(inspect.callCount, 2)
  assert.equal(ctx.definitions.get(inspect.definitionId), undefined)
  assert.equal(ctx.definitions.instanceId(inspect.definitionId), undefined)
  assert.deepEqual(ctx.definitions.list(), [])
  assert.deepEqual(files(), before)
  const revision = await d.call('workflow.get', { id: inspect.definitionId, revision: inspect.revision })
  assert.deepEqual(revision.graph, graph)
  assert.equal(calls, 1)
})

test('one-off runs enforce scope, graph checks, approval and live registrations before starting', async t => {
  const { host: { ctx } } = await hostFor(t)
  const args = { type: 'delay', config: { durationMs: 1 } }
  const read = open(ctx, { scope: 'read' })
  assert.equal((await read.read('node:delay')).invoke, undefined)
  await read.call('run.node', args, false)
  await read.read('action:run.temporary', false)
  const d = open(ctx)
  await d.call('run.node', { type: 'delay', config: { durationMs: -1 } }, false)
  await d.call('run.node', { type: 'missing' }, false)
  await d.call('run.temporary', { graph: { nodes: [{ id: 'a', ...args }, { id: 'b', ...args }], edges: [] } }, false)
  assert.match(await d.call('run.node', { type: 'trigger.manual' }, false), /trigger/)
  assert.match(await open(ctx, { approve: async () => false }).call('run.node', args, false), /declined/)
  let dispose!: () => void
  ctx.plugin({ name: 'fixture-removed', inject: ['nodes'], apply(api) {
    const schema = api.nodes.z.object({})
    dispose = api.nodes.register({ name: 'removed', input: schema, output: schema, effect: 'pure', execute: v => v })
  } })
  const changing = open(ctx, { async approve() { dispose(); return true } })
  assert.match(await changing.call('run.node', { type: 'removed' }, false), /changed/)
  assert.deepEqual(await ctx.workflows.list(), [])
})

test('run approvals do not authorize replaced child workflows, including nested and dynamic calls', async t => {
  const { host: { ctx } } = await hostFor(t)
  const leaf = { id: 'leaf', nodes: [{ id: 'step', type: 'delay', config: { durationMs: 1 } }], edges: [] }
  ctx.definitions.saveGraph(leaf)
  const call = (definitionId: string) => ({ type: 'workflow.call', config: { definitionId } })
  ctx.definitions.saveGraph({ id: 'middle', nodes: [{ id: 'step', ...call('leaf') }], edges: [] })
  const replace = open(ctx, { async approve() {
    ctx.definitions.deleteGraph('leaf')
    ctx.definitions.saveGraph(leaf)
    return true
  } })
  assert.match(await replace.call('run.node', call('middle'), false), /changed/)
  assert.match(await replace.call('run.start', { id: 'middle' }, false), /changed/)
  const edit = open(ctx, { async approve() {
    ctx.definitions.saveGraph({ ...leaf, nodes: [{ id: 'step', type: 'delay', config: { durationMs: 2 } }] })
    return true
  } })
  const graph = { nodes: [{ id: 'step', ...call('{{input.target}}') }], edges: [] }
  assert.match(await edit.call('run.temporary', { graph, input: { target: 'leaf' } }, false), /changed/)
  assert.deepEqual(await ctx.workflows.list(), [])
  const stable = open(ctx, { async approve() {
    ctx.definitions.saveGraph({ ...leaf, id: 'unrelated' })
    return true
  } })
  assert.equal((await stable.call('run.node', call('middle'))).status, 'completed')
})

test('a waiting one-off node resumes from its archived revision after restart without publishing a workflow', async t => {
  const dataDir = makeTempDir('discovery-restart-')
  const { host } = await startExampleHost({ dataDir })
  const started = await open(host.ctx, { approval: 'provider' }).call('run.node',
    { type: 'human.confirm', config: { question: 'Continue?' } }).finally(() => host.stop())
  assert.equal(started.status, 'waiting')
  assert.deepEqual(started.next, { id: 'action:run.inspect', args: { runId: started.runId } })
  const { host: { ctx } } = await hostFor(t, { dataDir })
  const d = open(ctx, { approval: 'provider' })
  const { runId } = started
  const { wait } = await d.call('run.inspect', { runId })
  await d.call('run.resume', { runId, waitId: wait.waitId, input: true })
  await ctx.workflows.waitForIdle()
  const result = await d.call('run.inspect', { runId })
  assert.equal(result.status, 'completed')
  assert.equal(result.output, true)
  assert.equal(result.callCount, 1)
  assert.deepEqual(ctx.definitions.list(), [])
})

test('large one-off outputs can be read in redacted pages without executing twice', async t => {
  const { host: { ctx } } = await hostFor(t)
  const data = '查询结果'.repeat(5000)
  ctx.plugin({ name: 'fixture-large', inject: ['nodes'], apply(api) {
    const { z } = api.nodes
    api.nodes.register({ name: 'large', input: z.object({}), output: z.object({ data: z.string(), password: z.string() }),
      effect: 'pure', execute: () => ({ data, password: 'hidden-value' }) })
  } })
  const d = open(ctx, { approval: 'provider' })
  const { output, runId } = await d.call('run.node', { type: 'large' })
  assert.equal(output.truncated, true)
  assert.ok(output.preview.length <= 384)
  assert.deepEqual(output.next, { id: 'action:run.inspect', args: { runId, outputOffset: 0 } })
  assert.deepEqual((await d.call('run.inspect', { runId })).output.next, output.next)
  const first = await d.call(output.next.id.slice(7), output.next.args)
  const last = await d.call('run.inspect', { runId, outputOffset: first.nextOutputOffset })
  assert.equal(last.nextOutputOffset, undefined)
  assert.doesNotMatch(first.json + last.json, /hidden-value/)
  assert.equal(JSON.parse(first.json + last.json).data, data)
  assert.equal((await ctx.workflows.list()).length, 1)
})

test('workflow save and run validates first, asks twice and returns the actual result without replaying the graph', async t => {
  const { host: { ctx } } = await hostFor(t)
  const id = 'quick'
  const graph = { nodes: [{ id: 'wait', type: 'delay', config: { durationMs: -1 } }], edges: [] }
  const approvals: string[] = []
  const d = open(ctx, { async approve(title) { approvals.push(title); return true } })
  const args = { id, graph, run: { input: { ms: 2 } } }
  const invalid = JSON.parse(await d.call('workflow.create', args, false))
  assert.equal(invalid.saved, false)
  assert.equal(invalid.issues[0].field, 'durationMs')
  assert.doesNotMatch(invalid.issues[0].message, /\p{Script=Han}/u)
  assert.match(invalid.issues[0].message, /durationMs.*0/)
  await d.call('workflow.create', { id, graph: { nodes: [], edges: [] }, verify: true }, false)
  await d.call('workflow.create', { ...args, run: true }, false)
  await d.call('workflow.create', { ...args, run: { extra: true } }, false)
  await d.call('workflow.create', { ...args, verify: false }, false)
  await open(ctx, { scope: 'read' }).call('workflow.create', args, false)
  assert.deepEqual(approvals, [])
  assert.equal(ctx.definitions.get(id), undefined)
  graph.nodes[0].config.durationMs = 1
  const created = await d.call('workflow.create', args)
  assert.deepEqual(approvals.splice(0), ['创建工作流', '运行工作流'])
  assert.equal(created.run.status, 'completed')
  assert.deepEqual(created.run.output, { durationMs: 1 })
  const view = await ctx.workflows.get(created.run.runId)
  assert.equal(view?.revision, created.revision)
  assert.deepEqual(view?.input, args.run.input)
  const overview = await d.call('run.inspect', { runId: created.run.runId })
  assert.equal(overview.steps.total, view?.callCount)
  assert.equal(overview.steps.items[0].type, 'step/completed')
  const trace = await d.call('run.inspect', { runId: created.run.runId, callIndex: 1 })
  assert.deepEqual(trace.events.items.map((item: { type: string }) => item.type), ['step/started', 'step/completed'])
  assert.deepEqual(trace.events.items[0].input, { durationMs: 1 })
  assert.deepEqual(trace.events.items[1].output, created.run.output)
  graph.nodes[0].config.durationMs = 2
  await d.call('workflow.update', { ...args, revision: 'stale' }, false)
  const updated = await d.call('workflow.update', { ...args, revision: created.revision })
  assert.deepEqual(updated.run.output, { durationMs: 2 })
  assert.deepEqual(approvals.splice(0), ['更新工作流', '运行工作流'])
  await d.call('workflow.update', { id, graph, verify: true, revision: updated.revision })
  assert.deepEqual(approvals, ['更新工作流'])
  assert.equal((await ctx.workflows.list()).length, 2)
})

test('a failed trial returns the saved revision, run ID and error without reporting success', async t => {
  const { host: { ctx } } = await hostFor(t)
  const graph = { nodes: [{ id: 'step', type: 'delay', config: { durationMs: '{{input.ms}}' } }], edges: [] }
  const d = open(ctx, { async approve() { return true } })
  const result = JSON.parse(await d.call('workflow.create', { id: 'trial', graph, run: { input: {} } }, false))
  assert.equal(result.ok, false)
  assert.equal(result.saved, true)
  assert.equal(result.revision, ctx.definitions.get('trial')!.revision)
  assert.equal(result.run.status, 'failed')
  assert.match(result.run.error.message, /input.ms/)
  assert.equal((await ctx.workflows.get(result.run.runId))?.status, 'failed')
})

test('a saved graph survives refused execution, a revision race or a suspended run', async t => {
  const { host: { ctx } } = await hostFor(t)
  const graph = { nodes: [{ id: 'step', type: 'human.confirm', config: { question: 'continue?' } }], edges: [] }
  for (const id of ['declined', 'changed', 'waiting']) {
    const d = open(ctx, { async approve(title) {
      if (title === '运行工作流') {
        if (id === 'declined') return false
        if (id === 'changed') ctx.definitions.saveGraph({ id, ...graph, title: 'edited' })
      }
      return true
    } })
    const raw = await d.call('workflow.create', { id, graph, run: {} }, id === 'waiting')
    const saved = typeof raw === 'string' ? JSON.parse(raw) : raw
    assert.ok(ctx.definitions.get(id))
    assert.equal(saved.saved, true)
    if (id === 'waiting') {
      assert.equal(saved.run.status, 'waiting')
      assert.equal((await ctx.workflows.get(saved.run.runId))?.status, 'waiting')
    } else {
      assert.equal(saved.run.status, 'not_started')
      assert.equal((await ctx.workflows.list()).length, 0)
    }
  }
})

test('node publication compares the probe output before approval and reports the live owner', async t => {
  const { host: { ctx }, dataDir } = await hostFor(t, { enabledPlugins: null })
  const approvals: string[] = []
  const d = open(ctx, { approval: 'provider', async approve(title) { approvals.push(title); return true } })
  const name = 'my-upper'
  const node = 'my.upper'
  const guide = () => d.read('skill:plugin-development', true, { name, node, type: 'node' })
  const first = await guide()
  assert.equal(first.existingNode, null)
  const dir = join(dataDir, 'plugin-dev', name)
  mkdirSync(dir, { recursive: true })
  for (const [file, content] of Object.entries(first.files)) writeFileSync(join(dir, file), String(content))
  const args = { name, verify: true, node, input: { text: 'hello' }, expected: { text: 'HELLO' } }
  await d.call('plugin.install', { ...args, verify: false }, false)
  await d.call('plugin.install', { name, verify: true, node, input: args.input }, false)
  await d.call('plugin.install', { name, verify: true, expected: args.expected }, false)
  await open(ctx, { scope: 'read' }).call('plugin.install', args, false)
  assert.deepEqual(approvals, [])
  const mismatch = JSON.parse(await d.call('plugin.install', { ...args, expected: {} }, false))
  assert.equal(mismatch.phase, 'compare')
  assert.deepEqual(mismatch.output, args.expected)
  assert.deepEqual(approvals.splice(0), ['测试插件'])
  assert.equal((await guide()).existing, null)
  assert.equal(ctx.nodes.entry(node), undefined)
  const result = await d.call('plugin.install', args)
  assert.deepEqual(approvals.splice(0), ['测试插件', '安装插件'])
  assert.equal(result.nodeRegistered, true)
  assert.deepEqual(result.output, args.expected)
  assert.deepEqual((await guide()).existingNode, { name: node, plugin: name, available: true })
  await d.call('plugin.reload', { ...args, input: { text: 42 } }, false)
  assert.deepEqual(approvals.splice(0), ['测试插件'])
  assert.equal(ctx.nodes.entry(node)?.plugin, name)
  assert.equal((await d.call('plugin.reload', args)).nodeRegistered, true)
  assert.deepEqual(approvals, ['测试插件', '更新插件'])
})

test('verified page publication reviews the same snapshot twice and returns live registration', async t => {
  const { host: { ctx }, dataDir, url } = await hostFor(t, { enabledPlugins: null })
  const name = 'fixture-page'
  const dir = join(dataDir, 'plugin-dev', name)
  const client = join(dir, 'client.js')
  const valid = 'export function apply() {}'
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1', client: './client.js' }))
  const approvals: string[] = []
  let reject = ''
  const d = open(ctx, { approval: 'provider', async approve(title) {
    approvals.push(title)
    if (title === '测试插件') writeFileSync(client, 'export function changed(')
    return title !== reject
  } })
  const args = { name, verify: true }
  const guide = () => d.read('skill:plugin-development', true, { name, type: 'page' })
  assert.equal((await guide()).existing, null)
  assert.equal((await d.read('action:plugin.install')).inputSchema.properties.verify.type, 'boolean')
  writeFileSync(client, 'export function broken(')
  await d.call('plugin.install', args, false)
  await d.call('plugin.install', { name, verify: 'true' }, false)
  await open(ctx, { scope: 'read' }).call('plugin.install', args, false)
  assert.deepEqual(approvals, [])
  for (reject of ['测试插件', '安装插件', '']) {
    writeFileSync(client, valid)
    const result = await d.call('plugin.install', args, !reject)
    assert.deepEqual(approvals.splice(0), reject === '测试插件' ? ['测试插件'] : ['测试插件', '安装插件'])
    if (reject) assert.equal((await guide()).existing, null)
    else assert.deepEqual(result, { ok: true, plugin: name, active: true, restartRequired: false,
      checked: true, tested: true, clientRegistered: true })
  }
  assert.equal((await guide()).existing.sourceDir, dir)
  const page = async () => (await url('/flowx/client/' + name + '.js')).text()
  assert.equal(await page(), valid)
  await d.call('plugin.reload', args, false)
  assert.equal(await page(), valid)
  writeFileSync(client, valid + '\n// second')
  assert.equal((await d.call('plugin.reload', args)).clientRegistered, true)
  assert.deepEqual(approvals, ['测试插件', '更新插件'])
  assert.equal(await page(), valid + '\n// second')
})

test('a failed isolated plugin test cannot reach the installation prompt', async t => {
  const { host: { ctx }, dataDir } = await hostFor(t, { enabledPlugins: null })
  const name = 'fixture-failing'
  const dir = join(dataDir, 'plugin-dev', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1', entry: './index.mjs', hotReload: true }))
  writeFileSync(join(dir, 'index.mjs'), "export function apply() { throw new Error('broken plugin') }")
  const approvals: string[] = []
  const d = open(ctx, { async approve(title) { approvals.push(title); return true } })
  assert.match(await d.call('plugin.install', { name, verify: true }, false), /broken plugin/)
  assert.deepEqual(approvals, ['测试插件'])
  await d.read('plugin:' + name, false)
})

test('no host private state, raw trigger config or credentials in directory, graph or error results', async t => {
  const { host: { ctx } } = await hostFor(t, { plugins: { 'trigger-webhook': { hooks: [
    { id: 'test-hook', definitionId: 'example', secret: 'private-secret', input: { value: 'private-input' } },
  ] } } })
  const d = open(ctx)
  ctx.plugin({ name: 'sample', inject: ['nodes'], apply(api) {
    const z = api.nodes.z
    api.nodes.register({ name: 'sample.node', input: z.object({ apiKey: z.string().default('private-key') }),
      output: z.string(), effect: 'pure', help: 'Bearer private-help', execute() { return '' } })
  } }, { credentials: 'private-config' })
  ctx.definitions.saveGraph({ id: 'example', nodes: [{ id: 'step', type: 'sample.node', config: {
    password: 'private-password', apiKey: 'private-token', nested: { secret: 'private-more' },
    url: 'https://test.invalid/?token=private-query',
    pem: '-----BEGIN PRIVATE KEY-----\nprivate-content\n-----END PRIVATE KEY-----',
  } }], edges: [] })
  const graph = await d.call('workflow.get', { id: 'example' })
  const publicInfo = [await d.search(), await d.read('node:sample.node'), await d.read('plugin:trigger-webhook'),
    await d.read('trigger:external/webhook.test-hook'), graph, await d.call('workflow.get', { 'Bearer private-error': 1 }, false)]
  assert.doesNotMatch(JSON.stringify(publicInfo), /private-/)
  await d.call('workflow.update', { id: graph.id, graph: graph.graph, revision: graph.revision }, false)
  const fail = () => { throw new Error('private-host-settings') }
  t.mock.method(ctx.definitions as Required<typeof ctx.definitions>, 'catalog', fail)
  t.mock.method(ctx.runStore as Required<typeof ctx.runStore>, 'recentRuns', fail)
  t.mock.method(development(ctx)!, 'catalog', fail)
  for (const key of ['runs', 'workflows', 'plugin:flowx-runtime']) assert.doesNotMatch(await d.read(key, false), /private-/)
  assert.doesNotMatch(await d.call('run.recent', {}, false), /private-/)
})

test('an MCP-capable provider can still chat with discovery disabled', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  assert.equal(h.host.ctx.discovery, undefined)
  let received = false
  h.host.ctx.plugin({ name: 'plain-provider', inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id: 'plain', name: 'plain', supportsMcp: true, modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }],
      async models() { return [] },
      async run(input) {
        assert.equal(input.mcp, undefined)
        assert.equal(input.tools, undefined)
        received = input.text === '你好'
      },
    })
  } })
  const [project] = (await (await h.url('/api/agent')).json()).projects
  const response = await h.url('/api/agent/turns', { method: 'POST', headers: { 'x-flowx-agent': '1' },
    body: { project: project.id, provider: 'plain', text: '你好' } })
  assert.equal(response.status, 200)
  for (let i = 0; i < 100 && !received; i++) await sleep(5)
  assert.ok(received)
})

test('a non-MCP provider consumes the same tools in process, with no access after its turn', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  let session: DiscoverySession | undefined
  let result: string | undefined
  h.host.ctx.plugin({ name: 'native-provider', inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id: 'native', name: 'native', supportsTools: true, modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }],
      async models() { return [] },
      async run(input) {
        assert.equal(input.mcp, undefined)
        assert.equal(input.text, '插件开发')
        session = input.tools!
        const guide = await session.tools[1].execute({ id: 'skill:plugin-development' })
        result = JSON.parse(guide.text).content
      },
    })
  } })
  const [project] = (await (await h.url('/api/agent')).json()).projects
  const response = await h.url('/api/agent/turns', { method: 'POST', headers: { 'x-flowx-agent': '1' },
    body: { project: project.id, provider: 'native', text: '插件开发' } })
  assert.equal(response.status, 200)
  for (let i = 0; i < 100 && !session?.signal.aborted; i++) await sleep(5)
  assert.match(result!, /ctx.storage/)
  assert.match(result!, /reference:i18n/)
  assert.equal((await session!.tools[1].execute({ id: 'node:delay' })).success, false)
})
