import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Prompt, TurnSink } from '../packages/agent/src/provider.ts'
import { agentJson, agentRequest, codexOptions } from './agent-helpers.ts'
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
    await tg.route.receive({ id: round + '-reply', text: '允许' })
    await done
    assert.equal(results[2].success, round === 'ok', results[2].text)
    if (round === 'ok') assert.equal(JSON.parse(results[2].text).chat, target)
    results.length = tg.sent.length = 0
  }
  assert.deepEqual(delegated.map(p => p.text), ['分析报表', '修改上下文', '继续核对'])
  assert.equal(delegated.at(-1)?.history?.length, 4)
})

test('PA discovers empty projects and creates an ordinary worker only on a still valid approval', async t => {
  const workers: Prompt[] = []
  let id = ''
  let receipt: { success: boolean; text: string } | undefined
  const f = await fixture(t, async (input, sink) => {
    if (input.channel) {
      const call = input.tools!.tools[2]
      const result = await call.execute({ id: 'action:agent.projects', args: {} })
      assert.ok(result.success, result.text)
      assert.doesNotMatch(result.text, /cwd|bindings|owner/)
      assert.ok(JSON.parse(result.text).items.some((p: any) => p.project === id && !p.current))
      const args = { project: id, title: '核对报表', text: '计算合计' }
      if (input.text === 'invalid') {
        for (const fields of [{ chat: input.channel.chat }, { mode: 'full-access' }, { project: '../' }, { title: 'x'.repeat(49) }]) {
          assert.equal((await call.execute({ id: 'action:agent.dispatch', args: { ...args, ...fields } })).success, false)
        }
      } else receipt = await call.execute({ id: 'action:agent.dispatch', args })
    } else {
      workers.push(input)
      const answer = await sink.ask({ title: '允许核对', detail: 'private' }, sink.signal)
      assert.ok(answer.accept)
    }
    sink.item({ id: 'final', type: 'message', phase: 'final_answer', text: input.channel ? '收到' : '合计 42' })
  })
  const cwd = makeTempDir()
  id = (await f.read('/projects', { cwd })).id
  assert.equal((await f.send('invalid')).status, 'completed')
  const tg = f.attach('Telegram'), wx = f.attach('微信')
  for (const round of ['deny', 'hidden', 'ok']) {
    const done = tg.route.receive({ id: round, text: 'delegate-' + round })
    await waitFor(() => tg.sent.some(text => text.includes('新建并调度')))
    assert.match(tg.sent.join(''), /核对报表.*计算合计/s)
    assert.equal((await f.read()).chats.length, 0)
    if (round === 'hidden') await f.read('/projects/' + id + '/hide', {})
    await tg.route.receive({ id: round + '-response', text: round === 'deny' ? '拒绝' : '允许' })
    await done
    assert.equal(receipt?.success, round === 'ok', receipt?.text)
    if (round === 'hidden') id = (await f.read('/projects', { cwd })).id
    if (round !== 'ok') tg.sent.length = 0
  }
  await waitFor(() => tg.sent.some(text => text.includes('允许核对')))
  const ref = JSON.parse(receipt!.text)
  assert.equal(ref.created, true)
  assert.equal(workers.length, 1)
  assert.equal(workers[0].mode, 'ask')
  assert.equal(workers[0].text, '计算合计')
  const { chats: [row], channels } = await f.read()
  assert.equal(channels.length, 1)
  assert.equal(row.id, ref.chat)
  assert.equal(row.project, id)
  assert.equal(row.title, '核对报表')
  const center = await f.read('/tasks/center')
  assert.equal(center.dispatches.length, 1)
  assert.equal(center.dispatches[0].status, 'approval')
  assert.equal(center.dispatches[0].target, ref.chat)
  assert.equal(center.chats[0].lastTurn, ref.turn)
  assert.equal(center.chats[0].status, 'approval')
  assert.doesNotMatch(JSON.stringify(center), /routes|cwd|bindings|sessionId|计算合计/)
  await tg.route.receive({ id: 'accept', text: '允许' })
  await waitFor(() => tg.sent.some(text => text.includes('合计 42')))
  assert.deepEqual(wx.sent, [])
  assert.equal((await f.history()).dispatches[0].current, ref.turn)
  const finished = await f.read('/tasks/center')
  assert.equal(finished.dispatches[0].summary, '合计 42')
  assert.equal(finished.dispatches[0].request, undefined)
  assert.equal(finished.chats[0].status, 'completed')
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
  await wx.route.receive({ id: '2', text: '允许' })
  await incoming
  await waitFor(() => wx.sent.some(s => s.includes('待审批')))
  assert.deepEqual(wx.sent.slice(1, 2), ['delegate'])
  assert.match(wx.sent.at(-1)!, /汇总表.*待审批.*访问受限目录.*允许/s)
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
  await wx.route.receive({ id: '3', text: '允许' })
  await wx.route.receive({ id: '3', text: '允许' })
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
    await tg.route.receive({ id: name + '-ok', text: '允许' })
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
      assert.equal(done.delivery, 'pending')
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
  await wx.route.receive({ id: '2', text: '允许' })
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
  await wx.route.receive({ id: 'stale', text: '允许', replyTo: 'old' })
  assert.equal(replies.length, 1)
  await tg.route.receive({ id: 'deny', text: '拒绝' })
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
  await tg.route.receive({ id: '2', text: '允许' })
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
  await tg.route.receive({ id: 'late', text: '允许' })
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
  await wx.route.receive({ id: '2', text: '允许' })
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
  await tg.route.receive({ id: '5', text: '允许' })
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
    await tg.route.receive({ id: id + '-reply', text: id === 'deny' ? '拒绝' : '允许' })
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
    await tg.route.receive({ id: 'accept-' + i, text: '允许' })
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
  await wx.route.receive({ id: 'ok', text: '允许' })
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
  await wx.route.receive({ id: 'yes', text: '允许' })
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

function inspectResult(sink: TurnSink) {
  sink.item({ type: 'activity', id: 'check', status: 'completed', text: 'cat report.txt',
    action: { type: 'read', path: 'report.txt' }, exitCode: 0 })
}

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
    } else if (text.includes('当前步骤 2/2') || text.includes('仅修正第 2 步')) {
      assert.match(text, /收集了两份报表/)
      if (checks) assert.match(text, /修正格式/)
      prompts.push('merge')
      result = 'FLOWX_OK: 共 7 项'
    } else if (text.includes('仅核验目标')) {
      assert.match(text, /共 7 项/)
      inspectResult(sink)
      prompts.push('check')
      result = checks++ ? 'FLOWX_VERIFIED: 两份报表共 7 项，已复核' : 'FLOWX_REWORK: 2 | 修正格式'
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
  const center = await f.read('/tasks/center')
  assert.equal(center.goals[0].turn, center.dispatches[0].turn)
  assert.equal(center.dispatches[0].status, 'approval')
  assert.equal(center.goals[0].routes, undefined)
  await tg.route.receive({ id: 'approve', text: '允许' })
  await waitFor(() => tg.sent.some(text => text.includes('地区')))
  assert.equal((await f.read(path)).goals[0].position, 0)
  await tg.route.receive({ id: 'answer', text: '华东' })
  await waitFor(() => tg.sent.some(text => text.includes('已通过验收')))
  const [goal] = (await f.read(path)).goals
  assert.equal(goal.state, 'completed')
  assert.deepEqual((await f.read('/tasks/center')).goals[0], goal)
  assert.equal(goal.attempts, 1)
  assert.equal(goal.position, 2)
  assert.equal(goal.routes, undefined)
  assert.deepEqual(prompts, ['prepare', 'answer', 'merge', 'check', 'merge', 'check'])
  assert.equal(tg.sent.filter(s => s.includes('已通过验收')).length, 1)
  assert.equal(tg.sent.filter(s => s.includes('FLOWX_OK')).length, 0)
  assert.equal((await f.h.host.ctx.workflows.listSummaries({ definitionId: 'builtin:pa:goal' })).length, 5)
})

