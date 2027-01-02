import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTempDir, waitFor, writeSteps } from './helpers.ts'
import { agentJson as read, agentRequest as request, codexOptions } from './agent-helpers.ts'
import { BASE_ENABLED, hostFor, startExampleHost } from './host-helpers.ts'

const enabledPlugins = [...BASE_ENABLED, 'flowx-agent']
const signal = () => AbortSignal.timeout(6000)

test('one workflow grant survives repeated runs and restart, with Codex guards and no elevation of follow-ups', async t => {
  const workflowDir = makeTempDir()
  const options = { enabledPlugins: [...enabledPlugins, 'flowx-agent-codex'], workflowDir, plugins: codexOptions().plugins }
  const call = { mode: 'full-access', text: '{{input.text}}', model: 'test', effort: 'high', strategy: 'reuse', taskKey: 'daily' }
  writeSteps(workflowDir, 'daily', ['agent.call', call])
  let h = await startExampleHost(options)
  t.after(() => h.host.stop())
  const workflow = async () => (await (await h.url('/api/workflows/daily')).json()).workflow
  assert.match((await workflow()).check.issues[0].message, /手动确认/)
  const permission = { definitionId: 'daily', nodeId: 'step1', provider: 'codex', mode: call.mode }
  assert.equal((await request(h, '/workflow-access', permission)).status, 400)
  assert.equal((await request(h, '/workflow-access', { ...permission, confirmed: 'true' })).status, 400)
  const { accessGrant } = await read(h, '/workflow-access', { ...permission, confirmed: true })
  const config = { ...call, accessGrant }
  const graph = { nodes: [{ id: 'step1', type: 'agent.call', config }], edges: [] }
  const saved = await h.url('/api/workflows/daily/graph', { method: 'PUT', body: graph })
  assert.equal(saved.status, 200)
  assert.deepEqual((await workflow()).check.issues, [])
  const clone = await h.url('/api/workflows/daily/clone', { method: 'POST', body: {} })
  assert.match((await clone.json()).workflow.check.issues[0].message, /手动确认/)
  const project = (await read(h)).projects[0].id
  const origin = { ...permission, runId: 'bad', callIndex: 1 }
  for (const changed of [{ accessGrant: 'fake' }, { project }, { accessGrant: undefined }]) {
    await assert.rejects(h.host.ctx.agents.call({ ...config, provider: 'codex', strategy: 'new', ...changed }, origin, signal()), /手动确认/)
  }
  await assert.rejects(h.host.ctx.agents.call({ ...config, provider: 'codex', strategy: 'new' },
    { ...origin, nodeId: 'step2' }, signal()), /手动确认/)
  const execute = async (text: string) => {
    const { workflows } = h.host.ctx
    const { runId } = await workflows.start('daily', { text })
    const run = await waitFor(async () => {
      const run = await workflows.get(runId)
      return run?.status !== 'running' && run
    })
    assert.equal(run.status, 'completed', JSON.stringify(run.error))
    return run.output as { chat: string }
  }
  const { chat } = await execute('full')
  assert.equal((await execute('full')).chat, chat)
  assert.equal((await read(h)).chats[0].mode, 'ask')
  await h.host.stop()
  h = await startExampleHost({ ...options, dataDir: h.dataDir })
  assert.equal((await execute('full')).chat, chat)
  const { runId } = await h.host.ctx.workflows.start('daily', { text: 'full approvals' })
  // The fixture asserts acceptance of ordinary calls, denial of rm -fr and no reusable grants.
  const prompt = await waitFor(async () => (await read(h, '/chats/' + chat)).requests[0])
  assert.equal(prompt.questions[0].id, 'q')
  const list = await read(h)
  assert.equal(list.chats[0].waiting, 'input')
  assert.deepEqual((await read(h, '/tasks/workflows')).tasks.filter((task: any) => task.waiting).map((task: any) => [task.runId, task.waiting]), [[runId, 'input']])
  const { turns } = await read(h, '/chats/' + chat)
  assert.deepEqual(turns.map((turn: any) => turn.task.waiting), [null, null, null, 'input'])
  await read(h, '/chats/' + chat + '/reply', { request: prompt.id, accept: true, answers: { q: 'yes' } })
  await h.host.ctx.workflows.waitForIdle()
  assert.equal((await read(h, '/tasks/workflows')).tasks[0].waiting, null)
  assert.equal((await h.host.ctx.workflows.get(runId))!.status, 'completed')
  const { definitions, workflows } = h.host.ctx
  const revision = definitions.get('daily')!.revision
  definitions.deleteGraph('daily')
  assert.equal(definitions.saveGraph({ id: 'daily', ...graph }).revision, revision)
  assert.match((await workflow()).check.issues[0]?.message ?? '', /手动确认/)
  const denied = await workflows.start('daily', { text: 'full' })
  await workflows.waitForIdle()
  assert.match((await workflows.get(denied.runId))?.error?.message ?? '', /手动确认/)
  assert.notEqual((await read(h, '/workflow-access', { ...permission, confirmed: true })).accessGrant, accessGrant)
})

