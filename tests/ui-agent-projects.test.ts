import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { expectFields, expectLength } from './assertions.ts'
import {
  absent, all, click, clientTest, expectAttribute, expectCount, expectStyle, fill, find, fire, keyDown, mockApi,
  present, setupClient, wait, windowStream,
} from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

async function sidebar(t: TestContext, names: string[]) {
  const mount = setupClient(t)
  const projects = names.map(name => ({ id: name, name, cwd: '/tmp/' + name, bindings: {} }))
  const chats = projects.flatMap(({ id }) => Array.from({ length: 7 }, (_, i) =>
    ({ id: id + i, project: id, title: id + ' 聊天 ' + i })))
  const stream = windowStream(t)
  mockApi(t, url => {
    if (url === '/api/agent/chats/' + chats[0].id) return { turns: [], requests: [] }
    assert.equal(url, '/api/agent')
    return { projects, chats, providers: [], channels: [], tasks: [] }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: projects[0].id })
  const tree = await wait('.ag-tree')
  return { tree, wait, stream, chats }
}

clientTest('sidebar rows show approvals even in the open chat and questions when the chat is in the background', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '通过TG发送晚间问候', running: true, waiting: 'approval' as string | null,
    pinned: false, unreadTurn: 'previous' }
  mockApi(t, url => {
    if (url === '/api/agent') return { projects: [project], providers: [], chats: [chat], channels: [] }
    if (url === '/api/agent/chats/c') return { turns: [], requests: [] }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: 'p', chat: chat.id })
  const labels = () => [...document.querySelectorAll('.ag-tree .ag-chat-prompt')].map(el => el.textContent)
  const tree = await wait('.ag-tree')
  const title = await wait('.ag-nested .ag-label')
  const newChat = await wait('.ag-new')
  tree.scrollTop = 72
  assert.deepEqual(labels(), ['待审批', '待审批'])
  expectAttribute(title, 'aria-label', chat.title)
  expectAttribute(title, 'aria-description', '待审批')
  assert.equal(tree.querySelector('.ag-spin, .ag-unread'), null)

  chat.waiting = 'input'
  stream().emit('refresh', {})
  await waitFor(() => title.getAttribute('aria-description') === '需要用户输入')
  assert.deepEqual(labels(), [])
  assert.equal(tree.querySelector('.ag-spin'), null)
  newChat.click()
  await wait('.ag-recent .ag-chat .ag-chat-prompt.input')
  assert.deepEqual(labels(), ['需要用户输入', '需要用户输入'])
  chat.pinned = true
  chat.waiting = 'asyncInput'
  stream().emit('refresh', {})
  await wait('.ag-tree > .ag-chat .ag-pinned')
  expectAttribute(title, 'aria-description', '已置顶，需要用户输入')
  const prompt = await wait('.ag-nested .ag-chat-prompt')
  prompt.click()
  await wait('.ag-nested .ag-chat.selected .ag-spin')
  assert.deepEqual(labels(), [])

  chat.running = false
  stream().emit('refresh', {})
  await wait('.ag-nested .ag-unread')
  newChat.click()
  await wait('.ag-tree > .ag-chat .ag-chat-prompt.input')
  assert.deepEqual(labels(), ['需要用户输入', '需要用户输入'])
  assert.equal(tree.querySelector('.ag-unread'), null)
  chat.waiting = null
  stream().emit('refresh', {})
  await wait('.ag-nested .ag-unread')
  assert.deepEqual(labels(), [])
  assert.equal(tree.querySelector('.ag-nested .ag-label'), title)
  assert.equal(tree.scrollTop, 72)
})

