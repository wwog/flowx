/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('Agent rail measures the transcript gutter, previews steering messages and jumps without resuming the stream', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  const stream = windowStream(t)
  const project = { id: 'p', name: 'project', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '历史' }
  const answer = (id: string, text: string) => ({ id, type: 'message', text, sentAt: 1 })
  const turns = ['one', 'two', 'three'].map(id => ({
    id, chat: chat.id, input: { text: '提问 ' + id, sentAt: 1 }, items: [answer('a', '回答 ' + id)], status: 'completed',
  }))
  const last = { ...turns[2], status: 'running', items: [
    answer('a', '先看这里'), answer('b', '最新说明'), { type: 'user', id: 'u', text: '**补充**', sentAt: 2 },
    answer('c', '**结果**及[链接](https://example.org)'),
  ] }
  const update = () => stream().emit('turn', { turn: last, requests: [] })
  const storage = new Map([['bookmark:cc:two', true]])
  const writing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  t.after(() => release.resolve())
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], providers: [provider], channels: [], tasks: [] })
    if (url === '/api/agent/models/test') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [],
      workflowMessages: [{ id: 'workflow', chat: 'c', created: 1, direction: 'received', runs: [], afterTurn: 'one', text: '工作流消息' }] })
    if (url === '/flowx/storage/flowx-agent?key=view') return Response.json({})
    if (url === '/flowx/storage/flowx-agent') return Response.json({ entries: [...storage] })
    if (url.startsWith('/flowx/storage/flowx-agent?key=')) {
      const key = decodeURIComponent(url.split('=')[1])
      if (init.method === 'PUT') {
        writing.resolve()
        await release.promise
        storage.set(key, JSON.parse(String(init.body)).value)
      }
      if (init.method === 'DELETE') storage.delete(key)
      return Response.json({ value: storage.get(key) })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const feed = await wait('.ag-messages')
  const compose = find('.ag-compose textarea')
  const column = find('.ag-messages > div')
  let gutter = 48
  let resize = () => {}
  let visible = (_entries: object[]) => {}
  Object.assign(window, {
    ResizeObserver: class {
      callback: () => void
      constructor(callback: () => void) { this.callback = callback }
      observe(node: Element) { if (node === feed) resize = this.callback }
      disconnect() {}
    },
    IntersectionObserver: class {
      constructor(callback: typeof visible) { visible = callback }
      observe() {}
      disconnect() {}
    },
  })
  const jumps: ScrollToOptions[] = []
  Object.assign(feed, {
    getBoundingClientRect: () => new window.DOMRect(100, 50, 864, 300),
    scrollTo: (options: ScrollToOptions) => { jumps.push(options); feed.scrollTop = options.top! },
  })
  Object.defineProperties(feed, { clientHeight: { value: 300 }, scrollHeight: { value: 2000 } })
  column.getBoundingClientRect = () => new window.DOMRect(100 + gutter, 50, 768, 2000)
  assert.equal(find('.ag-rail'), null, 'workflow traffic does not count towards the four prompts')
  feed.scrollTop = 220
  feed.dispatchEvent(new window.Event('scroll'))
  await wait('.ag-latest:not([inert])')
  gutter = 47.5
  update()
  await wait('.ag-steer')
  assert.equal(find('.ag-rail'), null)
  gutter = 48
  resize()
  const track = await wait('.ag-rail-track')
  const markers = [...track.querySelectorAll('button')]
  assert.equal(markers.length, 4)
  let room = 160
  let trackHeight = 40
  Object.defineProperty(track.parentElement!, 'clientHeight', { get: () => room })
  Object.defineProperty(track, 'clientHeight', { get: () => trackHeight })
  markers.forEach((marker, i) => Object.defineProperties(marker, {
    offsetHeight: { value: 10 }, offsetTop: { value: i * 10 },
  }))
  const prompts = [...feed.querySelectorAll<HTMLElement>('article > .ag-prompt')]
  prompts.forEach((prompt, i) => {
    prompt.getBoundingClientRect = () => new window.DOMRect(164, 66 + i * 400 - feed.scrollTop, 736, 50)
  })
  visible([0, 1].map(i => ({ target: prompts[i].parentElement, isIntersecting: true })))
  await wait('.ag-rail-track button:first-child[aria-current]')
  assert.equal(track.querySelectorAll('[aria-current]').length, 2)
  const pointer = (i: number, type = 'pointermove', y = 0) => markers[i].dispatchEvent(
    new window.PointerEvent(type, { bubbles: true, pointerId: 1, clientY: y, buttons: 1 }))
  const key = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  compose.focus()
  pointer(2)
  assert.equal((await wait('.ag-rail-reply')).textContent, '最新说明')
  assert.equal(document.activeElement, compose)
  pointer(3)
  await wait('.ag-rail-reply strong')
  assert.equal(find('.ag-rail-card > div > span').textContent, '**补充**')
  assert.equal(find('.ag-rail-reply').textContent, '结果及链接')
  assert.equal(find('.ag-rail-reply a'), null)
  assert.deepEqual(markers.map(m => m.dataset.distance), ['3', '2', '1', '0'])
  const card = find('.ag-rail-card')
  Object.defineProperty(card, 'offsetHeight', { value: 100 })
  const position = () => track.dispatchEvent(new window.Event('scroll'))
  position()
  assert.equal(card.style.top, '45px')
  room = 110
  position()
  assert.equal(card.style.top, '10px', 'the preview stays above the composer')
  pointer(0)
  await wait('.ag-rail-track button:first-child[aria-describedby]')
  assert.equal(card.style.top, '0px', 'the preview stays below the header')
  assert.equal(feed.scrollTop, 220)
  assert.deepEqual(jumps, [])
  markers[3].focus()
  key('ArrowRight')
  const bookmark = await wait('.ag-rail-card button:focus')
  assert.equal(track.querySelector('[data-bookmarked]'), null, 'other chats are isolated')
  bookmark.click()
  await writing.promise
  storage.set('bookmark:c:one', true)
  kernel.emit('storage', { plugin: 'flowx-agent', key: 'bookmark:c:one' })
  release.resolve()
  await wait('.ag-rail-card button[aria-pressed=true]')
  await wait('.ag-rail-track button:first-child [data-bookmarked]')
  assert.deepEqual([...storage], [['bookmark:cc:two', true], ['bookmark:c:one', true], ['bookmark:c:three/u', true]])
  assert.equal(feed.scrollTop, 220)
  key('Escape')
  await waitFor(() => !find('.ag-rail-card'))
  assert.equal(document.activeElement, markers[3])
  assert.equal(markers[3].tabIndex, 0)
  key('ArrowRight')
  await wait('.ag-rail-card button:focus[aria-pressed=true]')
  key('ArrowUp')
  await wait('.ag-rail-card')
  assert.equal(document.activeElement, markers[2])
  trackHeight = 10
  track.scrollTop = 30
  position()
  pointer(3)
  await wait('.ag-rail-reply strong')
  assert.equal(track.querySelector('[tabindex="0"]'), markers[2])
  key('ArrowRight')
  await wait('.ag-rail-card button:focus[aria-pressed=false]')
  assert.equal(track.scrollTop, 20, 'the keyboard target is visible even after independently scrolling the rail')
  assert.equal(find('.ag-rail-reply').textContent, '最新说明')
  key('ArrowLeft')
  assert.equal(document.activeElement, markers[2])
  trackHeight = 40
  track.scrollTop = 0
  markers[2].click()
  assert.deepEqual(jumps.at(-1), { top: 800, behavior: 'instant' })
  track.getBoundingClientRect = () => new window.DOMRect(116, 100, 36, 40)
  pointer(2, 'pointerdown', 125)
  pointer(2, 'pointermove', 115)
  pointer(2, 'pointerup', 115)
  markers[2].dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }))
  assert.deepEqual(jumps.at(-1), { top: 400, behavior: 'instant' })
  assert.equal(jumps.length, 2)
  // Chromium leaves pointer focus on the drag origin without showing a keyboard focus ring.
  const matches = markers[2].matches.bind(markers[2])
  const pointerFocus = t.mock.method(markers[2], 'matches', (selector: string) => selector !== ':focus-visible' && matches(selector))
  trackHeight = 10
  visible([0, 1, 3].map(i => ({ target: i === 3 ? prompts[i] : prompts[i].parentElement, isIntersecting: i === 3 })))
  await wait('.ag-rail-track button:last-child[aria-current]')
  assert.equal(track.scrollTop, 30, 'pointer focus does not pin the rail to the drag origin')
  pointerFocus.mock.restore()
  last.items.push(answer('d', '继续'))
  update()
  await waitFor(() => find('.ag-messages').textContent.includes('继续'))
  assert.equal(feed.scrollTop, 400)
  gutter = 47
  resize()
  await waitFor(() => !find('.ag-rail'))
  gutter = 48
  resize()
  await wait('.ag-rail-track button:last-child [data-bookmarked]')
  assert.equal(find('.ag-rail-track').querySelectorAll('[data-bookmarked]').length, 2)
  find('.ag-rail-track button').focus()
  ;(await wait('.ag-rail-card button')).click()
  await waitFor(() => !find('.ag-rail-track button:first-child [data-bookmarked]'))
  assert.deepEqual([...storage], [['bookmark:cc:two', true], ['bookmark:c:three/u', true]])
  assert.ok(find('.ag-rail-track button:last-child [data-bookmarked]'))
  storage.delete('bookmark:c:three/u')
  kernel.emit('storage', { plugin: 'flowx-agent', key: 'bookmark:c:three/u' })
  await waitFor(() => !find('.ag-rail-track [data-bookmarked]'))
  assert.equal(feed.scrollTop, 400)
  assert.equal(find('.ag-messages'), feed)
  assert.equal(find('.ag-compose textarea'), compose)
})
