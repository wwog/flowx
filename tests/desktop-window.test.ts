import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const source = readFileSync(new URL('../src-tauri/src/desktop.js', import.meta.url), 'utf8')
  .replace('__FLOWX_ORIGIN__', 'http://localhost')
  .replace('__FLOWX_LABEL__', 'main')
  .replace('__FLOWX_PLUGINS__', '[]')

test('desktop opens external anchors once and preserves local navigation and downloads', t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
  t.after(() => window.close())
  const actions: unknown[] = []
  Object.assign(window, { __TAURI_INTERNALS__: {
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

test('desktop restart sends a window command without requiring an update', async t => {
  const { window } = new JSDOM('<!doctype html>', { url: 'http://localhost/', runScripts: 'outside-only' })
  t.after(() => window.close())
  const invoke = t.mock.fn()
  Object.assign(window, { __TAURI_INTERNALS__: { invoke } })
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
  Object.assign(window, { __TAURI_INTERNALS__: {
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
      __TAURI_INTERNALS__: {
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