clientTest('background results share a dot across sidebar rows until the matching reply is visible', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '测试', running: true, pinned: false, unreadTurn: null as string | null }
  const channel = { ...chat, id: 'tg', title: 'Telegram', channel: 'Telegram', connected: true, running: false, unreadTurn: 'other' }
  const turn = { id: 'one', chat: chat.id, input: { text: '提问', images: [], sentAt: 1 },
    status: 'running', items: [{ id: 'reply', type: 'message', text: '回答', sentAt: 2 }] }
  const reads: string[] = []
  let focused = true, hidden = false
  t.mock.method(document, 'hasFocus', () => focused)
  Object.defineProperty(document, 'hidden', { get: () => hidden })
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], providers: [], chats: [chat], channels: [channel] }
    if (url === '/api/agent/chats/c') return { turns: [turn], requests: [] }
    if (url === '/api/agent/chats/c/read') {
      reads.push(JSON.parse(String(init.body)).turn)
      if (reads.length === 2) return Response.json({}, { status: 503 })
      chat.unreadTurn = null
      return { ok: true }
    }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: chat.id })
  const dots = () => all('.ag-tree .ag-unread').length
  await wait('.ag-working')
  const label = await wait('.ag-nested .ag-label')
  const tree = await wait('.ag-tree')
  tree.scrollTop = 72
  await click('.ag-new')
  await wait('.ag-empty')
  chat.running = false
  chat.unreadTurn = turn.id
  stream().emit('refresh', {})
  await waitFor(() => dots() === 2)
  assert.equal(await wait('.ag-nested .ag-label'), label)
  expectAttribute(label, 'aria-description', '未读')
  assert.equal(tree.scrollTop, 72)
  absent('.ag-side > .ag-chat .ag-unread')
  chat.pinned = true
  stream().emit('refresh', {})
  await wait('.ag-tree > .ag-chat .ag-pinned')
  assert.equal(dots(), 2)
  label.click()
  // The summary arrived first. A stale running snapshot cannot consume it.
  await wait('.ag-working')
  expectLength(reads, 0)
  focused = false
  turn.status = 'completed'
  stream().emit('turn', { turn, requests: [] })
  await waitFor(() => !find('.ag-working'))
  assert.equal(dots(), 2)
  const list = await wait('.ag-messages')
  Object.defineProperties(list, { scrollHeight: { value: 800 }, clientHeight: { value: 400 } })
  focused = true
  fire(window, 'focus')
  expectLength(reads, 0)
  list.scrollTop = 400
  fire(list, 'scroll')
  await waitFor(() => dots() === 0)
  assert.deepEqual(reads, ['one'])
  assert.equal(tree.scrollTop, 72)
  absent('.ag-side > .ag-chat .ag-unread')

  hidden = true
  turn.id = 'two'
  chat.unreadTurn = turn.id
  stream().emit('refresh', { started: chat.id })
  await waitFor(() => dots() === 2)
  shell.navigate('main')
  hidden = false
  fire(document, 'visibilitychange')
  assert.deepEqual(reads, ['one'])
  shell.navigate('agent')
  await waitFor(() => reads.at(-1) === 'two')
  await waitFor(() => dots() === 2)
  fire(window, 'focus')
  await waitFor(() => dots() === 0)
  assert.deepEqual(reads, ['one', 'two', 'two'])
})

clientTest('New chat leaves the project, keeps drafts separate and sends an unbound conversation to Recent', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', name: 'flowx', cwd: '/tmp/flowx', self: true, bindings: {} }
  const provider = { id: 'codex', name: 'Codex', projectSessions: true, modes: [{ id: 'auto', name: '帮我批准' }] }
  const projects = [project]
  const chats: { id: string; provider: string; title: string; project: string }[] = []
  const models: string[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects, chats, providers: [provider], channels: [] }
    if (url.startsWith('/api/agent/models/')) {
      models.push(url)
      return [{ id: 'm', name: 'Model', efforts: [] }]
    }
    if (url === '/api/agent/turns') {
      const data = JSON.parse(String(init.body))
      chats.push({ id: 'chat', title: data.text, provider: data.provider, project: data.project })
      return { chat: 'chat', turn: 'turn' }
    }
    if (url === '/api/agent/chats/chat') return { turns: [], requests: [] }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id })
  const input = () => find<HTMLTextAreaElement>('.ag-box textarea')!
  const unbound = '[aria-label="未绑定项目，选择项目"]'
  await click('[aria-label="创建插件"]')
  const tree = await wait('.ag-tree')
  tree.scrollTop = 24
  await click('.ag-new')
  await wait(unbound)
  assert.equal(tree.scrollTop, 24)
  assert.equal(tree.querySelector('.selected'), null)
  assert.equal(document.activeElement, input())
  assert.equal(input().value, '')
  assert.doesNotMatch((await wait('.ag-empty')).textContent, /flowx|创建插件|项目代码/)
  await wait('.ag-model')
  assert.equal(models.at(-1), '/api/agent/models/codex')
  fill(input(), '聊聊天')
  await click(unbound)
  await click('.ag-project-picker [data-tooltip="/tmp/flowx"]')
  await wait('[aria-label="flowx，选择项目"]')
  assert.equal(input().value, '帮我创建一个插件，')
  await click('[aria-label="flowx，选择项目"]')
  await click('.ag-project-picker [aria-label="未绑定项目"]')
  await wait(unbound)
  assert.equal(input().value, '聊聊天')
  await click('.ag-send:enabled')
  await wait('.ag-recent .ag-chat.selected [aria-label="聊聊天"]')
  assert.equal(chats[0].project, '')
  assert.equal(tree.querySelector('.ag-nested .ag-chat'), null)
  await click('.ag-new')
  await wait(unbound)
  assert.equal(input().value, '')
  await click('[aria-label="在 flowx 新建聊天"]')
  await wait('[aria-label="flowx，选择项目"]')
  assert.equal(input().value, '帮我创建一个插件，')
  projects.length = 0
  stream().emit('refresh', {})
  await waitFor(() => !tree.querySelector('.ag-group'))
  await click('.ag-recent .ag-chat .ag-label')
  await wait('.ag-messages')
  await click('.ag-new')
  await wait(unbound)
  absent('.ag-dialog')
})

