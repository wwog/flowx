import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const source = readFileSync(new URL('../desktop/src/desktop.js', import.meta.url), 'utf8')
  .replace('__FLOWX_ORIGIN__', 'http://localhost')
  .replace('__FLOWX_SERVER_KEY__', 'fixture')
  .replace('__FLOWX_LABEL__', 'main')
  .replace('__FLOWX_PLUGINS__', '[]')

test('desktop binds each native batch to a single trusted file selection, drop or paste', t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
  t.after(() => window.close())
  // JSDOM only dispatches synthetic events. Exercise the capture handlers
  // with the same trusted input Chromium supplies.
  const listeners = t.mock.method(window, 'addEventListener')
  window.eval(source)
  const read = window.__FLOWX_DESKTOP__.filesForEvent
  const capture = (type: string, data: object, isTrusted = true) => {
    const listener = listeners.mock.calls.find(call => call.arguments[0] === type)!.arguments[1] as Function
    const event = { type, isTrusted, ...data }
    listener(event)
    return read(event)
  }
  const file = (name: string, content = '1') => new window.File([content], name)
  const a = file('café.mov'), b = file('same.ts'), c = file('same.ts')
  const wrong = file('other.pdf', 'different size')
  const original = '/tmp/cafe\u0301.mov'
  window.__FLOWX_FILES__('drop', [[original, 1], ['/one/same.ts', 1], ['/two/same.ts', 1], ['/tmp/other.pdf', 1]])
  const drop = { dataTransfer: { files: [b, wrong, a, c] } }
  assert.equal(capture('drop', drop, false), undefined)
  const refs = capture('drop', drop)
  assert.deepEqual(Array.from(refs, (ref: any) => ref.path), ['/one/same.ts', undefined, original, '/two/same.ts'])
  assert.equal(refs[2].file, a)
  assert.equal(capture('drop', drop), undefined)
  window.__FLOWX_FILES__('drop', [[original, 1]])
  assert.equal(capture('drop', { dataTransfer: { files: [a, file('café.mov')] } })[0].path, undefined)
  window.__FLOWX_FILES__('drop', [[original, 1]])
  window.dispatchEvent(new window.Event('dragenter'))
  assert.equal(capture('drop', drop), undefined)

  const change = { target: { type: 'file', files: [a, wrong] } }
  const paste = { clipboardData: { files: [a] } }
  window.__FLOWX_FILES__('change', [[original, 1]])
  window.__FLOWX_FILES__('paste', [['/copy/café.mov', 1]])
  assert.equal(capture('change', { target: { type: 'text' } }), undefined)
  assert.equal(capture('paste', paste, false), undefined)
  assert.equal(capture('paste', paste)[0].path, '/copy/café.mov')
  assert.equal(capture('paste', paste), undefined)
  const selected = capture('change', change)
  assert.equal(selected[0].path, original)
  assert.equal(selected[0].file, a)
  assert.equal(selected[1].file, wrong)
  assert.equal(selected[1].path, undefined)
  assert.equal(capture('change', change), undefined)
  window.__FLOWX_FILES__('paste', [['/docs/note.md', 33]])
  const namesOnly = capture('paste', { clipboardData: { files: [] } })
  assert.deepEqual({ ...namesOnly[0] }, { path: '/docs/note.md', name: 'note.md', size: 33 })
})

test('desktop opens external anchors once and preserves local navigation and downloads', t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
  t.after(() => window.close())
  const actions: unknown[] = []
  Object.assign(window, { __FLOWX_NATIVE__: {
    async invoke(name: string, { action }: { action: unknown }) {
      assert.equal(name, 'window_action')
      actions.push(action)
    },
  } })
  window.eval(source)
  const { document } = window
  const link = document.createElement('a')
  const child = link.appendChild(document.createElement('span'))
  document.body.append(link)
  function click(href: string, button = 0) {
    link.href = href
    const event = new window.MouseEvent(button ? 'auxclick' : 'click', { button, bubbles: true, cancelable: true })
    let handled = false
    window.addEventListener(event.type, e => {
      handled = e.defaultPrevented
      e.preventDefault()
    }, { once: true })
    child.dispatchEvent(event)
    return handled
  }
  const urls = ['https://open-meteo.com/', 'http://example.org/?a=1&b=2#today', 'mailto:me@example.org', 'tel:+123456']
  link.target = '_blank'
  assert.ok(click(urls[0]))
  link.removeAttribute('target')
  assert.ok(click(urls[1], 1))
  assert.ok(click(urls[2]))
  assert.ok(click(urls[3]))
  for (const url of ['#here', '/?page=settings', '/api/nodes', 'javascript:void(0)', 'file:///tmp/foo', 'custom:test']) {
    assert.equal(click(url), false)
  }
  assert.equal(click(urls[0], 2), false)
  link.download = 'report'
  assert.equal(click(urls[0]), false)
  link.removeAttribute('download')
  link.addEventListener('click', event => event.preventDefault(), { once: true })
  click(urls[0])
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), urls.map(url => ({ type: 'openExternal', url })))
})

