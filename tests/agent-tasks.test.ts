import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentProvider, IssueLink } from '../packages/agent/src/provider.ts'
import { agentStore } from '../packages/agent/src/store.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir, waitFor, writeGraph, writeSteps } from './helpers.ts'
import { agentJson as read, agentRequest as api, gitProject } from './agent-helpers.ts'
import { BASE_ENABLED, hostFor, openSse, startExampleHost, type TestHost } from './host-helpers.ts'

const schedule = { concurrency: 1, maxQueued: 32, worktree: false }
const issue: IssueLink = { app: 'tapd', id: '19', kind: 'bug', site: '', project: '42', title: '无法登录' }

const until = (check: () => Promise<any>) => waitFor(check, 'Agent task', 8000)

function register(h: TestHost, run: AgentProvider['run'], id = 'fixture') {
  return h.host.ctx.plugin({ name: id, inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id, name: 'Fixture', history: 'messages',
      modes: [{ id: 'default', policy: 'ask', name: 'Default' }], async models() { return [] }, run })
  } })
}

test('navigation streams running project, private channel and workflow chats independently of workflow runs', async t => {
  const workflowDir = makeTempDir()
  const provider = 'fixture'
  writeSteps(workflowDir, 'work', ['agent.queue'], ['agent.call', { provider, text: 'private task' }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { agents, workflows } = h.host.ctx
  const project = agents.channelProjects()[0].id
  const messagesDone = Promise.withResolvers<void>(), taskDone = Promise.withResolvers<void>()
  register(h, ({ text }) => text === 'private task' ? taskDone.promise : messagesDone.promise)
  const connect = (name: string) => {
    const chat = agents.prepareChannel({ name, title: name, project, provider })()
    const channel = agents.attachChannel(chat, new AbortController().signal, { async send() {} })
    return { chat: channel.chat, route: chat, channel }
  }
  const wx = connect('微信'), tg = connect('Telegram')
  const url = h.base + '/flowx/client-events'
  const stream = await openSse(url)
  t.after(() => stream.close())
  const check = async (runningChats: number, runningWorkflows: number, personal = false) => {
    const { data } = await stream.waitForEvent(e => e.event === 'activity', 'running counts')
    assert.deepEqual(data, { activity: { runningChats, ...personal && { runningPersonal: 1 }, runningWorkflows } })
  }
  assert.deepEqual((await stream.waitForEvent(e => e.event === 'hello', 'idle')).data.activity,
    { runningChats: 0, runningWorkflows: 0 })
  // Direct delivery must not emit even a transient increment before the local chat starts.
  await read(h, '/turns', { project, provider, chat: wx.chat, text: 'send as-is', direct: wx.route })
  assert.ok((await read(h)).channels.every((c: any) => c.unreadTurn === null))
  const local = await read(h, '/turns', { project, provider, text: 'local' })
  await check(1, 0)
  assert.equal((await read(h)).chats[0].title, 'local')
  const messages = [wx, tg].map(({ channel }) => channel.receive({ id: '1', text: 'private' }))
  await check(2, 0, true)
  assert.equal(wx.chat, tg.chat)
  const first = await workflows.start('work', {})
  await check(2, 1, true)
  await check(3, 1, true)
  const second = await workflows.start('work', {})
  await check(3, 2, true)
  await until(async () => (await read(h, '/tasks/workflows')).tasks.some((task: any) => task.status === 'queued'))
  const { chats } = await read(h, '/running')
  assert.equal(chats.length, 3)
  assert.deepEqual(chats.slice(0, 2).map((c: any) => [c.id, c.channel, c.project, c.projectName, c.workflow]), [
    [local.chat, null, project, 'flowx', false], [wx.chat, 'Personal Agent', project, 'flowx', false],
  ])
  assert.equal(chats[2].workflow, true)
  assert.equal(chats[2].project, '')
  assert.match(chats[2].title, /^work · /)
  assert.doesNotMatch(JSON.stringify(chats), /private task|send as-is|local|session|cwd/)
  const running = async () => (await h.url('/api/status/runs')).json()
  const { runs } = await running()
  assert.deepEqual(runs, await Promise.all([first, second].map(async ({ runId }) => ({
    runId, definitionId: 'work', title: 'work', createdAt: (await workflows.get(runId))!.createdAt,
  }))))
  const other = await openSse(url)
  t.after(() => other.close())
  assert.deepEqual((await other.waitForEvent(e => e.event === 'hello', 'reconnect')).data.activity,
    { runningChats: 3, runningPersonal: 1, runningWorkflows: 2 })
  assert.match(await (await h.url('/')).text(), /"activity":\{"runningChats":3,"runningPersonal":1,"runningWorkflows":2\}/)
  await workflows.cancel(second.runId)
  await check(3, 1, true)
  assert.deepEqual((await running()).runs, runs.slice(0, 1))
  taskDone.resolve()
  await check(2, 1, true)
  await check(2, 0, true)
  messagesDone.resolve()
  await Promise.all(messages)
  await check(1, 0, true)
  await check(0, 0)
  await check(1, 0, true)
  await check(0, 0)
  assert.deepEqual(await running(), { runs: [] })
  assert.deepEqual(await read(h, '/running'), { chats: [] })
  const ended = await read(h)
  for (const task of (await read(h, '/tasks/workflows')).tasks) {
    assert.equal(ended.chats.find((c: any) => c.id === task.chat).unreadTurn, task.status === 'completed' ? task.turn : null)
  }
  assert.ok(ended.channels.every((c: any) => c.unreadTurn))
  const channel = ended.channels[0]
  await read(h, '/chats/' + channel.id + '/read', { turn: channel.unreadTurn })
  assert.equal((await read(h)).channels.find((c: any) => c.id === channel.id).unreadTurn, null)
})

test('Agent nodes without a project keep their own directories, sessions and task history', async t => {
  const workflowDir = makeTempDir('unbound-agent-')
  const query = { provider: 'fixture', taskKey: 'morning' }
  const input = { ...query, strategy: 'reuse' as const, text: 'Hello' }
  writeSteps(workflowDir, 'greet', ['agent.call', input])
  writeSteps(workflowDir, 'lookup', ['agent.sessions', { ...query, project: '  ' }])
  const enabledPlugins = [...BASE_ENABLED, 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins, workflowDir })
  t.after(() => h.host.stop())
  const dirs: string[] = []
  const run: AgentProvider['run'] = async ({ cwd, text }, sink) => {
    dirs.push(cwd)
    sink.item({ id: 'reply', type: 'message', text })
  }
  register(h, run)
  async function execute(name: string) {
    const { workflows } = h.host.ctx
    const { runId } = await workflows.start(name, {})
    await workflows.waitForIdle()
    const result = (await workflows.get(runId))!
    assert.equal(result.status, 'completed', JSON.stringify(result.error))
    return result.output as any
  }
  const [project] = (await read(h)).projects
  h.host.ctx.definitions.setDisplayTitle('greet', '成都天气早安报')
  const first = await execute('greet')
  assert.equal(first.text, input.text)
  assert.equal(dirs[0], join(h.dataDir, 'agent-workspaces', first.chat))
  assert.ok(existsSync(dirs[0]))
  assert.equal((await execute('lookup')).chat, first.chat)
  const meta = await read(h)
  assert.equal('tasks' in meta, false)
  const [workflowTask] = (await read(h, '/tasks/workflows')).tasks
  assert.deepEqual((await read(h, '/tasks/center')).chats, [])
  const title = meta.chats[0].title
  assert.deepEqual(meta.chats[0].workflowRun, { definitionId: 'greet', runId: workflowTask.runId })
  assert.match(title, /^成都天气早安报 · \d\d-\d\d \d\d:\d\d:\d\d$/)
  assert.equal(workflowTask.title, title)
  assert.equal((await execute('lookup')).items[0].title, title)
  assert.deepEqual(meta.projects, [project])
  assert.equal(meta.chats[0].project, '')
  assert.equal(workflowTask.projectName, '未绑定项目')
  assert.equal((await read(h, '/tasks/' + first.turn + '/open', {})).chat, first.chat)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  register(h, run)
  h.host.ctx.definitions.setDisplayTitle('greet', '新的工作流名称')
  assert.equal((await execute('greet')).chat, first.chat)
  const reused = (await read(h)).chats[0]
  assert.equal(reused.title, title)
  assert.deepEqual(reused.workflowRun, meta.chats[0].workflowRun)
  assert.equal(dirs[1], dirs[0])
  const { agents } = h.host.ctx
  const origin = { runId: 'test', callIndex: 1 }
  const signal = new AbortController().signal
  const fresh = await agents.call({ ...input, strategy: 'new' }, origin, signal)
  assert.notEqual(dirs[2], dirs[0])
  const bound = await agents.call({ ...input, project: project.id }, origin, signal)
  assert.equal(bound.reused, false)
  assert.equal(dirs[3], project.cwd)
  assert.equal(agents.sessions(query)[0].chat, fresh.chat)
  assert.equal(agents.sessions({ ...query, project: project.id })[0].chat, bound.chat)
  const resume = { ...input, strategy: 'resume' as const, chat: first.chat }
  await assert.rejects(agents.call({ ...resume, project: project.id }, origin, signal), /跨项目/)
  await assert.rejects(agents.call({ ...resume, chat: bound.chat }, origin, signal), /跨项目/)
  await assert.rejects(agents.call({ ...input, schedule: { ...schedule, worktree: true } }, origin, signal), /选择本地项目/)
  await assert.rejects(agents.call({ ...input, issue }, origin, signal), /选择本地项目/)
  assert.equal((await agents.call(resume, origin, signal)).chat, first.chat)
  assert.equal((await read(h, '/turns', { ...resume, project: '' })).chat, first.chat)
  assert.equal((await api(h, '/turns', { ...input, project: '', chat: bound.chat })).status, 400)
  const tasks = agents.sessions(query)
  await read(h, '/turns', { ...input, project: '' })
  assert.deepEqual(agents.sessions(query), tasks)
})

test('automatic titles cannot echo truncated credentials or rename a replaced first turn', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  let suggest!: (title: string) => boolean
  register(h, async (_, sink) => {
    if (sink.chatTitle) suggest = sink.chatTitle.suggest
    sink.item({ id: 'reply', type: 'message', text: '完成' })
  })
  const project = (await read(h)).projects[0].id
  const { chat, turn } = await read(h, '/turns', { project, provider: 'fixture', text: '配置 sk-abcdef1234567890 的服务' })
  const path = '/chats/' + chat
  await until(async () => (await read(h, path)).turns[0].status === 'completed')
  assert.equal((await read(h)).chats[0].title, '配置 ••• 的服务')
  assert.equal(suggest('配置 sk-abcdef…'), false)
  assert.equal(suggest('配置 [Flowx redacted credential] 服务'), false)
  const edited = await read(h, path + '/edit-message', { turn, after: turn, text: '检查列表排版' })
  await until(async () => (await read(h, path)).turns[0].id === edited.turn)
  assert.equal(suggest('原项目配置'), false)
  assert.equal((await read(h)).chats[0].title, '检查列表排版')
})

