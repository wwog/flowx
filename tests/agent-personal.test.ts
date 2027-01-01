import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Prompt, TurnSink } from '../packages/agent/src/provider.ts'
import { agentJson, agentRequest } from './agent-helpers.ts'
import { scheduleClock } from '../packages/agent/src/organizer.ts'
import { agentStore } from '../packages/agent/src/store.ts'
import { closeFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir, waitFor } from './helpers.ts'
import { BASE_ENABLED, hostFor } from './host-helpers.ts'

async function fixture(t: TestContext, run: (input: Prompt, sink: TurnSink) => Promise<void>, dataDir?: string, enabledPlugins = [...BASE_ENABLED, 'flowx-agent']) {
  const h = await hostFor(t, { dataDir, enabledPlugins })
  const { ctx } = h.host
  ctx.plugin({ name: 'personal-test', inject: ['agents'], apply(api) {
    api.agents.register({ id: 'codex', name: 'Fixture', history: 'messages', supportsTools: true,
      modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }], async models() { return [] }, run })
  } })
  const read = (path = '', body?: object) => agentJson(h, path, body)
  const { channels: [home] } = await read()
  const input = { chat: home.id, project: home.project, provider: home.provider }
  const history = (id = home.id) => read('/chats/' + id)
  const send = async (text: string, fields = {}) => {
    const ref = await read('/turns', { ...input, text, ...fields })
    return waitFor(async () => (await history(ref.chat)).turns.find((turn: any) => turn.id === ref.turn && turn.status !== 'running'))
  }
  function attach(name: string, id = ctx.agents.prepareChannel({ ...input, name, title: name })()) {
    const controller = new AbortController()
    const sent: string[] = []
    const route = ctx.agents.attachChannel(id, controller.signal, { async send(text) { sent.push(text) } })
    assert.equal(route.chat, home.id)
    return { sent, id, route, controller }
  }
  return { attach, history, send, read, input, h }
}

test('local sync is opt-in, direct sends use live route IDs and never become model context', async t => {
  const prompts: Prompt[] = []
  const f = await fixture(t, async (input, sink) => {
    prompts.push(input)
    sink.item({ id: 'answer', type: 'message', phase: 'final_answer', text: 'answer ' + input.text })
  })
  await f.send('offline')
  const wx = f.attach('微信'), tg = f.attach('Telegram')
  assert.equal((await f.read()).channels.length, 1)
  await f.send('local')
  await f.send('only TG', { direct: tg.id })
  assert.deepEqual(tg.sent, ['only TG'])
  assert.deepEqual(wx.sent, [])
  assert.equal(prompts.length, 2)
  await f.read('/settings', { ...(await f.read('/settings')), syncReplies: true })
  await f.send('sync')
  assert.deepEqual(prompts.at(-1)?.history?.map(m => m.text), ['offline', 'answer offline', 'local', 'answer local'])
  await wx.route.receive({ id: 'same', text: 'mobile' })
  assert.deepEqual(tg.sent, ['only TG', 'answer sync'])
  assert.deepEqual(wx.sent, ['answer sync', 'answer mobile'])
  tg.controller.abort()
  const other = f.attach('Telegram')
  const stale = await agentRequest(f.h, '/turns', { ...f.input, direct: tg.id, text: 'stale' })
  assert.equal(stale.status, 400)
  assert.deepEqual(other.sent, [])
  assert.equal((await f.history()).turns.length, 5)
})

test('Personal Agent sees visible sessions and dispatches an approved follow-up only to an unchanged idle target', async t => {
  const results: { success: boolean; text: string }[] = []
  const delegated: Prompt[] = []
  let target: string
  const f = await fixture(t, async (input, sink) => {
    const call = input.tools!.tools[2]
    if (!input.channel) {
      delegated.push(input)
      assert.equal((await call.execute({ id: 'action:agent.sessions', args: {} })).success, false)
    } else {
      results.push(await call.execute({ id: 'action:agent.sessions', args: { query: '分析' } }))
      results.push(await call.execute({ id: 'action:agent.dispatch', args: { chat: input.channel.chat, text: 'recursive' } }))
      results.push(await call.execute({ id: 'action:agent.dispatch', args: { chat: target, text: '继续核对' } }))
    }
    sink.item({ id: 'a', type: 'message', text: 'private answer' })
  })
  target = (await f.send('分析报表', { chat: undefined })).chat
  const tg = f.attach('Telegram')
  for (const round of ['stale', 'ok']) {
    const done = tg.route.receive({ id: round, text: '交给报表会话' })
    await waitFor(() => tg.sent.some(text => text.includes('调度 Agent')))
    assert.match(tg.sent[0], /分析报表.*继续核对/s)
    const [list, self] = results
    assert.equal(list.success, true)
    assert.doesNotMatch(list.text, /private answer|sessionId|cwd/)
    assert.equal(JSON.parse(list.text).items[0].chat, target)
    assert.equal(self.success, false)
    if (round === 'stale') await f.send('修改上下文', { chat: target })
    await tg.route.receive({ id: round + '-reply', text: '允许此次' })
    await done
    assert.equal(results[2].success, round === 'ok', results[2].text)
    if (round === 'ok') assert.equal(JSON.parse(results[2].text).chat, target)
    results.length = tg.sent.length = 0
  }
  assert.deepEqual(delegated.map(p => p.text), ['分析报表', '修改上下文', '继续核对'])
  assert.equal(delegated.at(-1)?.history?.length, 4)
})

test('delegations report waits and completion to the initiating route and expose bounded results for later questions', async t => {
  const calls: string[] = []
  let target: string
  let overview = ''
  let reports: any
  let sessions: any
  const f = await fixture(t, async (input, sink) => {
    calls.push(input.text)
    const call = input.tools!.tools[2]
    if (input.text === 'delegate') {
      const started = await call.execute({ id: 'action:agent.dispatch', args: { chat: target, text: 'work' } })
      assert.ok(started.success, started.text)
    } else if (input.text === 'work') {
      const result = await sink.ask({ title: '访问受限目录', detail: 'sensitive approval' }, sink.signal)
      assert.equal(result.accept, true)
      sink.item({ type: 'message', phase: 'commentary', text: 'hidden commentary', id: 'c' })
    } else if (input.text === 'check') {
      overview = call.description
      reports = JSON.parse((await call.execute({ id: 'action:agent.reports', args: {} })).text)
      sessions = JSON.parse((await call.execute({ id: 'action:agent.sessions', args: {} })).text)
    }
    sink.item({ id: 'final', type: 'message', phase: 'final_answer', text: input.text === 'work' ? '已核对 47 条。' : input.text })
  })
  target = (await f.send('汇总表', { chat: undefined })).chat
  const wx = f.attach('微信'), tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const incoming = wx.route.receive({ id: '1', text: 'delegate' })
  await waitFor(() => wx.sent[0])
  await wx.route.receive({ id: '2', text: '允许此次' })
  await incoming
  await waitFor(() => wx.sent.some(s => s.includes('待审批')))
  assert.deepEqual(wx.sent.slice(1, 2), ['delegate'])
  assert.match(wx.sent.at(-1)!, /汇总表.*待审批.*访问受限目录.*允许此次/s)
  assert.doesNotMatch(wx.sent.join(''), /sensitive approval/)
  const waiting = (await f.history()).dispatches[0]
  assert.equal(waiting.status, 'approval')
  assert.equal(waiting.target, target)
  await f.send('check')
  assert.match(overview, /"approval":1/)
  assert.equal(reports.items[0].status, 'approval')
  assert.equal(sessions.items[0].dispatchable, false)
  const [request] = (await f.history(target)).requests
  assert.equal(waiting.request.id, request.id)
  await wx.route.receive({ id: '3', text: '允许此次' })
  await wx.route.receive({ id: '3', text: '允许此次' })
  assert.equal((await agentRequest(f.h, '/chats/' + target + '/reply', { request: request.id, accept: true })).status, 409)
  await waitFor(() => wx.sent.some(s => s.includes('已核对 47 条')))
  const history = await f.history()
  assert.equal(history.dispatches.length, 1)
  const [report] = history.dispatches
  assert.equal(report.delivery, 'sent')
  assert.equal(report.turn, waiting.turn)
  assert.equal(report.source, history.turns[0].id)
  assert.equal(report.afterTurn, history.turns[1].id)
  assert.equal(report.summary, '已核对 47 条。')
  assert.equal(report.status, 'completed')
  assert.equal(history.turns.length, 2)
  assert.deepEqual(tg.sent, ['check'])
  assert.equal(wx.sent.filter(s => s.includes('待审批')).length, 1)
  await f.send('check')
  assert.equal(reports.items[0].summary, report.summary)
  assert.equal(sessions.items[0].status, 'completed')
  assert.equal(sessions.items[0].dispatchable, true)
  assert.doesNotMatch(JSON.stringify(reports), /hidden commentary|sensitive approval/)
  assert.deepEqual(calls, ['汇总表', 'delegate', 'work', 'check', 'check'])
})