test('desktop device link controls use the launch key only on the fixed local endpoint', async t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/?page=settings', runScripts: 'outside-only' })
  t.after(() => window.close())
  const requests: RequestInit[] = []
  window.fetch = async (url: string, init: RequestInit) => {
    assert.equal(url, requests.length === 4 ? '/api/device-link/devices' : '/api/device-link')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('x-flowx-desktop'), 'fixture')
    requests.push(init)
    if (requests.length === 4) return new Response(null, { status: 404 })
    return Response.json({ lan: null })
  }
  window.eval(source)
  const { deviceLink } = window.__FLOWX_DESKTOP__
  assert.deepEqual(await deviceLink(), { lan: null })
  await deviceLink({ mode: 'lan', enabled: true })
  await deviceLink({ id: 'pairing-id' })
  assert.equal(await deviceLink(), null)
  await window.__FLOWX_DESKTOP__.pairedDevices()
  assert.equal(requests[4].method, 'GET')
  assert.equal(requests[4].body, undefined)
  assert.equal(requests[0].method, 'GET')
  assert.equal(requests[0].body, undefined)
  assert.equal(requests[1].method, 'PUT')
  assert.equal(requests[1].body, '{"mode":"lan","enabled":true}')
  assert.equal(requests[2].method, 'DELETE')
  assert.equal(requests[2].body, '{"id":"pairing-id"}')
  await deviceLink({ durationHours: 168 })
  await deviceLink({ ids: ['phone', 'tablet'] })
  assert.equal(requests[5].method, 'PUT')
  assert.equal(requests[6].method, 'DELETE')
})

test('desktop restart sends a window command without requiring an update', async t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
  t.after(() => window.close())
  const invoke = t.mock.fn()
  Object.assign(window, { __FLOWX_NATIVE__: { invoke } })
  window.eval(source)
  await window.__FLOWX_DESKTOP__.restart()
  assert.deepEqual(JSON.parse(JSON.stringify(invoke.mock.calls[0].arguments)), [
    'window_action', { action: { type: 'restart' } },
  ])
})

test('rapid decoration changes are applied in order even if a previous window failed to open', async t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
  t.after(() => window.close())
  const views: (string | null)[] = []
  const first = Promise.withResolvers<void>()
  Object.assign(window, { __FLOWX_NATIVE__: {
    invoke(name: string, { action }: { action: { type: string; view: string | null } }) {
      assert.equal(name, 'window_action')
      assert.equal(action.type, 'setDecoration')
      views.push(action.view)
      return views.length === 1 ? first.promise : Promise.resolve()
    },
  } })
  window.eval(source)
  const desktop = window.__FLOWX_DESKTOP__
  const failed = assert.rejects(desktop.setDecoration('spring'), /fixture/)
  const second = desktop.setDecoration('labour')
  const close = desktop.setDecoration(null)
  await Promise.resolve()
  assert.deepEqual(views, ['spring'])
  first.reject(new Error('fixture'))
  await Promise.all([failed, second, close])
  assert.deepEqual(views, ['spring', 'labour', null])
})

for (const opening of [true, false]) {
  test('desktop waits for the first painted ' + (opening ? 'splash' : 'workbench'), async t => {
    const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
    t.after(() => window.close())
    const frames: (() => void)[] = []
    const actions: string[] = []
    Object.assign(window, {
      requestAnimationFrame: (frame: () => void) => frames.push(frame),
      __FLOWX_NATIVE__: {
        async invoke(name: string, { action }: { action: { type: string } }) {
          assert.equal(name, 'window_action')
          actions.push(action.type)
        },
      },
    })
    window.eval(source)
    const { document } = window
    document.body.innerHTML = (opening ? '<div id="flowx-splash"></div>' : '') + '<div id="flowx-root"></div>'
    await Promise.resolve()
    assert.equal(frames.length, 0)
    document.getElementById('flowx-root')!.textContent = 'ready'
    await Promise.resolve()
    if (opening) {
      assert.equal(frames.length, 0)
      document.getElementById('flowx-splash')!.append(document.createElement('canvas'))
      await Promise.resolve()
    }
    frames.shift()!()
    assert.deepEqual(actions, [])
    frames.shift()!()
    assert.deepEqual(actions, ['firstFrame'])
    document.body.append('another view')
    await Promise.resolve()
    assert.equal(frames.length, 0)
  })
}