test('only first personal turns offer a title and late results respect manual names and activity order', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const suggestions: ((title: string) => boolean)[] = []
  register(h, async (_, sink) => {
    if (sink.chatTitle) suggestions.push(sink.chatTitle.suggest)
    sink.item({ id: 'reply', type: 'message', text: '完成' })
  })
  const project = (await read(h)).projects[0].id
  const input = { project, provider: 'fixture', text: '请检查消息动画\n第二行' }
  const send = async (chat?: string) => {
    const result = await read(h, '/turns', { ...input, chat })
    await until(async () => (await read(h, '/chats/' + result.chat)).turns.at(-1).status === 'completed')
    return result.chat
  }
  const first = await send()
  const second = await send()
  const before = (await read(h)).chats
  assert.ok(before.every((c: any) => c.title === '请检查消息动画 第二行'))
  assert.equal(suggestions[0]('请检查消息动画…'), false)
  assert.equal(suggestions[0]('   '), false)
  assert.equal(suggestions[0]('动画'.repeat(30)), false)
  assert.equal(suggestions[0]('消息  动画检查'), true)
  assert.equal(suggestions[0]('重复命名'), false)
  await read(h, '/chats/' + second + '/edit', { title: '自定义名称' })
  assert.equal(suggestions[1]('延迟返回的标题'), false)
  const after = (await read(h)).chats
  assert.deepEqual(after, before.map((c: any) => ({ ...c, title: c.id === first ? '消息 动画检查' : '自定义名称' })))
  await send(first)
  await h.host.ctx.agents.call({ ...input, strategy: 'new' }, { runId: 'r', callIndex: 1 }, new AbortController().signal)
  assert.equal(suggestions.length, 2)
})

