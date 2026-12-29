/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

const hour = 3600000

test('Scroll date follows the top message independently, yields to dividers and respects a live settings change', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  const stream = windowStream(t)
  const settings = { scrollDate: true }
  const first = new Date().setHours(0, 0, 0, 0) - 5 * 60000
  const second = first + 10 * 60000
  const turn = (id: string, sentAt: number, reply: number) => ({
    id, chat: 'c', status: 'completed', input: { text: id, sentAt },
    items: [{ type: 'message', id: 'answer', text: '答复', sentAt: reply }],
  })
  const turns = [turn('before', first, second), turn('after', second + 2 * hour, second + 3 * hour)]
  const project = { id: 'p', name: 'Project', bindings: {} }
  const provider = { id: 'test', name: 'Test', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '历史' }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ settings, projects: [project], chats: [chat], providers: [provider], channels: [], tasks: [] })
    if (url === '/api/agent/models/test') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [] })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: 'p', chat: 'c' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  await waitFor(() => find('.ag-message'))
  const feed = find('.ag-messages')
  const badge = find('.ag-scroll-date span')
  assert.ok(!feed.contains(badge))
  const [a, b] = feed.querySelectorAll('article')
  const divider = b.previousElementSibling!
  const at = (el: Element, y: number, height: number) => {
    el.getBoundingClientRect = () => new window.DOMRect(0, 50 + y - feed.scrollTop, 700, height)
  }
  feed.getBoundingClientRect = () => new window.DOMRect(0, 50, 700, 300)
  Object.defineProperties(feed, { clientHeight: { value: 300 }, scrollHeight: { value: 1300 } })
  Object.defineProperty(badge.parentElement!, 'offsetHeight', { value: 32 })
  if (a.previousElementSibling) at(a.previousElementSibling, 0, 52)
  at(a, 52, 548)
  at(a.querySelector('.ag-prompt')!, 52, 180)
  at(a.querySelector('.ag-message')!, 260, 340)
  at(divider, 600, 52)
  at(b, 652, 648)
  const scroll = (top: number) => {
    feed.scrollTop = top
    feed.dispatchEvent(new window.Event('scroll'))
    return badge.hasAttribute('data-visible')
  }
  assert.equal(scroll(1000), false, 'automatic follow at the bottom')
  assert.ok(scroll(180))
  assert.match(badge.textContent!, /月.*日/)
  assert.ok(scroll(270))
  assert.equal(badge.textContent, '今天', 'reply crosses midnight')
  assert.ok(scroll(590))
  assert.equal(badge.style.transform, 'translateY(-22px)')
  assert.equal(scroll(620), false)
  assert.ok(scroll(701))
  assert.equal(badge.style.transform, 'translateY(0px)')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    assert.ok(scroll(702))
    t.mock.timers.tick(1200)
    assert.ok(scroll(703))
    t.mock.timers.tick(1200)
    assert.ok(badge.hasAttribute('data-visible'))
    t.mock.timers.tick(300)
    assert.ok(!badge.hasAttribute('data-visible'))
  } finally { t.mock.timers.reset() }
  assert.ok(scroll(705))
  settings.scrollDate = false
  stream().emit('refresh', {})
  await waitFor(() => !find('.ag-scroll-date'))
  assert.equal(feed.scrollTop, 705)
  assert.equal(divider, b.previousElementSibling)
  assert.equal(scroll(710), false)
  settings.scrollDate = true
  stream().emit('refresh', {})
  await waitFor(() => find('.ag-scroll-date'))
  assert.equal(find('.ag-messages'), feed)
  assert.equal(feed.scrollTop, 710)
  feed.dispatchEvent(new window.Event('scroll'))
  assert.equal(find('.ag-scroll-date [data-visible]'), null)

  // Live history corrects a timestamp. Model the 52px divider replacing
  // the usual 36px gap and the browser reporting the restored scrollTop.
  Object.defineProperty(b, 'offsetTop', { get: () => divider.isConnected ? 652 : 636 })
  const before = b.offsetTop - feed.scrollTop
  turns[1].input.sentAt = second + hour
  stream().emit('refresh', { started: chat.id })
  await waitFor(() => !divider.isConnected)
  assert.equal(b.offsetTop - feed.scrollTop, before)
  feed.dispatchEvent(new window.Event('scroll'))
  assert.equal(find('.ag-scroll-date [data-visible]'), null)
})