clientTest('device link examples open fresh editable Agent drafts and only submit on send', async (mount, t) => {
  windowStream(t)
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'device-link',
    async deviceLink() { return { devices: [], lan: null } }, async pairedDevices() { return [] },
  } })
  const projects = [
    { id: 'other', name: 'Other', cwd: '/tmp/other', bindings: {} },
    { id: 'self', name: 'flowx', cwd: '/tmp/flowx', self: true, bindings: {} },
  ]
  const providers = ['One', 'Two'].map(id => ({ id, name: id, modes: [{ id: 'auto', name: '帮我批准' }] }))
  const chats = [{ id: 'old', project: 'self', provider: 'One', title: '已有聊天' }]
  const sent: { text: string; project: string; provider: string; chat?: string }[] = []
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects, chats, providers, channels: [] }
    if (url.startsWith('/api/agent/models/')) return [{ id: 'm', name: 'Model', efforts: [] }]
    if (url.startsWith('/api/agent/chats/')) return { turns: [], requests: [] }
    if (url === '/api/agent/turns') {
      const data = JSON.parse(String(init.body))
      sent.push(data)
      chats.push({ id: 'new', project: data.project, provider: data.provider, title: data.text })
      return { chat: 'new', turn: 'turn' }
    }
  })
  const kernel = await mount(['ui-shell', 'flowx-device-link', 'flowx-agent'])
  const shell = kernel.get('shell')
  const input = () => find<HTMLTextAreaElement>('.ag-box textarea')!
  function type(text: string) {
    fill(input(), text)
  }
  async function build(title: string) {
    shell.navigate('device-link')
    await click('.fx-link-more')
    const row = await wait('dialog [role=group][aria-label="' + title + '"]')
    const prompt = row.querySelector('p')!.textContent
    const button = Array.from(row.querySelectorAll('button')).find(b => b.textContent === '用 Flowx 智能体构建')!
    button.click()
    await waitFor(() => input()?.value === prompt, title)
    await wait('.ag-send:enabled')
    absent('dialog, .ag-messages')
    assert.equal(document.activeElement, input())
    present('[aria-label="flowx，选择项目"]')
    expectLength(sent, 0)
    return prompt
  }
  await build('花生壳')
  await click('[aria-label="在 flowx 新建聊天"]')
  await waitFor(() => input()?.value === '')
  type('项目草稿')
  await click('.ag-chat [aria-label="已有聊天"]')
  await wait('.ag-messages')
  type('会话草稿')
  await build('自建 frp')
  type('')
  shell.navigate('device-link')
  shell.navigate('agent')
  await wait('.ag-send:disabled')
  assert.equal(input().value, '')
  const prompt = await build('云端部署 Flowx CLI')
  type(prompt + ' 先给我方案。')
  await click('[aria-label="One，选择智能体"]')
  await click('[aria-label="Two"]')
  await wait('.ag-send:enabled')
  assert.equal(input().value, prompt + ' 先给我方案。')
  expectLength(sent, 0)
  await click('.ag-send:enabled')
  await wait('.ag-messages')
  expectLength(sent, 1)
  assert.equal(sent[0].text, prompt + ' 先给我方案。')
  expectFields(sent[0], { project: 'self', chat: undefined, provider: 'Two' })
  assert.equal(input().value, '')
  await click('[aria-label="在 flowx 新建聊天"]')
  await waitFor(() => input()?.value === '项目草稿')
  await click('.ag-chat [aria-label="已有聊天"]')
  await waitFor(() => input()?.value === '会话草稿')
})

