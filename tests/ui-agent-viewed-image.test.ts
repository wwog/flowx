/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('Agent groups viewed images, preserves live previews and releases them on close', async t => {
  const mount = setupClient(t, { unmountMs: 20 })
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '查看图片', mode: 'ask', provider: 'codex', running: true }
  const image = { id: 'picture', type: 'activity', text: '/private/tmp/截图.png', action: { type: 'image' }, status: 'completed' }
  const turn = { id: 't', chat: chat.id, status: 'running', input: { text: '看图' }, items: [image] }
  const stream = windowStream(t)
  const requests: RequestInit[] = []
  let deleted = false
  const pending = Promise.withResolvers<Response>()
  const create = t.mock.method(URL, 'createObjectURL')
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] })
    if (url === '/api/agent/models/codex') return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/chats/c/viewed-image') {
      requests.push(init)
      if (requests.length === 2) return pending.promise
      if (deleted || JSON.parse(String(init.body)).item === 'missing') return new Response(null, { status: 404 })
      return new Response('png', { headers: { 'content-type': 'image/png' } })
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-media-preview'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const get = (selector: string) => waitFor(() => find(selector), selector)
  const group = await get('.ag-group-toggle')
  // jsdom parses the media queries but doesn't apply the desktop preferences.
  const rules = document.querySelector<HTMLStyleElement>('.ag-main style')!.sheet!.cssRules
  const desktop = document.createElement('style')
  desktop.textContent = [...rules].filter((rule): rule is CSSMediaRule =>
    rule instanceof window.CSSMediaRule && /hover: hover|prefers-reduced-motion: no-preference/.test(rule.conditionText))
    .flatMap(rule => [...rule.cssRules].map(child => child.cssText)).join('\n')
  document.head.append(desktop)
  assert.equal(window.getComputedStyle(find('.ag-shimmer')!).animationDuration, '2s')
  const arrow = group.lastElementChild!
  const track = group.nextElementSibling!
  const opening = window.getComputedStyle(track).transitionDuration
  assert.equal(opening, '0.18s, 0.15s')
  assert.equal(window.getComputedStyle(arrow).transitionDuration, opening)
  assert.equal(window.getComputedStyle(arrow).opacity, '0')
  group.focus()
  assert.equal(window.getComputedStyle(arrow).opacity, '1')
  const thumb = await get('.fx-media-thumb:enabled')
  thumb.focus()
  assert.equal(window.getComputedStyle(arrow).opacity, '0')
  assert.equal(group.textContent, '已查看 1 张图像')
  assert.equal(group.getAttribute('aria-expanded'), 'true')
  assert.equal(group.dataset.tooltip, image.text)
  assert.ok(!find('.ag-panel, .ag-activity-row'))
  const feed = find('.ag-messages')!
  feed.scrollTop = 75
  const src = thumb.querySelector('img')!.src
  assert.deepEqual(JSON.parse(String(requests[0].body)), { turn: 't', item: 'picture', index: 0 })
  assert.equal(new Headers(requests[0].headers).get('x-flowx-agent'), '1')
  assert.equal(await resolveObjectURL(src)?.text(), 'png')
  thumb.focus()
  thumb.click()
  const dialog = await get('.fx-media-viewer[open]')
  assert.equal(dialog.querySelector('img')!.src, src)
  const send = (changes: object) => stream().emit('turn', { turn: { ...turn, ...changes }, requests: [] })
  const command = { id: 'cmd', type: 'activity', text: 'pwd', action: { type: 'command' }, status: 'inProgress' }
  send({ items: [image, command], activityTitle: '查看布局' })
  await get('.ag-group-toggle[aria-label="查看布局"]')
  assert.ok(find('.fx-media-thumb') === thumb)
  assert.equal(requests.length, 1)
  find('[aria-label="关闭预览"]')!.click()
  await waitFor(() => !dialog.isConnected)
  assert.ok(document.activeElement === thumb)
  assert.equal(feed.scrollTop, 75)
  group.click()
  await waitFor(() => !resolveObjectURL(src))
  assert.equal(group.getAttribute('aria-expanded'), 'false')
  assert.equal(window.getComputedStyle(track).transitionDuration, opening)
  assert.equal(window.getComputedStyle(arrow).transitionDuration, opening)
  desktop.remove()
  assert.equal(thumb.isConnected, false)
  assert.equal(requests[0].signal!.aborted, true)

  group.click()
  await waitFor(() => requests[1])
  group.click()
  await waitFor(() => requests[1].signal!.aborted)
  pending.resolve(new Response('late'))
  await sleep(20)
  assert.equal(create.mock.callCount(), 1)
  group.click()
  const next = await get('.fx-media-thumb:enabled')
  const reopened = next.querySelector('img')!.src
  assert.notEqual(reopened, src)
  next.click()
  await get('.fx-media-viewer[open]')
  shell.navigate('plugins')
  await waitFor(() => !resolveObjectURL(reopened))
  assert.ok(!find('.fx-media-viewer'))
  assert.ok(feed.querySelector('.fx-media-thumb:disabled'))
  assert.ok(!feed.querySelector('.fx-media-thumb img'))
  shell.navigate('agent')
  await get('.fx-media-thumb:enabled')
  assert.equal(requests.length, 4)
  assert.ok(find('.ag-messages') === feed)

  // Appended calls, including another view of the same path, keep distinct
  // positions. A missing file does not interrupt the open dialog.
  const first = find('.fx-media-thumb')!
  const original = first.querySelector('img')!.src
  const strip = find('.ag-viewed-strip')!
  Object.defineProperties(strip, { scrollWidth: { value: 500 }, clientWidth: { value: 200 } })
  first.focus()
  first.click()
  const viewer = await get('.fx-media-viewer[open]')
  const gallery = [image, { ...image, id: 'missing', text: '/tmp/gone.png' }, { ...image, id: 'again' }]
  send({ items: gallery })
  await get('.ag-viewed [aria-label="已查看 3 张图像"]')
  await get('.fx-media-controls [aria-label="下一张"]')
  assert.equal(document.querySelectorAll('.ag-viewed').length, 1)
  assert.ok(find('.fx-media-thumb') === first && find('.fx-media-viewer') === viewer)
  assert.equal(viewer.querySelector('img')!.src, original)
  assert.deepEqual(requests.slice(4).map(r => JSON.parse(String(r.body))), [
    { turn: 't', item: 'missing', index: 0 }, { turn: 't', item: 'again', index: 0 },
  ])
  assert.equal(window.getComputedStyle(find('.fx-media-thumb.failed')!).display, 'none')
  const appended = find('[aria-label="放大查看已查看的图像 3"]')!.querySelector('img')!
  const other = appended.src
  appended.dispatchEvent(new window.Event('load'))
  assert.equal(strip.scrollLeft, 0)
  viewer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await waitFor(() => viewer.querySelector('img')!.src === other)
  assert.match(viewer.textContent!, /2 \/ 2/)
  viewer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !viewer.isConnected)
  for (const offset of [50, 300]) {
    strip.scrollLeft = offset
    strip.dispatchEvent(new window.Event('scroll'))
    appended.dispatchEvent(new window.Event('load'))
    // jsdom stores the requested position without clamping to the right edge.
    assert.equal(strip.scrollLeft, offset === 300 ? strip.scrollWidth : offset)
  }
  const final = { id: 'final', type: 'message', phase: 'final_answer', text: '完成' }
  send({ status: 'completed', items: [...gallery, { ...command, status: 'completed' },
    { ...image, id: 'last' }, { ...image, id: 'failed', status: 'failed' }, final] })
  const steps = await get('.ag-steps')
  await waitFor(() => !resolveObjectURL(original) && !resolveObjectURL(other))
  assert.equal(requests.length, 6)
  assert.ok(!find('.ag-viewed'))
  deleted = true
  steps.click()
  const galleryButton = await get('.ag-viewed .ag-group-toggle[aria-label="已查看 4 张图像"]')
  assert.equal(galleryButton.getAttribute('aria-expanded'), 'false')
  assert.equal(find('.ag-viewed .fx-media-thumb'), null)
  assert.equal(requests.length, 6)
  galleryButton.click()
  const unavailable = await get('.ag-viewed button[data-tooltip^="无法预览"]')
  await waitFor(() => !find('.ag-viewed .fx-media-thumb'))
  assert.equal(document.querySelectorAll('.ag-viewed').length, 1, 'a command does not split the gallery')
  assert.equal(unavailable.getAttribute('aria-expanded'), 'false')
  find('.ag-history-group:not(.ag-viewed) .ag-group-toggle')!.click()
  assert.equal((await get('.ag-result')).textContent, '失败')
  assert.equal(requests.length, 10)
  deleted = false
  unavailable.click()
  const restored = (await get('.fx-media-thumb img') as HTMLImageElement).src
  assert.notEqual(restored, original)
  steps.click()
  await waitFor(() => !resolveObjectURL(restored))
  assert.ok(!find('.ag-viewed'))
})