test('PA plans one ordered delegation, reuses a new worker, corrects only the named step and gates final effects', async t => {
  const prompts: Prompt[] = []
  let project: string
  let checks = 0
  const f = await fixture(t, async (input, sink) => {
    let text = '计划已提交'
    if (input.channel) {
      const call = input.tools!.tools[2]
      const worker = { project, title: '对账' }
      const args = { title: '周末对账', steps: [{ ...worker, text: '整理成本' }, { ...worker, text: '整理收入' }],
        verify: '检查两项均为含税金额', finalize: '归档已验收报表' }
      const goal = (plan: object) => call.execute({ id: 'action:agent.goal', args: plan })
      for (const fields of [{ chat: 'bad' }, { mode: 'full-access' }, { project: 'missing' }]) {
        assert.equal((await goal({ ...args, steps: [{ ...args.steps[0], ...fields }] })).success, false)
      }
      assert.equal((await goal({ ...args, steps: [{ text: '缺少目标' }] })).success, false)
      const first = await goal({ ...args, steps: [args.steps[0], { text: args.steps[1].text }] })
      assert.equal(first.success, true, first.text)
      assert.equal(JSON.parse(first.text).steps[0].chat, '')
      assert.equal((await goal(args)).text, first.text)
      assert.equal((await goal({ ...args, title: '另一份对账单' })).success, false)
    } else {
      prompts.push(input)
      if (input.verification) {
        inspectResult(sink)
        assert.ok(!input.history?.length && !input.session && !input.projectChat && !input.tools && !input.mcp)
        assert.match(input.text, /收入 100/)
        if (checks) assert.match(input.text, /成本 62/)
        text = checks++ ? 'FLOWX_VERIFIED: 两项均含税，净额 38' : 'FLOWX_REWORK: 1 | 成本不含税'
      } else if (input.text.includes('仅修正第 1 步')) {
        assert.match(input.text, /成本不含税/)
        text = 'FLOWX_OK: 成本 62'
      } else if (input.text.includes('验收后操作 · ')) {
        assert.equal(checks, 2)
        assert.match(input.text, /净额 38/)
        text = 'FLOWX_OK: 归档编号 321'
      } else {
        assert.doesNotMatch(input.text, /归档/)
        text = input.text.includes('当前步骤 1/2') ? 'FLOWX_OK: 成本 60' : 'FLOWX_OK: 收入 100'
      }
    }
    sink.item({ id: 'final', type: 'message', text })
  })
  project = f.input.project
  const tg = f.attach('Telegram')
  const plan = tg.route.receive({ id: 'plan', text: '按周整理成本和收入，核对后归档' })
  await waitFor(() => tg.sent.some(s => s.includes('创建持续目标')))
  assert.match(tg.sent.join(''), /成本.*收入.*只读验收.*原步骤内修正或重新规划.*归档/s)
  assert.equal((await f.read()).chats.length, 0)
  await tg.route.receive({ id: 'approve-plan', text: '允许' })
  await plan
  await waitFor(() => tg.sent.some(s => s.includes('已通过验收')))
  const { goals, dispatches } = await f.read('/tasks/center')
  assert.equal(goals.length, 1)
  const [g] = goals
  assert.equal(g.state, 'completed')
  assert.equal(g.note, '归档编号 321')
  assert.equal(g.verification, '两项均含税，净额 38')
  assert.equal(g.steps[0].chat, g.steps[1].chat)
  assert.equal(g.steps[0].evidence, '成本 62')
  assert.equal(g.attempts, 1)
  assert.equal(prompts.length, 6)
  assert.deepEqual(dispatches.reverse().map((r: any) => r.stage), ['work', 'work', 'verify', 'repair', 'verify', 'finalize'])
  assert.ok(dispatches.every((r: any) => r.goal === g.id && (r.target === g.steps[0].chat) === (r.stage !== 'verify')))
  assert.equal(new Set(dispatches.map((r: any) => r.target)).size, 3)
  assert.equal(tg.sent.filter(s => s.includes('已通过验收')).length, 1)
})