test('a personal chat keeps its first preview through follow-ups and archive until the title arrives', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  let suggest!: (title: string) => boolean
  register(h, async (_, sink) => {
    if (sink.chatTitle) suggest = sink.chatTitle.suggest
    sink.item({ id: 'reply', type: 'message', text: '你好！' })
  })
  const provider = 'fixture'
  const { chat } = await read(h, '/turns', { provider, text: '你好' })
  const path = '/chats/' + chat
  await until(async () => (await read(h, path)).turns[0].status === 'completed')
  assert.equal((await read(h)).chats[0].title, '你好')
  await read(h, '/turns', { provider, chat, text: '继续' })
  await until(async () => (await read(h, path)).turns[1].status === 'completed')
  assert.equal((await read(h)).chats[0].title, '你好')
  await read(h, path + '/edit', { archive: true })
  assert.equal((await read(h, '/archive'))[0].title, '你好')
  assert.equal(suggest('简短的开场问候'), true)
  await read(h, path + '/restore', {})
  assert.equal((await read(h)).chats[0].title, '简短的开场问候')
})

test('Text history edits keep workflow turns and only replay the retained messages', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  register(h, async ({ history }, sink) => {
    sink.item({ id: 'reply', type: 'message', text: JSON.stringify(history?.map(item => item.text)) })
  })
  const project = (await read(h)).projects[0].id
  const input = { provider: 'fixture', project, text: '任务' }
  const { chat } = await h.host.ctx.agents.call({ ...input, strategy: 'new' }, { runId: 'r', callIndex: 1 }, new AbortController().signal)
  const path = '/chats/' + chat
  const { turns: [task] } = await read(h, path)
  const { turn } = await read(h, '/turns', { ...input, chat, text: '提问' })
  await until(async () => (await read(h, path)).turns[1]?.status === 'completed')
  const edit = { after: turn, text: '新提问' }
  assert.equal((await api(h, path + '/edit-message', { ...edit, turn: task.id })).status, 409)
  const replacement = await read(h, path + '/edit-message', { ...edit, turn })
  await until(async () => (await read(h, path)).turns[1]?.status === 'completed')
  const { turns } = await read(h, path)
  assert.deepEqual(turns.map((t: any) => t.id), [task.id, replacement.turn])
  assert.deepEqual(JSON.parse(turns[1].items[0].text), ['任务', '[]'])
})

test('workflow chat titles use the first task time, preserving personal chats and explicit renames', () => {
  const store = agentStore(makeTempDir('agent-titles-'))
  const project = store.projects()[0].id
  const input = { text: '同一条提示词'.repeat(30) + '\n不要用作标题', images: [] }
  const origin = { definitionId: 'daily', workflowTitle: '天气简报', runId: 'r', callIndex: 1 }
  for (const [id, seconds] of [['first', 2], ['second', 9], ['personal', 12], ['unnamed', 24]] as const) {
    const chat = { id, project, title: '', mode: 'test', provider: 'test', owner: 'test',
      updated: new Date(2026, 1, 3, 9, 4, seconds).getTime() }
    const turn = { id, chat: id, items: [], status: 'completed' as const }
    store.start(chat, turn, input, id === 'personal' ? undefined :
      { ...origin, workflowTitle: id === 'unnamed' ? undefined : origin.workflowTitle })
    store.start({ ...chat, updated: Date.now() }, { ...turn, id: id + '-next' }, input,
      { ...origin, definitionId: 'other', runId: 'later', workflowTitle: '其他工作流' })
  }
  assert.equal(store.chat('first')!.title, '天气简报 · 02-03 09:04:02')
  assert.equal(store.chat('second')!.title, '天气简报 · 02-03 09:04:09')
  const personal = store.chats().find(chat => chat.id === 'personal')!
  assert.equal(personal.title, input.text.slice(0, 99) + '…')
  assert.equal(personal.workflowRun, null)
  assert.equal(store.chat('unnamed')!.title, 'daily · 02-03 09:04:24')
  store.edit('first', '自定义标题', true)
  assert.equal(store.chats(true)[0].title, '自定义标题')
  assert.deepEqual(store.chats(true)[0].workflowRun, { definitionId: 'daily', runId: 'r' })
  store.restore('first')
  assert.equal(store.chat('first')!.title, '自定义标题')
  assert.deepEqual(store.chats().find(chat => chat.id === 'first')!.workflowRun, { definitionId: 'daily', runId: 'r' })
})