test('failed, interrupted and rebound dispatches never replay, leak errors, or notify a replacement', async t => {
  let target: string
  let release = Promise.withResolvers<void>()
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      const call = input.tools!.tools[2]
      const launched = await call.execute({ id: 'action:agent.dispatch', args: { chat: target, text: 'work-' + input.text } })
      assert.ok(launched.success, launched.text)
    } else if (input.text.startsWith('work-')) {
      await Promise.race([release.promise, new Promise<void>(resolve => sink.signal.addEventListener('abort', () => resolve()))])
      if (input.text === 'work-fail') throw Error('private failure token=unsafe')
    }
    sink.item({ id: 'a', type: 'message', text: input.text === 'work-rebind' ? 'token=unsafe ' + 'z'.repeat(800) : 'ok' })
  })
  target = (await f.send('target', { chat: undefined })).chat
  const tg = f.attach('Telegram')
  for (const name of ['fail', 'interrupt', 'rebind']) {
    release = Promise.withResolvers<void>()
    const incoming = tg.route.receive({ id: name, text: name })
    await waitFor(() => tg.sent.at(-1)?.includes('调度 Agent'))
    await tg.route.receive({ id: name + '-ok', text: '允许此次' })
    await incoming
    const row = (await f.history()).dispatches.at(-1)
    assert.equal(row.status, 'running')
    if (name === 'interrupt') await f.read('/chats/' + target + '/interrupt', { turn: row.turn })
    if (name === 'rebind') tg.controller.abort()
    const replacement = name === 'rebind' ? f.attach('Telegram') : null
    release.resolve()
    const done = await waitFor(async () => {
      const last = (await f.history()).dispatches.at(-1)
      return last.delivery && last
    })
    assert.equal(done.status, name === 'fail' ? 'failed' : name === 'interrupt' ? 'interrupted' : 'completed')
    assert.doesNotMatch(JSON.stringify(done), /unsafe|private failure/)
    if (replacement) {
      assert.equal(done.summary.length, 600)
      assert.equal(done.delivery, 'skipped')
      assert.deepEqual(replacement.sent, [])
    } else assert.equal(done.delivery, 'sent')
  }
  assert.equal(tg.sent.filter(text => text.includes('执行失败')).length, 1)
  assert.equal(tg.sent.filter(text => text.includes('已中断')).length, 1)
  assert.doesNotMatch(tg.sent.join(''), /unsafe|private failure/)
})

test('dispatch receipts survive a crash without resubmitting unfinished work or replaying an uncertain send', () => {
  const dir = makeTempDir()
  const store = agentStore(dir)
  const project = store.projects()[0].id
  const home = { id: 'home', owner: 'provider', provider: 'codex', project, title: 'Personal Agent', mode: 'ask', updated: 1 }
  store.personalChat(home)
  const source = { chat: home.id, source: 'launch', title: '目标', project: 'flowx', routes: [], local: true }
  const input = { text: 'test', images: [] }
  const turn = { id: 'launch', chat: home.id, status: 'completed' as const, items: [] }
  store.start(home, turn, input)
  for (const id of ['unfinished', 'sent']) {
    const target = { ...home, id, title: id }
    store.start(target, { ...turn, chat: id, id, status: 'running' }, input, undefined, undefined, undefined, source)
  }
  store.save({ ...turn, id: 'sent', chat: 'sent', items: [{ type: 'message', id: 'a', text: '结果' }] },
    undefined, undefined, undefined, { delegation: { source } })
  store.dispatches.delivery('sent', 'sending')
  closeFlowxDatabase(dir)
  const restored = agentStore(dir)
  assert.equal(restored.dispatches.list(home.id).length, 2)
  assert.equal(restored.dispatches.get('unfinished').status, 'interrupted')
  assert.equal(restored.chats().find(row => row.id === 'unfinished')?.unreadTurn, 'unfinished')
  assert.equal(restored.dispatches.get('unfinished').delivery, 'skipped')
  assert.equal(restored.dispatches.get('sent').summary, '结果')
  assert.equal(restored.dispatches.get('sent').delivery, 'uncertain')
  assert.equal(restored.history(home.id).length, 1)
  closeFlowxDatabase(dir)
})

test('a final question waits for the launch reply and continues the same task from WeChat', async t => {
  let target: string
  const acknowledged = Promise.withResolvers<void>()
  t.after(() => acknowledged.resolve())
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      const call = input.tools!.tools[2]
      const launched = await call.execute({ id: 'action:agent.dispatch', args: { chat: target, text: 'ask' } })
      assert.ok(launched.success, launched.text)
      await acknowledged.promise
    } else if (input.text === 'ask') {
      sink.setSteer?.(async () => {})
      sink.item({ id: 'q', type: 'message', text: '城市', questions: [{ id: 'city', text: '哪个城市？', options: ['上海', '北京'] }] })
      return
    }
    sink.item({ id: 'ok', type: 'message', text: input.text === '哪个城市？ 北京' ? '北京报表完成' : '已启动' })
  })
  target = (await f.send('月度报告', { chat: undefined })).chat
  const wx = f.attach('微信')
  const parent = wx.route.receive({ id: '1', text: 'delegate' })
  await waitFor(() => wx.sent.length)
  await wx.route.receive({ id: '2', text: '允许此次' })
  await waitFor(async () => (await f.history()).dispatches[0]?.request)
  assert.equal(wx.sent.length, 1)
  acknowledged.resolve()
  await parent
  await waitFor(() => wx.sent.length === 3)
  assert.equal(wx.sent[1], '已启动')
  assert.match(wx.sent[2], /调度.*月度报告.*哪个城市.*2. 北京/s)
  const [report] = (await f.history()).dispatches
  assert.equal(report.status, 'asyncInput')
  assert.equal(report.summary, '')
  const meta = await f.read()
  assert.equal(meta.chats[0].waiting, 'asyncInput')
  assert.equal(meta.channels[0].waiting, 'asyncInput')
  assert.equal(report.finished, 0)
  await wx.route.receive({ id: '3', text: '2' })
  await waitFor(() => wx.sent.length === 4)
  assert.match(wx.sent[3], /已完成.*北京报表完成/s)
  const { dispatches, turns } = await f.history()
  assert.equal(dispatches.length, 1)
  assert.equal(turns.length, 1)
  const [done] = dispatches
  assert.equal(done.turn, report.turn)
  assert.notEqual(done.current, report.current)
  assert.equal(done.finished, 1)
  assert.equal(done.request, undefined)
  assert.deepEqual((await f.history(target)).turns.at(-1).input.responses, [{ question: '哪个城市？', answer: '北京' }])
})

function dispatchReply({ turn, current, target, request }: any, answers = {}) {
  return { turn, current, target, request: request.id, accept: true, answers }
}