test('Codex goal verification uses an independent read-only thread on the same ordinary app server', async t => {
  const host = await hostFor(t, codexOptions())
  const { channels: [home] } = await agentJson(host)
  const path = '/chats/' + home.id + '/organizer'
  await agentJson(host, path, { operation: 'goal', title: 'mock 目录核验', verify: '检查项目目录',
    steps: [{ project: home.project, title: '核对项目', text: '读取目录' }] })
  const goal = await waitFor(async () => {
    const [row] = (await agentJson(host, path)).goals
    return ['completed', 'blocked'].includes(row.state) && row
  })
  assert.equal(goal.state, 'completed', goal.note)
  const worker = JSON.parse(goal.steps[0].evidence)
  const review = JSON.parse(goal.verification)
  assert.equal(review.pid, worker.pid)
  assert.equal(review.cwd, worker.cwd)
  assert.notEqual(review.thread, worker.thread)
})

test('long mobile goal approvals keep post-verification effects visible before the steps are clipped', async t => {
  let project: string
  const f = await fixture(t, async (input, sink) => {
    if (!input.channel) throw Error('unexpected worker')
    await input.tools!.tools[2].execute({ id: 'action:agent.goal', args: {
      title: '导出', verify: '8 项全部通过', finalize: '提交导出功能并发布',
      steps: [{ project, title: '回归', text: '执行回归测试。'.repeat(200) }],
    } })
    sink.item({ id: 'receipt', type: 'message', text: '已收到决定' })
  })
  project = f.input.project
  const wx = f.attach('微信')
  const received = wx.route.receive({ id: 'long', text: '安排导出回归' })
  const approval = await waitFor(() => wx.sent.find(text => text.includes('创建持续目标')))
  await wx.route.receive({ id: 'decline', text: '拒绝' })
  await received
  assert.match(approval, /通过后由末步会话执行 · 提交导出功能并发布.*8 项全部通过.*完整详情见 Flowx/s)
  assert.equal((await f.read('/tasks/center')).goals.length, 0)
  assert.equal((await f.read()).chats.length, 0)
})