test('chat list follows the first request and keeps only answerable final questions across restarts and branches', async t => {
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  register(h, async (_, sink) => {
    sink.setSteer?.(async () => {})
    sink.item({ id: 'q', type: 'message', text: '城市？', questions: [{ id: 'city', text: '城市？' }] })
    await sink.ask({ title: '允许访问？', detail: 'private' }, sink.signal)
    sink.item({ id: 'op', type: 'activity', text: '结束' })
  })
  const project = (await read(h)).projects[0].id
  const { chat, turn } = await read(h, '/turns', { project, provider: 'fixture', text: '天气' })
  const path = '/chats/' + chat
  const [approval, question] = await until(async () => {
    const { requests } = await read(h, path)
    return requests.length === 2 && requests
  })
  assert.ok(question.async)
  assert.equal((await read(h)).chats[0].waiting, 'approval')
  await read(h, path + '/reply', { request: approval.id, accept: false })
  await until(async () => !(await read(h)).chats[0].running)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  register(h, async (_, sink) => { sink.item({ id: 'm', type: 'message', text: '完成' }) })
  assert.equal((await read(h)).chats[0].waiting, 'asyncInput')
  await read(h, '/turns', { project, chat, provider: 'fixture', text: '上海' })
  await until(async () => !(await read(h)).chats[0].running)
  const branch = await read(h, path + '/branch', { turn })
  const { chats } = await read(h)
  assert.equal(chats.find((c: any) => c.id === chat).waiting, null)
  assert.equal(chats.find((c: any) => c.id === branch.chat).waiting, 'asyncInput')
})

test('unread results survive restart and only a receipt for the same chat and turn clears them', async t => {
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const gate = Promise.withResolvers<void>()
  register(h, async ({ text }, sink) => {
    if (text === 'fail') throw Error('failed')
    await gate.promise
    sink.item({ id: 'm', type: 'message', text: 'done' })
  })
  const project = (await read(h)).projects[0].id
  const input = { project, provider: 'fixture', text: 'first' }
  const { chat, turn } = await read(h, '/turns', input)
  const path = '/chats/' + chat
  const current = async () => (await read(h)).chats.find((c: any) => c.id === chat)
  assert.equal((await current()).unreadTurn, null)
  gate.resolve()
  await until(async () => (await current()).unreadTurn === turn)
  await read(h, path)
  await read(h, path + '/summary')
  const copy = await read(h, path + '/branch', { turn })
  assert.equal((await read(h)).chats.find((c: any) => c.id === copy.chat).unreadTurn, null)
  await read(h, '/chats/' + copy.chat + '/read', { turn })
  assert.equal((await current()).unreadTurn, turn)
  const next = await read(h, '/turns', { ...input, chat, text: 'fail' })
  await until(async () => (await current()).unreadTurn === next.turn)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  const receipt = path + '/read'
  assert.equal((await h.url('/api/agent' + receipt, { method: 'POST', body: next })).status, 403)
  assert.equal((await api(h, receipt, {})).status, 400)
  await read(h, receipt, { turn })
  const before = await current()
  assert.equal(before.unreadTurn, next.turn)
  const stream = await openSse(h.base + '/api/agent/events')
  try {
    await read(h, receipt, { turn: next.turn })
    await stream.waitForEvent(e => e.event === 'refresh', 'another window learns of the read')
  } finally { await stream.close() }
  await read(h, receipt, { turn: next.turn })
  assert.deepEqual(await current(), { ...before, unreadTurn: null })
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.equal((await current()).unreadTurn, null)
})

test('chat pins survive restart, preserve activity and can change while a turn is running', async t => {
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const store = agentStore(h.dataDir)
  const project = store.projects()[0].id
  for (const [i, id] of ['first', 'second', 'latest'].entries()) {
    const chat = { id, project, title: id, mode: 'test', provider: 'test', owner: 'test', updated: 100 + i }
    store.start(chat, { chat: id, id, items: [], status: 'completed' }, { text: id, images: [] })
  }
  const order = async () => (await read(h)).chats.map((chat: any) => [chat.id, chat.pinned, chat.updated])
  assert.equal((await api(h, '/chats/first/pin', { pinned: 'true' })).status, 400)
  assert.equal((await api(h, '/chats/missing/pin', { pinned: true })).status, 404)
  for (const id of ['first', 'second', 'first']) await read(h, '/chats/' + id + '/pin', { pinned: true })
  assert.deepEqual(await order(), [['second', true, 101], ['first', true, 100], ['latest', false, 102]])
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.deepEqual(await order(), [['second', true, 101], ['first', true, 100], ['latest', false, 102]])
  await read(h, '/chats/second/pin', { pinned: false })
  assert.deepEqual(await order(), [['first', true, 100], ['latest', false, 102], ['second', false, 101]])
  const gate = Promise.withResolvers<void>()
  register(h, async () => gate.promise)
  const { chat } = await read(h, '/turns', { text: 'running', provider: 'fixture', project })
  try {
    await read(h, '/chats/' + chat + '/pin', { pinned: true })
    const current = (await read(h)).chats[0]
    assert.equal(current.id, chat)
    assert.ok(current.pinned && current.running)
  } finally { gate.resolve() }
})