test('a linked private chat serializes workflow and native prompts, rejects stale decisions and recovers after reconnect', async t => {
  const h = await hostFor(t, { enabledPlugins })
  const { agents } = h.host.ctx
  const reviewed: string[] = []
  h.host.ctx.plugin({ name: 'worker', inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id: 'worker', name: 'Worker', history: 'messages',
      modes: [{ id: 'human', name: 'Human', policy: 'ask' }, { id: 'reviewer', name: 'Review', policy: 'auto' }],
      async models() { return [] },
      async run(input, sink) {
        sink.setAutoReview?.(async () => { reviewed.push(input.text) })
        const decision = await sink.ask({ title: '读取文件', detail: 'hidden payload',
          channelDetail: 'token=private-secret', session: { key: 'file', hint: '同一目录' } }, sink.signal)
        sink.item({ id: 'answer', type: 'message', text: decision.accept ? 'approved' : 'rejected' })
      },
    })
  } })
  const { projects: [project] } = await read(h)
  const id = agents.prepareChannel({ provider: 'worker', name: 'Telegram', title: '测试', project: project.id })()
  const sent: string[] = []
  const attach = (controller: AbortController) => agents.attachChannel(id, controller.signal, {
    async send(text) { sent.push(text); return [String(sent.length)] },
  })
  const connection = new AbortController()
  const channel = attach(connection)
  const input = { provider: 'worker', strategy: 'reuse' as const, text: 'workflow prompt', taskKey: 'key', approvalChat: id }
  const run = (runId: string, abort = signal()) =>
    agents.call(input, { runId, definitionId: 'morning', workflowTitle: '早报 -----BEGIN PRIVATE KEY-----hidden-title',
      nodeId: 'weather', callIndex: 1 }, abort)
  const ordinary = channel.receive({ id: 'private', text: 'native' })
  await waitFor(() => sent[0])
  const first = run('run1')
  const pending = await waitFor(async () => (await read(h, '/tasks/workflows')).tasks.find((task: any) => task.waiting))
  assert.equal(pending.waiting, 'approval')
  assert.doesNotMatch(JSON.stringify(pending), /private-secret|hidden payload/)
  assert.equal(sent.length, 1)
  await channel.receive({ id: 'no', text: '拒绝', replyTo: '1' })
  await ordinary
  assert.ok(sent.includes('rejected'))
  const workflow = sent.findIndex(text => text.includes('早报'))
  assert.match(sent[workflow], /工作流.*早报.*weather.*run1.*读取文件.*允许.*拒绝.*帮我审批/s)
  assert.doesNotMatch(sent.join('\n'), /private-secret|hidden payload|workflow prompt|hidden-title/)
  await channel.receive({ id: 'stale', text: '允许', replyTo: '1' })
  assert.match(sent.at(-1)!, /没有可匹配/)
  await channel.receive({ id: 'switch', text: '帮我审批', replyTo: String(workflow + 1) })
  await waitFor(() => sent.at(-1)?.includes('已切换'))
  assert.deepEqual(reviewed, ['workflow prompt'])
  assert.equal((await read(h)).channels[0].mode, 'human')
  await channel.receive({ id: 'ok', text: '允许', replyTo: String(workflow + 1) })
  const { chat, text } = await first
  assert.equal(text, 'approved')
  assert.equal((await read(h, '/tasks/workflows')).tasks[0].waiting, null)
  assert.ok(!sent.includes('approved'))
  const local = '/chats/' + chat
  const second = run('run2')
  await waitFor(() => sent.at(-1)?.includes('run2'))
  const [request2] = (await read(h, local)).requests
  connection.abort()
  const next = attach(new AbortController())
  await waitFor(() => sent.filter(text => text.includes('run2')).length === 2)
  // Reattachment sends synchronously. Let the connector acknowledge delivery.
  await new Promise(resolve => setImmediate(resolve))
  await next.receive({ id: 'session', text: '允许此次对话' })
  assert.equal((await second).text, 'approved')
  assert.equal((await request(h, local + '/reply', { request: request2.id, accept: true })).status, 409)
  const third = run('run3')
  await waitFor(() => sent.at(-1)?.includes('run3'))
  await next.receive({ id: 'session', text: '允许此次对话' })
  const [current] = (await read(h, local)).requests
  await read(h, local + '/reply', { request: current.id, accept: false })
  assert.equal((await third).text, 'rejected')
  const controller = new AbortController()
  const fourth = run('run4', controller.signal)
  await waitFor(() => sent.at(-1)?.includes('run4'))
  controller.abort()
  await assert.rejects(fourth, /abort/i)
  await next.receive({ id: 'late', text: '允许' })
  assert.match(sent.at(-1)!, /没有可匹配/)
  assert.equal((await read(h, '/chats/' + channel.chat)).turns.length, 1)
})