test('Personal Agent and synced private routes resolve the same approvals, blocking questions and live steering once', async t => {
  let target: string
  const replies: unknown[] = []
  const sent = Promise.withResolvers<void>()
  t.after(() => sent.resolve())
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      const result = await input.tools!.tools[2].execute({ id: 'action:agent.dispatch', args: { chat: target, text: 'run' } })
      assert.ok(result.success, result.text)
    } else if (input.text === 'run') {
      for (const title of ['下载文件', '上传文件']) {
        replies.push((await sink.ask({ title, detail: 'local details' }, sink.signal)).accept)
      }
      replies.push({ ...(await sink.ask({ title: '选择', detail: '', questions: [
        { id: 'a', text: '哪个地区？', options: ['欧洲', '亚洲'] }, { id: 'b', text: '哪个月份？' },
      ] }, sink.signal)).answers })
      replies.push((await sink.ask({ title: '输入', detail: '', questions: [
        { id: 'c', text: '只给电脑看的问题', secret: true },
      ] }, sink.signal)).answers.c)
      sink.setSteer!(async text => { replies.push(text) })
      sink.item({ id: 'q', type: 'message', text: '数量', questions: [{ id: 'n', text: '需要几份？' }] })
      await sent.promise
    }
    sink.item({ id: 'm', type: 'message', text: input.text === 'run' ? '汇总完成' : 'ok' })
  })
  target = (await f.send('汇总', { chat: undefined })).chat
  const wx = f.attach('微信'), tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const home = '/chats/' + f.input.chat
  const path = home + '/dispatch-reply'
  const launch = f.send('launch')
  const request = await waitFor(async () => (await f.history()).requests[0])
  await f.read(home + '/reply', { request: request.id, accept: true })
  await launch
  await waitFor(() => tg.sent.at(-1)?.includes('下载文件'))
  const first = dispatchReply((await f.history()).dispatches[0])
  for (const fields of [{ turn: 'wrong' }, { target: f.input.chat }, { current: 'wrong' }, { request: 'wrong' }]) {
    assert.equal((await agentRequest(f.h, path, { ...first, ...fields })).status, 409)
  }
  assert.equal((await agentRequest(f.h, '/chats/' + target + '/dispatch-reply', first)).status, 409)
  assert.equal((await agentRequest(f.h, path, { ...first, scope: 'session' })).status, 400)
  await f.read(path, { ...first, scope: 'once' })
  await waitFor(() => wx.sent.at(-1)?.includes('上传文件'))
  assert.equal((await agentRequest(f.h, path, first)).status, 409)
  await wx.route.receive({ id: 'stale', text: '允许此次', replyTo: 'old' })
  assert.equal(replies.length, 1)
  await tg.route.receive({ id: 'deny', text: '拒绝此次' })
  await waitFor(() => tg.sent.at(-1)?.includes('哪个地区'))
  await tg.route.receive({ id: 'a', text: '2' })
  await waitFor(() => tg.sent.at(-1)?.includes('哪个月份'))
  await tg.route.receive({ id: 'b', text: '六月' })
  await waitFor(() => wx.sent.at(-1)?.includes('私密输入'))
  await wx.route.receive({ id: 'secret', text: '不要转发' })
  assert.equal(replies.length, 3)
  assert.doesNotMatch([...tg.sent, ...wx.sent].join(''), /只给电脑|不要转发|local details/)
  const secret = dispatchReply((await f.history()).dispatches[0], { c: '仅本机' })
  await f.read(path, secret)
  await waitFor(() => wx.sent.at(-1)?.includes('需要几份'))
  const live = dispatchReply((await f.history()).dispatches[0], { n: '5' })
  await f.read(path, live)
  assert.equal((await agentRequest(f.h, path, live)).status, 409)
  assert.equal((await f.history()).dispatches[0].status, 'running')
  sent.resolve()
  await waitFor(() => tg.sent.at(-1)?.includes('汇总完成'))
  assert.deepEqual(replies, [true, false, { a: '亚洲', b: '六月' }, '仅本机', '需要几份？ 5'])
  for (const { sent } of [wx, tg]) assert.equal(sent.filter(m => m.includes('汇总完成')).length, 1)
  assert.equal((await f.history(target)).turns.length, 2)
  assert.equal((await f.history()).turns.length, 1)
})

test('a persisted final question resumes on the original Telegram binding and tracks a second answer in the target', async t => {
  let target: string
  const calls: string[] = []
  async function run(input: Prompt, sink: TurnSink) {
    calls.push(input.text)
    if (input.channel) {
      const launch = await input.tools!.tools[2].execute({ id: 'action:agent.dispatch', args: { chat: target, text: 'start' } })
      assert.ok(launch.success, launch.text)
    }
    const text = input.text === 'start' ? '地区' : input.text === '地区 华东' ? '时间' : ''
    sink.item(text ? { id: 'q', type: 'message', text, questions: [{ id: 'id', text }] }
      : { id: 'a', type: 'message', text: input.text === '时间 周一' ? '最终结果' : 'ok' })
  }
  const f = await fixture(t, run)
  target = (await f.send('分析', { chat: undefined })).chat
  const tg = f.attach('Telegram')
  const launch = tg.route.receive({ id: '1', text: 'launch' })
  await waitFor(() => tg.sent.length)
  await tg.route.receive({ id: '2', text: '允许此次' })
  await launch
  await waitFor(() => tg.sent.at(-1)?.includes('地区'))
  const first = (await f.history()).dispatches[0]
  tg.controller.abort()
  await f.h.host.stop()
  const restored = await fixture(t, run, f.h.dataDir)
  const replacement = restored.attach('Telegram')
  const same = restored.attach('Telegram', tg.id)
  await waitFor(() => same.sent[0]?.includes('地区'))
  assert.deepEqual(calls, ['分析', 'launch', 'start'])
  await same.route.receive({ id: '3', text: '华东' })
  await waitFor(() => same.sent.at(-1)?.includes('时间'))
  const [second] = (await restored.history()).dispatches
  assert.equal(second.turn, first.turn)
  assert.notEqual(second.current, first.current)
  assert.equal((await agentRequest(restored.h, '/chats/' + restored.input.chat + '/dispatch-reply',
    dispatchReply(first, { id: '过时' }))).status, 409)
  await restored.read('/turns', { ...restored.input, chat: target, after: second.current, answers: { id: '周一' } })
  await waitFor(() => same.sent.at(-1)?.includes('最终结果'))
  assert.deepEqual(calls, ['分析', 'launch', 'start', '地区 华东', '时间 周一'])
  const { dispatches } = await restored.history()
  assert.equal(dispatches.length, 1)
  assert.equal(dispatches[0].turn, first.turn)
  assert.equal(dispatches[0].status, 'completed')
  assert.deepEqual(replacement.sent, [])
})

test('two delegated prompts share a mobile queue, invalidate superseded questions and honor sync opt-out', async t => {
  const targets: string[] = []
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      for (const chat of targets) {
        const result = await input.tools!.tools[2].execute({ id: 'action:agent.dispatch', args: { chat, text: 'work' } })
        assert.ok(result.success, result.text)
      }
    } else if (input.text === 'work') {
      sink.item({ id: 'q', type: 'message', text: '回答', questions: [{ id: 'q', text: '请回答' }] })
      return
    }
    sink.item({ id: 'ok', type: 'message', text: input.text })
  })
  for (const name of ['甲', '乙']) targets.push((await f.send(name, { chat: undefined })).chat)
  const wx = f.attach('微信')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const launch = f.send('launch')
  for (const name of ['甲', '乙']) {
    const request = await waitFor(async () => (await f.history()).requests.find((r: any) => r.detail.includes(name)))
    await f.read('/chats/' + f.input.chat + '/reply', { request: request.id, accept: true })
  }
  await launch
  await waitFor(() => wx.sent.at(-1)?.includes('请回答'))
  assert.match(wx.sent.at(-1)!, /甲/)
  assert.doesNotMatch(wx.sent.join(''), /乙/)
  await wx.route.receive({ id: 'answer', text: '甲的回答' })
  await waitFor(() => wx.sent.some(s => s.includes('乙') && s.includes('请回答')))
  await waitFor(() => wx.sent.some(s => s.includes('甲的回答')))
  const pending = (await f.history()).dispatches.find((r: any) => r.target === targets[1])
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: false })
  assert.equal(wx.route.respond({ id: 'late', text: '普通消息' }), false)
  await f.send('无关任务', { chat: targets[1] })
  assert.equal((await agentRequest(f.h, '/chats/' + f.input.chat + '/dispatch-reply',
    dispatchReply(pending, { q: '过期' }))).status, 409)
  assert.equal((await f.history()).dispatches.find((r: any) => r.target === targets[1]).status, 'interrupted')
  assert.doesNotMatch(wx.sent.join(''), /无关任务/)
})

