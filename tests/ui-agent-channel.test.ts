/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('Agent keeps channel, project and recent rings moving across refresh, visibility and cached visits', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', bindings: {} }
  const chat = { id: 'c', title: '项目聊天', project: 'p', provider: 'fixture', mode: 'ask', running: true }
  const channel = { ...chat, id: 'tg', title: 'Telegram · @bot', channel: 'Telegram', connected: true, waiting: null as string | null }
  const stream = windowStream(t)
  const frames = new Map<number, FrameRequestCallback>()
  let sequence = 0
  const reduced = Object.assign(new window.EventTarget(), { matches: false })
  let hidden = false
  Object.defineProperty(document, 'hidden', { get: () => hidden })
  Object.assign(window, {
    requestAnimationFrame(fn: FrameRequestCallback) { frames.set(++sequence, fn); return sequence },
    cancelAnimationFrame(id: number) { frames.delete(id) },
    matchMedia: (query: string) => query.includes('reduced-motion') ? reduced : new window.EventTarget(),
  })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [channel],
      providers: [{ id: 'fixture', name: 'Fixture', modes: [{ id: 'ask', name: '由我批准' }] }] })
    if (url === '/api/agent/chats/tg') return Response.json({ turns: [], requests: [] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'tg' })
  const rings = () => [...document.querySelectorAll('.ag-spin[aria-label="进行中"] path')]
  const telegram = await waitFor(() => document.querySelector('.ag-side > .ag-chat.selected .ag-spin path'))
  function advance(time: number, angle: number) {
    assert.equal(frames.size, 1)
    const [frame] = frames.values()
    frames.clear()
    frame!(time)
    assert.deepEqual(rings().map(arc => arc.getAttribute('transform')), Array(3).fill('rotate(' + angle + ' 5.5 5.5)'))
  }
  advance(200, 90)
  chat.title = '新标题'
  stream().emit('refresh', {})
  await waitFor(() => document.querySelector('.ag-nested [aria-label="新标题"]'))
  assert.equal(rings()[0], telegram)
  advance(400, 180)
  hidden = true
  document.dispatchEvent(new window.Event('visibilitychange'))
  assert.equal(frames.size, 0)
  hidden = false
  document.dispatchEvent(new window.Event('visibilitychange'))
  advance(2200, 270)
  reduced.matches = true
  reduced.dispatchEvent(new window.Event('change'))
  assert.equal(frames.size, 0)
  reduced.matches = false
  reduced.dispatchEvent(new window.Event('change'))
  advance(2400, 0)

  shell.navigate('main')
  assert.equal(frames.size, 0)
  shell.navigate('agent')
  await waitFor(() => frames.size)
  assert.equal(rings()[0], telegram)
  advance(2600, 90)
  chat.running = false
  channel.waiting = 'approval'
  stream().emit('refresh', {})
  const approval = await waitFor(() => document.querySelector('.ag-side > .ag-chat .ag-chat-prompt.approval'))
  assert.equal(approval.textContent, '待审批')
  assert.equal(frames.size, 0)
  channel.waiting = null
  chat.running = true
  stream().emit('refresh', {})
  await waitFor(() => rings().length === 3)
  advance(2800, 180)
  assert.equal(telegram.getAttribute('transform'), 'rotate(90 5.5 5.5)')
})

test('a removed permission never silently selects the default or prevents choosing it', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  windowStream(t)
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '微信', channel: 'Personal Agent', targets: [{ id: 'wx', name: '微信' }], connected: true, provider: 'fixture', mode: 'missing' }
  const provider = { id: 'fixture', name: 'Fixture', defaultChatMode: 'auto', modes: [
    { id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' }] }
  const requests: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [], channels: [chat], providers: [provider] })
    if (url === '/api/agent/chats/c') return Response.json({ turns: [], requests: [] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    requests.push([url, JSON.parse(String(init.body))])
    chat.mode = 'auto'
    return Response.json({ ok: true })
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: 'p', chat: 'c' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const mode = await waitFor(() => find('.ag-mode button'))
  assert.equal(mode.textContent, '选择权限')
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => find('.ag-send:enabled'))
  find('.ag-send').click()
  await waitFor(() => find('.ag-error')?.textContent?.includes('重新选择权限'))
  mode.click()
  const select = await waitFor(() => find('.ag-mode [aria-label="帮我批准"]'))
  assert.equal(find('.ag-mode [aria-pressed=true]'), null)
  select.click()
  await waitFor(() => mode.textContent === '帮我批准')
  assert.deepEqual(requests, [['/api/agent/chats/c/mode', { previous: 'missing', mode: 'auto' }]])
  assert.equal(input.value, '草稿')
})