test('agent.queue bounds waits, ordinary calls bypass it and cancelled slots are reusable', async t => {
  const workflowDir = makeTempDir()
  const call = { provider: 'fixture', text: '{{input.name}}' }
  writeSteps(workflowDir, 'limited', ['agent.queue', { concurrency: 2, maxQueued: 1 }], ['agent.call', call])
  writeSteps(workflowDir, 'noWait', ['agent.queue', { concurrency: 2, maxQueued: 0 }], ['agent.call', call])
  writeSteps(workflowDir, 'free', ['agent.call', call])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { workflows, nodes } = h.host.ctx
  const queue = nodes.get('agent.queue')!
  assert.equal(queue.effect, 'pure')
  assert.deepEqual(queue.input.parse({}), schedule)
  for (const input of [{ concurrency: 0 }, { concurrency: 9 }, { maxQueued: -1 }, { maxQueued: 1.5 }, { worktree: 'true' }]) {
    assert.equal(queue.input.safeParse(input).success, false)
  }
  assert.equal(nodes.get('agent.call')!.input.safeParse({ ...call, worktree: true }).success, false)
  const entered: string[] = []
  const gate = Promise.withResolvers<void>()
  register(h, async ({ text }, sink) => {
    entered.push(text)
    if (text === 'first') await sink.ask({ title: '核对', detail: '' }, sink.signal)
    if (text === 'second') await gate.promise
    sink.item({ id: 'reply', type: 'message', text })
  })
  const start = async (name: string, id = 'limited') => (await workflows.start(id, { name })).runId
  const finished = async (id: string) => {
    await workflows.waitForIdle(new Set([id]), AbortSignal.timeout(4000))
    return (await workflows.get(id))!
  }
  const list = async () => (await read(h, '/tasks/workflows')).tasks
  const first = await start('first')
  try {
    const pending = await until(async () => (await list()).find((row: any) => row.waiting))
    assert.equal(pending.runId, first)
    assert.equal(pending.callIndex, 2)
    assert.deepEqual(pending.schedule, { concurrency: 2, maxQueued: 1, worktree: false })
    const second = await start('second')
    await until(async () => entered.includes('second'))
    assert.match((await finished(await start('busy', 'noWait'))).error!.message, /等待上限/)
    assert.equal((await list()).length, 2)
    const waiting = await start('waiting')
    await until(async () => (await list()).some((row: any) => row.runId === waiting && row.status === 'queued'))
    const directories = () => readdirSync(join(h.dataDir, 'agent-workspaces')).sort()
    const before = directories()
    const rejected = await finished(await start('overflow'))
    assert.equal(rejected.status, 'failed')
    assert.match(rejected.error!.message, /等待上限/)
    assert.deepEqual(directories(), before)
    assert.equal((await read(h)).chats.length, 3)
    assert.equal((await list()).length, 3)
    assert.equal((await finished(await start('immediate', 'free'))).status, 'completed')
    assert.deepEqual(entered, ['first', 'second', 'immediate'])
    await workflows.cancel(waiting)
    await finished(waiting)
    const next = await start('next')
    await until(async () => (await list()).some((row: any) => row.runId === next && row.status === 'queued'))
    gate.resolve()
    assert.equal((await finished(second)).status, 'completed')
    assert.equal((await finished(next)).status, 'completed')
    assert.deepEqual(entered, ['first', 'second', 'immediate', 'next'])
    const only = await workflows.start('limited', { name: 'bypass' }, { target: { mode: 'only', nodeId: 'step2' } })
    assert.match((await finished(only.runId)).error!.message, /运行到此节点/)
    assert.ok(!entered.includes('bypass'))
  } finally {
    gate.resolve()
    await workflows.cancel(first)
  }
})

test('stopping an Agent from Task center stops the run even inside a collect loop', async t => {
  const workflowDir = makeTempDir()
  writeGraph(workflowDir, { id: 'batch', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: ['first', 'must not run'], onError: 'collect' } },
      { id: 'limit', type: 'agent.queue' },
      { id: 'call', type: 'agent.call', config: { provider: 'fixture', text: '{{loop.item}}' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' },
      { id: 'b', from: 'each', fromPort: 'body', to: 'limit' },
      { id: 'c', from: 'limit', to: 'call' },
      { id: 'd', from: 'call', to: 'each' },
    ],
  } })
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { workflows } = h.host.ctx
  const entered: string[] = []
  register(h, async ({ text }, sink) => {
    entered.push(text)
    if (text === 'first') await sink.ask({ title: 'review', detail: '' }, sink.signal)
  })
  const { runId } = await workflows.start('batch', {})
  const task = await until(async () => (await read(h, '/tasks/workflows')).tasks.find((row: any) => row.waiting))
  await read(h, '/chats/' + task.chat + '/interrupt', { turn: task.turn })
  await workflows.waitForIdle()
  assert.deepEqual(entered, ['first'])
  assert.equal((await workflows.get(runId))!.status, 'cancelled')
})

test('manual retry after restart replays dispatch from the original workflow revision', async t => {
  const workflowDir = makeTempDir()
  const enabledPlugins = [...BASE_ENABLED, 'flowx-agent']
  const call = { provider: 'fixture', text: 'review' }
  writeSteps(workflowDir, 'pinned', ['agent.queue', { maxQueued: '{{input.limit}}' }], ['agent.call', call])
  let h = await startExampleHost({ workflowDir, enabledPlugins })
  t.after(() => h.host.stop())
  const entered = Promise.withResolvers<void>()
  register(h, async (_, sink) => {
    entered.resolve()
    await new Promise(resolve => sink.signal.addEventListener('abort', resolve, { once: true }))
  })
  const { runId } = await h.host.ctx.workflows.start('pinned', { limit: 7 })
  await entered.promise
  await h.host.stop()
  writeSteps(workflowDir, 'pinned', ['agent.call', call])
  h = await startExampleHost({ dataDir: h.dataDir, enabledPlugins })
  let calls = 0
  register(h, async () => { calls++ })
  const { workflows } = h.host.ctx
  await workflows.waitForIdle()
  const interrupted = (await workflows.get(runId))!
  assert.equal(interrupted.status, 'interrupted')
  assert.equal(calls, 0)
  await workflows.retry(runId, interrupted.interruption!)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'completed')
  assert.equal(calls, 1)
  const { tasks } = await read(h, '/tasks/workflows')
  assert.deepEqual(tasks.map((row: any) => [row.nodeId, row.callIndex, row.attempt, row.schedule.maxQueued]),
    [['step2', 2, 2, 7], ['step2', 2, 1, 7]])
})