clientTest('device link cards read a fresh pairing URL only on a desktop copy click', async (mount, t) => {
  windowStream(t)
  let reads = 0
  const copies: string[] = []
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (text: string) => copies.push(text) } })
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'agent', async pairedDevices() { return [] },
    async deviceLink() { return { remote: { link: { url: 'https://test.invalid/pair#' + ++reads } } } },
  } })
  const project = { id: 'p', name: 'flowx', self: true, cwd: '/work/flowx', bindings: {} }
  const chat = { id: 'c', project: project.id, title: '互联', provider: 'fixture' }
  const card = { id: 'remote', title: '远程访问配对链接', kind: 'deviceLink', data: { mode: 'remote' } }
  const turn = { id: 'one', status: 'completed', input: { text: '开启远程访问' }, items: [
    { id: 'link', type: 'card', card, text: card.title }, { id: 'final', type: 'message', text: '已开启' },
  ] }
  mockApi(t, url => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], providers: [], channels: [] }
    if (url === '/api/agent/chats/c') return { turns: [turn], requests: [] }
  })
  const kernel = await mount(['ui-shell', 'flowx-device-link', 'flowx-agent'])
  kernel.get('shell').navigate('agent', { chat: chat.id })
  const button = await waitFor(() => Array.from(all('button')).find(b => b.textContent === '复制当前远程访问配对链接'))
  assert.equal(reads, 0)
  button.click()
  await waitFor(() => button.textContent === '已复制')
  button.click()
  await waitFor(() => copies.length === 2)
  assert.deepEqual(copies, ['https://test.invalid/pair#1', 'https://test.invalid/pair#2'])
  assert.doesNotMatch(document.body.innerHTML, /test\.invalid\/pair/)
})

test('project headers only fold their chats, and New opens the project composer', async t => {
  const { tree, wait } = await sidebar(t, ['flowx', 'majiang'])
  const first = await wait('[aria-label="flowx，/tmp/flowx"][aria-expanded=true]')
  const second = await wait('[aria-label="majiang，/tmp/majiang"][aria-expanded=false]')
  const row = await wait('.ag-nested [aria-label="flowx 聊天 0"]')
  row.click()
  const messages = await wait('.ag-messages')
  tree.scrollTop = 24
  second.click()
  await wait('[aria-label="majiang，/tmp/majiang"][aria-expanded=true]')
  assert.equal(tree.querySelector('.selected .ag-label'), row)
  assert.equal(find('.ag-messages'), messages)
  expectAttribute(first, 'aria-expanded', 'true')
  assert.equal(tree.querySelector('.ag-nested [aria-label="flowx 聊天 0"]'), row)
  assert.equal(tree.scrollTop, 24)

  second.click()
  await wait('[aria-label="majiang，/tmp/majiang"][aria-expanded=false]')
  expectAttribute(first, 'aria-expanded', 'true')
  assert.equal(find('.ag-messages'), messages)
  await click('[aria-label="在 majiang 新建聊天"]')
  await wait('[aria-label="majiang，切换项目"]')
  assert.equal(tree.querySelector('.selected'), null)
  expectAttribute(second, 'aria-expanded', 'true')
  expectAttribute(first, 'aria-expanded', 'true')
})

