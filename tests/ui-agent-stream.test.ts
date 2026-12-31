/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('Agent smooths only live prose, keeps Markdown and scrolling stable, and cancels pending frames', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '流式回复', mode: 'ask', provider: 'codex' }
  const turn = { id: 't', chat: chat.id, status: 'running', input: { text: '提问', images: [] }, steerable: true }
  const answer = (text: string) => ({ id: 'a', type: 'message', text, phase: 'final_answer' })
  const prefix = '已有内容\n\n~~~js\nconst n = 1\n~~~\n\n'
  let snapshot = prefix
  const stream = windowStream(t)
  const emit = (text: string, status = 'running') =>
    stream().emit('turn', { turn: { ...turn, items: [answer(text)], status }, requests: [] })
  let now = 0
  let sequence = 0
  let reduced = false
  const frames = new Map<number, FrameRequestCallback>()
  Object.defineProperty(document, 'hidden', { value: false })
  Object.assign(window, {
    requestAnimationFrame(fn: FrameRequestCallback) { frames.set(++sequence, fn); return sequence },
    cancelAnimationFrame(id: number) { frames.delete(id) },
    matchMedia: (query: string) => Object.assign(new window.EventTarget(), { matches: reduced && query.includes('reduced-motion') }),
  })
  t.mock.method(window.performance, 'now', () => now)
  function advance(ms: number) {
    now += ms
    const callbacks = [...frames.values()]
    frames.clear()
    for (const frame of callbacks) frame(now)
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] })
    if (url === '/api/agent/models/codex') return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [{ ...turn, items: [answer(snapshot)] }], requests: [] })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const code = await waitFor(() => find('.ag-md pre'))
  const feed = find('.ag-messages')
  const text = () => find('.ag-md > p:last-child')?.textContent
  assert.equal(code.textContent, 'const n = 1')
  assert.equal(find('.ag-md p').textContent, '已有内容')
  assert.equal(frames.size, 0)
  code.scrollLeft = 43
  const composer = find('.ag-box textarea')
  composer.focus()
  Object.defineProperty(feed, 'scrollHeight', { get: () => 500 + (text()?.length ?? 0) })
  const emoji = '👩🏽‍💻'
  const chunk = prefix + '**' + emoji + '流畅**地展示文字'
  emit(chunk)
  await waitFor(() => find('.ag-md strong')?.textContent === emoji)
  assert.equal(text(), emoji)
  assert.ok(frames.size)
  advance(38)
  await waitFor(() => text() !== emoji)
  const partial = text()!
  assert.ok((emoji + '流畅地展示文字').startsWith(partial))
  assert.ok(partial.length < (emoji + '流畅地展示文字').length)
  assert.equal(feed.scrollTop, feed.scrollHeight)
  feed.scrollTop = 230
  feed.dispatchEvent(new window.Event('scroll'))
  const latest = await waitFor(() => find('.ag-latest:not([inert])'))
  assert.match(window.getComputedStyle(latest).transition, /opacity/)
  assert.equal(latest.getAttribute('aria-label'), '回到最新消息')
  assert.equal(window.getComputedStyle(latest).bottom, '10px')
  const dots = [...latest.querySelectorAll('circle')]
  assert.equal(dots.length, 3)
  const styles = dots.map(dot => window.getComputedStyle(dot))
  assert.ok(styles.every(style => style.animationName === 'ag-latest-bounce' && style.animationIterationCount === 'infinite'))
  assert.deepEqual(styles.map(style => style.animationDelay), ['0s', '0.15s', '0.3s'])
  emit(chunk + '，并且不跳动')
  await waitFor(() => text()!.length > partial.length)
  assert.ok(text()!.startsWith(partial))
  advance(180)
  await waitFor(() => text() === emoji + '流畅地展示文字，并且不跳动')
  assert.equal(frames.size, 0)
  assert.equal(feed.scrollTop, 230)
  assert.equal(latest.querySelector('circle'), dots[0])
  assert.equal(find('.ag-md pre'), code)
  assert.equal(code.scrollLeft, 43)
  assert.equal(document.activeElement, composer)

  emit('模型修订了回复')
  await waitFor(() => text() === '模型修订了回复')
  assert.equal(frames.size, 0)
  emit('模型修订了回复，还有正在显示的文字')
  await waitFor(() => frames.size)
  snapshot = '模型修订了回复，还有重连时的完整文字'
  stream().emit('hello', {})
  await waitFor(() => text() === snapshot)
  assert.equal(frames.size, 0)
  reduced = true
  emit(snapshot + '减少动态效果')
  await waitFor(() => text() === snapshot + '减少动态效果')
  assert.equal(frames.size, 0)
  reduced = false
  const final = snapshot + '减少动态效果之后继续生成'
  emit(final)
  await waitFor(() => frames.size)
  emit(final + '，回答结束。', 'completed')
  await waitFor(() => find('.ag-reply-actions > button'))
  assert.equal(text(), final + '，回答结束。')
  assert.equal(frames.size, 0)
  assert.equal(feed.scrollTop, 230)
  assert.equal(find('.ag-latest'), latest)
  assert.equal(window.getComputedStyle(latest).bottom, '10px')
  assert.equal(latest.querySelector('circle'), null)
  assert.ok(latest.querySelector('path'))
  latest.click()
  await waitFor(() => latest.hasAttribute('inert'))
  assert.equal(window.getComputedStyle(latest).opacity, '0')
  assert.equal(window.getComputedStyle(latest).pointerEvents, 'none')
  assert.equal(feed.scrollTop, feed.scrollHeight)
  feed.scrollTop = 230
  feed.dispatchEvent(new window.Event('scroll'))
  await waitFor(() => !latest.hasAttribute('inert'))
  assert.equal(find('.ag-latest'), latest)
  assert.equal(window.getComputedStyle(latest).visibility, 'visible')
})