test('dispatch follows the actual incoming edge and never leaks into the next call', async t => {
  const workflowDir = makeTempDir()
  const call = { provider: 'fixture', text: 'hello' }
  writeGraph(workflowDir, { id: 'route', graph: {
    nodes: [
      { id: 'branch', type: 'flow.if', config: { left: '{{input.limited}}' } },
      { id: 'limit', type: 'agent.queue', config: { maxQueued: 0 } },
      { id: 'call', type: 'agent.call', config: call },
      { id: 'next', type: 'agent.call', config: call },
    ],
    edges: [
      { id: 'a', from: 'branch', fromPort: 'true', to: 'limit' },
      { id: 'b', from: 'branch', fromPort: 'false', to: 'call' },
      { id: 'c', from: 'limit', to: 'call' },
      { id: 'd', from: 'call', to: 'next' },
    ],
  } })
  writeSteps(workflowDir, 'invalid', ['agent.queue'], ['delay', { durationMs: 1 }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { workflows } = h.host.ctx
  register(h, async () => {})
  const invalid = await (await h.url('/api/workflows/invalid')).json()
  assert.match(invalid.workflow.check.issues[0].message, /直接连接/)
  for (const limited of [true, false]) {
    const { runId } = await workflows.start('route', { limited })
    await workflows.waitForIdle()
    assert.equal((await workflows.get(runId))?.status, 'completed')
    const rows = (await read(h, '/tasks/workflows')).tasks.filter((row: any) => row.runId === runId)
    assert.deepEqual(rows.map((row: any) => [row.nodeId, row.schedule?.maxQueued]),
      [['next', undefined], ['call', limited ? 0 : undefined]])
  }
})

test('unloading a provider never promotes its queued work and releases the next provider', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const { ctx } = h.host
  const project = ctx.agents.channelProjects()[0].id
  const counts: number[] = []
  ctx.on('flowx/agent-activity-changed', () => counts.push(ctx.agents.runningCount()))
  const original = register(h, async () => new Promise<void>(() => {}))
  register(h, async () => {}, 'other')
  const calls = ['fixture', 'fixture', 'fixture', 'other'].map((provider, i) =>
    ctx.agents.call({ provider, project, strategy: 'new', text: 'work', schedule },
      { runId: String(i), callIndex: 1 }, new AbortController().signal))
  await Promise.resolve()
  original.dispose()
  assert.deepEqual((await Promise.allSettled(calls)).map(r => r.status), ['rejected', 'rejected', 'rejected', 'fulfilled'])
  assert.deepEqual(counts, [1, 0, 1, 0])
})

test('Workflow queue reserves chats, cancels pending calls, separates projects and interrupts on restart', async t => {
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const entered: string[] = []
  const gate = Promise.withResolvers<void>()
  register(h, async ({ text }) => { entered.push(text); await gate.promise })
  const project = (await read(h)).projects[0].id
  const other = (await read(h, '/projects', { cwd: makeTempDir('other-project-') })).id
  const { agents } = h.host.ctx
  const run = (text: string, signal = new AbortController().signal, id = project) =>
    agents.call({ project: id, provider: 'fixture', text, strategy: 'new', taskKey: text, schedule },
      { runId: text, callIndex: 1 }, signal)
  const cancel = new AbortController()
  const first = run('first')
  const second = run('second', cancel.signal)
  const third = run('third')
  const fourth = run('fourth', undefined, other)
  const tasks = (await read(h, '/tasks/workflows')).tasks
  assert.deepEqual(entered, ['first', 'fourth'])
  assert.deepEqual(tasks.map((task: any) => task.status), ['running', 'queued', 'queued', 'running'])
  assert.equal(agents.runningCount(), 2)
  assert.equal(agents.sessions({ project, provider: 'fixture', taskKey: 'second' })[0].running, true)
  cancel.abort()
  await assert.rejects(second)
  assert.equal(agents.runningCount(), 2)
  assert.equal((await read(h, '/chats/' + tasks[1].chat)).turns[0].status, 'interrupted')
  gate.resolve()
  await Promise.all([first, third, fourth])
  assert.equal(agents.runningCount(), 0)
  assert.deepEqual(entered, ['first', 'fourth', 'third'])
  const db = openFlowxDatabase(h.dataDir)
  db.prepare("UPDATE agent_turns SET status='queued' WHERE id=?").run(tasks[2].turn)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.equal((await read(h, '/chats/' + tasks[2].chat)).turns[0].status, 'interrupted')
})

test('queued runs refuse a project directory redirected while waiting for a slot', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const root = makeTempDir()
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  const { id: project } = await read(h, '/projects', { cwd })
  const release = Promise.withResolvers<void>()
  const calls: string[] = []
  register(h, ({ text }) => { calls.push(text); return release.promise })
  const run = (text: string) => h.host.ctx.agents.call(
    { project, provider: 'fixture', text, strategy: 'new', schedule }, { runId: text, callIndex: 0 }, AbortSignal.timeout(5000))
  const first = run('first')
  const second = run('second')
  await until(async () => (await read(h, '/tasks/workflows')).tasks.some((task: any) => task.status === 'queued'))
  renameSync(cwd, join(root, 'original'))
  symlinkSync(makeTempDir(), cwd)
  release.resolve()
  await Promise.all([first, assert.rejects(second, /项目路径已变更/)])
  assert.deepEqual(calls, ['first'])
})

test('cancelled providers cannot send late updates and queued prompts read current bindings', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const store = agentStore(h.dataDir)
  const project = store.projects()[0]
  const entered = Promise.withResolvers<void>()
  const prompts: string[] = []
  register(h, async ({ text }, sink) => {
    prompts.push(text)
    if (text !== 'first') return
    sink.item({ id: 'a', type: 'message', text: 'before' })
    entered.resolve()
    await new Promise(resolve => sink.signal.addEventListener('abort', resolve, { once: true }))
    sink.item({ id: 'a', type: 'message', text: 'late' })
    sink.session('late')
  })
  const run = (text: string, signal: AbortSignal) => h.host.ctx.agents.call(
    { project: project.id, provider: 'fixture', text, strategy: 'new', schedule }, { runId: text, callIndex: 0 }, signal)
  const controller = new AbortController()
  const first = run('first', controller.signal)
  await entered.promise
  const second = run('second', AbortSignal.timeout(5000))
  project.bindings.jira = { site: 'example', key: 'NEW', name: 'project' }
  store.bind(project)
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  await second
  const chat = store.tasks.step('first', 0, 1)!.chat
  assert.deepEqual([store.history(chat)[0].items[0].text, store.chat(chat)?.session, prompts[1]],
    ['before', null, '项目绑定 [{"app":"jira","key":"NEW"}]\n\nsecond'])
})