test('Agent restores the last chat, project folds, more and Recent across client restarts', async t => {
  const mount = setupClient(t, { persistTabs: true })
  const stream = windowStream(t)
  const projects = [
    { id: 'esim', name: 'esim-new', cwd: '/tmp/esim-new', bindings: {} },
    { id: 'self', name: 'flowx', self: true, cwd: '/tmp/flowx', bindings: {} },
  ]
  const chats = Array.from({ length: 6 }, (_, i) => ({ id: 'c' + i, project: 'esim', title: '聊天 ' + i }))
  const views: { chat?: string; section?: string; project?: string }[] = []
  const reads: string[] = []
  mockApi(t, (url, init) => {
    if (url === '/flowx/storage/flowx-agent?key=view') {
      if (init.method === 'PUT') views.push(JSON.parse(String(init.body)).value)
      return { value: views.at(-1) }
    }
    if (url === '/api/agent') return { projects, chats, providers: [], channels: [] }
    if (url.startsWith('/api/agent/chats/')) {
      reads.push(url)
      return { turns: [], requests: [] }
    }
  })
  const start = () => mount(['ui-shell', 'flowx-agent'], { lastPage: 'agent' })
  let kernel = await start()
  const restart = async () => {
    kernel.disposePlugins()
    kernel = await start()
  }
  const flowx = '[aria-label="flowx，/tmp/flowx"]'
  const esim = '[aria-label="esim-new，/tmp/esim-new"]'
  await wait('[aria-label="flowx，切换项目"]')
  absent('.ag-side .selected')
  await click(flowx)
  await click(esim)
  await click('.ag-more')
  await click('.ag-recent-toggle')
  await click('.ag-nested [aria-label="聊天 5"]')
  await wait('.ag-messages')
  await waitFor(() => views.at(-1)?.chat === 'c5')
  const writes = views.length
  await restart()
  await wait('.ag-nested .selected [aria-label="聊天 5"]')
  await waitFor(() => reads.length === 2)
  assert.deepEqual(reads, ['/api/agent/chats/c5', '/api/agent/chats/c5'])
  assert.ok(find(flowx + '[aria-expanded=false]'))
  assert.ok(find(esim + '[aria-expanded=true]'))
  present('.ag-more[aria-expanded=true]', '.ag-recent-toggle[aria-expanded=false]')
  chats[5].title = '重构 eSIM'
  stream().emit('refresh', {})
  await wait('.ag-nested .selected [aria-label="重构 eSIM"]')
  assert.equal(views.length, writes, 'restoring and refreshing a client must not overwrite another window')

  await click('.ag-recent-toggle')
  await click('.ag-recent [aria-label="重构 eSIM"]')
  await waitFor(() => views.at(-1)?.section === 'recent')
  await restart()
  await wait('.ag-recent .selected [aria-label="重构 eSIM"]')
  expectCount('.ag-side .selected', 1)
  await click('[aria-label="在 esim-new 新建聊天"]')
  await wait('[aria-label="esim-new，切换项目"]')
  await restart()
  await wait('[aria-label="esim-new，切换项目"]')
  absent('.ag-queue-link')
  await click(esim)
  await wait(esim + '[aria-expanded=false]')
  await wait('[aria-label="esim-new，切换项目"]')
  await click(esim)
  await wait(esim + '[aria-expanded=true]')
  kernel.get('shell').navigate('agent', { project: 'esim', chat: 'c5', turn: 'target' })
  await wait('.ag-nested .selected [aria-label="重构 eSIM"]')
  await waitFor(() => views.at(-1)?.chat === 'c5')
  assert.equal(Object.hasOwn(views.at(-1)!, 'turn'), false)
  chats.pop()
  await restart()
  await wait('[aria-label="esim-new，切换项目"]')
  projects.shift()
  await restart()
  await wait('[aria-label="flowx，切换项目"]')
  await click('.ag-new')
  await waitFor(() => views.at(-1)?.project === '')
  await restart()
  await wait('.ag-new[aria-current=page]')
  assert.match((await wait('.ag-empty h1')).textContent, /今天想聊点什么/)
})