test('workflow receipts merge with a loading channel, preserve approval and draft, and link to each run', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '微信', channel: 'Personal Agent', targets: [{ id: 'wx', name: '微信' }], connected: true, provider: 'fixture', mode: 'ask', runningMode: 'ask' }
  const turn = { id: 't', chat: 'c', input: { text: '继续', images: [] }, items: [], status: 'running' }
  const snapshot = Promise.withResolvers<Response>()
  let loading = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [], channels: [chat],
      providers: [{ id: 'fixture', name: 'Test Agent', modes: [{ id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' },
        { id: 'owner', policy: 'full-access', name: '完全访问', confirmation: '仅限可信任务。' }] }] })
    if (url === '/api/agent/chats/c/mode') {
      assert.deepEqual(JSON.parse(String(init.body)), { previous: 'ask', mode: 'auto' })
      chat.mode = 'auto'
      return Response.json({ ok: true })
    }
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') { loading = true; return snapshot.promise }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'c' })
  await waitFor(() => loading)
  const source = { definitionId: 'report', workflowTitle: '天气通知', runId: 'first' }
  const before = { chat: 'c', id: 1, created: Date.now(), direction: 'sent', afterTurn: null,
    text: '早报', imageCount: 0, runs: [source] }
  const incoming = { ...before, id: 2, direction: 'received', afterTurn: 't', text: '已收到' }
  stream().emit('workflow-message', before)
  stream().emit('workflow-message', incoming)
  snapshot.resolve(Response.json({ turns: [turn], workflowMessages: [before],
    requests: [{ id: 'r', title: '允许执行？', kind: 'command', detail: 'echo test' }] }))
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const rows = () => [...document.querySelectorAll('.ag-messages article')]
  const request = await waitFor(() => find('.ag-request'))
  assert.match(find('.ag-channel').textContent, /本地提问仅在 Flowx 回复/)
  assert.deepEqual(rows().map(row => row.querySelector('.ag-user,.ag-literal')?.textContent), ['早报', '继续', '已收到'])
  const thread = find('.ag-messages')
  thread.scrollTop = 142
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  const another = { definitionId: 'log', workflowTitle: '归档', runId: 'second' }
  stream().emit('workflow-message', { ...incoming, runs: [source, another] })
  stream().emit('workflow-message', { ...before, id: 3, chat: 'other', text: '跨会话' })
  stream().emit('workflow-message', { ...before, id: 4, afterTurn: 't', text: '<script>test</script>' })
  await waitFor(() => rows().length === 4)
  const mode = find('.ag-mode button')
  mode.click()
  await waitFor(() => find('.ag-mode .ag-popup'))
  assert.match(find('.ag-mode-info').textContent!, /下轮/)
  find('.ag-mode [aria-pressed=false]').click()
  await waitFor(() => mode.textContent === '下轮 · 帮我批准')
  mode.click()
  await waitFor(() => find('.ag-mode-info')?.textContent?.includes('由我批准'))
  find('.ag-mode [aria-label="完全访问"]').click()
  const access = await waitFor(() => find('dialog.ag-access[open]'))
  assert.match(access.textContent!, /Flowx.*下一轮生效.*微信私聊.*数据丢失或泄露/)
  access.dispatchEvent(new window.Event('cancel'))
  await waitFor(() => !find('dialog.ag-access'))
  assert.equal(chat.mode, 'auto')
  assert.equal(thread.scrollTop, 142)
  assert.equal(find('.ag-request'), request)
  assert.equal(input.value, '草稿')
  assert.match(rows()[0].textContent!, /工作流发送 · 天气通知/)
  assert.match(rows()[2].textContent!, /工作流收到 · 归档/)
  assert.equal(rows()[3].querySelector('script'), null)
  assert.match(rows()[3].textContent!, /<script>/)
  assert.doesNotMatch(thread.textContent!, /跨会话/)
  const navigate = t.mock.method(shell, 'navigate', () => {})
  rows()[2].querySelectorAll('button')[1].click()
  assert.deepEqual(navigate.mock.calls[0].arguments, ['main', { definitionId: 'log', runId: 'second' }])
})