test('Automatic archive skips pinned and active chats, keeps idle time on unpin and resets it on restore', async t => {
  const dir = makeTempDir('agent-archive-')
  const store = agentStore(dir)
  const project = store.projects()[0].id
  const origin = { runId: 'run', callIndex: 1, issue }
  const day = 86400000
  for (const id of ['user', 'flow', 'pinned', 'pending', 'busy']) {
    const chat = { id, project, title: id, mode: 'test', provider: 'test', owner: 'test', updated: 1 }
    const turn = { chat: id, id, items: [], status: 'running' as const }
    const input = { text: id, images: [] }
    store.start(chat, turn, input, id === 'user' ? undefined : origin)
    store.save({ ...turn, status: 'completed' })
    store.start(chat, { ...turn, id: id + '2', status: id === 'pending' ? 'queued' : 'running' }, input, id === 'user' ? origin : undefined)
    if (['flow', 'user', 'pinned'].includes(id)) store.save({ ...turn, id: id + '2', status: 'completed' })
  }
  const now = Date.now()
  const lastActivity = store.chat('pinned')!.updated
  store.pin('pinned', true)
  assert.deepEqual(store.tasks.archive(3, now + 2 * day), [])
  assert.deepEqual(store.tasks.archive(3, now + 3 * day), ['flow'])
  assert.deepEqual(store.tasks.archive(3, now + 30 * day), [])
  store.pin('pinned', false)
  assert.equal(store.chat('pinned')!.updated, lastActivity)
  assert.deepEqual(store.tasks.archive(3, now + 30 * day), ['pinned'])
  assert.ok(store.restore('flow'))
  assert.ok(store.chat('flow')!.updated >= now)
  assert.deepEqual(store.tasks.archive(0, now + 10 * day), [])
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const defaults = { syncReplies: false, archiveDays: 3, promptSuggestions: true, scrollDate: true }
  assert.deepEqual(await read(h, '/settings'), defaults)
  for (const invalid of [{ archiveDays: -1 }, { archiveDays: 1.5 }, { promptSuggestions: 'false' }, { scrollDate: 1 }, { syncReplies: 'true' }]) {
    assert.equal((await api(h, '/settings', { ...defaults, ...invalid })).status, 400)
  }
  const saved = { syncReplies: true, archiveDays: 5, promptSuggestions: false, scrollDate: false }
  await read(h, '/settings', saved)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.deepEqual(await read(h, '/settings'), saved)
  assert.deepEqual((await read(h)).settings, saved)
})

test('Independent worktrees can share two slots but the same issue stays serialized', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const { project } = await gitProject(h)
  const release = Promise.withResolvers<void>()
  const entered = new Map<string, string>()
  register(h, async ({ text, cwd }) => {
    const name = text.split('\n').at(-1)!
    entered.set(name, cwd)
    if (name === 'first') await release.promise
  })
  const run = (text: string, id: string) => h.host.ctx.agents.call({
    project, provider: 'fixture', text, strategy: 'new', schedule: { ...schedule, concurrency: 2, worktree: true }, issue: { ...issue, id },
  }, { runId: text, callIndex: 1 }, new AbortController().signal)
  const first = run('first', '19')
  const other = run('other', '20')
  const repeat = run('repeat', '19')
  try {
    await until(async () => entered.has('first'))
    await until(async () => entered.has('other'))
    const { chat } = await other
    assert.notEqual(entered.get('first'), entered.get('other'))
    assert.equal(entered.has('repeat'), false)
    assert.equal((await read(h, '/tasks/workflows')).tasks.find((task: any) => task.runId === 'repeat').status, 'queued')
    // A follow-up derived from a workflow worktree cannot jump the FIFO.
    const follow = await read(h, '/turns', { chat, project, provider: 'fixture', text: 'follow' })
    const pending = (await read(h, '/tasks/workflows')).tasks.find((task: any) => task.turn === follow.turn)
    assert.equal(pending.status, 'queued')
    assert.equal(pending.schedule.concurrency, 2)
    assert.equal(pending.workspace, undefined)
    await read(h, '/chats/' + chat + '/interrupt', { turn: follow.turn })
  } finally {
    release.resolve()
    await Promise.all([first, other, repeat])
  }
  assert.ok(entered.has('repeat'))
  assert.ok(!entered.has('follow'))
  for (const path of entered.values()) assert.equal(existsSync(path), false)
})

test('simultaneous worktree edits in full access merge independent changes and retain conflicts', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'auto', ['agent.queue', { concurrency: 2, worktree: true }],
    ['agent.call', { text: '{{input.name}}', provider: 'fixture', mode: 'full' }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { project, cwd, git } = await gitProject(h)
  const { definitions, workflows } = h.host.ctx
  let ready = Promise.withResolvers<void>()
  const paths = new Set<string>()
  t.after(() => {
    for (const path of paths) if (path !== cwd && existsSync(path)) git('worktree', 'remove', path)
  })
  h.host.ctx.plugin({ name: 'fixture', inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id: 'fixture', name: 'Fixture', history: 'messages',
      modes: [{ id: 'ask', name: 'Ask', policy: 'ask' },
        { id: 'full', name: 'Full', policy: 'full-access', confirmation: 'Accept?' }],
      async models() { return [] },
      async run({ text, cwd: path }) {
        const name = text.split('\n').at(-1)!
        paths.add(path)
        writeFileSync(join(path, name.startsWith('change-') ? 'file' : name), name)
        if (paths.size === 2) ready.resolve()
        await ready.promise
      },
    })
  } })
  const { accessGrant } = await read(h, '/workflow-access', {
    definitionId: 'auto', nodeId: 'step2', project, provider: 'fixture', mode: 'full', confirmed: true,
  })
  const graph = definitions.load(definitions.get('auto')!).graph
  Object.assign(graph.nodes[1]!.config!, { project, accessGrant })
  definitions.saveGraph({ id: 'auto', ...graph })
  const runs = await Promise.all(['alpha', 'beta'].map(name => workflows.start('auto', { name })))
  await workflows.waitForIdle(undefined, AbortSignal.timeout(8000))
  for (const { runId } of runs) {
    const run = (await workflows.get(runId))!
    assert.equal(run.status, 'completed', run.error?.message)
  }
  assert.equal(git('rev-list', '--count', 'HEAD'), '3')
  for (const name of ['alpha', 'beta']) assert.equal(readFileSync(join(cwd, name), 'utf8'), name)
  for (const path of paths) assert.equal(existsSync(path), false)

  paths.clear()
  ready = Promise.withResolvers<void>()
  const changes = ['change-left', 'change-right']
  const conflicting = await Promise.all(changes.map(name => workflows.start('auto', { name })))
  await workflows.waitForIdle(undefined, AbortSignal.timeout(8000))
  const results = await Promise.all(conflicting.map(({ runId }) => workflows.get(runId)))
  assert.deepEqual(results.map(run => run!.status).sort(), ['completed', 'failed'])
  const failed = results.findIndex(run => run!.status === 'failed')
  assert.match(results[failed]!.error!.message, /冲突/)
  assert.equal(readFileSync(join(cwd, 'file'), 'utf8'), changes[1 - failed])
  const retained = [...paths].filter(path => existsSync(path))
  assert.equal(retained.length, 1)
  assert.equal(readFileSync(join(retained[0]!, 'file'), 'utf8'), changes[failed])
  assert.equal(git('status', '--porcelain'), '')
})

