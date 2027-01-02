import assert from 'node:assert/strict'
import { expectFields, expectLength } from './assertions.ts'
import {
  absent, all, click, clientTest, edit, expectAttribute, expectCount, fill, find, fire, mockApi, mockDialogs,
  mockEventSource, present, visualTest, wait, windowStream,
} from './dom.ts'
import { waitFor } from './helpers.ts'

clientTest('Agent keeps project and recent rings moving across refresh, visibility and cached visits', async (mount, t) => {
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', bindings: {} }
  const chat = { id: 'c', title: '项目聊天', project: 'p', provider: 'fixture', mode: 'ask', running: true, waiting: null as string | null }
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
  mockApi(t, url => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], channels: [channel],
      providers: [{ id: 'fixture', name: 'Fixture', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url === '/api/agent/chats/c') return { turns: [], requests: [] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'c' })
  const rings = () => [...document.querySelectorAll('.ag-spin[aria-label="进行中"] path')]
  const projectRing = await wait('.ag-nested .ag-spin path')
  absent('.ag-side > .ag-chat')
  function advance(time: number, angle: number) {
    assert.equal(frames.size, 1)
    const [frame] = frames.values()
    frames.clear()
    frame!(time)
    assert.deepEqual(rings().map(arc => arc.getAttribute('transform')), Array(2).fill('rotate(' + angle + ' 5.5 5.5)'))
  }
  advance(200, 90)
  chat.title = '新标题'
  stream().emit('refresh', {})
  await wait('.ag-nested [aria-label="新标题"]')
  assert.equal(rings()[0], projectRing)
  advance(400, 180)
  hidden = true
  fire(document, 'visibilitychange')
  assert.equal(frames.size, 0)
  hidden = false
  fire(document, 'visibilitychange')
  advance(2200, 270)
  reduced.matches = true
  fire(reduced, 'change')
  assert.equal(frames.size, 0)
  reduced.matches = false
  fire(reduced, 'change')
  advance(2400, 0)

  shell.navigate('main')
  assert.equal(frames.size, 0)
  shell.navigate('agent')
  await waitFor(() => frames.size)
  assert.equal(rings()[0], projectRing)
  advance(2600, 90)
  chat.running = false
  chat.waiting = 'approval'
  stream().emit('refresh', {})
  const approval = await wait('.ag-nested .ag-chat-prompt.approval')
  assert.equal(approval.textContent, '待审批')
  assert.equal(frames.size, 0)
  chat.waiting = null
  chat.running = true
  stream().emit('refresh', {})
  await waitFor(() => rings().length === 2)
  advance(2800, 180)
  expectAttribute(projectRing, 'transform', 'rotate(90 5.5 5.5)')
})