test('Personal Agent opens by default, preserves the draft across route changes and honors explicit navigation', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'other', title: '普通聊天', project: 'p', provider: 'codex', mode: 'ask' }
  const targets = [{ id: 'wx', name: '微信', sendBlocked: '先联系微信' }, { id: 'tg', name: 'Telegram' }]
  const home = { ...chat, id: 'home', title: 'Personal Agent', channel: 'Personal Agent', connected: true, targets }
  const sent: any[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [home],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] })
    if (url === '/api/agent/chats/home' || url === '/api/agent/chats/other') return Response.json({ turns: [], requests: [] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/turns') {
      sent.push(JSON.parse(String(init.body)))
      return Response.json({ chat: 'home' })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'], { lastPage: 'agent' })
  const shell = kernel.get('shell')
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const selected = (title: string) => waitFor(() => find('.ag-head')?.textContent === title)
  await selected(home.title)
  const input = await waitFor(() => document.querySelector<HTMLTextAreaElement>('.ag-box textarea'))
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  const button = await waitFor(() => find('[aria-label="直发Telegram"]:enabled'))
  assert.ok(find('[aria-label="直发微信"]:disabled'))
  targets.shift()
  stream().emit('refresh', {})
  await waitFor(() => !find('[aria-label="直发微信"]'))
  assert.equal(find('.ag-box textarea'), input)
  assert.equal(input.value, '草稿')
  button.click()
  await waitFor(() => sent.length === 1)
  assert.equal(sent[0].direct, 'tg')
  assert.equal(sent[0].chat, 'home')
  shell.navigate('agent', { chat: chat.id, project: project.id })
  await selected(chat.title)
  shell.navigate('main')
  shell.navigate('agent')
  await selected(home.title)
  shell.navigate('agent', { chat: 'tg', project: project.id })
  await selected(home.title)
})

test('Personal Agent shows live sessions and merges dispatch updates without scrolling, losing drafts or opening hidden targets', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'other', title: '核对报表', project: 'p', provider: 'codex', mode: 'ask', waiting: 'approval', available: true }
  const home = { ...chat, waiting: null, id: 'home', title: 'Personal Agent', channel: 'Personal Agent', connected: true, targets: [] }
  const now = Date.now()
  const report = { turn: 'job', current: 'next', chat: 'home', target: chat.id, afterTurn: 'start', title: chat.title, project: 'flowx', updated: now, status: 'running' }
  const snapshot = Promise.withResolvers<Response>()
  let loading = false
  const replies: any[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent/chats/home/dispatch-reply') {
      replies.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true })
    }
    if (url === '/api/agent') return Response.json({ projects: [project], channels: [home],
      chats: [chat, { ...chat, id: 'unknown', available: false, title: 'unavailable' }],
      providers: [{ id: 'codex', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }] })
    if (url === '/api/agent/chats/home') { loading = true; return snapshot.promise }
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'], { lastPage: 'agent' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  await waitFor(() => loading)
  stream().emit('dispatch', { ...report, status: 'approval', request: { id: 'grant', title: '查看文件', detail: 'a.txt' } })
  const turn = { id: 'start', chat: home.id, input: { text: '调度', sentAt: now, images: [] }, items: [], status: 'completed' }
  snapshot.resolve(Response.json({ turns: [turn], dispatches: [report], requests: [] }))
  const card = await waitFor(() => find('.ag-dispatch'))
  assert.match(card.textContent, /待审批/)
  const feed = find('.ag-messages')
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  feed.scrollTop = 173
  find('[aria-label="会话动态"]').click()
  const menu = await waitFor(() => find('.ag-sessions .ag-popup'))
  assert.match(menu.textContent, /核对报表.*待审批/)
  assert.doesNotMatch(menu.textContent, /unavailable/)
  find('[aria-label="会话动态"]').click()
  find('.ag-dispatch .ag-primary').click()
  await waitFor(() => replies.length === 1)
  const identity = { target: chat.id, turn: report.turn, current: report.current }
  assert.deepEqual(replies[0], { ...identity, request: 'grant', accept: true, scope: 'once', answers: {} })
  input.focus()
  stream().emit('dispatch', { ...report, status: 'asyncInput', request: { id: 'q', async: true, title: '问题',
    questions: [{ id: 'region', text: '地区', options: ['亚洲', '欧洲'] }] } })
  const option = await waitFor(() => find('.ag-dispatch .ag-choice'))
  assert.equal(document.activeElement, input)
  option.click()
  await waitFor(() => replies.length === 2)
  assert.deepEqual(replies[1], { ...identity, request: 'q', accept: true, answers: { region: '亚洲' } })
  stream().emit('dispatch', { ...report, status: 'completed', summary: '<script>结果</script>', delivery: 'uncertain' })
  stream().emit('dispatch', { ...report, chat: 'other', summary: '不显示' })
  await waitFor(() => card.textContent.includes('已完成'))
  assert.equal(document.querySelectorAll('.ag-dispatch').length, 1)
  assert.equal(card.querySelector('script'), null)
  assert.match(card.textContent, /结果.*未能确认/)
  assert.equal(feed.scrollTop, 173)
  assert.equal(input.value, '草稿')
  const navigate = t.mock.method(kernel.get('shell'), 'navigate', () => {})
  find('.ag-dispatch button').click()
  assert.deepEqual(navigate.mock.calls[0].arguments, ['agent', { chat: chat.id, turn: report.current }])
})