test('Issue worktrees require review, restore the original chat and undo only the chosen repair on the latest branch', async t => {
  const workflowDir = makeTempDir('worktree-flow-')
  writeSteps(workflowDir, 'repair', ['agent.queue', { worktree: true }], ['agent.call', {
    project: '{{input.project}}', issue: '{{input.issue}}', text: 'fix 19', provider: 'fixture',
  }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { cwd, git, project, file } = await gitProject(h)
  const paths: string[] = []
  register(h, async (prompt, sink) => {
    assert.notEqual(prompt.cwd, cwd)
    paths.push(prompt.cwd)
    const undo = prompt.text.includes('git diff ')
    if (undo) assert.ok(existsSync(join(prompt.cwd, 'later')))
    writeFileSync(join(prompt.cwd, 'file'), undo ? 'old\n' : 'fixed\n')
    sink.item({ id: 'done', type: 'message', text: 'done' })
  })
  const { workflows } = h.host.ctx
  const wrong = await workflows.start('repair', { project, issue: { ...issue, project: '41' } })
  await workflows.waitForIdle()
  assert.equal((await workflows.get(wrong.runId))?.status, 'failed')
  const { runId } = await workflows.start('repair', { project, issue })
  const history = () => read(h, '/tasks/issue', issue)
  const task = await until(async () => (await history())[0])
  async function review(chat: string) {
    const info = await until(async () => {
      const data = await read(h, '/chats/' + chat)
      if (data.turns[0].error) assert.fail(data.turns[0].error)
      return data.requests[0]
    })
    assert.match(info.detail, /fixed/)
    return () => read(h, '/chats/' + chat + '/reply', { request: info.id, accept: true })
  }
  assert.equal(task.runId, runId)
  assert.equal(task.definitionId, 'repair')
  assert.equal(task.nodeId, 'step2')
  assert.deepEqual(task.schedule, { ...schedule, worktree: true })
  const step = { runId, callIndex: task.callIndex, attempt: 1 }
  assert.equal((await read(h, '/tasks/step', step)).chat, task.chat)
  assert.equal((await api(h, '/tasks/step', { ...step, attempt: 2 })).status, 404)
  assert.deepEqual(await read(h, '/tasks/issue', { ...issue, kind: 'story' }), [])
  const approve = await review(task.chat)
  assert.equal(readFileSync(file, 'utf8'), 'old\n')
  await approve()
  await workflows.waitForIdle()
  const result = (await workflows.get(runId))!
  assert.equal(result.status, 'completed', result.error?.message)
  assert.equal(readFileSync(file, 'utf8'), 'fixed\n')
  assert.equal(existsSync(paths[0]), false)
  assert.equal((await history())[0].workspace.merged, git('rev-parse', 'HEAD'))
  await read(h, '/chats/' + task.chat + '/edit', { archive: true })
  assert.equal((await history())[0].archived, true)
  const path = '/tasks/' + task.turn
  assert.equal((await read(h, path + '/open', {})).chat, task.chat)
  assert.equal((await read(h, '/chats/' + task.chat)).turns[0].task.issue.title, issue.title)
  writeFileSync(join(cwd, 'later'), 'keep')
  git('add', '.')
  git('commit', '-qm', 'later')
  const undo = await read(h, path + '/undo', {})
  assert.notEqual(undo.chat, task.chat)
  assert.deepEqual((await history())[0].schedule, task.schedule)
  assert.equal((await api(h, path + '/undo', {})).status, 409)
  await (await review(undo.chat))()
  await until(async () => (await history())[0].status === 'completed')
  assert.equal(readFileSync(file, 'utf8'), 'old\n')
  assert.equal(readFileSync(join(cwd, 'later'), 'utf8'), 'keep')
  assert.equal((await api(h, path + '/undo', {})).status, 409)
  assert.equal(git('rev-list', '--count', 'HEAD'), '4')
  assert.equal((await history())[0].undoOf, task.turn)
  assert.equal((await history())[1].canUndo, false)
  assert.equal((await read(h, '/tasks/step', step)).chat, task.chat)

  // An approval for one target commit cannot authorize a different result.
  const stale = await workflows.start('repair', { project, issue })
  const next = await until(async () => (await history()).find((row: any) => row.runId === stale.runId))
  const accept = await review(next.chat)
  git('commit', '-qm', 'another change', '--allow-empty')
  const latest = git('rev-parse', 'HEAD')
  await accept()
  await workflows.waitForIdle()
  assert.equal((await workflows.get(stale.runId))?.status, 'failed')
  assert.equal(git('rev-parse', 'HEAD'), latest)
  assert.equal(readFileSync(file, 'utf8'), 'old\n')
  assert.equal((await history())[0].canUndo, false)
  assert.ok(existsSync(paths[2]))
  git('worktree', 'remove', paths[2])
})