clientTest('a removed permission never silently selects the default or prevents choosing it', async (mount, t) => {
  windowStream(t)
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '微信', channel: 'Personal Agent', targets: [{ id: 'wx', name: '微信' }], connected: true, provider: 'fixture', mode: 'missing' }
  const provider = { id: 'fixture', name: 'Fixture', defaultChatMode: 'auto', modes: [
    { id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' }] }
  const requests: unknown[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], chats: [], channels: [chat], providers: [provider] }
    if (url === '/api/agent/chats/c') return { turns: [], requests: [] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
    requests.push([url, JSON.parse(String(init.body))])
    chat.mode = 'auto'
    return { ok: true }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('personal', { project: 'p', chat: 'c' })
  const mode = await wait('.ag-mode button')
  assert.equal(mode.textContent, '选择权限')
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  fill(input, '草稿')
  await wait('.ag-send:enabled')
  find('.ag-send').click()
  await waitFor(() => find('.ag-error')?.textContent?.includes('重新选择权限'))
  mode.click()
  const select = await wait('.ag-mode [aria-label="帮我批准"]')
  absent('.ag-mode [aria-pressed=true]')
  select.click()
  await waitFor(() => mode.textContent === '帮我批准')
  assert.deepEqual(requests, [['/api/agent/chats/c/mode', { previous: 'missing', mode: 'auto' }]])
  assert.equal(input.value, '草稿')
})

clientTest('workflow receipts merge with a loading channel, preserve approval and draft, and link to each run', async (mount, t) => {
  mockDialogs()
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '微信', channel: 'Personal Agent', targets: [{ id: 'wx', name: '微信' }], connected: true, provider: 'fixture', mode: 'ask', runningMode: 'ask' }
  const turn = { id: 't', chat: 'c', input: { text: '继续', images: [] }, items: [], status: 'running' }
  const snapshot = Promise.withResolvers<Response>()
  let loading = false
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], chats: [], channels: [chat],
      providers: [{ id: 'fixture', name: 'Test Agent', modes: [{ id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' },
        { id: 'owner', policy: 'full-access', name: '完全访问', confirmation: '仅限可信任务。' }] }] }
    if (url === '/api/agent/chats/c/mode') {
      assert.deepEqual(JSON.parse(String(init.body)), { previous: 'ask', mode: 'auto' })
      chat.mode = 'auto'
      return { ok: true }
    }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
    if (url === '/api/agent/chats/c') { loading = true; return snapshot.promise }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const shell = kernel.get('shell')
  shell.navigate('personal', { project: 'p', chat: 'c' })
  await waitFor(() => loading)
  const source = { definitionId: 'report', workflowTitle: '天气通知', runId: 'first' }
  const before = { chat: 'c', id: 1, created: Date.now(), direction: 'sent', afterTurn: null,
    text: '早报', imageCount: 0, runs: [source] }
  const incoming = { ...before, id: 2, direction: 'received', afterTurn: 't', text: '已收到' }
  stream().emit('workflow-message', before)
  stream().emit('workflow-message', incoming)
  snapshot.resolve(Response.json({ turns: [turn], workflowMessages: [before],
    requests: [{ id: 'r', title: '允许执行？', kind: 'command', detail: 'echo test' }] }))
  const rows = () => [...document.querySelectorAll('.ag-messages article')]
  const request = await wait('.ag-request')
  assert.match(find('.ag-channel').textContent, /本地提问仅在 Flowx 回复/)
  assert.deepEqual(rows().map(row => row.querySelector('.ag-user,.ag-literal')?.textContent), ['早报', '继续', '已收到'])
  const thread = find('.ag-messages')
  thread.scrollTop = 142
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  fill(input, '草稿')
  const another = { definitionId: 'log', workflowTitle: '归档', runId: 'second' }
  stream().emit('workflow-message', { ...incoming, runs: [source, another] })
  stream().emit('workflow-message', { ...before, id: 3, chat: 'other', text: '跨会话' })
  stream().emit('workflow-message', { ...before, id: 4, afterTurn: 't', text: '<script>test</script>' })
  await waitFor(() => rows().length === 4)
  const mode = find('.ag-mode button')
  mode.click()
  await wait('.ag-mode .ag-popup')
  assert.match(find('.ag-mode-info').textContent!, /下轮/)
  find('.ag-mode [aria-pressed=false]').click()
  await waitFor(() => mode.textContent === '下轮 · 帮我批准')
  mode.click()
  await waitFor(() => find('.ag-mode-info')?.textContent?.includes('由我批准'))
  find('.ag-mode [aria-label="完全访问"]').click()
  const access = await wait('dialog.ag-access[open]')
  assert.match(access.textContent!, /Flowx.*下一轮生效.*微信私聊.*数据丢失或泄露/)
  fire(access, 'cancel')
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

clientTest('Personal Agent previews localized examples, protects edited drafts and leaves the feed to real messages', async (mount, t) => {
  const stream = windowStream(t)
  const home = { id: 'home', title: 'Personal Agent', project: 'p', channel: 'Personal Agent', connected: true, provider: 'codex', mode: 'ask' }
  const writes: string[] = []
  mockApi(t, (url, init) => {
    if (init.method === 'POST' || init.method === 'PUT') writes.push(url)
    if (url === '/flowx/storage/flowx-agent?key=personalName') return { value: '小星' }
    if (url === '/api/agent') return { projects: [{ id: 'p', name: 'flowx', bindings: {} }], chats: [], channels: [home],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'test', name: 'Test', efforts: [] }]
    if (url === '/api/agent/chats/home') return { turns: [], requests: [] }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'], { lastPage: 'personal' })
  const heading = await wait('.ag-welcome h1')
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  const placeholder = input.placeholder
  assert.match(placeholder, /小星/)
  assert.equal(heading.textContent, '你好，我是 小星')
  absent('.ag-welcome h1 button', '.ag-welcome-hint button', '.ag-head [aria-label="给助理起名"]')
  expectCount('.ag-welcome-actions button', 5)
  const plugin = find('[data-example=plugin]')
  plugin.focus()
  await waitFor(() => find('.ag-welcome-hint .visible')?.textContent?.includes('图片压缩插件'))
  assert.equal(input.value, '')
  plugin.click()
  await waitFor(() => input.value.includes('1 MB'))
  assert.equal(document.activeElement, input)
  await click('[data-example=extend]')
  await waitFor(() => input.value.includes('Excel'))
  await click('[data-example=app]')
  await waitFor(() => input.value.includes('记账应用'))
  const edited = input.value + '只保存本地。'
  fill(input, edited)
  await wait('[data-example=app]:disabled')
  plugin.click()
  assert.equal(input.value, edited)
  assert.equal(input.placeholder, placeholder)
  const mascot = find('.ag-welcome .ag-mascot')
  await click('.ag-welcome .ag-avatar button')
  await waitFor(() => find('.ag-welcome .ag-mascot') !== mascot)
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  await waitFor(() => heading.textContent === 'Hi, I’m 小星')
  assert.equal(find('[data-example=app]').textContent, 'Build an app')
  assert.match(input.placeholder, /小星/)
  assert.doesNotMatch(input.placeholder.replace('小星', ''), /\p{Script=Han}/u)
  assert.equal(input.value, edited)
  stream().emit('workflow-message', { chat: 'home', id: 1, created: Date.now(), afterTurn: null, direction: 'sent',
    text: '提醒', imageCount: 0, runs: [{ definitionId: 'report', workflowTitle: '天气', runId: 'run' }] })
  await wait('.ag-workflow-message')
  absent('.ag-welcome')
  absent('.ag-head [aria-label="Name your assistant"]', '.ag-head [aria-label="Change name"]')
  assert.equal(input.value, edited)
  assert.deepEqual(writes, [])
})

clientTest('first naming leaves the chat, focus and draft intact and later changes are only in Personal Agent settings', async (mount, t) => {
  mockDialogs()
  windowStream(t)
  const home = { id: 'home', title: 'Personal Agent', project: 'p', channel: 'Personal Agent', connected: true, provider: 'codex', mode: 'ask' }
  let saved = '', reject = true
  mockApi(t, (url, init) => {
    if (url === '/flowx/storage/flowx-agent?key=personalName') {
      if (init.method === 'GET') return { value: saved }
      if (reject) return Response.json({ error: { message: '未能保存' } }, { status: 500 })
      saved = init.method === 'DELETE' ? '' : JSON.parse(String(init.body)).value
      return { ok: true }
    }
    if (url === '/api/agent') return { projects: [{ id: 'p', name: 'flowx', bindings: {} }], chats: [], channels: [home],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'test', name: 'Test', efforts: [] }]
    if (url === '/api/agent/chats/home') return { turns: [], requests: [] }
    if (url === '/api/agent/automations') return []
    if (url === '/api/agent/chats/home/wiki') return { index: '# Wiki', pages: [], sources: [] }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'], { lastPage: 'personal' })
  const shell = kernel.get('shell')
  const heading = await wait('.ag-welcome h1')
  const label = find('[data-nav=personal] .fx-nav-item-label')
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  const feed = find('.ag-messages')
  feed.scrollTop = 89
  fill(input, '草稿')
  absent('.ag-head [aria-label="给助理起名"]', '.ag-welcome h1 button')
  await click('.ag-welcome-hint [aria-label="给我起个名字"]')
  const field = await wait<HTMLInputElement>('.ag-dialog input')
  const submit = '.ag-dialog button[type=submit]'
  const hint = (field: HTMLInputElement) => document.getElementById(field.getAttribute('aria-describedby')!)?.textContent
  assert.match(hint(field)!, /最多 15 个字/)
  absent('.ag-dialog [aria-label="恢复默认名字"]')
  fill(field, '星'.repeat(16))
  await waitFor(() => field.value === '星'.repeat(15))
  fill(field, '   ')
  await wait(submit + ':disabled')
  fill(field, '  小满  ')
  await click(submit + ':enabled')
  await wait('.ag-dialog [role=alert]')
  assert.equal(label.textContent, '个人助理')
  assert.equal(field.value, '  小满  ')
  reject = false
  await click(submit + ':enabled')
  await waitFor(() => !find('.ag-dialog'))
  assert.equal(saved, '小满')
  absent('.ag-welcome-hint button', '.ag-welcome h1 button', '.ag-head [aria-label="修改名字"]', '.ag-head [aria-label="给助理起名"]')
  assert.equal(label.textContent, saved)
  assert.equal(find('.ag-head').textContent, saved)
  assert.equal(find('.ag-pa-root span').textContent, saved)
  assert.equal(heading.textContent, '你好，我是 小满')
  assert.match(document.title, /^小满 · /)
  assert.match(input.placeholder, /小满/)
  assert.equal(feed.scrollTop, 89)
  const prompt = input.placeholder
  const sync = () => kernel.emit('storage', { plugin: 'flowx-agent', key: 'personalName' })
  input.focus()
  input.setSelectionRange(1, 2)
  saved = '小雨'
  sync()
  await waitFor(() => label.textContent === '小雨')
  assert.equal(input.placeholder, prompt.replace('小满', saved))
  assert.equal(find('.ag-welcome h1'), heading)
  assert.equal(document.activeElement, input)
  assert.deepEqual([input.selectionStart, input.selectionEnd], [1, 2])
  const before = input.placeholder
  shell.navigate('main')
  shell.navigate('personal')
  await waitFor(() => {
    const current = find<HTMLTextAreaElement>('.ag-box textarea')
    return current?.placeholder.includes(saved) && current.placeholder !== before
  })
  shell.navigate('settings', { section: 'personal-agent' })
  const change = await wait('.ag-name-setting .fx-btn')
  assert.equal(change.textContent, '修改名字')
  assert.equal(find('.ag-name-setting p').textContent, saved)
  const pane = find('.fx-settings')
  pane.scrollTop = 85
  change.click()
  const editing = await wait<HTMLInputElement>('.ag-dialog input')
  assert.equal(editing.value, '小雨')
  fill(editing, '还没写完')
  saved = '小云'
  sync()
  await waitFor(() => find('.ag-name-setting p').textContent === '小云')
  assert.equal(editing.value, '还没写完')
  assert.equal(pane.scrollTop, 85)
  await click('[aria-label="取消"]')
  await waitFor(() => !find('.ag-dialog'))
  change.click()
  const renamed = await wait<HTMLInputElement>('.ag-dialog input')
  assert.equal(renamed.value, '小云')
  fill(renamed, '小\u2028云')
  await click(submit)
  await wait('.ag-dialog [role=alert]')
  assert.equal(saved, '小云')
  const longest = '小'.repeat(14) + '👩‍💻'
  fill(renamed, longest + '多')
  await waitFor(() => renamed.value === longest)
  await click(submit)
  await waitFor(() => !find('.ag-dialog'))
  assert.equal(saved, longest)
  assert.equal(label.textContent, saved)
  assert.equal(find('.ag-name-setting p').textContent, saved)
  assert.equal(pane.scrollTop, 85)
  shell.navigate('personal')
  await waitFor(() => find('.ag-welcome h1')?.textContent === '你好，我是 ' + saved)
  assert.match(find<HTMLTextAreaElement>('.ag-box textarea').placeholder, /👩‍💻/)
  assert.equal(find<HTMLTextAreaElement>('.ag-box textarea').value, '草稿')
  absent('.ag-welcome-hint button', '.ag-welcome h1 button', '.ag-head [aria-label="给助理起名"]')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  shell.navigate('settings', { section: 'personal-agent' })
  await waitFor(() => find('.ag-name-setting .fx-btn')?.textContent === 'Change name')
  await click('.ag-name-setting .fx-btn')
  assert.match(hint(await wait<HTMLInputElement>('.ag-dialog input'))!, /15 characters/)
  await click('[aria-label="Reset name"]')
  await waitFor(() => label.textContent === 'Personal Agent')
  assert.equal(saved, '')
  await waitFor(() => find('.ag-name-setting .fx-btn')?.textContent === 'Name your assistant')
  shell.navigate('personal')
  await wait('.ag-welcome-hint [aria-label="Give me a name"]')
  assert.equal(find('.ag-head').textContent, 'Personal Agent')
  assert.match(find<HTMLTextAreaElement>('.ag-box textarea').placeholder, /Personal Agent/)
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  await waitFor(() => label.textContent === '个人助理')
  await click('.ag-welcome-hint [aria-label="给我起个名字"]')
  await wait('.ag-dialog input')
  saved = '云'.repeat(20)
  sync()
  await waitFor(() => label.textContent === '云'.repeat(15) && !find('.ag-dialog'))
  absent('.ag-welcome-hint button')
})

clientTest('Personal Agent opens by default, preserves the draft across route changes and honors explicit navigation', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'other', title: '普通聊天', project: 'p', provider: 'codex', mode: 'ask' }
  const targets = [{ id: 'wx', name: '微信', sendBlocked: '先联系微信' }, { id: 'tg', name: 'Telegram' }]
  const home = { ...chat, id: 'home', title: 'Personal Agent', channel: 'Personal Agent', connected: true, targets }
  const sent: any[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], channels: [home],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url === '/api/agent/chats/home' || url === '/api/agent/chats/other') return { turns: [], requests: [] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'test', name: 'Test', efforts: [] }]
    if (url === '/api/agent/turns') {
      sent.push(JSON.parse(String(init.body)))
      return { chat: 'home' }
    }
  })
  const kernel = await mount(['flowx-agent', 'flowx-agent-codex', 'ui-shell'], { lastPage: 'agent' })
  const shell = kernel.get('shell')
  assert.equal(shell.activeView(), 'personal')
  const selected = (title: string) => waitFor(() => find('.ag-head')?.textContent === title)
  await selected(home.title)
  await click('[aria-label="委托智能体"]')
  const input = await wait<HTMLTextAreaElement>('.ag-box textarea')
  await waitFor(() => input.value.includes('新建会话'))
  expectLength(sent, 0)
  fill(input, '草稿')
  const button = await wait('[aria-label="直发Telegram"]:enabled')
  present('[aria-label="直发微信"]:disabled')
  targets.shift()
  stream().emit('refresh', {})
  await waitFor(() => !find('[aria-label="直发微信"]'))
  assert.equal(find('.ag-box textarea'), input)
  assert.equal(input.value, '草稿')
  button.click()
  await waitFor(() => sent.length === 1)
  expectFields(sent[0], { direct: 'tg', chat: 'home' })
  shell.navigate('agent', { chat: chat.id, project: project.id })
  await selected(chat.title)
  shell.navigate('main')
  shell.navigate('agent')
  await selected(chat.title)
  absent('.ag-side [aria-label="Personal Agent"]')
  shell.navigate('personal', { chat: 'tg', project: project.id })
  await selected(home.title)
})