test('a project watch follows new chats and pending questions once, even with no Personal Agent messages', async t => {
  const calls: string[] = []
  const f = await fixture(t, async (input, sink) => {
    calls.push(input.text)
    if (input.text === '报表') {
      sink.item({ type: 'message', id: 'q', text: '月份', questions: [{ id: 'month', text: '哪个月？' }] })
      return
    }
    sink.item({ type: 'message', id: 'final', text: input.text })
  })
  const path = '/chats/' + f.input.chat + '/watch'
  const project = { scope: 'project', target: f.input.project, enabled: true }
  const wx = f.attach('微信')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  await f.read(path, project)
  await f.read(path, project)
  assert.equal((await f.read()).channels[0].watches.length, 1)
  const first = await f.send('报表', { chat: undefined })
  const { turns, dispatches } = await f.history()
  assert.equal(turns.length, 0)
  assert.equal(dispatches.length, 1)
  assert.equal(dispatches[0].afterTurn, null)
  assert.equal(dispatches[0].request.questions[0].id, 'month')
  assert.match(wx.sent[0], /关注.*报表.*哪个月/s)
  await wx.route.receive({ id: 'month', text: '一月' })
  await waitFor(() => wx.sent.some(x => x.includes('已完成')))
  assert.deepEqual(calls, ['报表', '哪个月？ 一月'])
  const [completed] = (await f.history()).dispatches
  assert.equal(completed.turn, first.id)
  assert.notEqual(completed.current, first.id)
  assert.equal(completed.summary, '哪个月？ 一月')
  await f.read(path, { scope: 'chat', target: first.chat, enabled: true })
  await f.send('只通知一次', { chat: first.chat })
  assert.equal(wx.sent.filter(s => s.includes('只通知一次')).length, 1)
  await f.read(path, { ...project, enabled: false })
  await f.send('项目已取消', { chat: undefined })
  assert.equal((await f.history()).dispatches.length, 2)
  await f.send('仍在关注', { chat: first.chat })
  assert.match(wx.sent.at(-1)!, /仍在关注/)
  await f.read('/chats/' + first.chat + '/edit', { archive: true })
  assert.deepEqual((await f.read()).channels[0].watches, [])
  assert.equal((await agentRequest(f.h, path, { scope: 'chat', target: first.chat, enabled: true })).status, 400)
  assert.equal((await agentRequest(f.h, path, { scope: 'chat', target: f.input.chat, enabled: true })).status, 400)
})

test('attaching and removing a watch mid-approval leaves the target in control and does not deliver later results', async t => {
  const f = await fixture(t, async (input, sink) => {
    if (input.text === 'work') {
      const result = await sink.ask({ title: '读取本地文件', detail: 'private' }, sink.signal)
      assert.ok(result.accept)
    }
    sink.item({ type: 'message', id: 'ok', text: '已处理' })
  })
  const tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const ref = await f.read('/turns', { ...f.input, chat: undefined, text: 'work' })
  const req = await waitFor(async () => (await f.history(ref.chat)).requests[0])
  assert.equal((await f.read()).chats[0].waiting, 'approval')
  assert.deepEqual(tg.sent, [])
  const path = '/chats/' + f.input.chat
  const watch = { scope: 'chat', target: ref.chat, enabled: true }
  await f.read(path + '/watch', watch)
  const [report] = (await f.history()).dispatches
  assert.equal(report.request.id, req.id)
  assert.match(tg.sent[0], /关注.*待审批.*读取本地文件/s)
  await f.read(path + '/watch', { ...watch, enabled: false })
  assert.deepEqual((await f.history()).dispatches, [])
  await tg.route.receive({ id: 'late', text: '允许此次' })
  assert.equal((await agentRequest(f.h, path + '/dispatch-reply', dispatchReply(report))).status, 409)
  assert.equal((await f.history(ref.chat)).requests[0].id, req.id)
  await f.read('/chats/' + ref.chat + '/reply', { request: req.id, accept: true })
  await waitFor(async () => (await f.history(ref.chat)).turns[0].status === 'completed')
  assert.doesNotMatch(tg.sent.join(''), /已处理|private/)
})

test('a phone watch persists across restart, resolves only its own prompts and excludes explicit dispatch duplicates', async t => {
  let target: string
  let watches: any
  const results: boolean[] = []
  async function run(input: Prompt, sink: TurnSink) {
    if (input.channel) {
      const call = input.tools!.tools[2]
      const dispatch = input.text === 'launch'
      const action = dispatch ? { id: 'action:agent.dispatch', args: { chat: target, text: 'manual' } }
        : { id: 'action:agent.watch', args: { chat: target, enabled: true } }
      results.push((await call.execute(action)).success)
      watches = JSON.parse((await call.execute({ id: 'action:agent.watches', args: {} })).text)
    } else if (input.text === 'report') {
      const a = await sink.ask({ title: '输入城市', detail: '', questions: [{ id: 'city', text: '城市？' }] }, sink.signal)
      assert.equal(a.answers.city, '成都')
    }
    sink.item({ type: 'message', id: 'final', text: input.text === 'report' ? '天气已更新' : input.text })
  }
  const f = await fixture(t, run)
  target = (await f.send('天气', { chat: undefined })).chat
  const wx = f.attach('微信')
  const launched = wx.route.receive({ id: '1', text: 'follow' })
  await waitFor(() => wx.sent[0]?.includes('关注 Agent'))
  await wx.route.receive({ id: '2', text: '允许此次' })
  await launched
  assert.equal(watches.items[0].target, target)
  assert.doesNotMatch(JSON.stringify(watches), /routes|local|source/)
  wx.controller.abort()
  await f.h.host.stop()
  const restored = await fixture(t, run, f.h.dataDir)
  const same = restored.attach('微信', wx.id)
  const replacement = restored.attach('微信')
  const tg = restored.attach('Telegram')
  const task = restored.send('report', { chat: target })
  await waitFor(() => same.sent[0]?.includes('城市？'))
  await same.route.receive({ id: '3', text: '成都' })
  await task
  await waitFor(() => same.sent.length === 2)
  assert.match(same.sent.at(-1)!, /已完成.*天气已更新/s)
  const explicit = tg.route.receive({ id: '4', text: 'launch' })
  await waitFor(() => tg.sent[0]?.includes('调度 Agent'))
  await tg.route.receive({ id: '5', text: '允许此次' })
  await explicit
  await waitFor(() => tg.sent.some(s => s.includes('已完成')))
  assert.deepEqual(results, [true, true])
  assert.deepEqual(replacement.sent, [])
  assert.equal(same.sent.length, 2)
  assert.equal((await restored.history()).dispatches.length, 2)
})

test('controls steer and stop only the expected turn, retry its original input once and continue in the same chat', async t => {
  const calls: string[] = []
  const messages: string[] = []
  const f = await fixture(t, async (input, sink) => {
    calls.push(input.text)
    if (calls.length === 1) {
      sink.setSteer!(async text => { messages.push(text) })
      await new Promise(resolve => sink.signal.addEventListener('abort', resolve, { once: true }))
    } else if (calls.length === 2) throw Error('sensitive private failure')
    else sink.item({ id: 'answer', type: 'message', text: '完成 ' + input.text })
  })
  const path = '/chats/' + f.input.chat + '/control'
  const first = await f.read('/turns', { ...f.input, chat: undefined, text: '核对' })
  const target = first.chat
  await waitFor(async () => (await f.history(target)).turns[0].steerable)
  const stop = { target, turn: first.turn, action: 'stop' }
  assert.equal((await agentRequest(f.h, path, { ...stop, turn: 'old' })).status, 409)
  assert.equal((await agentRequest(f.h, path, { ...stop, action: 'retry' })).status, 400)
  assert.equal((await agentRequest(f.h, path, { ...stop, action: 'steer' })).status, 400)
  await f.read(path, { ...stop, action: 'steer', text: '先看本月' })
  assert.deepEqual(messages, ['先看本月'])
  assert.equal((await f.history()).dispatches[0].turn, first.turn)
  await f.read(path, stop)
  await waitFor(async () => (await f.history()).dispatches[0].status === 'interrupted')
  assert.equal((await f.read()).chats[0].unreadTurn, null)
  const failed = await f.read(path, { ...stop, action: 'retry' })
  await waitFor(async () => (await f.history()).dispatches.at(-1)?.status === 'failed')
  assert.doesNotMatch(JSON.stringify((await f.history()).dispatches), /private failure/)
  assert.equal((await agentRequest(f.h, path, { ...stop, action: 'retry' })).status, 409)
  const good = await f.read(path, { target, turn: failed.turn, action: 'retry' })
  await waitFor(async () => (await f.history()).dispatches.at(-1)?.status === 'completed')
  await f.read(path, { target, turn: good.turn, action: 'continue', text: '再看上月' })
  await waitFor(async () => (await f.history()).dispatches.at(-1)?.summary === '完成 再看上月')
  assert.deepEqual(calls, ['核对', '核对', '核对', '再看上月'])
  assert.equal((await f.history(target)).turns.length, 4)
  assert.equal((await f.history()).turns.length, 0)
})