test('an unbound reviewer sees the worker files, including after a question and host restart', async t => {
  const dir = makeTempDir()
  const prompts: Prompt[] = []
  const run = async (input: Prompt, sink: TurnSink) => {
    prompts.push(input)
    if (input.verification && prompts.length === 3) {
      sink.item({ id: 'q', type: 'message', text: '核验范围', questions: [{ id: 'scope', text: '范围' }] })
      return
    }
    if (input.verification) inspectResult(sink)
    sink.item({ id: 'result', type: 'message', text: input.verification ? 'FLOWX_VERIFIED: 逐行核对 8 项' : 'FLOWX_OK: 生成 8 项' })
  }
  const f = await fixture(t, run, dir)
  const worker = (await f.send('准备', { chat: undefined, project: '' })).chat
  const path = '/chats/' + f.input.chat
  await f.read(path + '/organizer', { operation: 'goal', title: '汇总', steps: [{ chat: worker, text: '列出项目' }], verify: '检查清单' })
  const report = await waitFor(async () => (await f.history()).dispatches.find((r: any) => r.request))
  assert.notEqual(report.target, worker)
  await f.h.host.stop()
  const again = await fixture(t, run, dir)
  await again.read(path + '/dispatch-reply', dispatchReply(report, { scope: '所有行' }))
  await waitFor(async () => (await again.read(path + '/organizer')).goals[0].state === 'completed')
  assert.equal(prompts.length, 4)
  for (const input of prompts.slice(2)) {
    assert.equal(input.verification, true)
    assert.equal(input.cwd, prompts[1].cwd)
    assert.ok(!input.tools && !input.session && !input.projectChat)
  }
  assert.equal((await again.history(report.target)).workspace, prompts[1].cwd)
  await again.send('新的普通任务', { chat: report.target, project: '' })
  assert.notEqual(prompts.at(-1)?.cwd, prompts[1].cwd)
})

test('worker activity during review or before resuming finalization invalidates the verdict without repeating work', async t => {
  let checks = 0
  let work = 0
  let writes = 0
  let gate = Promise.withResolvers<void>()
  const f = await fixture(t, async (input, sink) => {
    if (input.verification) {
      checks++
      await gate.promise
    } else if (input.text.includes('验收后操作 · ')) writes++
    else if (input.text.includes('当前步骤 ')) work++
    if (input.verification) inspectResult(sink)
    sink.item({ id: 'result', type: 'message', text: input.verification ? 'FLOWX_VERIFIED: 核对 8 行' : 'FLOWX_OK: 生成 8 行' })
  })
  const path = '/chats/' + f.input.chat + '/organizer'
  const goal = async () => (await f.read(path)).goals[0]
  const plan = await f.read(path, { operation: 'goal', title: '汇总', verify: '核对清单', finalize: '提交清单',
    steps: [{ project: f.input.project, title: '清单', text: '生成清单' }] })
  const control = async (action: string) => f.read(path, { operation: 'goalControl', id: plan.id, action, revision: (await goal()).revision })
  await waitFor(() => checks === 1)
  const chat = (await goal()).steps[0].chat
  await f.send('修改清单', { chat })
  gate.resolve()
  const settled = async () => waitFor(async () => {
    const row = await goal()
    return ['blocked', 'completed'].includes(row.state) && row
  })
  const first = await settled()
  assert.equal(writes, 0)
  assert.equal(first.phase, 'verify')
  assert.equal(first.state, 'blocked')
  gate = Promise.withResolvers<void>()
  await control('retry')
  await waitFor(() => checks === 2)
  await control('pause')
  gate.resolve()
  await waitFor(async () => (await goal()).phase === 'finalize')
  await f.send('再修改清单', { chat })
  await control('resume')
  const second = await settled()
  assert.equal(writes, 0)
  assert.equal(second.phase, 'verify')
  assert.equal(second.verification, undefined)
  await control('retry')
  assert.equal((await settled()).state, 'completed')
  assert.deepEqual({ work, checks, writes }, { work: 1, checks: 3, writes: 1 })
})

