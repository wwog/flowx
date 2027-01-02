import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { expectFields, expectLength } from './assertions.ts'
import { actionCatalog } from './agent-helpers.ts'
import type { Context } from '@flowx/kernel'
import { withRuntimeMcp } from '../packages/agent/src/mcp.ts'
import type { TurnSink } from '../packages/agent/src/provider.ts'
import { makeTempDir, waitFor } from './helpers.ts'
import { BASE_ENABLED, expectStatus, hostFor } from './host-helpers.ts'

function management(ctx: Context, sink: TurnSink) {
  return ctx.discovery!.session({ scope: 'manage', signal: sink.signal,
    approve: async (title, detail, signal) => (await sink.ask({ title, detail }, signal)).accept })
}

const settings = () => ({ enabledPlugins: [...BASE_ENABLED, 'flowx-agent'], workflowDir: makeTempDir() })
const id = 'agent-demo'
const graph = {
  nodes: [
    { id: 'timer', type: 'trigger.schedule', config: { cron: '0 * * * *' } },
    { id: 'ask', type: 'human.confirm', config: { question: '{{input.question}}' } },
  ],
  edges: [{ id: 'link', from: 'timer', to: 'ask' }],
}

test('MCP edits and debugs real workflows, binds approval to a revision and preserves historical graphs', async t => {
  const h = await hostFor(t, settings())
  const ctx = h.ctx
  const controller = new AbortController()
  const approvals: string[] = []
  let accept = true
  let onAsk = () => {}
  const sink: TurnSink = {
    signal: controller.signal, session() {}, item() {},
    async ask(request) {
      assert.equal(request.session, undefined)
      approvals.push(request.detail)
      onAsk()
      return { accept, answers: {} }
    },
  }
  const session = management(ctx, sink)
  await withRuntimeMcp(session, async server => {
    const call = async (name: string, action: string, args: object, error = false) => {
      const res = await fetch(server.url, {
        method: 'POST', headers: { ...server.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: name === 'read' ? { name: 'flowx_read', arguments: { id: action } }
            : { name: 'flowx_call', arguments: { id: 'action:' + name + '.' + action, args } } }),
      })
      assert.equal(res.status, 200)
      const { result } = await res.json()
      assert.equal(result.isError, error, result.content[0].text)
      return error ? result.content[0].text : JSON.parse(result.content[0].text)
    }
    const edit = (action: string, args = {}, error = false) => call('workflow', action, { id, ...args }, error)
    const run = (action: string, args: object, error = false) => call('run', action, args, error)
    const node = await call('read', 'node:human.confirm', {})
    expectFields(node, { builtin: true, plugin: 'flowx-node-human' })
    assert.deepEqual(node.inputSchema.required, ['question'])
    const bad = { ...graph, edges: [...graph.edges, { ...graph.edges[0], id: 'duplicate' }] }
    await edit('create', { graph: bad }, true)
    expectLength(approvals, 0)
    assert.ok((await edit('validate', { graph: { nodes: [], edges: [] } })).incompleteReason)
    accept = false
    await edit('create', { graph }, true)
    assert.equal(ctx.definitions.get(id), undefined)
    accept = true
    const created = await edit('create', { graph, title: 'demo' })
    const { revision } = created
    assert.match(approvals.at(-1)!, /将关闭自动触发/)
    assert.equal(created.triggersEnabled, false)
    await edit('create', { graph }, true)
    assert.deepEqual((await edit('get')).graph, graph)
    await edit('triggers', { revision, enabled: true })
    const start = async (input: object) => {
      const { runId } = await run('start', { id, input })
      await ctx.workflows.waitForIdle()
      return runId
    }
    const failed = await start({})
    const failure = await run('inspect', { runId: failed })
    assert.equal(failure.status, 'failed')
    assert.match(failure.error.message, /input.question/)
    await run('retry', { runId: failed }, true)
    const runId = await start({ question: 'proceed?' })
    assert.equal((await run('recent', { id, limit: 1 }))[0].runId, runId)
    const waiting = await run('inspect', { runId })
    assert.equal(waiting.status, 'waiting')
    const callIndex = waiting.steps.items[0].callIndex
    const details = await run('inspect', { runId, callIndex })
    assert.equal(details.events.items[0].input.question, 'proceed?')
    assert.equal(details.events.items[0].graph.nodeId, 'ask')
    await run('resume', { runId, waitId: waiting.wait.waitId, input: false })
    await ctx.workflows.waitForIdle()
    assert.equal((await run('inspect', { runId })).output, false)
    const active = await start({ question: 'cancel me' })
    const next = structuredClone(graph)
    next.nodes[1]!.config.question = 'updated'
    accept = false
    await edit('update', { revision, graph: next }, true)
    assert.equal((await ctx.workflows.get(active))?.status, 'waiting')
    assert.equal(ctx.definitions.triggersEnabled(id), true)
    accept = true
    const saved = await edit('update', { revision, graph: next })
    assert.ok(approvals.at(-1)!.includes(active))
    expectFields(saved, { triggersEnabled: false, title: 'demo' })
    assert.equal((await ctx.workflows.get(active))?.status, 'cancelled')
    await edit('delete', { revision }, true)
    const another = await start({})
    await run('cancel', { runId: another })
    assert.equal((await ctx.workflows.get(another))?.status, 'cancelled')
    onAsk = () => {
      const record = ctx.definitions.get(id)!
      const original = ctx.definitions.load(record)
      ctx.definitions.deleteGraph(id)
      ctx.definitions.saveGraph({ id, title: record.title, ...original.graph }, { disableTriggers: true })
    }
    await edit('delete', { revision: saved.revision }, true)
    assert.equal(ctx.definitions.get(id)?.revision, saved.revision)
    onAsk = () => ctx.definitions.setDisplayTitle(id, 'concurrent')
    await edit('delete', { revision: saved.revision }, true)
    assert.equal(ctx.definitions.get(id)?.title, 'concurrent')
    onAsk = () => {}
    await edit('delete', { revision: saved.revision })
    assert.equal(ctx.definitions.get(id), undefined)
    assert.deepEqual((await edit('get', { revision })).graph, graph)
  })
})

