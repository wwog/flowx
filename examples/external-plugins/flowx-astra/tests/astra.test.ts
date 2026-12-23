import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { apply } from '../client.js'
import { duration, play } from '../client.modules/splash.js'
import { destinations } from '../client.modules/assembly.js'

function browser(t: TestContext) {
  const { window } = new JSDOM('<!doctype html><main></main>')
  const { document } = window
  const frames = new Map<number, (time: number) => void>()
  const calls = new Set<string>()
  let next = 0
  const brush = new Proxy({
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, {
    get: (target, name) => Reflect.get(target, name) ?? (() => calls.add(String(name))),
  })
  Object.assign(window.HTMLCanvasElement.prototype, {
    getContext() { return Object.assign(Object.create(brush), { canvas: this }) },
  })
  Object.assign(window, {
    requestAnimationFrame(callback: (time: number) => void) {
      frames.set(++next, callback)
      return next
    },
    cancelAnimationFrame(id: number) { frames.delete(id) },
  })
  Object.assign(globalThis, { window, document, Path2D: class {} })
  t.after(() => {
    window.close()
    for (const key of ['window', 'document', 'Path2D']) Reflect.deleteProperty(globalThis, key)
  })
  return {
    document, window, frames, calls,
    tick(time: number) {
      const tasks = [...frames.values()]
      frames.clear()
      for (const callback of tasks) callback(time)
    },
  }
}

test('all three scenes can run to completion with WebGL unavailable', async t => {
  const { document, calls, tick, frames } = browser(t)
  const container = document.querySelector('main')!
  for (const [value, feature] of [['assembly', 'roundRect'], ['world', 'arc'], ['universe', 'ellipse']]) {
    calls.clear()
    const signal = new AbortController().signal
    const done = play({ container, value, signal })
    assert.equal(container.querySelectorAll('canvas').length, 1)
    tick(2000)
    tick(2000 + duration / 2)
    assert.equal(frames.size, 1)
    tick(2000 + duration)
    await done
    assert.ok(calls.has(feature))
    assert.ok(calls.has('fillText'))
    assert.equal(frames.size, 0)
  }
})

test('opening aims for visible controls without copying their contents or changing the workbench', async t => {
  const { window, document, tick } = browser(t)
  const container = document.querySelector('main')!
  container.id = 'flowx-splash'
  const root = document.createElement('div')
  root.id = 'flowx-root'
  root.innerHTML = `<div class="fx-shell-main"></div><span class="fx-nav-brand">Flowx</span>
    <button class="fx-nav-item" data-nav="apps"></button><button class="fx-open-settings"></button>
    <div class="fx-node"><input value="private"></div><div class="fx-node">offscreen</div>`
  document.body.append(root)
  const bounds = [[20,30,800,500], [220,30,600,500], [40,50,90,30], [120,94,32,40],
    [30,480,180,32], [400,230,120,80], [950,100,120,90]]
  for (const [i, el] of [root, ...root.children].entries()) {
    el.getBoundingClientRect = () => new window.DOMRect(...bounds[i])
  }
  const input = root.querySelector('input')!
  const before = root.outerHTML
  const layout = destinations(1600, 1000, root)
  assert.equal(layout.split, -400)
  assert.equal(layout.items.length, 4)
  assert.deepEqual(layout.items[3], { kind: 'node', x: 80, y: -20, width: 240, height: 160 })
  assert.equal(layout.items[1].kind, 'apps')
  assert.ok(!JSON.stringify(layout).includes('private'))
  const done = play({ container, value: 'assembly', signal: new AbortController().signal })
  tick(0)
  tick(duration / 2)
  tick(duration)
  await done
  assert.equal(root.outerHTML, before)
  assert.equal(root.querySelector('input'), input)
})

test('skipping releases frame callbacks and reduced motion only paints a still', async t => {
  const { window, frames, document } = browser(t)
  const container = document.querySelector('main')
  for (const matches of [false, true]) {
    Object.assign(window, { matchMedia: () => ({ matches }) })
    const controller = new AbortController()
    const done = play({ container, value: 'assembly', signal: controller.signal })
    assert.equal(frames.size, matches ? 0 : 1)
    controller.abort()
    await done
    assert.equal(frames.size, 0)
  }
})

test('the settings view stores the selection through the runtime and follows changes from other windows', async t => {
  const { document } = browser(t)
  let open: Function, onChange: Function | undefined
  let stored: string | undefined
  apply({
    shell: { registerSettings(id: string, _label: string, _icon: string, view: Function) {
      assert.equal(id, 'astra')
      open = view
    } },
    storage: {
      get: async () => stored,
      async set(key: string, value: string) { assert.equal(key, 'splash'); stored = value },
      onChange(fn: Function) { onChange = fn; return () => { onChange = undefined } },
    },
  })
  const { node, dispose } = open!()
  document.body.append(node)
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const selected = () => node.querySelector('[aria-pressed=true]')?.value
  await flush()
  assert.deepEqual([...node.querySelectorAll('.astra-choice')].map(button => button.value), ['assembly', 'world', 'universe'])
  assert.equal(selected(), 'assembly')
  node.querySelector('[value=world]').click()
  await flush()
  assert.equal(stored, 'world')
  assert.equal(selected(), 'world')
  stored = 'universe'
  onChange!('splash')
  await flush()
  assert.equal(selected(), 'universe')
  dispose()
  assert.equal(onChange, undefined)
})