test('goal restart consumes saved receipts once and leaves uncertain effects for explicit reconciliation', async t => {
  const dir = makeTempDir()
  const store = agentStore(dir)
  const project = store.projects()[0].id
  const home = { id: 'home', owner: 'personal-test', provider: 'codex', project, title: 'Personal Agent', mode: 'ask', updated: 1 }
  store.personalChat(home)
  const dest = { chat: home.id, source: null, routes: [], local: true }
  for (const id of ['saved', 'uncertain']) {
    const target = { ...home, id, title: id }
    const step = { project, chat: id, mode: home.mode, title: id, text: '生成报告' }
    const goal = store.goals.create(dest, { title: id, verify: '报告编号', steps: [step], repairs: 1 })
    const source = { ...dest, goal: goal.id, goalRevision: goal.revision, stage: goal.phase, project, title: id }
    const turn = { id, chat: id, status: 'running' as const, items: [] }
    const start = (key: string) => store.start(target, { ...turn, id: key }, { text: step.text, images: [] },
      undefined, undefined, undefined, source)
    start(id)
    assert.throws(() => start(id + '-stale'), /目标状态已变化/)
    assert.equal(store.history(id).length, 1)
    if (id === 'saved') store.save({ ...turn, status: 'completed', items: [{ type: 'message', id: 'a', text: 'FLOWX_OK: 编号 55' }] },
      undefined, undefined, undefined, { delegation: { source } })
  }
  closeFlowxDatabase(dir)
  const checks: string[] = []
  const run = async (input: Prompt, sink: TurnSink) => {
    assert.equal(input.verification, true)
    checks.push(input.text)
    inspectResult(sink)
    sink.item({ id: 'final', type: 'message', text: 'FLOWX_VERIFIED: 已查到对应编号' })
  }
  const f = await fixture(t, run, dir)
  const path = '/chats/' + f.input.chat + '/organizer'
  const list = async () => (await f.read(path)).goals
  await waitFor(async () => (await list()).some((g: any) => g.state === 'completed'))
  const blocked = (await list()).find((g: any) => g.title === 'uncertain')
  assert.equal(blocked.state, 'blocked')
  assert.equal(blocked.uncertain, true)
  assert.equal(checks.length, 1)
  assert.match(checks[0], /编号 55/)
  const control = { operation: 'goalControl', id: blocked.id, revision: blocked.revision, action: 'confirm' }
  assert.equal((await agentRequest(f.h, path, control)).status, 400)
  assert.equal((await agentRequest(f.h, path, { ...control, revision: undefined, action: 'retry' })).status, 409)
  const confirmed = { ...control, evidence: '已核实编号 66' }
  await f.read(path, confirmed)
  assert.equal((await agentRequest(f.h, path, confirmed)).status, 409)
  await waitFor(async () => (await list()).every((g: any) => g.state === 'completed'))
  assert.equal(checks.length, 2)
  assert.match(checks[1], /已核实编号 66/)
  await f.h.host.stop()
  const again = await fixture(t, run, dir)
  assert.equal((await again.read('/tasks/center')).goals.filter((g: any) => g.state === 'completed').length, 2)
  assert.equal(checks.length, 2)
})

test('reconciliation from a phone requires the quoted user evidence and a decision, then verifies without replay', async t => {
  let work = 0
  let checks = 0
  const responses: boolean[] = []
  const f = await fixture(t, async (input, sink) => {
    if (!input.channel) {
      if (input.verification) {
        checks++
        assert.match(input.text, /已核对 47 行/)
      } else work++
      if (input.verification) inspectResult(sink)
      sink.item({ id: 'a', type: 'message', text: input.verification ? 'FLOWX_VERIFIED: 47 行核对一致' : '可能已完成' })
      return
    }
    const call = input.tools!.tools[2]
    const [row] = JSON.parse((await call.execute({ id: 'action:agent.goals', args: {} })).text).items
    const args = { id: row.id, revision: row.revision, action: 'confirm', evidence: input.text.includes('47') ? '已核对 47 行' : '猜测的结果' }
    responses.push((await call.execute({ id: 'action:agent.goalControl', args })).success)
    sink.item({ id: 'a', type: 'message', text: '核对请求已处理' })
  })
  const wx = f.attach('微信')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  await f.read('/chats/' + f.input.chat + '/organizer', { operation: 'goal', title: '报表',
    steps: [{ project: f.input.project, title: '整理报表', text: '整理明细' }], verify: '核对 47 行' })
  await waitFor(() => wx.sent.some(s => s.includes('重试可能重复执行')))
  await wx.route.receive({ id: 'bad', text: '进度怎样' })
  for (const id of ['no', 'yes']) {
    wx.sent.length = 0
    const done = wx.route.receive({ id, text: '已核对 47 行，请继续验收' })
    await waitFor(() => wx.sent.some(s => s.includes('采纳核对结果')))
    assert.equal(checks, 0)
    await wx.route.receive({ id: id + '-decision', text: id === 'yes' ? '允许' : '拒绝' })
    await done
  }
  await waitFor(() => wx.sent.some(s => s.includes('已通过验收')))
  assert.deepEqual(responses, [false, false, true])
  assert.equal(work, 1)
  assert.equal(checks, 1)
})