test('an auto mode name alone cannot skip Flowx approval without provider review', async t => {
  const { ctx } = await hostFor(t, settings())
  const sink: TurnSink = {
    signal: new AbortController().signal, session() {}, item() {},
    async ask() { return { accept: false, answers: {} } },
  }
  const edit = management(ctx, sink).tools[2]
  const result = await edit.execute({ id: 'action:workflow.create', args: { id, graph } }, sink.signal)
  assert.equal(result.success, false)
  assert.match(result.text, /User declined/)
  assert.equal(ctx.definitions.get(id), undefined)
})

test('read-only MCP rejects writes and workflow-origin turns retain only the two bounded summaries', async t => {
  const h = await hostFor(t, settings())
  const ctx = h.ctx
  const signal = new AbortController().signal
  const { tools } = ctx.discovery!.session({ scope: 'read', signal, async approve() { assert.fail('unexpected approval') } })
  assert.deepEqual(tools.map(tool => tool.name), ['flowx_search', 'flowx_read', 'flowx_call'])
  assert.ok(tools.every(t => t.readOnly))
  for (const op of ['workflow.create', 'run.start', 'plugin.install']) {
    assert.equal((await tools[2].execute({ id: 'action:' + op, args: { id, graph } })).success, false)
    assert.equal((await tools[1].execute({ id: 'action:' + op })).success, false)
  }
  ctx.plugin({
    name: 'mcp-fixture', inject: ['agents'],
    apply(api) {
      api.agents.register({
        id: 'fixture', name: 'fixture', supportsMcp: true, modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }],
        async models() { return [] },
        async run(prompt) {
          assert.deepEqual(Object.keys(prompt.mcp!.labels), ['flowx_read'])
        },
      })
    },
  })
  const project = (await h.json('/api/agent')).projects[0].id
  await ctx.agents.call({ project, provider: 'fixture', text: '/创建插件', strategy: 'new' },
    { runId: 'parent', callIndex: 1 }, signal)
})