test('Personal Agent can watch a project and control a live chat before its first message, with no stale card after unfollow', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', self: true, name: 'flowx', bindings: {} }
  const chat = { id: 'job', title: '报表', project: project.id, provider: 'codex', available: true, mode: 'ask',
    lastTurn: 'turn', running: true, stalled: true, steerable: true }
  const home = { ...chat, id: 'home', running: false, stalled: false, connected: true, targets: [],
    channel: 'Personal Agent', title: 'Personal Agent', watches: [] as any[] }
  const updates: any[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], channels: [home], chats: [chat],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] })
    if (url === '/api/agent/chats/home') return Response.json({ turns: [], requests: [], dispatches: [] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/home/watch' || url === '/api/agent/chats/home/control') {
      const body = JSON.parse(String(init.body))
      updates.push(body)
      if (url.endsWith('/watch')) home.watches = body.enabled ? [body] : []
      return Response.json({ ok: true })
    }
    throw Error(url)
  })
  await mount(['flowx-agent', 'ui-shell'], { lastPage: 'agent' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const trigger = await waitFor(() => find('.ag-sessions > button'))
  assert.match(trigger.textContent, /待处理 1/)
  const feed = await waitFor(() => find('.ag-messages'))
  feed.scrollTop = 88
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  trigger.click()
  const star = await waitFor(() => find('.ag-follow[aria-label="关注 · flowx"]'))
  const menu = find('.ag-sessions .ag-popup')
  menu.scrollTop = 21
  star.click()
  await waitFor(() => updates.length === 1)
  assert.deepEqual(updates[0], { scope: 'project', target: 'p', enabled: true })
  stream().emit('refresh', {})
  await waitFor(() => star.getAttribute('aria-pressed') === 'true')
  assert.equal(menu.scrollTop, 21)
  trigger.click()
  const report = { chat: home.id, target: chat.id, turn: 'turn', current: 'turn', watch: 'watch', updated: Date.now(),
    project: project.name, title: chat.title, status: 'stalled', afterTurn: null }
  stream().emit('dispatch', report)
  const card = await waitFor(() => find('.ag-dispatch'))
  assert.match(card.textContent, /关注.*10 分钟无新进展/)
  find('.ag-dispatch .ag-controls [aria-label="追加指令"]').click()
  const field = await waitFor(() => find('.ag-dispatch .ag-controls input'))
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, '只看今天')
  field.dispatchEvent(new window.Event('input', { bubbles: true }))
  const send = await waitFor(() => find('.ag-dispatch .ag-controls .ag-primary:enabled'))
  send.click()
  await waitFor(() => updates.length === 2)
  assert.deepEqual(updates[1], { target: 'job', turn: 'turn', action: 'steer', text: '只看今天' })
  stream().emit('dispatch', { ...report, removed: true })
  await waitFor(() => !find('.ag-dispatch'))
  assert.equal(feed.scrollTop, 88)
  assert.equal(input.value, '草稿')
})