test('goal keys survive settlement, live duplicates coalesce, and ambiguous verdicts never authorize another write', async t => {
  let verdict = ''
  let writes = 0
  const f = await fixture(t, async (input, sink) => {
    if (!input.verification) writes++
    else inspectResult(sink)
    sink.item({ id: 'a', type: 'message', text: input.verification ? verdict : 'FLOWX_OK: 清单 3 项' })
  })
  const path = '/chats/' + f.input.chat + '/organizer'
  const create = { operation: 'goal', requestId: 'submit-a', title: '生成清单', verify: '恰好 3 项', finalize: '归档',
    steps: [{ project: f.input.project, title: '清单', text: '列出所有项' }] }
  await f.read('/automations', { id: 'builtin:pa:goal', enabled: false })
  const first = await f.read(path, create)
  const duplicate = { ...create, requestId: 'submit-b' }
  assert.equal((await f.read(path, duplicate)).id, first.id)
  assert.equal((await agentRequest(f.h, path, { ...create, finalize: '新指令' })).status, 400)
  assert.equal((await f.read()).chats.length, 0)
  const control = { operation: 'goalControl', id: first.id, action: 'retry' }
  let revision = first.revision
  for (verdict of ['FLOWX_REWORK: 缺编号', 'FLOWX_REWORK: 8 | 未知步骤', 'FLOWX_VERIFIED: ok',
    'FLOWX_REWORK: 1 | ok', 'FLOWX_VERIFIED: ...!', 'FLOWX_VERIFIED: 不通过',
    'FLOWX_VERIFIED: 3 项\nFLOWX_BLOCKED: 尚未核实']) {
    if (revision === first.revision) await f.read('/automations', { id: 'builtin:pa:goal', enabled: true })
    else await f.read(path, { ...control, revision })
    const row = await waitFor(async () => {
      const [goal] = (await f.read(path)).goals
      return goal.state === 'blocked' && goal.revision !== revision && goal
    })
    assert.equal(row.phase, 'verify')
    assert.equal(row.attempts, 0)
    assert.equal((await agentRequest(f.h, path, { ...control, action: 'confirm', evidence: '假回执', revision: row.revision })).status, 400)
    revision = row.revision
  }
  assert.equal(writes, 1)
  await f.read(path, { ...control, action: 'cancel', revision })
  assert.equal((await f.read(path, duplicate)).state, 'cancelled')
  assert.equal((await f.read(path, create)).state, 'cancelled')
  assert.equal((await f.read(path)).goals.length, 1)
})