test('linked chats use the same permission-scoped development tools as the default project', async t => {
  const config = settings()
  config.enabledPlugins.push('flowx-schedule')
  const { ctx, url, dataDir } = await hostFor(t, config)
  const provider = 'linked-development'
  const name = 'my-upper'
  const node = 'my.upper'
  const workflow = { id, description: 'keep-this-local', verify: true, graph: {
    nodes: [
      { id: 'timer', type: 'trigger.schedule', config: { cron: '30 8 * * *', timezone: 'Asia/Shanghai' } },
      { id: 'step', type: 'delay', config: { durationMs: 2 } },
    ],
    edges: [{ id: 'link', from: 'timer', to: 'step' }],
  } }
  const plugin = { name, node, input: { text: 'Flowx' } }
  ctx.plugin({ name: provider, inject: ['agents', 'discovery', 'nodes'], apply(api) {
    api.discovery!.register({ name: 'extra', description: 'Live extension',
      operation: { input: api.nodes.z.object({}), async execute() { return true } } })
    api.agents.register({ id: provider, name: provider, supportsTools: true, defaultChatMode: 'auto',
      modes: (['ask', 'auto', 'full-access'] as const).map(policy => ({
        id: policy, name: policy, policy, confirmation: policy === 'full-access' ? 'Confirm' : undefined,
      })), async models() { return [] },
      async run(input, sink) {
        const { tools, instructions } = input.tools!
        const [search, read, call] = tools
        const project = ctx.discovery!.session({ scope: 'manage', signal: sink.signal,
          async approve() { assert.fail('reference session only reads') } })
        const lines = instructions.split('\n')
        assert.match(lines.pop()!, /Personal Agent.*delegate complex work via action:agent\.goal/)
        assert.equal(lines.join('\n'), project.instructions)
        assert.doesNotMatch(project.instructions, /action:agent\.goal/)
        assert.match(call.description, /action:agent.dispatch/)
        assert.match(call.description, /final acceptance ONLY in verify, never in steps/)
        assert.doesNotMatch(project.tools[2].description, /action:agent.dispatch/)
        assert.deepEqual(JSON.stringify(tools.slice(0, 2)), JSON.stringify(project.tools.slice(0, 2)))
        const catalog = await actionCatalog(search)
        assert.deepEqual(catalog.filter(a => !a.id.startsWith('action:agent.')), await actionCatalog(project.tools[0]))
        for (const action of ['workflow.create', 'workflow.triggers', 'run.start', 'plugin.install', provider + '/extra',
          'workflow.get', 'run.inspect', 'workflow.validate', 'agent.summary', 'agent.schedule', 'agent.memories']) {
          assert.ok(catalog.some(item => item.id === 'action:' + action), action)
        }
        const guide = { id: 'skill:plugin-development', args: { name, node, type: 'node' } }
        const pluginGuide = await read.execute(guide)
        assert.deepEqual(pluginGuide, await project.tools[1].execute(guide))
        const { sourceRoot, files } = JSON.parse(pluginGuide.text)
        assert.equal(sourceRoot, join(dataDir, 'plugin-dev'))
        const workflowGuide = { id: 'skill:workflow-development', args: { name: id, nodes: ['trigger.schedule', 'delay'] } }
        const guideResult = await read.execute(workflowGuide)
        assert.deepEqual(guideResult, await project.tools[1].execute(workflowGuide))
        const { operations } = JSON.parse(guideResult.text)
        for (const action of ['workflow.create', 'workflow.triggers']) {
          assert.ok(operations.some((s: string) => s.startsWith('action:' + action + '(')))
        }
        const create = { id: 'action:workflow.create', args: workflow }
        const test = { id: 'action:plugin.test', args: plugin }
        if (input.text === 'save') {
          const result = await call.execute(create)
          assert.equal(result.success, true, result.text)
          const { revision, triggersEnabled } = JSON.parse(result.text)
          assert.equal(triggersEnabled, false)
          const enabled = await call.execute({ id: 'action:workflow.triggers', args: { id, revision, enabled: true } })
          assert.equal(enabled.success, true, enabled.text)
          assert.equal(JSON.parse(enabled.text).triggersEnabled, true)
        } else if (input.text === 'test') {
          const dir = join(sourceRoot, name)
          mkdirSync(dir, { recursive: true })
          for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), String(source))
          const result = await call.execute(test)
          assert.equal(result.success, true, result.text)
          assert.deepEqual(JSON.parse(result.text).output, { text: 'FLOWX' })
        }
        sink.item({ type: 'message', id: 'final', text: 'ok' })
      },
    })
  } })
  const post = async (path: string, body: object) => {
    const res = await expectStatus(url('/api/agent' + path, { method: 'POST', headers: { 'x-flowx-agent': '1' }, body }), 200)
    return res.json()
  }
  const project = (await post('/projects', { cwd: makeTempDir() })).id
  const route = ctx.agents.prepareChannel({ name: '微信', title: '微信', provider, project })()
  const sent: string[] = []
  const channel = ctx.agents.attachChannel(route, new AbortController().signal, { async send(text) { sent.push(text) } })
  const chat = channel.chat
  const path = '/chats/' + chat
  for (const [mode, previous, text, ...expected] of [
    ['auto', '', 'save', '创建工作流', '开启自动触发'], ['ask', 'auto', 'test', '测试插件'],
    ['full-access', 'ask', 'inspect-all'], ['auto', 'full-access', 'again'],
  ]) {
    if (previous) await post(path + '/mode', { previous, mode, confirmed: mode === 'full-access' })
    sent.length = 0
    const done = channel.receive({ id: text, text })
    for (const [i, title] of expected.entries()) {
      await waitFor(() => sent[i])
      assert.ok(sent[i].includes(title) && sent[i].includes(text === 'save' ? id : name), sent[i])
      assert.doesNotMatch(sent[i], /keep-this-local|plugin-dev|durationMs|允许此次对话/)
      await channel.receive({ id: text + '-confirm-' + i, text: '允许' })
    }
    await done
    const turn = (await (await url('/api/agent' + path)).json()).turns.at(-1)
    assert.equal(turn.status, 'completed', turn.error)
    assert.equal(sent.at(-1), 'ok')
    assert.ok(ctx.definitions.get(id))
    assert.equal(ctx.definitions.triggersEnabled(id), true)
  }
})

test('an interrupted approval cannot write, and invalid graph checks never read run journals', async t => {
  const h = await hostFor(t, settings())
  const ctx = h.ctx
  const controller = new AbortController()
  const signal = controller.signal
  const tool = management(ctx, {
    signal, session() {}, item() {},
    async ask() {
      controller.abort()
      return { accept: true, answers: {} }
    },
  }).tools[2]
  const create = await tool!.execute({ id: 'action:workflow.create', args: { id, graph } }, signal)
  assert.equal(create.success, false)
  assert.equal(ctx.definitions.get(id), undefined)
  ctx.definitions.saveGraph({ id, ...graph })
  const reads = t.mock.method(ctx.workflows, 'listSummaries')
  const other = new AbortController().signal
  const read = ctx.discovery!.session({ scope: 'read', signal: other, async approve() { return false } })
  const result = await read.tools[2].execute({ id: 'action:workflow.validate', args: { id, graph: {
    nodes: [{ id: 'step', type: 'plugin.missing' }], edges: [],
  } } }, other)
  assert.deepEqual(JSON.parse(result.text).missingNodes, ['plugin.missing'])
  assert.equal(reads.mock.callCount(), 0)
})