test('Agent overlaps startup reads, reconciles the first hello and waits for the list before displaying history', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const view = Promise.withResolvers<Response>()
  const list = Promise.withResolvers<Response>()
  const history = Promise.withResolvers<Response>()
  const chat = { id: 'c', project: 'p', title: '恢复会话' }
  const reads: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/flowx/storage/flowx-agent?key=view') return view.promise
    reads.push(url)
    if (url === '/api/agent') return list.promise
    if (url === '/api/agent/chats/c') return history.promise
    throw Error(url)
  })
  await mount(['ui-shell', 'flowx-agent'], { lastPage: 'agent' })
  await waitFor(() => reads.includes('/api/agent'))
  view.resolve(Response.json({ value: { chat: chat.id, project: chat.project } }))
  await waitFor(() => reads.includes('/api/agent/chats/c') && stream())
  stream().emit('hello', { cursor: 'instance:1' })
  history.resolve(Response.json({ cursor: 'instance:1', requests: [], turns: [
    { id: 't', chat: 'c', status: 'completed', input: { text: '原来的提问', sentAt: 1 }, items: [] },
  ] }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(document.querySelector('.ag-user, .ag-empty'), null)
  list.resolve(Response.json({ cursor: 'instance:1', chats: [chat], projects: [{ id: 'p', name: 'Demo', bindings: {} }],
    channels: [], providers: [] }))
  await waitFor(() => document.querySelector('.ag-user')?.textContent === '原来的提问')
  assert.deepEqual(reads, ['/api/agent', '/api/agent/chats/c'])
})