test('watch inactivity uses the host sweep once per quiet period, pauses for input and clears on progress', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  const finish = Promise.withResolvers<void>()
  t.after(() => finish.resolve())
  const jobs: TurnSink[] = []
  const f = await fixture(t, async (_input, sink) => {
    jobs.push(sink)
    await finish.promise
    sink.item({ type: 'message', id: 'final', text: '结果' })
  }, undefined, ['flowx-server', 'flowx-agent'])
  const wx = f.attach('微信')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  await f.read('/chats/' + f.input.chat + '/watch', { scope: 'project', target: f.input.project, enabled: true })
  const ref = await f.read('/turns', { ...f.input, chat: undefined, text: '耗时任务' })
  const sink = await waitFor(() => jobs[0])
  const minute = 60_000
  async function tick(count: number) {
    for (let i = 0; i < count; i++) t.mock.timers.tick(minute)
    return (await f.history()).dispatches[0].status
  }
  assert.equal(await tick(9), 'running')
  assert.deepEqual(wx.sent, [])
  assert.equal(await tick(12), 'stalled')
  assert.equal(wx.sent.length, 1)
  assert.match(wx.sent[0], /10 分钟/)
  assert.equal((await f.read()).chats[0].stalled, true)
  sink.item({ type: 'message', id: 'note', phase: 'commentary', text: '继续处理' })
  assert.equal(await tick(1), 'running')
  const approved = sink.ask({ title: '确认', detail: '' }, sink.signal)
  assert.equal(await tick(11), 'approval')
  assert.equal(wx.sent.length, 2)
  const request = (await f.history(ref.chat)).requests[0]
  await f.read('/chats/' + ref.chat + '/reply', { request: request.id, accept: true })
  assert.ok((await approved).accept)
  assert.equal(await tick(11), 'stalled')
  assert.equal(wx.sent.length, 3)
  finish.resolve()
  await waitFor(() => wx.sent.at(-1)?.includes('已完成'))
  assert.equal(await tick(15), 'completed')
  assert.equal(wx.sent.length, 4)
  assert.equal(jobs.length, 1)
})

test('tool controls are permission gated and a stale approval cannot stop a newer turn', async t => {
  const end = Promise.withResolvers<void>()
  t.after(() => end.resolve())
  let target: string
  const attempts: boolean[] = []
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      const call = input.tools!.tools[2]
      const rows = JSON.parse((await call.execute({ id: 'action:agent.sessions', args: {} })).text)
      const row = rows.items.find((r: any) => r.chat === target)
      assert.ok(row.controls.includes('stop'))
      attempts.push((await call.execute({ id: 'action:agent.control', args: { chat: target, turn: row.turn, action: 'stop' } })).success)
    } else if (input.text === 'first') await end.promise
    else await new Promise(resolve => sink.signal.addEventListener('abort', resolve, { once: true }))
    sink.item({ type: 'message', id: 'a', text: '完成' })
  })
  target = (await f.read('/turns', { ...f.input, chat: undefined, text: 'first' })).chat
  const tg = f.attach('Telegram')
  for (const id of ['deny', 'stale', 'current']) {
    const start = tg.route.receive({ id, text: 'stop' })
    await waitFor(() => tg.sent.at(-1)?.includes('停止任务'))
    if (id === 'stale') {
      end.resolve()
      await waitFor(async () => (await f.history(target)).turns[0].status === 'completed')
      await f.read('/turns', { ...f.input, chat: target, text: 'second' })
    }
    await tg.route.receive({ id: id + '-reply', text: id === 'deny' ? '拒绝此次' : '允许此次' })
    await start
    if (id !== 'current') assert.equal((await f.history(target)).turns.at(-1).status, 'running')
  }
  assert.deepEqual(attempts, [false, false, true])
  await waitFor(async () => (await f.history(target)).turns.at(-1).status === 'interrupted')
})

test('one launching turn sends one bounded batch digest and exposes the same terminal counts to the Personal Agent', async t => {
  const targets: string[] = []
  const results: string[] = []
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      const call = input.tools!.tools[2]
      if (input.text === 'summary') results.push((await call.execute({ id: 'action:agent.summary', args: {} })).text)
      else for (const chat of targets) {
        const launch = await call.execute({ id: 'action:agent.dispatch', args: { chat, text: 'work-' + chat } })
        assert.ok(launch.success, launch.text)
      }
    }
    if (input.text === 'work-' + targets[1]) throw new Error('private unreleased error')
    sink.item({ type: 'message', id: 'final', text: input.text.startsWith('work-') ? '检查通过' : 'ok' })
  })
  for (const title of ['对账', '复查']) targets.push((await f.send(title, { chat: undefined })).chat)
  const tg = f.attach('Telegram'), wx = f.attach('微信')
  const done = tg.route.receive({ id: 'run', text: 'launch' })
  for (let i = 0; i < targets.length; i++) {
    await waitFor(() => tg.sent.filter(s => s.includes('调度 Agent')).length > i)
    await tg.route.receive({ id: 'accept-' + i, text: '允许此次' })
  }
  await done
  await waitFor(() => tg.sent.some(text => text.includes('任务汇总')))
  assert.equal(tg.sent.length, 4)
  assert.match(tg.sent.at(-1)!, /失败 1.*已完成 1.*复查.*对账.*检查通过/s)
  assert.doesNotMatch(tg.sent.join(''), /unreleased/)
  assert.deepEqual(wx.sent, [])
  assert.deepEqual((await f.history()).dispatches.map((r: any) => r.delivery), ['sent', 'sent'])
  await f.send('summary')
  assert.deepEqual(JSON.parse(results[0]).counts, { completed: 1, failed: 1 })
  assert.equal((await f.read('/chats/' + f.input.chat + '/organizer')).summary.text, tg.sent.at(-1))
})

test('explicit notes survive restart, are shared only inside Personal Agent and cannot be silently overwritten or used as input history', async t => {
  const prompts: Prompt[] = []
  const results: { success: boolean; text: string }[] = []
  const run = async (input: Prompt, sink: TurnSink) => {
    prompts.push(input)
    if (!input.channel) {
      if (input.tools) results.push(await input.tools.tools[2].execute({ id: 'action:agent.memories', args: {} }))
      sink.item({ type: 'message', id: 'final', text: 'ordinary' })
      return
    }
    const call = input.tools!.tools[2]
    if (input.text.endsWith('remember')) results.push(await call.execute({
      id: 'action:agent.remember', args: { key: '项目背景', value: '青黛' },
    }))
    if (input.text.endsWith('list')) results.push(await call.execute({ id: 'action:agent.memories', args: { query: '青' } }))
    sink.item({ type: 'message', id: 'final', text: 'ok' })
  }
  const f = await fixture(t, run)
  const path = '/chats/' + f.input.chat + '/organizer'
  const wx = f.attach('微信')
  const done = wx.route.receive({ id: 'note', text: 'remember' })
  await waitFor(() => wx.sent.some(s => s.includes('保存长期记忆')))
  assert.deepEqual((await f.read(path)).memories, [])
  await wx.route.receive({ id: 'ok', text: '允许此次' })
  await done
  assert.ok(results[0].success)
  const [note] = (await f.read(path)).memories
  assert.equal(note.value, '青黛')
  wx.controller.abort()
  await f.h.host.stop()
  const restored = await fixture(t, run, f.h.dataDir)
  await restored.attach('Telegram').route.receive({ id: 'read', text: 'list' })
  assert.match(prompts.at(-1)!.text, /长期记忆.*青黛.*当前消息\nlist/s)
  assert.equal(JSON.parse(results[1].text).items.length, 1)
  assert.equal((await restored.history()).turns.at(-1).input.text, 'list')
  const ordinary = await restored.send('list', { chat: undefined })
  assert.equal(prompts.at(-1)!.text, 'list')
  assert.equal(ordinary.status, 'completed', ordinary.error)
  assert.equal(prompts.at(-1)!.tools ? results.at(-1)!.success : false, false)
  assert.equal((await agentRequest(restored.h, '/chats/' + ordinary.chat + '/organizer')).status, 400)
  const update = { operation: 'remember', key: note.key, value: '蓝', revision: note.revision }
  await restored.read(path, update)
  assert.equal((await agentRequest(restored.h, path, update)).status, 409)
  for (const value of ['password=example123', 'sk-abcdefghijklmn', '密码示例', 'x'.repeat(4001)]) {
    assert.equal((await agentRequest(restored.h, path, { operation: 'remember', key: 'a', value })).status, 400)
  }
  await restored.read(path, { operation: 'forget', key: note.key })
  await restored.send('again')
  assert.equal(prompts.at(-1)!.text, 'again')
  assert.doesNotMatch(JSON.stringify(prompts.at(-1)?.history), /青黛|长期记忆/)
})

