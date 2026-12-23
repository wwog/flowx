import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const source = readFileSync(new URL('../src-tauri/src/desktop.js', import.meta.url), 'utf8')
  .replace('__FLOWX_ORIGIN__', 'http://localhost')
  .replace('__FLOWX_LABEL__', 'main')
  .replace('__FLOWX_PLUGINS__', '[]')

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