test('Agent refreshes a stale history at handshake without repeating the current sidebar snapshot', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const pending = Promise.withResolvers<Response>()
  let lists = 0, histories = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') {
      lists++
      return Response.json({ cursor: 'instance:2', projects: [], chats: [{ id: 'c', project: '', title: '聊天' }],
        channels: [], providers: [] })
    }
    if (url === '/api/agent/chats/c') {
      if (++histories === 1) return pending.promise
      return Response.json({ cursor: 'instance:2', requests: [], turns: [
        { id: 't', chat: 'c', status: 'completed', input: { text: '最新提问', sentAt: 1 }, items: [] },
      ] })
    }
    throw Error(url)
  })
  const kernel = await mount(['ui-shell', 'flowx-agent'])
  kernel.get('shell').navigate('agent', { chat: 'c' })
  await waitFor(() => histories && document.querySelector('.ag-messages'))
  stream().emit('hello', { cursor: 'instance:2' })
  assert.equal(histories, 1)
  pending.resolve(Response.json({ cursor: 'instance:1', requests: [], turns: [] }))
  await waitFor(() => document.querySelector('.ag-user')?.textContent === '最新提问')
  assert.deepEqual([lists, histories], [1, 2])
  stream().emit('hello', { cursor: 'instance:2' })
  await waitFor(() => lists === 2 && histories === 3)
})

test('Agent cancels superseded sidebar requests and discards their results after leaving the page', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const reads: RequestInit[] = []
  const pending = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/agent') throw Error(url)
    reads.push(init)
    if (reads.length === 3) return Response.json({ projects: [], chats: [], channels: [], providers: [] })
    return pending.promise
  })
  const shell = (await mount(['ui-shell', 'flowx-agent'])).get('shell')
  shell.navigate('agent')
  await waitFor(() => reads.length === 1)
  stream().emit('refresh', {})
  await waitFor(() => reads.length === 2)
  assert.equal(reads[0].signal?.aborted, true)
  assert.equal(reads[1].signal?.aborted, false)
  shell.navigate('main')
  assert.equal(reads[1].signal?.aborted, true)
  pending.reject(new Error('stale sidebar'))
  shell.navigate('agent')
  await waitFor(() => reads.length === 3)
  assert.equal(reads[2].signal?.aborted, false)
  assert.equal(document.body.textContent?.includes('stale sidebar'), false)
})

test('Agent releases superseded history reads on reconnect and page deactivation', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const reads: RequestInit[] = []
  const pending = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [{ id: 'p', name: 'Demo', bindings: {} }],
      chats: [{ id: 'c', project: 'p', title: '阅读历史', provider: 'demo' }], channels: [], providers: [] })
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    if (url === '/api/agent/chats/c') {
      reads.push(init)
      return pending.promise
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-plugins'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'c' })
  await waitFor(() => reads.length === 1)
  stream().emit('hello', {})
  await waitFor(() => reads.length === 2)
  assert.equal(reads[0].signal?.aborted, true)
  assert.equal(reads[1].signal?.aborted, false)
  shell.navigate('plugins')
  assert.equal(reads[1].signal?.aborted, true)
  pending.resolve(Response.json({ turns: [], requests: [] }))
})

test('late history keeps the last streamed revision of each turn, including the previous turn finishing', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const snapshot = Promise.withResolvers<Response>()
  const turn = (id: string, text: string) => ({
    id, chat: 'c', status: 'completed', input: { text: '问题' + id, images: [] },
    items: [{ id: 'reply', type: 'message', phase: 'final_answer', text }],
  })
  let reading = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [{ id: 'p', name: '项目', bindings: {} }],
      chats: [{ id: 'c', project: 'p', title: '消息', provider: 'fixture' }], channels: [], providers: [] })
    if (url !== '/api/agent/chats/c') throw Error(url)
    reading = true
    return snapshot.promise
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: 'p', chat: 'c' })
  await waitFor(() => reading)
  for (const item of [turn('one', '首轮结束'), turn('two', '草稿'), turn('two', '次轮结束')]) {
    stream().emit('turn', { turn: item, requests: [] })
  }
  snapshot.resolve(Response.json({ turns: [turn('one', '过期回复'), turn('two', '草稿')], requests: [] }))
  await waitFor(() => document.body.textContent?.includes('次轮结束'))
  assert.deepEqual(Array.from(document.querySelectorAll('.ag-md'), node => node.textContent), ['首轮结束', '次轮结束'])
})