test('Recent folds independently, keeps the chat open and reveals search matches temporarily', async t => {
  const { tree, wait, stream, chats } = await sidebar(t, ['Demo'])
  const toggle = await wait('.ag-recent button[aria-label="最近"][aria-expanded=true]')
  assert.doesNotMatch(tree.textContent, /已归档对话/)
  const projectRow = await wait('.ag-nested .ag-chat')
  const recentRow = await wait('.ag-recent .ag-chat')
  recentRow.querySelector('button')!.click()
  await wait('.ag-recent .ag-chat.selected')
  const messages = await wait('.ag-messages')
  tree.scrollTop = 48
  toggle.focus()
  toggle.click()
  await waitFor(() => !recentRow.isConnected)
  expectAttribute(toggle, 'aria-expanded', 'false')
  assert.equal(document.activeElement, toggle)
  assert.equal(tree.querySelector('.selected'), projectRow)
  assert.equal(find('.ag-messages'), messages)
  assert.equal(tree.scrollTop, 48)

  chats[0].title = '更新标题'
  stream().emit('refresh', {})
  await wait('.ag-nested [aria-label="更新标题"]')
  assert.equal(tree.querySelector('.ag-recent .ag-chat'), null)
  const search = await wait('.ag-search')
  search.focus()
  fill(search, '更新')
  await wait('.ag-recent .selected [aria-label="更新标题"]')
  expectLength(tree.querySelectorAll('.ag-recent .ag-chat'), 1)
  const dismiss = t.mock.fn()
  document.addEventListener('keydown', dismiss)
  keyDown(search, 'Escape')
  const collapsed = await wait('.ag-recent button[aria-expanded=false]')
  assert.equal(dismiss.mock.callCount(), 0, 'clearing search must not also dismiss the compact sidebar')
  document.removeEventListener('keydown', dismiss)
  assert.equal(document.activeElement, search)
  assert.equal(tree.querySelector('.ag-recent .ag-chat'), null)
  collapsed.click()
  await wait('.ag-recent .selected [aria-label="更新标题"]')
  expectLength(tree.querySelectorAll('.ag-recent .ag-chat'), 7)
  expectLength(tree.querySelectorAll('.selected'), 1)
  assert.equal(find('.ag-messages'), messages)
})

test('Recent shows its arrow on hover or keyboard focus in either fold state', async t => {
  const { wait } = await sidebar(t, ['Demo'])
  const toggle = await wait('.ag-recent-toggle')
  const search = await wait('.ag-search')
  const arrow = toggle.querySelector('svg')!
  // Apply the desktop hover rules explicitly because jsdom ignores media queries.
  const rules = find<HTMLStyleElement>('.ag-main style')!.sheet!.cssRules
  const desktop = document.createElement('style')
  desktop.textContent = [...rules].filter((rule): rule is CSSMediaRule =>
    rule instanceof window.CSSMediaRule && rule.conditionText.includes('hover: hover'))
    .flatMap(rule => [...rule.cssRules].map(child => child.cssText)).join('\n')
  document.head.append(desktop)
  const opacity = () => window.getComputedStyle(arrow).opacity
  assert.equal(opacity(), '0')
  toggle.focus()
  assert.equal(opacity(), '1')
  toggle.click()
  await wait('.ag-recent-toggle[aria-expanded=false]')
  assert.equal(opacity(), '1')
  search.focus()
  assert.equal(opacity(), '0')
})

test('Agent project folds retain rows until closed and reverse in place', async t => {
  const { tree, wait } = await sidebar(t, ['Demo'])
  const header = await wait('.ag-group > .ag-row .ag-label')
  const group = await wait('.ag-group > .ag-reveal.expanded')
  const rows = () => tree.querySelectorAll('.ag-nested .ag-chat')
  const more = await wait('.ag-more[aria-expanded=false]')
  expectLength(rows(), 5)
  for (const selector of ['.ag-nested .ag-label', '.ag-recent .ag-chat .ag-label', '.ag-more']) {
    expectStyle(await wait(selector), { cursor: 'default' })
  }
  tree.scrollTop = 24
  more.click()
  await wait('.ag-nested > .ag-reveal.expanded')
  expectLength(rows(), 7)
  more.click()
  await wait('.ag-more[aria-expanded=false]')
  expectLength(rows(), 5)

  const closing = Promise.withResolvers<void>()
  Object.assign(group, { getAnimations: () => [{ transitionProperty: 'grid-template-rows', finished: closing.promise }] })
  const first = rows()[0]
  header.click()
  await wait('.ag-group > .ag-reveal[inert]')
  expectAttribute(header, 'aria-expanded', 'false')
  assert.equal(rows()[0], first)
  header.click()
  await wait('.ag-group > .ag-reveal.expanded')
  closing.resolve()
  await sleep(10)
  assert.equal(group.hasAttribute('inert'), false)
  assert.equal(rows()[0], first)
  header.click()
  await waitFor(() => !group.isConnected)
  expectLength(rows(), 0)
  assert.equal(tree.scrollTop, 24)
  expectLength(tree.querySelectorAll('.ag-recent .ag-chat'), 7)
})
