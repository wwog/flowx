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
  const chat = { id: 'c', project: 'p', title: '微信', channel: '微信', connected: true, provider: 'fixture', mode: 'missing' }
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
  const chat = { id: 'c', project: 'p', title: '微信', channel: '微信', connected: true, provider: 'fixture', mode: 'ask', runningMode: 'ask' }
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
  assert.match(find('.ag-channel').textContent, /进度和最终回复会同步到微信/)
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