const find = (selector: string) => document.querySelector<HTMLElement>(selector)
const get = (selector: string) => waitFor(() => find(selector), selector)
const input = (text: string) => ({ text, images: [], sentAt: Date.now() })
const answer = { id: 'answer', type: 'message', phase: 'final_answer', text: '检查完成', sentAt: Date.now() }
const command = (id: string) => ({ id, type: 'activity', action: { type: 'command' }, status: 'completed', text: 'echo ' + id })
const browser = (action: string) => ({ id: action, type: 'activity', status: 'completed', text: action,
  tool: { name: 'flowx_browser', browser: { session: 'one', action } } })

async function mountChat(t: TestContext, history: () => Response | Promise<Response>) {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'project', bindings: {} }
  const chat = { id: 'c', project: project.id, title: '检查', provider: 'test', mode: 'ask' }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], tasks: [], channels: [] })
    if (url === '/api/agent/models/test') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return history()
    if (url === '/api/agent/chats/c/activity-order') return Response.json([])
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  await get('.ag-messages .ag-prompt')
  return stream()
}

test('chat history recovers a failed start and a missed start without reconnecting or fabricating prompts', async t => {
  const first = { id: 'a', chat: 'c', status: 'completed', input: input('第一轮'), items: [] }
  const second = { id: 'b', chat: 'c', status: 'completed', items: [answer] }
  const turns = [first, { ...second, input: input('第二轮') }]
  const delayed = Promise.withResolvers<Response>()
  let reads = 0
  const events = await mountChat(t, () => {
    reads++
    if (reads === 1) return Response.json({ turns: [first], requests: [] })
    // Repeated identical errors can arrive before React commits the loading state.
    if (reads <= 3) return Response.json({ error: { message: '暂时无法加载历史' } }, { status: 503 })
    if (reads === 4) return Response.json({ turns, requests: [] })
    return delayed.promise
  })
  const prompt = find('.ag-prompt')
  events.emit('refresh', { started: 'c' })
  await get('.ag-error [aria-label="重试"]')
  events.emit('turn', { turn: second, requests: [] })
  events.emit('refresh', {})
  await get('.ag-reply-actions')
  assert.equal(find('.ag-error'), null)
  assert.equal(find('.ag-prompt'), prompt)
  assert.match(find('.ag-messages')!.textContent!, /第二轮.*检查完成/)
  assert.equal(reads, 4)

  // No refresh(started). Only the snapshot has the input, only the stream has the answer.
  const third = { chat: 'c', id: 'd', status: 'running', items: [] }
  events.emit('turn', { turn: third, requests: [] })
  events.emit('turn', { turn: { ...third, items: [answer] }, requests: [] })
  await waitFor(() => reads === 5)
  events.emit('turn', { turn: { ...third, status: 'completed', items: [{ ...answer, text: '本轮已完成' }] }, requests: [] })
  delayed.resolve(Response.json({ turns: [...turns, { ...third, input: input('第三轮') }], requests: [] }))
  await waitFor(() => document.querySelectorAll('.ag-reply-actions').length === 2)
  assert.match(find('.ag-messages')!.textContent!, /第三轮.*本轮已完成/)
  assert.equal(document.querySelectorAll('.ag-prompt').length, 3)
  assert.equal(reads, 5)
})

test('a browser check after the answer preserves the reply, progress, approval and work disclosure', async t => {
  const turn = { chat: 'c', id: 't', input: input('检查页面'), status: 'running', items: [command('build'), answer] }
  const events = await mountChat(t, () => Response.json({ turns: [turn], requests: [] }))
  const update = (items: object[], status = 'running', requests: object[] = []) =>
    events.emit('turn', { turn: { ...turn, status, items }, requests })
  const reply = await get('article > .ag-message')
  const items = [...turn.items, browser('open'), browser('screenshot'), browser('finish')]
  update(items)
  const card = await get('.ag-browser[data-mode=summary]')
  assert.equal(find('.ag-working')!.textContent, '正在思考')
  update(items, 'running', [{ id: 'approval', kind: 'permissions', title: '允许操作？' }])
  await get('.ag-request')
  assert.equal(find('.ag-working')!.textContent, '等待批准')
  update(items, 'completed')
  const steps = await get('.ag-steps')
  assert.equal(find('.ag-working'), null)
  assert.equal(find('article > .ag-message'), reply)
  assert.ok(reply.querySelector('.ag-reply-actions button'))
  assert.equal(reply.nextElementSibling, card)
  steps.click()
  await get('.ag-process .ag-summary')
  assert.equal(document.querySelectorAll('.ag-message').length, 1)
  assert.equal(find('.ag-browser'), card)
  update([...items, { id: 'more', type: 'user', text: '再检查' }, command('again')], 'completed')
  await get('.ag-steer')
  assert.equal(find('.ag-steps,.ag-reply-actions'), null)
})

