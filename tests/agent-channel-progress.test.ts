import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { AgentChannel, Prompt, TurnSink } from '../packages/agent/src/provider.ts'
import { transcript } from '../packages/agent-codex/src/events.ts'
import { hostFor } from './host-helpers.ts'

async function fixture(t: TestContext) {
  const { host: { ctx }, url } = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const project = ctx.agents.channelProjects()[0].id
  const provider = 'progress-test'
  const jobs = new Map<string, { sink: TurnSink; input: Prompt; finish(): void; fail(): void }>()
  ctx.plugin({ name: provider, inject: ['agents'], apply(api) {
    api.agents.register({ id: provider, name: 'Test', history: 'messages', modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }],
      async models() { return [] },
      async run(input, sink) {
        const done = Promise.withResolvers<void>()
        jobs.set(input.text, { sink, input, finish: () => done.resolve(), fail: () => done.reject(new Error('private error')) })
        sink.signal.addEventListener('abort', () => done.resolve(), { once: true })
        await done.promise
        sink.item({ id: 'final', type: 'message', phase: 'final_answer', text: '已完成任务' })
      },
    })
  } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  async function tick(ms: number) {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  function connect(name: string, options: Partial<AgentChannel> = {}) {
    const chat = ctx.agents.prepareChannel({ name, title: name, project, provider })()
    const binding = new AbortController()
    const sent: string[] = []
    const channel = ctx.agents.attachChannel(chat, binding.signal, {
      async send(text) { sent.push(text); return [String(sent.length)] }, ...options,
    })
    return { chat: channel.chat, route: chat, binding, sent, channel, receive: (text: string) => channel.receive({ id: text, text }) }
  }
  const post = async (path: string, body: object) => {
    const response = await url('/api/agent' + path, { method: 'POST', headers: { 'x-flowx-agent': '1' }, body })
    assert.equal(response.status, 200)
    return response.json()
  }
  const start = (chat: string, text: string, direct?: string) => post('/turns', { project, provider, chat, text, direct })
  const state = async (chat: string) => (await url('/api/agent/chats/' + chat)).json()
  return { connect, jobs, tick, start, post, state }
}

test('silent linked turns retain a fixed fallback without counters, plan text or tool details', async t => {
  const { connect, tick, jobs } = await fixture(t)
  const tg = connect('Telegram')
  const wx = connect('微信')
  const turns = [tg.receive('weather'), wx.receive('plugin')]
  await tick(0)
  const { sink } = jobs.get('weather')!
  const { record } = transcript(sink, {
    name: 'flowx_runtime', labels: { flowx_call: '执行 Flowx 操作' }, writes: [], url: '', headers: {},
  })
  record({ method: 'turn/plan/updated', params: { plan: [
    { status: 'completed', step: 'private name' }, { status: 'inProgress', step: '/secret/path' },
  ] } })
  const item = { id: 'tool', type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_call',
    arguments: { id: 'action:workflow.validate', args: { token: 'private' } } }
  record({ method: 'item/started', params: { item } })
  sink.item({ id: 'comment', type: 'message', phase: 'commentary', text: 'private commentary' })
  assert.equal(jobs.has('plugin'), false)
  await tick(9999)
  assert.equal(tg.sent.length + wx.sent.length, 0)
  await tick(1)
  assert.deepEqual(tg.sent, ['正在校验工作流。'])
  assert.deepEqual(wx.sent, [])
  await tick(30_000)
  assert.equal(tg.sent.length, 1)
  record({ method: 'item/completed', params: { item } })
  sink.item({ id: 'save', type: 'activity', status: 'inProgress', text: 'private',
    tool: { name: 'flowx_call', input: 'action:workflow.create' } })
  await tick(29_999)
  assert.equal(tg.sent.length, 1)
  await tick(1)
  assert.equal(tg.sent[1], '正在创建工作流。')
  jobs.get('weather')!.finish()
  await tick(0)
  jobs.get('plugin')!.sink.item({ id: 'read', type: 'activity', status: 'completed', text: 'private command',
    action: { type: 'read', path: '/private' }, detail: 'private output' })
  await tick(10_000)
  assert.deepEqual(wx.sent, ['还在处理你的请求，完成后会在这里回复你。'])
  assert.equal(wx.sent.length, 1)
  for (const job of jobs.values()) job.finish()
  await Promise.all(turns)
  await tick(90_000)
  assert.deepEqual(tg.sent.slice(2), ['已完成任务'])
  assert.deepEqual(wx.sent.slice(1), ['已完成任务'])
  const next = tg.receive('short')
  await tick(1)
  assert.doesNotMatch(JSON.stringify(jobs.get('short')!.input.history), /正在校验工作流|正在创建工作流/)
  jobs.get('short')!.finish()
  await next
  await tick(60_000)
  assert.deepEqual(tg.sent.slice(3), ['已完成任务'])
})

test('Weixin and Telegram relay completed user-facing commentary, coalesce bursts and never replay it', async t => {
  const { connect, tick, jobs } = await fixture(t)
  const tg = connect('Telegram')
  const wx = connect('微信')
  const turns = [tg.receive('weather'), wx.receive('plugin')]
  await tick(0)
  const { record } = transcript(jobs.get('weather')!.sink)
  const source = { id: 'intro', type: 'agentMessage', phase: 'commentary' }
  const text = '正在检查天气插件和 Telegram 的发送配置。'
  record({ method: 'item/started', params: { item: source } })
  record({ method: 'item/agentMessage/delta', params: { itemId: source.id, delta: text.slice(0, 8) } })
  await tick(2000)
  assert.equal(tg.sent.length, 0)
  record({ method: 'item/agentMessage/delta', params: { itemId: source.id, delta: text.slice(8) } })
  record({ method: 'item/completed', params: { item: { id: source.id, type: 'agentMessage' } } })
  record({ method: 'item/completed', params: { item: {
    ...source, id: 'browser-end', text: '::browser-complete{title="Checked weather settings"}',
  } } })
  await tick(1000)
  assert.deepEqual(tg.sent, [text])
  record({ method: 'item/completed', params: { item: { ...source, text } } })
  record({ method: 'item/completed', params: { item: { ...source, text, id: 'copy' } } })
  await tick(60000)
  assert.deepEqual(tg.sent.slice(1), ['还在处理你的请求，完成后会在这里回复你。'])
  jobs.get('weather')!.finish()
  await tick(0)
  const comment = (id: string, text: string) => jobs.get('plugin')!.sink.item({
    type: 'message', phase: 'commentary', id, text, status: 'completed',
  })
  comment('first', '我先看看。')
  comment('second', '正在检查插件规范。')
  await tick(1000)
  assert.deepEqual(wx.sent, ['正在检查插件规范。'])
  comment('third', '正在准备测试。')
  comment('fourth', '准备好了，正在测试插件。')
  await tick(9999)
  assert.equal(wx.sent.length, 1)
  await tick(1)
  assert.equal(wx.sent[1], '准备好了，正在测试插件。')
  await tick(30_000)
  assert.equal(wx.sent.length, 2)
  await tick(30_000)
  assert.deepEqual(tg.sent.slice(1), ['还在处理你的请求，完成后会在这里回复你。', '已完成任务'])
  assert.equal(wx.sent.length, 3)
  comment('cancelled', '即将提交。')
  for (const job of jobs.values()) job.finish()
  await Promise.all(turns)
  await tick(60_000)
  assert.deepEqual(tg.sent.slice(2), ['已完成任务'])
  assert.deepEqual(wx.sent.slice(3), ['已完成任务'])
  const next = tg.receive('again')
  await tick(1)
  // The original provider messages are preserved. No extra mobile copy is injected.
  const original = [text, text, '已完成任务']
  assert.deepEqual(jobs.get('again')!.input.history?.slice(0, 2).map(m => m.text), ['weather', original.join('\n')])
  jobs.get('again')!.finish()
  await next
})

test('private notes skip sensitive text, partial answers and pending commentary when an approval appears', async t => {
  const { connect, tick, jobs } = await fixture(t)
  const wx = connect('微信')
  const turn = wx.receive('task')
  await tick(0)
  const { sink, finish } = jobs.get('task')!
  const note = (text: string, phase: 'commentary' | 'partial_answer' = 'commentary') =>
    sink.item({ type: 'message', phase, id: text, text, status: 'completed' })
  note('检查 /Users/user/projects/flowx 中的配置。')
  note('私有链接 https://example.test')
  note('正在核对 Bearer topsecret')
  note('读取 api_key=12345')
  note('正在运行 curl -s localhost')
  note('命令为 `ls`')
  note('草稿', 'partial_answer')
  await tick(5000)
  assert.deepEqual(wx.sent, [])
  note('我准备保存工作流。')
  const approval = sink.ask({ title: '保存工作流？', detail: 'sensitive' }, sink.signal)
  await tick(30_000)
  assert.equal(wx.sent.length, 1)
  assert.match(wx.sent[0], /需要确认/)
  await wx.receive('允许此次')
  await approval
  await tick(2000)
  assert.equal(wx.sent.length, 1)
  note('已保存，我再核对定时时间。')
  await tick(1000)
  assert.equal(wx.sent[1], '已保存，我再核对定时时间。')
  finish()
  await turn
})

test('approvals and async questions suspend progress and restart the quiet period after a reply', async t => {
  const { connect, jobs, tick } = await fixture(t)
  const { receive, sent } = connect('微信')
  const turn = receive('task')
  await tick(9000)
  const { sink, finish } = jobs.get('task')!
  const approval = sink.ask({ title: '允许执行？', detail: 'private' }, sink.signal)
  await tick(90_000)
  assert.equal(sent.length, 1)
  assert.match(sent[0], /需要确认/)
  await receive('允许此次')
  assert.equal((await approval).accept, true)
  await tick(9999)
  assert.equal(sent.length, 1)
  await tick(1)
  assert.equal(sent[1], '还在处理你的请求，完成后会在这里回复你。')
  sink.setSteer!(async () => {})
  sink.item({ id: 'q', type: 'message', text: '哪个城市？', questions: [{ id: 'city', text: '哪个城市？' }] })
  await tick(60_000)
  assert.equal(sent.length, 3)
  assert.match(sent[2], /哪个城市/)
  await receive('成都')
  await tick(0)
  await tick(9999)
  assert.equal(sent.length, 3)
  await tick(1)
  assert.match(sent[3], /还在处理/)
  finish()
  await turn
  assert.deepEqual(sent.slice(4), ['已完成任务'])
})

test('progress delivery can fail or hang without blocking a reply, an interrupt or disconnect', async t => {
  const { connect, jobs, tick, start, post, state } = await fixture(t)
  const reports: AbortSignal[] = []
  const messages: string[] = []
  const tg = connect('Telegram', { async send(text, signal) {
    if (text === '已完成任务') { messages.push(text); return }
    reports.push(signal)
    if (reports.length === 1) throw new Error('offline')
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  } })
  const first = tg.receive('first')
  await tick(10_000)
  jobs.get('first')!.finish()
  await first
  assert.equal((await state(tg.chat)).turns[0].error, null)
  const second = tg.receive('second')
  await tick(10_000)
  jobs.get('second')!.finish()
  await second
  assert.equal(reports[1].aborted, true)
  const { turn } = await start(tg.chat, 'local')
  await tick(10_000)
  assert.equal(reports.length, 2)
  await post('/chats/' + tg.chat + '/interrupt', { turn })
  await tick(0)
  const fourth = tg.receive('fourth')
  await tick(10_000)
  tg.binding.abort()
  await fourth
  assert.equal(reports[2].aborted, true)
  await tick(90_000)
  assert.equal(reports.length, 3)
  assert.deepEqual(messages, ['已完成任务', '已完成任务'])
})

test('direct delivery, local-only turns and failed requests do not send late progress', async t => {
  const { connect, jobs, tick, start } = await fixture(t)
  const wx = connect('微信', { sendBlocked: () => '暂不可发' })
  const tg = connect('Telegram')
  await start(wx.chat, 'blocked')
  jobs.get('blocked')!.finish()
  await tick(0)
  await start(tg.chat, '原文', tg.route)
  await tick(30_000)
  assert.deepEqual(wx.sent, [])
  assert.deepEqual(tg.sent, ['原文'])
  const failed = tg.receive('fail')
  await tick(9000)
  jobs.get('fail')!.fail()
  await failed
  await tick(120_000)
  assert.equal(tg.sent.length, 2)
  assert.match(tg.sent[1], /未能完成回复/)
})