test('a scheduled digest uses no model, survives restart, and never sends to another binding', async t => {
  const calls: string[] = []
  let at: string
  const run = async (input: Prompt, sink: TurnSink) => {
    calls.push(input.text)
    if (input.channel) {
      const result = await input.tools!.tools[2].execute({ id: 'action:agent.schedule', args: { kind: 'summary', at } })
      assert.ok(result.success, result.text)
    }
    sink.item({ type: 'message', id: 'final', text: 'private output' })
  }
  const f = await fixture(t, run)
  const path = '/chats/' + f.input.chat + '/organizer'
  await f.send('日报', { chat: undefined })
  const wx = f.attach('微信')
  at = new Date(Date.now() + 1600).toISOString()
  const done = wx.route.receive({ id: 'run', text: 'summary' })
  await waitFor(() => wx.sent[0]?.includes('创建定时委托'))
  await wx.route.receive({ id: 'yes', text: '允许此次' })
  await done
  wx.controller.abort()
  await f.h.host.stop()
  const again = await fixture(t, run, f.h.dataDir)
  const same = again.attach('微信', wx.id)
  const other = again.attach('微信')
  await waitFor(() => same.sent.length)
  assert.match(same.sent[0], /会话进展.*已完成 1.*日报/s)
  assert.doesNotMatch(same.sent[0], /private output/)
  assert.deepEqual(other.sent, [])
  const [item] = (await again.read(path)).schedules
  assert.equal(item.state, 'done')
  assert.equal(item.result, same.sent[0])
  assert.equal(item.routes, undefined)
  assert.equal((await again.history()).workflowMessages[0].text, item.result)
  assert.deepEqual(calls, ['日报', 'summary'])
})

test('scheduled work follows the existing question and completion path, skips a waiting target and supports pause, resume and delete', async t => {
  const calls: string[] = []
  const f = await fixture(t, async (input, sink) => {
    calls.push(input.text)
    sink.item(input.text === '任务' ? { type: 'message', id: 'q', text: '地区', questions: [{ id: 'x', text: '地区' }] }
      : { type: 'message', id: 'answer', text: '完成' })
  })
  const chat = (await f.send('项目', { chat: undefined })).chat
  const path = '/chats/' + f.input.chat + '/organizer'
  const create = { operation: 'schedule', kind: 'dispatch', chat, text: '任务' }
  const cron = '15 9 * * *'
  const timezone = 'Asia/Shanghai'
  const daily = await f.read(path, { ...create, cron, timezone })
  assert.match(new Date(daily.next).toISOString(), /T01:15:00/)
  for (const action of ['pause', 'resume', 'delete']) {
    await f.read(path, { operation: 'scheduleControl', id: daily.id, action })
    const [row] = (await f.read(path)).schedules
    if (action === 'pause') assert.equal(row.next, null)
    else if (action === 'resume') assert.ok(row.next > Date.now())
    else assert.equal(row, undefined)
  }
  for (const extra of [{ cron: '* * * * * *' }, { cron, timezone: 'bad' }, { cron, chat: f.input.chat },
    { at: '2020-01-01T00:00:00Z' }, { cron, at: '2099-01-01T00:00:00Z' }]) {
    assert.equal((await agentRequest(f.h, path, { ...create, ...extra })).status, 400)
  }
  const tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const at = new Date(Date.now() + 350).toISOString()
  await f.read(path, { ...create, at })
  await f.read(path, { ...create, at, text: '不应运行' })
  await waitFor(() => tg.sent.some(s => s.includes('地区')))
  await waitFor(async () => (await f.read(path)).schedules.every((s: any) => s.state === 'done'))
  assert.match((await f.read(path)).schedules[0].result, /已跳过/)
  await tg.route.receive({ id: 'answer', text: '华东' })
  await waitFor(() => tg.sent.some(s => s.includes('已完成')))
  assert.deepEqual(calls, ['项目', '任务', '地区 华东'])
  assert.equal((await f.history()).dispatches.length, 1)
})

test('runtime Wiki maintains Markdown topics, exact sources, backlinks, revisions and an index independently of provider memory', async t => {
  const calls: any[] = []
  const f = await fixture(t, async (input, sink) => {
    const call = input.tools!.tools[2]
    calls.push(await call.execute({ id: 'action:agent.remember',
      args: { key: '偏好', value: '来自推断', evidence: '这段文字并非来自用户' } }))
    calls.push(await call.execute({ id: 'action:agent.remember',
      args: { key: '报表', value: '静默覆盖' } }))
    sink.item({ id: 'result', type: 'message', text: 'done' })
  })
  const base = '/chats/' + f.input.chat
  const save = (key: string, value: string, revision?: string) => f.read(base + '/organizer', { operation: 'remember', key, value, revision })
  const wiki = () => f.read(base + '/wiki')
  const p = await save('报表', '周一提交')
  await save('报表', '周二提交，参考 [[风格]] 和 [[缺失]]', p.revision)
  await save('风格', '行文简洁')
  const { pages, index, log, sources } = await wiki()
  assert.match(index, /\[\[报表\]\].*周二/)
  assert.doesNotMatch(index, /周一/)
  assert.match(log, /update.*报表/)
  assert.deepEqual(pages.find((p: any) => p.key === '风格').backlinks, ['报表'])
  assert.deepEqual(pages.find((p: any) => p.key === '报表').missing, ['缺失'])
  assert.equal(sources.length, 3)
  assert.equal(sources.at(-1).excerpt, '周一提交')
  assert.ok(sources.every((s: any) => s.path.endsWith('.md')))
  await f.send('请查看')
  assert.deepEqual(calls.map(r => r.success), [false, false])
  await f.read(base + '/organizer', { operation: 'forget', key: '报表' })
  const after = await wiki()
  assert.equal(after.sources.length, 1)
  assert.doesNotMatch(JSON.stringify(after), /周一|周二|报表/)
  assert.deepEqual(after.pages[0].backlinks, [])
})

test('a missed schedule advances once, rejects a stale claim, then disarms when paused or the runtime stops', t => {
  const now = Date.parse('2027-01-01T00:00:00Z')
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now })
  const dir = makeTempDir()
  const store = agentStore(dir)
  t.after(() => closeFlowxDatabase(dir))
  const home = { id: 'home', owner: 'provider', provider: 'codex', project: store.projects()[0].id,
    title: 'Personal Agent', mode: 'ask', updated: now }
  store.personalChat(home)
  const db = store.organizer
  const lifetime = new AbortController()
  const calls: number[] = []
  const arm = scheduleClock(db, lifetime.signal, () => { calls.push(Date.now()); return 'done' }, () => {})
  const plan = db.add({ chat: home.id, local: true, routes: [], source: null },
    { kind: 'summary', title: 'digest', cron: '* * * * *', timezone: 'UTC' })
  const first = db.earliest()!
  arm()
  t.mock.timers.setTime(now + 180000)
  t.mock.timers.tick(1)
  assert.match(String(db.schedules(home.id)[0].result), /未补跑/)
  assert.equal(db.earliest()!.next, now + 240000)
  assert.equal(Number(db.claim(first, Date.now())), 0)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(59999)
  assert.deepEqual(calls, [now + 240000])
  db.control(home.id, plan.id, 'pause')
  arm()
  assert.equal(db.earliest(), undefined)
  t.mock.timers.tick(60000)
  db.control(home.id, plan.id, 'resume')
  arm()
  lifetime.abort()
  t.mock.timers.tick(60000)
  assert.equal(calls.length, 1)
})