test('the Codex reviewer can be switched for one workflow invocation without changing private chat permissions', async t => {
  const h = await hostFor(t, { enabledPlugins: [...enabledPlugins, 'flowx-agent-codex'], plugins: codexOptions().plugins })
  const { agents, definitions, workflows } = h.host.ctx
  const project = agents.channelProjects()[0].id
  const id = agents.prepareChannel({ provider: 'codex', name: 'Telegram', title: '手机', project })()
  const sent: string[] = []
  const channel = agents.attachChannel(id, new AbortController().signal, { async send(text) { sent.push(text) } })
  await read(h, '/chats/' + channel.chat + '/mode', { previous: 'auto', mode: 'ask' })
  const origin = { runId: 'review', definitionId: 'review', nodeId: 'step', callIndex: 1 }
  const input = { provider: 'codex', strategy: 'reuse' as const, taskKey: 'review', text: 'reviewer', model: 'test', effort: 'high' }
  const manual = await agents.call({ ...input, mode: 'ask' }, origin, signal())
  assert.equal(manual.text, 'user')
  const resumed = await agents.call(input, { ...origin, runId: 'resume' }, signal())
  assert.equal(resumed.chat, manual.chat)
  assert.equal(resumed.text, 'auto_review')
  assert.equal((await read(h)).chats.find((c: { id: string }) => c.id === manual.chat).mode, 'ask')
  const followup = await read(h, '/turns', { chat: manual.chat, provider: 'codex', text: 'reviewer', model: 'test', effort: 'high' })
  const answer = await waitFor(async () => {
    const last = (await read(h, '/chats/' + manual.chat)).turns.at(-1)
    return last.id === followup.turn && last.status === 'completed' && last
  })
  assert.equal(answer.items.at(-1).text, 'user')
  definitions.saveGraph({ id: 'weather', nodes: [{ id: 'step', type: 'agent.call', config: {
    text: 'weather-approval', mode: 'ask', model: 'test', effort: 'high', approvalChat: id,
  } }], edges: [] })
  for (const round of ['first', 'second']) {
    const start = sent.length
    const { runId } = await workflows.start('weather')
    await waitFor(() => sent[start])
    assert.match(sent[start], /工作流.*weather.*curl.*帮我审批/s)
    if (round === 'first') {
      await channel.receive({ id: 'switch', text: '帮我审批' })
      await waitFor(() => sent.at(-1)?.includes('已切换'))
      assert.equal((await read(h)).channels[0].mode, 'ask')
      assert.equal((await workflows.get(runId))!.status, 'running')
    }
    await channel.receive({ id: round, text: '允许' })
    await workflows.waitForIdle()
    assert.equal((await workflows.get(runId))!.status, 'completed')
  }
})