clientTest('Personal Agent shows live sessions and merges dispatch updates without scrolling, losing drafts or opening hidden targets', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'other', title: '核对报表', project: 'p', provider: 'codex', mode: 'ask', waiting: 'approval', available: true }
  const home = { ...chat, waiting: null, id: 'home', title: 'Personal Agent', channel: 'Personal Agent', connected: true, targets: [] }
  const now = Date.now()
  const report = { turn: 'job', current: 'next', chat: 'home', target: chat.id, afterTurn: 'start', title: chat.title, project: 'flowx', updated: now, status: 'running' }
  const snapshot = Promise.withResolvers<Response>()
  let loading = false
  const replies: any[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent/chats/home/dispatch-reply') {
      replies.push(JSON.parse(String(init.body)))
      return { ok: true }
    }
    if (url === '/api/agent') return { projects: [project], channels: [home],
      chats: [chat, { ...chat, id: 'unknown', available: false, title: 'unavailable' }],
      providers: [{ id: 'codex', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url === '/api/agent/chats/home') { loading = true; return snapshot.promise }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'], { lastPage: 'personal' })
  await waitFor(() => loading)
  stream().emit('dispatch', { ...report, status: 'approval', request: { id: 'grant', title: '查看文件', detail: 'a.txt' } })
  const turn = { id: 'start', chat: home.id, input: { text: '调度', sentAt: now, images: [] }, items: [], status: 'completed' }
  snapshot.resolve(Response.json({ turns: [turn], dispatches: [report], requests: [] }))
  const card = await wait('.ag-dispatch')
  assert.match(card.textContent, /待审批/)
  const feed = find('.ag-messages')
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  fill(input, '草稿')
  feed.scrollTop = 173
  find('[aria-label="会话动态"]').click()
  const menu = await wait('.ag-sessions .ag-popup')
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
  const option = await wait('.ag-dispatch .ag-choice')
  assert.equal(document.activeElement, input)
  option.click()
  await waitFor(() => replies.length === 2)
  assert.deepEqual(replies[1], { ...identity, request: 'q', accept: true, answers: { region: '亚洲' } })
  stream().emit('dispatch', { ...report, status: 'completed', summary: '<script>结果</script>', delivery: 'uncertain' })
  stream().emit('dispatch', { ...report, chat: 'other', summary: '不显示' })
  await waitFor(() => card.textContent.includes('已完成'))
  expectCount('.ag-dispatch', 1)
  assert.equal(card.querySelector('script'), null)
  assert.match(card.textContent, /结果.*未能确认/)
  assert.equal(feed.scrollTop, 173)
  assert.equal(input.value, '草稿')
  const navigate = t.mock.method(kernel.get('shell'), 'navigate', () => {})
  find('.ag-dispatch button').click()
  assert.deepEqual(navigate.mock.calls[0].arguments, ['agent', { chat: chat.id, turn: report.current }])
})