test('bundled PA workflows are private, revision-pinned, non-deletable and preserve switches across restart', async t => {
  const run = async (_: Prompt, sink: TurnSink) => sink.item({ type: 'message', id: 'a', text: 'ok' })
  const f = await fixture(t, run)
  const { definitions, workflows, nodes } = f.h.host.ctx
  const items = await f.read('/automations')
  assert.deepEqual(items.map((item: any) => item.id), ['builtin:pa:briefing', 'builtin:pa:delegate', 'builtin:pa:memory', 'builtin:pa:goal'])
  for (const { id, node, enabled, revision } of items) {
    assert.equal(enabled, true)
    assert.equal(nodes.get(node)?.builtin, true)
    assert.equal(nodes.get(node)?.builtinWorkflow, id)
    assert.ok(definitions.get(id, revision))
    assert.ok(!definitions.list().some(d => d.id === id))
    assert.throws(() => definitions.deleteGraph(id))
    assert.throws(() => definitions.saveGraph({ id, nodes: [{ type: node, id: 'x' }], edges: [] }))
    await assert.rejects(workflows.start(id))
  }
  const { id, node, revision } = items[2]
  const { runId } = await workflows.startTemporary({ nodes: [{ id: 'action', type: node }], edges: [] })
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'failed')
  assert.equal((await agentRequest(f.h, '/automations', { id: 'user', enabled: false })).status, 400)
  assert.equal((await agentRequest(f.h, '/automations', { id, action: 'delete' })).status, 400)
  await f.read('/automations', { id, enabled: false })
  await f.h.host.stop()
  const again = await fixture(t, run, f.h.dataDir)
  assert.equal((await again.read('/automations'))[2].enabled, false)
  await again.send('我的配色偏好是青黛。')
  const path = '/chats/' + again.input.chat + '/organizer'
  assert.deepEqual((await again.read(path)).memories, [])
  await again.read(path, { operation: 'remember', key: '计划', value: '长期' })
  await again.read('/automations', { id, enabled: true })
  await again.send('我的配色偏好是青黛。')
  const latest = await waitFor(async () => (await again.read('/automations'))[2].latest)
  const ctx = again.h.host.ctx
  const record = await ctx.workflows.get(latest.runId)
  assert.equal(record?.revision, revision)
  assert.equal(record?.status, 'completed')
  const events = await ctx.workflows.getEvents(latest.runId)
  assert.doesNotMatch(JSON.stringify(events), /配色|青黛/)
  const updated = ctx.workflows.builtin({ id, title: 'Updated', graph: { nodes: [{ id: 'action', type: node }], edges: [] } })
  assert.notEqual(updated.revision, revision)
  assert.ok(ctx.definitions.get(id, revision))
  assert.equal((await ctx.workflows.get(latest.runId))?.revision, revision)
})

test('automatic Wiki maintenance deduplicates evidence, flags conflicts and restores versions without replaying a turn', async t => {
  const prompts: Prompt[] = []
  const f = await fixture(t, async (input, sink) => {
    prompts.push(input)
    sink.item({ id: 'a', type: 'message', text: '收到' })
  })
  const path = '/chats/' + f.input.chat
  const wiki = () => f.read(path + '/wiki')
  const change = (body: object) => f.read(path + '/organizer', body)
  const key = '配色偏好'
  const wx = f.attach('微信')
  await wx.route.receive({ id: '1', text: '我的配色偏好是青黛。' })
  const before = await waitFor(async () => (await wiki()).pages[0])
  assert.equal(before.key, key)
  assert.equal(before.value, '青黛')
  await f.send('我的配色偏好是青黛')
  await f.send('我的配色偏好是蓝色')
  const page = (await wiki()).pages[0]
  assert.equal(page.value, '青黛')
  assert.equal(page.review.value, '蓝色')
  assert.equal((await wiki()).sources.length, 1)
  const resolve = { operation: 'resolveMemory', key, revision: page.revision, id: page.review.id, accept: true }
  const changed = await change(resolve)
  assert.equal((await wiki()).pages[0].value, '蓝色')
  assert.equal((await agentRequest(f.h, path + '/organizer', resolve)).status, 409)
  const restored = await change({ operation: 'restoreMemory', key, version: page.revision, revision: changed.revision })
  assert.notEqual(restored.revision, page.revision)
  assert.deepEqual((await wiki()).sources.map((s: any) => s.body), ['青黛', '蓝色', '青黛'])
  await f.send('项目经验：先检查配置')
  await f.send('项目经验：再运行测试')
  await f.send('项目经验：再运行测试')
  await f.send('项目经验：密码 abc')
  await f.send('我的偏好是不要记录临时决定')
  await f.send('我的偏好是今天休息')
  await f.send('我的偏好是深色，勿保存')
  await f.send('项目经验：来自普通会话', { chat: undefined })
  await f.send('项目经验：直发消息', { direct: wx.id })
  assert.equal(prompts.length, 11)
  const docs = await wiki()
  assert.equal(docs.pages.length, 2)
  assert.equal(docs.pages[0].value, '先检查配置\n- 再运行测试')
  assert.doesNotMatch(JSON.stringify(docs), /密码|临时决定|今天|直发|普通会话/)
  await change({ operation: 'remember', key: '时效', value: '过期代号，有效至 2020-01-01' })
  assert.ok((await wiki()).pages[0].expired)
  await f.send('查一下时效')
  assert.doesNotMatch(prompts.at(-1)!.text, /过期代号/)
  await change({ operation: 'forget', key, revision: restored.revision })
  assert.doesNotMatch(JSON.stringify(await wiki()), /青黛|蓝色/)
})