test('Personal Agent organizer loads only on demand and Wiki settings expose sources and links without a disable switch', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', self: true, name: 'flowx', bindings: {} }
  const home = { id: 'home', title: 'Personal Agent', provider: 'codex', project: 'p', connected: true,
    targets: [], channel: 'Personal Agent', mode: 'ask' }
  let reads = 0
  let cursor = 0
  const actions: any[] = []
  let enabled = true
  const pages = [{ key: '日报', path: 'wiki/日报.md', value: '参考 [[配色]]', revision: 'r1', links: ['配色'], backlinks: [], missing: [] },
    { key: '配色', path: 'wiki/配色.md', value: '青黛', revision: 'r2', links: [], backlinks: ['日报'], missing: [] }]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], channels: [home], chats: [], cursor,
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] })
    if (url === '/api/agent/chats/home') return Response.json({ turns: [], requests: [], dispatches: [] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    if (url.endsWith('/automations')) {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        actions.push(body)
        enabled = body.enabled
      }
      return Response.json([{ id: 'builtin:pa:briefing', node: 'agent.personal.briefing', enabled,
        title: '主动简报', description: 'test', trigger: '到达简报或汇总时间' }])
    }
    if (url.endsWith('/organizer')) {
      if (init.method === 'POST') {
        actions.push(JSON.parse(String(init.body)))
        return Response.json({ ok: true })
      }
      reads++
      return Response.json({ summary: { text: '已完成 2' }, memories: pages,
        goals: [{ id: 'g', revision: 'r', state: 'ready', position: 0, title: '测试全部通过',
          steps: [{ title: '测试', text: '执行测试' }], verify: '全部通过' }],
        schedules: [{ id: 's', kind: 'summary', state: 'enabled', timezone: 'UTC', next: 1800000000000 }] })
    }
    if (url.endsWith('/wiki')) return Response.json({ index: '# Wiki', log: '# Log', pages,
      sources: [{ path: 'sources/r1.md', key: '日报', updated: 1800000000000, excerpt: '原文' }] })
    throw Error(url)
  })
  await mount(['flowx-agent', 'ui-shell'], { lastPage: 'agent' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const trigger = await waitFor(() => find('.ag-organizer > button'))
  assert.equal(reads, 0)
  trigger.click()
  await waitFor(() => find('.ag-organizer p')?.textContent === '已完成 2')
  find('.ag-organizer [aria-label="长期记忆"]').click()
  const list = await waitFor(() => find('.ag-organizer section:has(article)'))
  list.scrollTop = 23
  find('.ag-organizer article button').click()
  const area = await waitFor(() => find('.ag-organizer textarea') as HTMLTextAreaElement)
  await waitFor(() => area.value === '参考 [[配色]]')
  cursor++
  stream().emit('refresh', {})
  await waitFor(() => reads > 1)
  assert.equal(area.value, '参考 [[配色]]')
  assert.equal(list.scrollTop, 23)
  find('.ag-organizer [aria-label="定时委托"]').click()
  const pause = await waitFor(() => find('.ag-organizer [aria-label="暂停"]'))
  pause.click()
  await waitFor(() => actions.length)
  assert.deepEqual(actions[0], { operation: 'scheduleControl', id: 's', action: 'pause' })
  const choice = await waitFor(() => find('.ag-organizer select:enabled') as HTMLSelectElement)
  choice.value = 'briefing'
  choice.dispatchEvent(new window.Event('change', { bubbles: true }))
  await waitFor(() => find('.ag-hours [aria-label="免打扰结束"]'))
  find('.ag-organizer [type=submit]').click()
  await waitFor(() => actions.length === 2)
  assert.deepEqual(actions[1], { operation: 'schedule', kind: 'briefing', morning: '09:00', evening: '18:00',
    quiet: '22:00-08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  find('.ag-organizer [aria-label="持续目标"]').click()
  const goal = await waitFor(() => find('.ag-organizer article [aria-label="暂停"]:enabled'))
  assert.match(find('.ag-organizer article').textContent!, /测试全部通过/)
  goal.click()
  await waitFor(() => actions.length === 3)
  assert.deepEqual(actions[2], { operation: 'goalControl', action: 'pause', id: 'g', revision: 'r' })
  find('[data-nav="settings"]').click()
  const section = await waitFor(() => find('[data-section="personal-agent"]'))
  section.click()
  await waitFor(() => find('.ag-wiki pre')?.textContent === '# Wiki')
  assert.equal(find('.ag-wiki [role=switch]'), null)
  const toggle = await waitFor(() => find('.ag-automations [role=switch]'))
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  find('.ag-automations summary').click()
  toggle.click()
  await waitFor(() => toggle.getAttribute('aria-checked') === 'false')
  assert.deepEqual(actions[3], { id: 'builtin:pa:briefing', enabled: false })
  assert.ok(find('.ag-automations details[open]'))
  assert.match(find('.ag-automations').textContent!, /agent.personal.briefing/)
  assert.equal(document.querySelectorAll('.ag-automations button').length, 1)
  find('.ag-wiki nav button:nth-of-type(3)').click()
  await waitFor(() => find('.ag-wiki article')?.textContent.includes('来源记录'))
  const byText = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.ag-wiki article button')].find(b => b.textContent?.includes(text))!
  byText('配色').click()
  await waitFor(() => find('.ag-wiki article').textContent.includes('反向链接'))
  byText('日报').click()
  await waitFor(() => byText('手动编辑'))
  byText('手动编辑').click()
  await waitFor(() => find('.ag-wiki pre').textContent === '原文')
})