clientTest('Personal Agent can watch a project and control a live chat before its first message, with no stale card after unfollow', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', self: true, name: 'flowx', bindings: {} }
  const chat = { id: 'job', title: '报表', project: project.id, provider: 'codex', available: true, mode: 'ask',
    lastTurn: 'turn', running: true, stalled: true, steerable: true }
  const home = { ...chat, id: 'home', running: false, stalled: false, connected: true, targets: [],
    channel: 'Personal Agent', title: 'Personal Agent', watches: [] as any[] }
  const updates: any[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], channels: [home], chats: [chat],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url === '/api/agent/chats/home') return { turns: [], requests: [], dispatches: [] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
    if (url === '/api/agent/chats/home/watch' || url === '/api/agent/chats/home/control') {
      const body = JSON.parse(String(init.body))
      updates.push(body)
      if (url.endsWith('/watch')) home.watches = body.enabled ? [body] : []
      return { ok: true }
    }
  })
  await mount(['flowx-agent', 'ui-shell'], { lastPage: 'personal' })
  const trigger = await wait('.ag-sessions > button')
  assert.match(trigger.textContent, /待处理 1/)
  const feed = await wait('.ag-messages')
  feed.scrollTop = 88
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  fill(input, '草稿')
  trigger.click()
  const star = await wait('.ag-follow[aria-label="关注 · flowx"]')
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
  const card = await wait('.ag-dispatch')
  assert.match(card.textContent, /关注.*10 分钟无新进展/)
  find('.ag-dispatch .ag-controls [aria-label="追加指令"]').click()
  const field = await wait('.ag-dispatch .ag-controls input')
  fill(field, '只看今天')
  await click('.ag-dispatch .ag-controls .ag-primary:enabled')
  await waitFor(() => updates.length === 2)
  assert.deepEqual(updates[1], { target: 'job', turn: 'turn', action: 'steer', text: '只看今天' })
  stream().emit('dispatch', { ...report, removed: true })
  await waitFor(() => !find('.ag-dispatch'))
  assert.equal(feed.scrollTop, 88)
  assert.equal(input.value, '草稿')
})