test('paused goals survive restart, block on missing proof and require current revision to retry or cancel', async t => {
  let calls = 0
  const run = async (input: Prompt, sink: TurnSink) => {
    if (input.verification) inspectResult(sink)
    const text = input.text.includes('当前步骤') ? (++calls === 1 ? '大概好了' : 'FLOWX_OK: 有结果')
      : input.text.includes('仅核验目标') ? 'FLOWX_REWORK: 1 | 缺少证据' : 'ok'
    sink.item({ type: 'message', id: 'x', text })
  }
  const f = await fixture(t, run)
  const chat = (await f.send('测试', { chat: undefined })).chat
  const path = '/chats/' + f.input.chat + '/organizer'
  const create = { operation: 'goal', title: '检查', repairs: 0, steps: [{ chat, text: '运行测试' }], verify: '全部通过' }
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

test('PA approves only single project checks, queues excess delegates and routes risky work to the original IM peer', async t => {
  const calls: string[] = []
  const decisions: boolean[] = []
  const f = await fixture(t, async (input, sink) => {
    if (input.text === 'first') {
      calls.push('first')
      const ask = (command: string) => sink.ask({ title: '允许 Codex 运行此命令吗？', kind: 'command',
        commandCwd: input.cwd, detail: command, command, session: { key: 'shell', hint: 'all commands' } }, sink.signal)
      const check = await ask('git status --short')
      assert.equal(check.scope, 'once')
      decisions.push(check.accept)
      decisions.push((await ask('git push origin main')).accept)
      decisions.push((await ask('git reset --hard')).accept)
    } else if (input.text === 'second') calls.push('second')
    sink.item({ id: 'a', type: 'message', text: 'finished ' + input.text })
  })
  const a = await f.send('A', { chat: undefined })
  const b = await f.send('B', { chat: undefined })
  const tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true, concurrency: 1 })
  const path = '/chats/' + f.input.chat + '/control'
  const delegate = (r: any, text: string) => f.read(path, { target: r.chat, turn: r.id, action: 'continue', text })
  await delegate(a, 'first')
  await waitFor(() => tg.sent.some(s => s.includes('git push')))
  assert.doesNotMatch(tg.sent.join(''), /status --short|允许此次对话/)
  await delegate(b, 'second')
  assert.equal((await f.history(b.chat)).turns.at(-1).status, 'queued')
  assert.deepEqual(calls, ['first'])
  await tg.route.receive({ id: 'accept', text: 'ＯＫ！' })
  await waitFor(() => tg.sent.some(s => s.includes('git reset')))
  await tg.route.receive({ id: 'deny', text: '不同意。' })
  await waitFor(async () => (await f.history()).dispatches.every((r: any) => r.finished))
  assert.deepEqual(calls, ['first', 'second'])
  assert.deepEqual(decisions, [true, true, false])
  assert.equal((await f.history()).dispatches.find((r: any) => r.target === a.chat).approved, 1)
})

test('PA replans only approved steps, in verifier order, then checks new evidence before finalizing', async t => {
  const calls: string[] = []
  let review = 0
  const f = await fixture(t, async (input, sink) => {
    let text = 'FLOWX_OK: 核对 7 行'
    if (input.verification) {
      inspectResult(sink)
      calls.push('verify')
      text = review++ ? 'FLOWX_VERIFIED: 抽查 7 行一致' : 'FLOWX_REPLAN: 2,1 | 实际缺少税额，先改公式再补明细'
    } else if (input.text.includes('按新方案补救')) {
      assert.match(input.text, /先改公式再补明细/)
      calls.push('fix' + input.text.match(/补救第 (\d)/)?.[1])
    } else if (input.text.includes('验收后操作 · ')) calls.push('finalize')
    else if (input.text.includes('当前步骤')) calls.push('work')
    sink.item({ id: 'result', type: 'message', text })
  })
  const a = await f.send('A', { chat: undefined }), b = await f.send('B', { chat: undefined })
  const path = '/chats/' + f.input.chat + '/organizer'
  await f.read(path, { operation: 'goal', title: '税额', steps: [{ chat: a.chat, text: '明细' }, { chat: b.chat, text: '公式' }],
    verify: '核对合计', repairs: 1, finalize: '归档' })
  const goal = await waitFor(async () => (await f.read(path)).goals.find((g: any) => ['blocked', 'completed'].includes(g.state)))
  assert.equal(goal.state, 'completed', goal.note)
  assert.equal(goal.attempts, 1)
  assert.equal(goal.checks, 1)
  assert.deepEqual(calls, ['work', 'work', 'verify', 'fix2', 'fix1', 'verify', 'finalize'])
  assert.equal((await f.history()).workflowMessages.length, 1)
})

test('PA will not finalize from verdict text alone or repeat a step in the same replan', async t => {
  let verdict = 'FLOWX_VERIFIED: 逐行核对 42 条一致'
  let probe = ''
  const work: string[] = []
  const f = await fixture(t, async (input, sink) => {
    if (!input.verification) work.push(input.text)
    else if (probe) sink.item({ id: 'probe', type: 'activity', status: 'completed', text: probe,
      action: { type: 'command' }, exitCode: 0 })
    else if (verdict.includes('REPLAN')) inspectResult(sink)
    sink.item({ id: 'result', type: 'message', text: input.verification ? verdict : 'FLOWX_OK: 完成 42 条' })
  })
  const worker = await f.send('init', { chat: undefined })
  const path = '/chats/' + f.input.chat + '/organizer'
  await f.read(path, { operation: 'goal', title: '结算', steps: [{ chat: worker.chat, text: '统计' }], verify: '检查', finalize: '归档' })
  const blocked = () => waitFor(async () => (await f.read(path)).goals.find((g: any) => g.state === 'blocked'))
  let first = await blocked()
  assert.match(first.note, /实际检查/)
  for (probe of ["/bin/zsh -lc 'echo ok'", 'git --version', 'pnpm test || true', '/usr/bin/true']) {
    await f.read(path, { operation: 'goalControl', id: first.id, revision: first.revision, action: 'retry' })
    first = await blocked()
    assert.match(first.note, /实际检查/)
  }
  probe = ''
  verdict = 'FLOWX_REPLAN: 1,1 | 重复汇总 2 次'
  await f.read(path, { operation: 'goalControl', id: first.id, revision: first.revision, action: 'retry' })
  assert.match((await blocked()).note, /验收未通过/)
  assert.equal(work.length, 2)
})

