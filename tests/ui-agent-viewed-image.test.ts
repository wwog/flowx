import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { expectLength } from './assertions.ts'
import {
  absent, all, clientTest, expectAttribute, expectCount, expectStyle, find, fire, keyDown, mockApi, wait,
  windowStream,
} from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

clientTest('Agent groups viewed images, preserves live previews and releases them on close', async (mount, t) => {
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '查看图片', mode: 'ask', provider: 'codex', running: true }
  const image = { id: 'picture', type: 'activity', text: '/private/tmp/截图.png', action: { type: 'image' }, status: 'completed' }
  const turn = { id: 't', chat: chat.id, status: 'running', input: { text: '看图' }, items: [image] }
  const stream = windowStream(t)
  const requests: RequestInit[] = []
  let deleted = false
  const pending = Promise.withResolvers<Response>()
  const create = t.mock.method(URL, 'createObjectURL')
  mockApi(t, (url, init) => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] }
    if (url === '/api/agent/models/codex') return [{ id: 'test', name: 'Test', efforts: [] }]
    if (url === '/api/agent/chats/c') return { turns: [turn], requests: [] }
    if (url === '/api/agent/chats/c/viewed-image') {
      requests.push(init)
      if (requests.length === 2) return pending.promise
      if (deleted || JSON.parse(String(init.body)).item === 'missing') return new Response(null, { status: 404 })
      return new Response('png', { headers: { 'content-type': 'image/png' } })
    }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-media-preview'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: project.id, chat: chat.id })
  const group = await wait('.ag-group-toggle')
  // jsdom parses the media queries but doesn't apply the desktop preferences.
  const rules = find<HTMLStyleElement>('.ag-main style')!.sheet!.cssRules
  const desktop = document.createElement('style')
  desktop.textContent = [...rules].filter((rule): rule is CSSMediaRule =>
    rule instanceof window.CSSMediaRule && /hover: hover|prefers-reduced-motion: no-preference/.test(rule.conditionText))
    .flatMap(rule => [...rule.cssRules].map(child => child.cssText)).join('\n')
  document.head.append(desktop)
  expectStyle(find('.ag-shimmer'), { animationDuration: '2s' })
  const arrow = group.lastElementChild!
  const track = group.nextElementSibling!
  const opening = window.getComputedStyle(track).transitionDuration
  assert.equal(opening, '0.18s, 0.15s')
  assert.equal(window.getComputedStyle(arrow).transitionDuration, opening)
  expectStyle(arrow, { opacity: '0' })
  group.focus()
  expectStyle(arrow, { opacity: '1' })
  const thumb = await wait('.fx-media-thumb:enabled')
  thumb.focus()
  expectStyle(arrow, { opacity: '0' })
  assert.equal(group.textContent, '已查看 1 张图像')
  expectAttribute(group, 'aria-expanded', 'true')
  assert.equal(group.dataset.tooltip, image.text)
  assert.ok(!find('.ag-panel, .ag-activity-row'))
  const feed = find('.ag-messages')
  feed.scrollTop = 75
  const src = thumb.querySelector('img')!.src
  assert.deepEqual(JSON.parse(String(requests[0].body)), { turn: 't', item: 'picture', index: 0 })
  assert.equal(new Headers(requests[0].headers).get('x-flowx-agent'), '1')
  assert.equal(await resolveObjectURL(src)?.text(), 'png')
  thumb.focus()
  thumb.click()
  const dialog = await wait('.fx-media-viewer[open]')
  assert.equal(dialog.querySelector('img')!.src, src)
  const send = (changes: object) => stream().emit('turn', { turn: { ...turn, ...changes }, requests: [] })
  const command = { id: 'cmd', type: 'activity', text: 'pwd', action: { type: 'command' }, status: 'inProgress' }
  send({ items: [image, command], activityTitle: '查看布局' })
  await wait('.ag-group-toggle[aria-label="查看布局"]')
  assert.ok(find('.fx-media-thumb') === thumb)
  expectLength(requests, 1)
  find('[aria-label="关闭预览"]').click()
  await waitFor(() => !dialog.isConnected)
  assert.ok(document.activeElement === thumb)
  assert.equal(feed.scrollTop, 75)
  group.click()
  await waitFor(() => !resolveObjectURL(src))
  expectAttribute(group, 'aria-expanded', 'false')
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
  const next = await wait('.fx-media-thumb:enabled')
  const reopened = next.querySelector('img')!.src
  assert.notEqual(reopened, src)
  next.click()
  await wait('.fx-media-viewer[open]')
  shell.navigate('plugins')
  await waitFor(() => !resolveObjectURL(reopened))
  assert.ok(!find('.fx-media-viewer'))
  assert.ok(feed.querySelector('.fx-media-thumb:disabled'))
  assert.ok(!feed.querySelector('.fx-media-thumb img'))
  shell.navigate('agent')
  await wait('.fx-media-thumb:enabled')
  expectLength(requests, 4)
  assert.ok(find('.ag-messages') === feed)

  // Appended calls, including another view of the same path, keep distinct
  // positions. A missing file does not interrupt the open dialog.
  const first = find('.fx-media-thumb')
  const original = first.querySelector('img')!.src
  const strip = find('.ag-viewed-strip')
  Object.defineProperties(strip, { scrollWidth: { value: 500 }, clientWidth: { value: 200 } })
  first.focus()
  first.click()
  const viewer = await wait('.fx-media-viewer[open]')
  const gallery = [image, { ...image, id: 'missing', text: '/tmp/gone.png' }, { ...image, id: 'again' }]
  send({ items: gallery })
  await wait('.ag-viewed [aria-label="已查看 3 张图像"]')
  await wait('.fx-media-controls [aria-label="下一张"]')
  expectCount('.ag-viewed', 1)
  assert.ok(find('.fx-media-thumb') === first && find('.fx-media-viewer') === viewer)
  assert.equal(viewer.querySelector('img')!.src, original)
  assert.deepEqual(requests.slice(4).map(r => JSON.parse(String(r.body))), [
    { turn: 't', item: 'missing', index: 0 }, { turn: 't', item: 'again', index: 0 },
  ])
  expectStyle(find('.fx-media-thumb.failed'), { display: 'none' })
  const appended = find('[aria-label="放大查看已查看的图像 3"]').querySelector('img')!
  const other = appended.src
  fire(appended, 'load')
  assert.equal(strip.scrollLeft, 0)
  keyDown(viewer, 'ArrowRight')
  await waitFor(() => viewer.querySelector('img')!.src === other)
  assert.match(viewer.textContent!, /2 \/ 2/)
  keyDown(viewer, 'Escape')
  await waitFor(() => !viewer.isConnected)
  for (const offset of [50, 300]) {
    strip.scrollLeft = offset
    fire(strip, 'scroll')
    fire(appended, 'load')
    // jsdom stores the requested position without clamping to the right edge.
    assert.equal(strip.scrollLeft, offset === 300 ? strip.scrollWidth : offset)
  }
  const final = { id: 'final', type: 'message', phase: 'final_answer', text: '完成' }
  send({ status: 'completed', items: [...gallery, { ...command, status: 'completed' },
    { ...image, id: 'last' }, { ...image, id: 'failed', status: 'failed' }, final] })
  const steps = await wait('.ag-steps')
  await waitFor(() => !resolveObjectURL(original) && !resolveObjectURL(other))
  expectLength(requests, 6)
  assert.ok(!find('.ag-viewed'))
  deleted = true
  steps.click()
  const galleryButton = await wait('.ag-viewed .ag-group-toggle[aria-label="已查看 4 张图像"]')
  expectAttribute(galleryButton, 'aria-expanded', 'false')
  absent('.ag-viewed .fx-media-thumb')
  expectLength(requests, 6)
  galleryButton.click()
  const unavailable = await wait('.ag-viewed button[data-tooltip^="无法预览"]')
  await waitFor(() => !find('.ag-viewed .fx-media-thumb'))
  expectLength(all('.ag-viewed'), 1, 'a command does not split the gallery')
  expectAttribute(unavailable, 'aria-expanded', 'false')
  find('.ag-history-group:not(.ag-viewed) .ag-group-toggle').click()
  assert.equal((await wait('.ag-result')).textContent, '失败')
  expectLength(requests, 10)
  deleted = false
  unavailable.click()
  const restored = (await wait('.fx-media-thumb img') as HTMLImageElement).src
  assert.notEqual(restored, original)
  steps.click()
  await waitFor(() => !resolveObjectURL(restored))
  assert.ok(!find('.ag-viewed'))
})