clientTest('Personal Agent organizer loads only on demand and Wiki settings expose sources and links without a disable switch', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', self: true, name: 'flowx', bindings: {} }
  const home = { id: 'home', title: 'Personal Agent', provider: 'codex', project: 'p', connected: true,
    targets: [], channel: 'Personal Agent', mode: 'ask' }
  const channels = [{ ...home, id: 'old', connected: false }, { ...home, id: 'other', provider: 'fixture' }, home]
  const wikiReads: string[] = []
  let reads = 0
  let cursor = 0
  const actions: any[] = []
  let enabled = true
  const pages = [{ key: '日报', path: 'wiki/日报.md', value: '参考 [[配色]]', revision: 'r1', links: ['配色'], backlinks: [], missing: [] },
    { key: '配色', path: 'wiki/配色.md', value: '青黛', revision: 'r2', links: [], backlinks: ['日报'], missing: [] }]
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], channels, chats: [], cursor,
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] }] }
    if (url === '/api/agent/chats/home') return { turns: [], requests: [], dispatches: [] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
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
        return { ok: true }
      }
      reads++
      return { summary: { text: '已完成 2' }, memories: pages,
        goals: [{ id: 'g', revision: 'r', state: 'ready', position: 0, title: '测试全部通过',
          steps: [{ title: '测试', text: '执行测试' }], verify: '全部通过' }],
        schedules: [{ id: 's', kind: 'summary', state: 'enabled', timezone: 'UTC', next: 1800000000000 }] }
    }
    if (url.endsWith('/wiki')) {
      wikiReads.push(url)
      return { index: '# Wiki', log: '# Log', pages,
        sources: [{ path: 'sources/r1.md', key: '日报', updated: 1800000000000, excerpt: '原文' }] }
    }
  })
  await mount(['flowx-agent', 'ui-shell'], { lastPage: 'personal' })
  const trigger = await wait('.ag-organizer > button')
  assert.equal(reads, 0)
  trigger.click()
  await waitFor(() => find('.ag-organizer p')?.textContent === '已完成 2')
  find('.ag-organizer [aria-label="长期记忆"]').click()
  const list = await wait('.ag-organizer section:has(article)')
  list.scrollTop = 23
  find('.ag-organizer article button').click()
  const area = await wait<HTMLTextAreaElement>('.ag-organizer textarea')
  await waitFor(() => area.value === '参考 [[配色]]')
  cursor++
  stream().emit('refresh', {})
  await waitFor(() => reads > 1)
  assert.equal(area.value, '参考 [[配色]]')
  assert.equal(list.scrollTop, 23)
  find('.ag-organizer [aria-label="定时委托"]').click()
  const pause = await wait('.ag-organizer [aria-label="暂停"]')
  pause.click()
  await waitFor(() => actions.length)
  assert.deepEqual(actions[0], { operation: 'scheduleControl', id: 's', action: 'pause' })
  const choice = await wait<HTMLSelectElement>('.ag-organizer select:enabled')
  edit(choice, 'briefing', 'change')
  await wait('.ag-hours [aria-label="免打扰结束"]')
  find('.ag-organizer [type=submit]').click()
  await waitFor(() => actions.length === 2)
  assert.deepEqual(actions[1], { operation: 'schedule', kind: 'briefing', morning: '09:00', evening: '18:00',
    quiet: '22:00-08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  find('.ag-organizer [aria-label="持续目标"]').click()
  const goal = await wait('.ag-organizer article [aria-label="暂停"]:enabled')
  assert.match(find('.ag-organizer article').textContent!, /测试全部通过/)
  goal.click()
  await waitFor(() => actions.length === 3)
  assert.deepEqual(actions[2], { operation: 'goalControl', action: 'pause', id: 'g', revision: 'r' })
  find('[data-nav="settings"]').click()
  await click('[data-section="personal-agent"]')
  await waitFor(() => find('.ag-wiki pre')?.textContent === '# Wiki')
  assert.deepEqual(wikiReads, ['/api/agent/chats/home/wiki'])
  expectCount('.ag-wiki', 1)
  absent('.ag-wiki [role=switch]')
  const toggle = await wait('.ag-automations [role=switch]')
  expectAttribute(toggle, 'aria-checked', 'true')
  find('.ag-automations summary').click()
  toggle.click()
  await waitFor(() => toggle.getAttribute('aria-checked') === 'false')
  assert.deepEqual(actions[3], { id: 'builtin:pa:briefing', enabled: false })
  present('.ag-automations details[open]')
  assert.match(find('.ag-automations').textContent!, /agent.personal.briefing/)
  expectCount('.ag-automations button', 1)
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

visualTest('Task center follows one live stream, deduplicates managed steps and opens the exact worker turn', async (mount, t) => {
  const stream = windowStream(t)
  const updated = Date.now()
  const chat = { id: 'c', lastTurn: 'next', status: 'approval', title: '核对', available: true, running: true, recent: true, updated }
  const report = { turn: 'initial', current: 'next', target: 'c', project: '项目', title: '核对', chat: 'pa',
    request: { id: 'r', title: '允许核对吗', detail: '' }, status: 'approval', updated }
  const goal = { id: 'goal', revision: 'rev', state: 'running', title: '持续核对', chat: 'pa', position: 0, turn: 'initial',
    steps: [{ chat: 'c', title: '核对', text: '试运行' }], verify: '合计', updated }
  let reads = 0
  let done = false
  const replies: any[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent/tasks/center') {
      reads++
      return { cursor: '1', chats: [chat, { ...chat, id: 'other', title: '失败任务', lastTurn: 'b', status: 'failed' }],
        goals: [goal], dispatches: [done ? { ...report, status: 'completed', summary: '完成核对', request: undefined } : report] }
    }
    if (url === '/api/agent/chats/pa/dispatch-reply') {
      replies.push(JSON.parse(String(init.body)))
      return {}
    }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'], { lastPage: 'tasks' })
  const shell = kernel.get('shell')
  const card = await wait('.ag-center-row .ag-dispatch .ag-primary')
  const events = stream()
  events.emit('hello', { cursor: '1' })
  for (let i = 0; i < 40; i++) events.emit('turn', { turn: { id: 'next' } })
  expectCount('.ag-center-row', 2)
  assert.match(find('.ag-center-row').textContent, /持续核对.*待审批/s)
  card.click()
  await waitFor(() => replies.length === 1)
  expectFields(replies[0], { current: 'next', turn: 'initial' })
  assert.equal(reads, 1)
  const list = find('.ag-center-list')
  list.scrollTop = 128
  done = true
  events.emit('refresh', {})
  events.emit('dispatch', report)
  await waitFor(() => list.textContent.includes('完成核对'))
  assert.equal(list.scrollTop, 128)
  assert.equal(reads, 2)
  find('.ag-center nav [aria-label^="异常"]').click()
  await waitFor(() => all('.ag-center-row').length === 1)
  assert.match(list.textContent, /失败任务/)
  find('.ag-center nav [aria-label^="全部"]').click()
  const jump = await wait('.ag-dispatch [aria-label*="项目 · 核对"]')
  const navigate = t.mock.method(shell, 'navigate', () => {})
  jump.click()
  assert.deepEqual(navigate.mock.calls[0].arguments, ['agent', { chat: 'c', turn: 'next' }])
  navigate.mock.restore()
  shell.navigate('main')
  assert.equal(events.closed, true)
})

visualTest('task center groups goal receipts, retains reconciliation evidence and submits against the visible revision', async (mount, t) => {
  const stream = windowStream(t)
  const updated = Date.now()
  const goal = { id: 'goal', revision: 'r1', state: 'blocked', phase: 'repair', title: '对账', chat: 'pa',
    uncertain: true, repair: { index: 0, feedback: '税率不正确' }, attempts: 1, repairs: 2, position: 2, turn: null,
    steps: [{ chat: 'a', title: '成本', text: '整理成本' }, { chat: 'b', title: '收入', text: '整理收入' }],
    verify: '核对金额', finalize: '归档', updated }
  const requests: any[] = []
  let reads = 0
  mockApi(t, (url, init) => {
    if (url === '/api/agent/tasks/center') {
      reads++
      return Response.json({ cursor: '1', goals: [goal], chats: [],
        dispatches: ['one', 'two'].map(turn => ({ turn, goal: 'goal', target: 'a', status: 'completed' })) })
    }
    if (url === '/api/agent/chats/pa/organizer') {
      requests.push(JSON.parse(String(init.body)))
      return {}
    }
  })
  await mount(['flowx-agent', 'ui-shell'], { lastPage: 'tasks' })
  const card = await wait('.ag-center-row .ag-goal')
  expectCount('.ag-center-row', 1)
  assert.match(card.textContent, /定向修正.*1.*税率不正确.*验收后操作.*归档/s)
  find('[aria-label="已核对结果"]').click()
  const input = await wait<HTMLInputElement>('[aria-label="核对依据"]')
  fill(input, '成本已含税')
  stream().emit('refresh', {})
  await waitFor(() => reads >= 2)
  assert.equal(input.value, '成本已含税')
  find('.ag-goal form .ag-primary').click()
  await waitFor(() => requests.length === 1)
  assert.deepEqual(requests[0], { operation: 'goalControl', id: 'goal', revision: 'r1', action: 'confirm', evidence: '成本已含税' })
})

visualTest('PA tree opens only visible delegated sessions, shares live events and reuses the tab for exact turn links', async (mount, t) => {
  const sources = mockEventSource(t, window)
  const project = { id: 'p', self: true, name: 'flowx', bindings: {} }
  const chat = { id: 'a', project: 'p', title: '核对报表', provider: 'codex', mode: 'ask', available: true }
  const home = { ...chat, id: 'home', title: 'Personal Agent', connected: true, channel: 'Personal Agent', targets: [] }
  const second = { ...chat, id: 'b', title: '汇总' }
  const watched = { ...chat, id: 'w', title: '仅关注' }
  const created = Date.now()
  const turn = (chat: string, id: string, text: string) => ({ chat, id, status: 'completed',
    input: { text, images: [], sentAt: created }, items: [{ id: 'final', type: 'message', text: '完成 ' + text, sentAt: created }] })
  const report = (target: string, id: string) => ({ target, chat: 'home', turn: id, current: id,
    title: target, project: project.name, afterTurn: 'pa', status: 'completed', updated: created })
  const dispatches = [report('a', 'old'), report('a', 'new'), { ...report('w', 'watch'), watch: 'watch' }, report('hidden', 'h')]
  let chats = [chat, second, watched]
  const reads: string[] = []
  const answers: any[] = []
  mockApi(t, (url, init) => {
    reads.push(url)
    if (url === '/api/agent') return { projects: [project], chats, channels: [home],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: 'Ask' }] }] }
    if (url === '/api/agent/chats/home') return { turns: [turn('home', 'pa', '委托')], requests: [], dispatches }
    if (url === '/api/agent/chats/a') return { turns: [turn('a', 'old', '第一轮'), turn('a', 'new', '第二轮')], requests: [] }
    if (url === '/api/agent/chats/b') return { turns: [{ ...turn('b', 'sum', '合并报表'), status: 'running' }],
      requests: [{ id: 'ask', title: '允许生成报表吗', kind: 'permissions' }] }
    if (url === '/api/agent/chats/b/reply') {
      answers.push(JSON.parse(String(init.body)))
      return {}
    }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
    if (url.startsWith('/flowx/storage/')) return {}
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-resource-browser'], { lastPage: 'personal' })
  const shell = kernel.get('shell')
  const child = (name: string) => find('.ag-children [aria-label="' + name + '"]')
  const tabs = () => [...document.querySelectorAll('.rb-tab [role=tab]')]
  const view = () => find('.rb-pane:not([hidden]) .ag-messages')
  const tree = await waitFor(() => child(chat.title) && find('.ag-pa-side'))
  const stream = sources.find(e => e.url === '/api/agent/events')!
  expectLength(tree.querySelectorAll('li'), 1)
  assert.equal(reads.filter(url => url === '/api/agent/chats/a').length, 0)
  assert.equal(child(watched.title), null)
  find('.ag-pa-root').click()
  await waitFor(() => !child(chat.title))
  find('.ag-pa-root').click()
  await waitFor(() => child(chat.title))
  const feed = find('.ag-messages')
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  fill(input, 'PA 草稿')
  feed.scrollTop = 93
  child(chat.title).click()
  await waitFor(() => view()?.textContent.includes('第二轮'))
  expectLength(tabs(), 1)
  assert.equal(shell.activeView(), 'personal')
  expectAttribute(child(chat.title), 'aria-current', 'true')
  expectCount('.ag-box textarea', 1)
  const first = view()
  first.scrollTop = 71
  child(chat.title).click()
  assert.equal(first.scrollTop, 71)
  const jump = t.mock.fn()
  Object.defineProperty(first.querySelector('article')!, 'scrollIntoView', { value: jump })
  find('.ag-dispatch [aria-label*="flowx · a"]').click()
  await waitFor(() => jump.mock.calls.length === 1)
  expectLength(tabs(), 1)
  assert.equal(reads.filter(url => url === '/api/agent/chats/a').length, 1)
  stream.emit('dispatch', report('b', 'sum'))
  await waitFor(() => child(second.title))
  child(second.title).click()
  await waitFor(() => view()?.textContent.includes('合并报表'))
  expectLength(tabs(), 2)
  expectAttribute(child(second.title), 'aria-current', 'true')
  assert.equal(sources.filter(e => e.url === '/api/agent/events').length, 1)
  find('.rb-pane:not([hidden]) [aria-label="允许"]').click()
  await waitFor(() => answers.length === 1)
  assert.equal(answers[0].request, 'ask')
  stream.emit('turn', { turn: turn('b', 'sum', '汇总成功'), requests: [] })
  await waitFor(() => view().textContent.includes('完成 汇总成功'))
  child(chat.title).click()
  await waitFor(() => view() === first && child(chat.title).getAttribute('aria-current') === 'true')
  assert.equal(first.scrollTop, 71)
  assert.equal(feed.scrollTop, 93)
  assert.equal(input.value, 'PA 草稿')
  expectLength(reads.filter(url => url.startsWith('/api/agent/models/')), 1)
  chats = [second, watched]
  const listReads = reads.filter(path => path === '/api/agent').length
  stream.emit('refresh', {})
  await waitFor(() => !child(chat.title) && find('.rb-pane:not([hidden])').textContent.includes('已归档'))
  assert.equal(view(), null)
  assert.equal(reads.filter(path => path === '/api/agent').length, listReads + 1)
  expectLength(tree.querySelectorAll('li'), 1)
  find('.rb-tab [aria-label="关闭 核对报表"]').click()
  await waitFor(() => tabs().length === 1)
  find('.rb-tab [aria-label="关闭 汇总"]').click()
  await waitFor(() => tabs().length === 0)
  assert.equal(stream.closed, false)
  shell.navigate('main')
  assert.equal(stream.closed, true)
})