test('pending PA completion survives restart for the same binding only, without another model call', async t => {
  const dir = makeTempDir()
  const done = Promise.withResolvers<void>()
  let runs = 0
  const run = async (input: Prompt, sink: TurnSink) => {
    runs++
    if (input.text === 'job') await done.promise
    sink.item({ id: 'a', type: 'message', text: 'result ' + input.text })
  }
  const f = await fixture(t, run, dir)
  const task = await f.send('initial', { chat: undefined })
  const tg = f.attach('Telegram')
  await f.read('/settings', { ...await f.read('/settings'), syncReplies: true })
  await f.read('/chats/' + f.input.chat + '/control', { target: task.chat, turn: task.id, action: 'continue', text: 'job' })
  tg.controller.abort()
  done.resolve()
  await waitFor(async () => (await f.history()).dispatches[0]?.finished)
  await f.h.host.stop()
  const again = await fixture(t, run, dir)
  const wrong = again.attach('Telegram')
  const original = again.attach('Telegram', tg.id)
  await waitFor(() => original.sent.length)
  original.controller.abort()
  const next = again.attach('Telegram', tg.id)
  assert.match(original.sent.join(''), /result job/)
  assert.deepEqual([wrong.sent, next.sent], [[], []])
  assert.equal(runs, 2)
})

test('PA history opens a bounded window, retaining old child links and expanding on demand', async t => {
  const f = await fixture(t, async (input, sink) => { sink.item({ id: 'a', type: 'message', text: input.text }) })
  const ref = await f.send('first', { chat: undefined })
  await f.read('/chats/' + f.input.chat + '/control', { target: ref.chat, turn: ref.id, action: 'continue', text: 'job' })
  for (let i = 0; i < 42; i++) await f.send('message ' + i)
  const current = await f.history()
  assert.equal(current.more, true)
  assert.equal(current.turns.length, 40)
  assert.equal(current.turns[0].input.text, 'message 2')
  assert.equal(current.children[0].target, ref.chat)
  const earlier = await f.read('/chats/' + f.input.chat + '?page=2')
  assert.equal(earlier.turns.length, 42)
  assert.equal(earlier.more, undefined)
})

test('a crash before the launch reply recovers only unreported results, with no resubmission', async t => {
  const dir = makeTempDir()
  const run = async () => assert.fail('must not replay a saved task')
  const initial = await fixture(t, run, dir)
  const tg = initial.attach('Telegram')
  const { chat, project, provider } = initial.input
  await initial.h.host.stop()
  const store = agentStore(dir)
  const input = { text: 'test', images: [] }
  for (const id of ['finished', 'interrupted']) {
    const entry = { id, owner: 'personal-test', provider, project, title: id, mode: 'ask', updated: Date.now() }
    const source = { chat, source: null, title: id, project, routes: [tg.id], local: false }
    const turn = { id, chat: id, status: 'running' as const, items: [] }
    store.start(entry, turn, input, undefined, undefined, undefined, source)
    if (id === 'finished') store.save({ ...turn, status: 'completed', items: [{ type: 'message', id: 'a', text: '成果已保存' }] },
      undefined, undefined, undefined, { delegation: { source } })
  }
  closeFlowxDatabase(dir)
  const restored = await fixture(t, run, dir)
  const same = restored.attach('Telegram', tg.id)
  await waitFor(async () => (await restored.history()).dispatches.every((d: any) => d.delivery === 'sent'))
  assert.equal(same.sent.length, 2)
  assert.match(same.sent.join(''), /成果已保存/)
  assert.match(same.sent.join(''), /已中断/)
  await restored.h.host.stop()
  const after = await fixture(t, run, dir)
  assert.deepEqual(after.attach('Telegram', tg.id).sent, [])
})
