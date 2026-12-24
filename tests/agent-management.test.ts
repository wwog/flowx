import assert from 'node:assert/strict'
import test from 'node:test'
import { managementTools } from '../packages/agent/src/management.ts'
import { withRuntimeMcp } from '../packages/agent/src/mcp.ts'
import type { TurnSink } from '../packages/agent/src/provider.ts'
import { makeTempDir } from './helpers.ts'
import { BASE_ENABLED, hostFor } from './host-helpers.ts'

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
  const ctx = h.host.ctx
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
  const tools = managementTools(ctx, { mode: 'ask', text: '创建并调试工作流' }, sink)
  await withRuntimeMcp(tools, controller.signal, async server => {
    const call = async (name: string, action: string, args: object, error = false) => {
      const res = await fetch(server.url, {
        method: 'POST', headers: { ...server.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'flowx_' + name, arguments: { action, ...args } } }),
      })
      assert.equal(res.status, 200)
      const { result } = await res.json()
      assert.equal(result.isError, error, result.content[0].text)
      return error ? result.content[0].text : JSON.parse(result.content[0].text)
    }
    const edit = (action: string, args = {}, error = false) => call('workflow', action, { id, ...args }, error)
    const run = (action: string, args: object, error = false) => call('run', action, args, error)
    const node = await call('workflow', 'nodes', { node: 'human.confirm' })
    assert.equal(node.builtin, true)
    assert.equal(node.plugin, 'flowx-node-human')
    assert.deepEqual(node.inputSchema.required, ['question'])
    const bad = { ...graph, edges: [...graph.edges, { ...graph.edges[0], id: 'duplicate' }] }
    await edit('create', { graph: bad }, true)
    assert.equal(approvals.length, 0)
    assert.ok((await edit('validate', { graph: { nodes: [], edges: [] } })).incompleteReason)
    accept = false
    await edit('create', { graph }, true)
    assert.equal(ctx.definitions.get(id), undefined)
    accept = true
    const created = await edit('create', { graph, title: 'demo' })
    const { revision } = created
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
    assert.equal(saved.triggersEnabled, false)
    assert.equal(saved.title, 'demo')
    assert.equal((await ctx.workflows.get(active))?.status, 'cancelled')
    await edit('delete', { revision }, true)
    const another = await start({})
    await run('cancel', { runId: another })
    assert.equal((await ctx.workflows.get(another))?.status, 'cancelled')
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
  const { host: { ctx } } = await hostFor(t, settings())
  const sink: TurnSink = {
    signal: new AbortController().signal, session() {}, item() {},
    async ask() { return { accept: false, answers: {} } },
  }
  const [edit] = managementTools(ctx, { mode: 'auto', text: '创建早报' }, sink)
  const result = await edit.execute({ action: 'create', id, graph }, sink.signal)
  assert.equal(result.success, false)
  assert.match(result.text, /未批准/)
  assert.equal(ctx.definitions.get(id), undefined)
})

test('read-only MCP rejects writes and workflow-origin turns retain only the two bounded summaries', async t => {
  const h = await hostFor(t, settings())
  const ctx = h.host.ctx
  const signal = new AbortController().signal
  const tools = managementTools(ctx, { mode: 'read-only', text: '/创建插件' }, {
    signal, session() {}, item() {}, async ask() { assert.fail('unexpected approval') },
  })
  assert.deepEqual(tools.map(tool => tool.name), ['flowx_workflow', 'flowx_run', 'flowx_plugins'])
  for (const [i, action] of ['create', 'start', 'install'].entries()) {
    assert.equal(tools[i]!.readOnly, true)
    assert.equal((await tools[i]!.execute({ action, id, graph }, signal)).success, false)
  }
  ctx.plugin({
    name: 'mcp-fixture', inject: ['agents'],
    apply(api) {
      api.agents.register({
        id: 'fixture', name: 'fixture', supportsMcp: true, modes: [{ id: 'ask', name: 'Ask' }],
        async models() { return [] },
        async run(prompt) {
          assert.deepEqual(Object.keys(prompt.mcp!.labels), ['flowx_workflows', 'flowx_run_history'])
        },
      })
    },
  })
  const project = (await (await h.url('/api/agent')).json()).projects[0].id
  await ctx.agents.call({ project, provider: 'fixture', text: '/创建插件', strategy: 'new' },
    { runId: 'parent', callIndex: 1 }, signal)
})

test('an interrupted approval cannot write, and invalid graph checks never read run journals', async t => {
  const h = await hostFor(t, settings())
  const ctx = h.host.ctx
  const controller = new AbortController()
  const signal = controller.signal
  const [tool] = managementTools(ctx, { mode: 'ask', text: 'create' }, {
    signal, session() {}, item() {},
    async ask() {
      controller.abort()
      return { accept: true, answers: {} }
    },
  })
  const create = await tool!.execute({ action: 'create', id, graph }, signal)
  assert.equal(create.success, false)
  assert.equal(ctx.definitions.get(id), undefined)
  ctx.definitions.saveGraph({ id, ...graph })
  const reads = t.mock.method(ctx.workflows, 'listSummaries')
  const other = new AbortController().signal
  const result = await tool!.execute({ action: 'validate', id, graph: {
    nodes: [{ id: 'step', type: 'plugin.missing' }], edges: [],
  } }, other)
  assert.deepEqual(JSON.parse(result.text).missingNodes, ['plugin.missing'])
  assert.equal(reads.mock.callCount(), 0)
})