visualTest('PA expands earlier history, retaining drafts and the child index while hiding completed steps', async (mount, t) => {
  mockEventSource(t, window)
  const project = { id: 'p', self: true, name: 'flowx', bindings: {} }
  const child = { id: 'worker', project: 'p', title: '验收会话', provider: 'codex', mode: 'ask', available: true }
  const home = { ...child, id: 'home', title: 'Personal Agent', connected: true, channel: 'Personal Agent', targets: [] }
  const now = Date.now()
  const turn = (id: string) => ({ id, chat: home.id, input: { text: id, sentAt: now, images: [] }, items: [], status: 'completed' })
  const step = { turn: 'task', current: 'task', goal: 'goal', chat: home.id, target: child.id,
    finished: 1, title: child.title, updated: now, afterTurn: 'early', status: 'completed', summary: '单步验收回执' }
  const last = { ...step, goal: undefined, turn: 'current', approved: 2, afterTurn: 'recent', summary: '常规检查' }
  mockApi(t, url => {
    if (url === '/api/agent') return { projects: [project], chats: [child], channels: [home],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: 'Ask' }] }] }
    if (url === '/api/agent/chats/home') return { turns: [turn('recent')], requests: [], children: [
      { target: child.id, chat: home.id }], more: true, dispatches: [] }
    if (url === '/api/agent/chats/home?page=2') return { turns: [turn('early'), turn('recent')],
      requests: [], dispatches: [step, last] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Test', efforts: [] }]
    if (url.startsWith('/flowx/storage/')) return {}
  })
  await mount(['flowx-agent', 'ui-shell'], { lastPage: 'personal' })
  const earlier = await wait('[aria-label="查看更早消息"]:enabled')
  present('.ag-children [aria-label="验收会话"]')
  const input = find<HTMLTextAreaElement>('.ag-box textarea')
  fill(input, '草稿')
  earlier.click()
  await waitFor(() => find('.ag-messages').textContent.includes('early'))
  absent('.ag-earlier')
  assert.equal(input.value, '草稿')
  expectCount('.ag-dispatch', 1)
  assert.match(find('.ag-dispatch').textContent, /PA 已代批 · 2/)
  assert.doesNotMatch(find('.ag-messages').textContent, /单步验收回执/)
})