test('reconnecting owns the live status only until work resumes or stops', async t => {
  const retry = { id: 'retry', type: 'activity', text: '正在重新连接', detail: 'offline', action: { type: 'retry' } }
  const turn = { chat: 'c', id: 't', input: input('执行'), status: 'running', items: [command('one'), retry] }
  const events = await mountChat(t, () => Response.json({ turns: [turn], requests: [] }))
  const status = await get('.ag-activity-group[role=status]')
  assert.equal(status.textContent, '正在重新连接…')
  assert.equal(find('.ag-working,.ag-group-label[role=status]'), null)
  events.emit('turn', { turn: { ...turn, items: [...turn.items, command('two')] }, requests: [] })
  const header = await get('.ag-group-toggle[aria-label="处理中"]')
  assert.equal(header.dataset.tooltip, '已运行2 条命令')
  assert.equal(document.querySelectorAll('.ag-activity-group').length, 1)
  events.emit('turn', { turn: { ...turn, status: 'interrupted' }, requests: [] })
  await get('.ag-stopped')
  assert.doesNotMatch(find('.ag-messages')!.textContent!, /重新连接|处理中/)
})

test('blank work does not split commands and unavailable cards keep a gap on both sides', async t => {
  const items = [command('a'), { id: 'plan', type: 'plan', text: '' }, command('b'),
    { id: 'blank', type: 'message', phase: 'commentary', text: ' \n' },
    { id: 'web', type: 'activity', text: '  ', action: { type: 'web' } },
    { id: 'retry', type: 'activity', text: '正在重新连接', action: { type: 'retry' } }, command('c')]
  const missing = (id: string) => ({ id, type: 'card', text: id, card: { kind: 'missing' } })
  const turn = { chat: 'c', id: 't', input: input('执行'), status: 'running',
    items: [...items, missing('one'), missing('two'), command('d')] }
  const historical = { ...turn, id: 'past', status: 'completed',
    items: [...items, { ...answer, phase: undefined }, browser('open'), browser('finish')] }
  await mountChat(t, () => Response.json({ turns: [historical, turn], requests: [] }))
  const [history, live] = document.querySelectorAll('.ag-messages article')
  assert.equal(live.querySelector('.ag-plan,.ag-message'), null)
  assert.deepEqual([...live.querySelectorAll('.ag-group-label')].map(el => el.textContent), ['已运行3 条命令', '处理中'])
  assert.doesNotMatch(live.textContent!, /重新连接/)
  assert.equal(history.querySelector('.ag-steps')!.getAttribute('data-tooltip'), '已执行 3 项操作')
  const cards = live.querySelectorAll('.ag-card')
  assert.equal(cards.length, 2)
  for (const card of cards) {
    assert.match(card.textContent!, /服务不可用/)
    const style = window.getComputedStyle(card)
    assert.equal(style.display, 'block')
    assert.equal(style.marginBlockStart, '16px')
  }
  assert.equal(window.getComputedStyle(live.querySelector('.ag-card + .ag-reveal .ag-live-work')!).paddingBlockStart, '16px')
  assert.ok(history.querySelector('.ag-reply-actions'))
  history.querySelector<HTMLElement>('.ag-steps')!.click()
  await get('.ag-process .ag-group-label')
  assert.equal(history.querySelector('.ag-group-label')!.textContent, '已运行3 条命令')
  assert.equal(history.querySelectorAll('.ag-group-toggle').length, 1)
})