test('briefings use one host wake-up, coalesce quiet hours, skip unchanged digests and never catch up after pause', async t => {
  const calls: string[] = []
  const f = await fixture(t, async (input, sink) => {
    calls.push(input.text)
    sink.item({ id: 'a', type: 'message', text: 'private result' })
  }, undefined, [...BASE_ENABLED, 'flowx-schedule', 'flowx-agent'])
  const path = '/chats/' + f.input.chat + '/organizer'
  const id = 'builtin:pa:briefing'
  const chat = (await f.send('编译', { chat: undefined })).chat
  const clock = f.h.host.ctx.get<{ at(at: number, wake: () => void): () => void }>('schedule')!
  const deadlines = new Map<number, () => void>()
  t.mock.method(clock, 'at', (at: number, wake: () => void) => {
    assert.equal(deadlines.size, 0)
    deadlines.set(at, wake)
    return () => deadlines.delete(at)
  })
  const now = Date.parse('2027-01-01T06:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now })
  const schedule = { operation: 'schedule', kind: 'briefing', timezone: 'UTC', morning: '07:00', evening: '23:00', quiet: '22:00-08:00' }
  assert.equal((await agentRequest(f.h, path, { ...schedule, morning: '24:00' })).status, 400)
  const plan = await f.read(path, schedule)
  assert.equal(plan.next, now + 7200000)
  const fire = async (at: number) => {
    t.mock.timers.setTime(at)
    deadlines.get(at)!()
    await f.h.host.ctx.workflows.waitForIdle()
    return (await f.read(path)).schedules[0]
  }
  const first = await fire(plan.next)
  assert.match(first.result, /编译/)
  assert.doesNotMatch(first.result, /private result/)
  assert.equal(first.next, plan.next + 86400000)
  const second = await fire(first.next)
  assert.match(second.result, /没有新变化/)
  assert.equal((await f.history()).workflowMessages.length, 1)
  await f.send('复核', { chat })
  await f.read('/automations', { id, enabled: false })
  assert.equal(deadlines.size, 0)
  t.mock.timers.setTime(second.next + 1)
  await f.read('/automations', { id, enabled: true })
  const third = (await f.read(path)).schedules[0]
  assert.match(third.result, /不补跑/)
  await fire(third.next)
  assert.equal((await f.history()).workflowMessages.length, 2)
  assert.equal((await f.h.host.ctx.workflows.listSummaries({ definitionId: id })).length, 3)
  assert.deepEqual(calls, ['编译', '复核'])
  t.mock.timers.reset()
})

test('an ongoing goal waits for phone approval and an asynchronous answer, hands off evidence and verifies after one repair', async t => {
  const prompts: string[] = []
  let checks = 0
  const f = await fixture(t, async (input, sink) => {
    const text = input.text
    let result = 'ok'
    if (text.includes('当前步骤 1/2')) {
      prompts.push('prepare')
      const permit = await sink.ask({ title: '读取本地报表', detail: '审批' }, sink.signal)
      assert.ok(permit.accept)
      sink.item({ type: 'message', id: 'q', text: '地区', questions: [{ id: 'q', text: '地区' }] })
      return
    } else if (text.includes('华东')) {
      prompts.push('answer')
      result = 'FLOWX_OK: 收集了两份报表'
    } else if (text.includes('当前步骤 2/2')) {
      assert.match(text, /收集了两份报表/)
      if (checks) assert.match(text, /修正格式/)
      prompts.push('merge')
      result = 'FLOWX_OK: 共 7 项'
    } else if (text.includes('仅核验目标')) {
      assert.match(text, /共 7 项/)
      prompts.push('check')
      result = checks++ ? 'FLOWX_VERIFIED: 两份报表共 7 项，已复核' : 'FLOWX_REWORK: 修正格式'
    }
    sink.item({ type: 'message', id: 'final', text: result })
  })
  const first = (await f.send('收集', { chat: undefined })).chat
  const second = (await f.send('合并', { chat: undefined })).chat
  const tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const path = '/chats/' + f.input.chat + '/organizer'
  await f.read(path, { operation: 'goal', title: '周报', steps: [{ chat: first, text: '收集' },
    { chat: second, text: '合并' }], verify: '核对结果', repairs: 1 })
  await waitFor(() => tg.sent.some(text => text.includes('读取本地报表')))
  await tg.route.receive({ id: 'approve', text: '允许此次' })
  await waitFor(() => tg.sent.some(text => text.includes('地区')))
  assert.equal((await f.read(path)).goals[0].position, 0)
  await tg.route.receive({ id: 'answer', text: '华东' })
  await waitFor(() => tg.sent.some(text => text.includes('已通过验收')))
  const [goal] = (await f.read(path)).goals
  assert.equal(goal.state, 'completed')
  assert.equal(goal.attempts, 1)
  assert.equal(goal.position, 2)
  assert.equal(goal.routes, undefined)
  assert.deepEqual(prompts, ['prepare', 'answer', 'merge', 'check', 'merge', 'check'])
  assert.equal(tg.sent.filter(s => s.includes('已通过验收')).length, 1)
  assert.equal(tg.sent.filter(s => s.includes('FLOWX_OK')).length, 0)
  assert.equal((await f.h.host.ctx.workflows.listSummaries({ definitionId: 'builtin:pa:goal' })).length, 5)
})

test('paused goals survive restart, block on missing proof and require current revision to retry or cancel', async t => {
  let calls = 0
  const run = async (input: Prompt, sink: TurnSink) => {
    const text = input.text.includes('当前步骤') ? (++calls === 1 ? '大概好了' : 'FLOWX_OK: 有结果')
      : input.text.includes('仅核验目标') ? 'FLOWX_REWORK: 缺少证据' : 'ok'
    sink.item({ type: 'message', id: 'x', text })
  }
  const f = await fixture(t, run)
  const chat = (await f.send('测试', { chat: undefined })).chat
  const path = '/chats/' + f.input.chat + '/organizer'
  const create = { operation: 'goal', title: '检查', steps: [{ chat, text: '运行测试' }], verify: '全部通过' }
  for (const bad of [{ repairs: 3 }, { steps: [] }, { steps: [{ chat: f.input.chat, text: '检查' }] }]) {
    assert.equal((await agentRequest(f.h, path, { ...create, ...bad })).status, 400)
  }
  const id = 'builtin:pa:goal'
  await f.read('/automations', { id, enabled: false })
  const goal = await f.read(path, create)
  const control = { operation: 'goalControl', id: goal.id, revision: goal.revision, action: 'pause' }
  const paused = await f.read(path, control)
  assert.equal(paused.state, 'paused')
  await f.h.host.stop()
  const again = await fixture(t, run, f.h.dataDir)
  await again.read(path, { ...control, revision: paused.revision, action: 'resume' })
  assert.equal((await again.read(path)).goals[0].state, 'ready')
  assert.equal(calls, 0)
  await again.read('/automations', { id, enabled: true })
  const blocked = () => waitFor(async () => {
    const [row] = (await again.read(path)).goals
    return row.state === 'blocked' && row
  })
  const first = await blocked()
  assert.match(first.note, /缺少明确/)
  assert.equal((await agentRequest(again.h, path, { ...control, action: 'retry' })).status, 409)
  await again.read(path, { ...control, action: 'retry', revision: first.revision })
  const second = await blocked()
  assert.match(second.note, /缺少证据/)
  assert.equal(calls, 2)
  const ended = await again.read(path, { ...control, action: 'cancel', revision: second.revision })
  assert.equal(ended.state, 'cancelled')
  assert.equal((await agentRequest(again.h, path, { ...control, action: 'retry', revision: ended.revision })).status, 400)
})

test('an in-flight desktop answer honors sync opt-out, blocked channels and attachment replacement before delivery', async t => {
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const f = await fixture(t, async (input, sink) => {
    await gates.get(input.text)?.promise
    sink.item({ id: 'answer', type: 'message', text: 'reply ' + input.text })
  })
  const settings = await f.read('/settings')
  const sync = (syncReplies: boolean) => f.read('/settings', { ...settings, syncReplies })
  await sync(true)
  const wx = f.attach('微信')
  const tg = new AbortController()
  const sent: string[] = []
  let blocked = false
  const { agents } = f.h.host.ctx
  const route = agents.prepareChannel({ ...f.input, name: 'Telegram', title: 'Telegram' })()
  agents.attachChannel(route, tg.signal, {
    sendBlocked: () => blocked ? '暂不可用' : undefined,
    async send(text) { sent.push(text) },
  })
  async function during(text: string, update: () => Promise<unknown>) {
    const gate = Promise.withResolvers<void>()
    gates.set(text, gate)
    const turn = f.send(text)
    try {
      await waitFor(async () => (await f.history()).turns.at(-1)?.status === 'running')
      await update()
    } finally { gate.resolve() }
    assert.equal((await turn).status, 'completed')
  }
  await during('private', () => sync(false))
  await during('local', () => sync(true))
  assert.deepEqual(wx.sent, [])
  assert.deepEqual(sent, [])
  let replacement: ReturnType<typeof f.attach> | undefined
  await during('stale', async () => {
    blocked = true
    wx.controller.abort()
    replacement = f.attach('微信', wx.id)
  })
  assert.deepEqual(wx.sent, [])
  assert.deepEqual(replacement!.sent, [])
  assert.deepEqual(sent, [])
  blocked = false
  await f.send('public')
  assert.deepEqual(replacement!.sent, ['reply public'])
  assert.deepEqual(sent, ['reply public'])
})

test('a faulty channel cannot break PA reads, local replies or the other route', async t => {
  const f = await fixture(t, async (input, sink) => {
    sink.item({ id: 'answer', type: 'message', text: input.text })
  })
  const { agents } = f.h.host.ctx
  const route = agents.prepareChannel({ ...f.input, name: '微信', title: '微信' })()
  const peer = new AbortController()
  agents.attachChannel(route, peer.signal, {
    sendBlocked() { throw new Error('private connector failure') },
    async send() { assert.fail('blocked sender') },
  })
  const tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  const data = await f.read()
  assert.ok(data.channels[0].targets.find((r: any) => r.id === route).sendBlocked)
  assert.doesNotMatch(JSON.stringify(data), /private connector failure/)
  assert.equal((await f.send('ok')).status, 'completed')
  assert.deepEqual(tg.sent, ['ok'])
  assert.equal((await agentRequest(f.h, '/turns', { ...f.input, text: 'blocked', direct: route })).status, 409)
})

test('manual deletion, edits and conflict decisions supersede in-flight automatic maintenance', async t => {
  let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined
  t.after(() => gate?.resolve())
  const f = await fixture(t, async (_, sink) => {
    await gate?.promise
    sink.item({ id: 'answer', type: 'message', text: 'ok' })
  })
  const path = '/chats/' + f.input.chat
  const wiki = () => f.read(path + '/wiki')
  const note = (operation: string, value?: string, revision?: string) =>
    f.read(path + '/organizer', { key: '配色偏好', operation, value, revision })
  for (const action of ['delete', 'edit', 'reject']) {
    const saved = await note('remember', '青黛')
    if (action === 'reject') await f.send('我的配色偏好是薄荷绿')
    gate = Promise.withResolvers<void>()
    const turn = f.send('我的配色偏好是薄荷绿')
    await waitFor(async () => (await f.history()).turns.at(-1)?.status === 'running')
    if (action === 'delete') await note('forget', undefined, saved.revision)
    else if (action === 'edit') await note('remember', '蓝色', saved.revision)
    else {
      const [page] = (await wiki()).pages
      await f.read(path + '/organizer', { operation: 'resolveMemory', key: page.key, revision: page.revision,
        id: page.review.id, accept: false })
    }
    gate.resolve()
    assert.equal((await turn).status, 'completed')
    gate = undefined
    await f.h.host.ctx.workflows.waitForIdle()
    const docs = await wiki()
    const expected = action === 'delete' ? [] : [action === 'edit' ? '蓝色' : '青黛']
    assert.deepEqual(docs.pages.map((p: any) => p.value), expected)
    assert.doesNotMatch(JSON.stringify(docs), /薄荷绿/)
  }
})
