import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { apply } from '../client.js'

test('Apps refresh preserves selected project, focus and both scrollers and ignores stale results', async t => {
  const { window } = new JSDOM('<body></body>')
  t.after(() => window.close())
  const { document } = window
  function el(tag: string, className: string, text = '') {
    const element = document.createElement(tag)
    element.className = className
    element.textContent = text
    return element
  }
  function button(text: string, style: string, action: () => void) {
    const element = el('button', style, text)
    element.onclick = action
    return element
  }
  let render: Function
  apply({ provide(key: string, view: Function) { assert.equal(key, 'apps.view.telegram'); render = view } })
  const pending: any[] = []
  const data = { binding: '1', owner: '1', name: 'Test', projects: [{ id: 'a', name: 'Project A' }],
    groups: [{ id: '-1', name: 'Group 1' }, { id: '-2', name: 'Group 2' }] }
  const view = render!({ el, icon: () => el('img', ''), button, app: { label: '@test_bot' }, manage() {}, setAgentChat() {},
    post: (_app: any, _path: string, body: any, signal: AbortSignal) =>
      new Promise(resolve => pending.push({ body, signal, done: (result = data) => resolve({ ok: true, result }) })) })
  t.after(view.dispose)
  document.body.append(view.node)
  const tick = () => new Promise(resolve => setImmediate(resolve))
  assert.equal(pending[0].body.action, 'setup')
  pending.shift().done()
  await tick()
  const projects = document.querySelector('select')!
  const groups = document.querySelector('.tg-groups')!
  const refresh = [...document.querySelectorAll('button')].find(b => b.textContent === '刷新')!
  const remove = groups.querySelector('button')!
  projects.value = 'a'
  projects.dispatchEvent(new window.Event('change'))
  view.node.scrollTop = 85
  refresh.click()
  remove.focus()
  groups.scrollTop = 70
  view.node.scrollTop = 92
  pending.shift().done(structuredClone(data))
  await tick()
  assert.equal(groups.querySelector('button'), remove)
  assert.equal(document.activeElement, remove)
  assert.equal(view.node.scrollTop, 92)
  assert.equal(groups.scrollTop, 70)
  assert.equal(projects.value, 'a')
  refresh.click()
  view.dispose()
  const last = pending.shift()
  assert.ok(last.signal.aborted)
  last.done({ ...data, groups: [] })
  await tick()
  assert.equal(groups.childElementCount, 2)
  assert.equal(view.node.isConnected, false)
})
