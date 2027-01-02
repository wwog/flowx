/// <reference lib="dom" />
import { resolveObjectURL } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { installDom, mockEventSource, setupClient, withoutMapGroupBy } from './dom.ts'
import { z } from '@flowx/sdk'
import { connectionStore } from '../packages/apps/src/store.ts'
import { BASE_ENABLED, hostFor, type TestHost } from './host-helpers.ts'
import { waitFor, makeTempDir, sleep, writeConfirmation, writeGraph, writeLoopWorkflow, writeSteps } from './helpers.ts'

// The browser workbench is a plain JS module and intentionally has no d.ts.
// @ts-expect-error -- JS client plugin without declarations
import { apply as applyWorkbench } from '../plugins/ui-workbench/client.js'
// @ts-expect-error -- plain browser JS
import { createState } from '../plugins/ui-workbench/client.modules/model/state.js'
// @ts-expect-error -- plain browser JS
import { renderEditor } from '../plugins/ui-workbench/client.modules/views/editor.js'
// @ts-expect-error -- plain browser JS
import { refreshCatalogCards, refreshNodeSummaries } from '../plugins/ui-workbench/client.modules/views/node-card.js'
// @ts-expect-error -- plain browser JS
import { showToast } from '../plugins/ui-workbench/client.modules/ui/toast.js'
// @ts-expect-error -- plain browser JS
import { renderEditorPanel } from '../plugins/ui-workbench/client.modules/views/inspector.js'
// @ts-expect-error -- plain browser JS
import { refreshRuns } from '../plugins/ui-workbench/client.modules/actions/runs.js'
// @ts-expect-error -- plain browser JS
import { runWorkflow } from '../plugins/ui-workbench/client.modules/actions/workflows.js'
// @ts-expect-error -- plain browser JS
import { closeHistory, openHistory } from '../plugins/ui-workbench/client.modules/actions/history.js'
// @ts-expect-error -- plain browser JS
import { onInput, onChange } from '../plugins/ui-workbench/client.modules/events/forms.js'

function triggerSwitch(row: HTMLElement) {
  return row.parentElement!.querySelector<HTMLButtonElement>('[data-action="toggle-triggers"][role="switch"]')!
}

function modal() {
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog.fx-modal[open]')
  assert.equal(dialogs.length, 1)
  return dialogs[0]!
}

function answerModal(label: string) {
  const button = [...modal().querySelectorAll('button')].find(item => item.textContent === label)
  assert.ok(button, label)
  button.click()
}

function registerWorkbench(drafts = new Map<string, unknown>()) {
  let cleanup: (() => void) | undefined
  type Target = { definitionId: string; runId: string }
  type View = (props: { navigation: HTMLElement; target?: Target }) => { node: HTMLElement }
  let viewFactory: View | undefined
  ;(applyWorkbench as (ctx: any) => void)({
    storage: {
      async entries() { return [...drafts] },
      async set(key: string, value: unknown) { drafts.set(key, structuredClone(value)) },
      async delete(key: string) { drafts.delete(key) },
    },
    effect(fn: () => unknown) {
      const result = fn()
      if (typeof result === 'function') cleanup = result as () => void
    },
    slots: {
      register(name: string, factory: View) {
        if (name === 'main') viewFactory = factory
      },
    },
  })
  assert.ok(viewFactory, 'workbench registered a main view')
  const navigation = document.createElement('nav')
  document.body.append(navigation)
  return {
    drafts, navigation, mount: (target?: Target) => viewFactory!({ navigation, target }).node,
    dispose: () => { cleanup?.(); navigation.remove() },
  }
}

test('unloading a workbench during its lazy import prevents late mounts', async t => {
  const restore = installDom(undefined, true)
  t.after(restore)
  const workbench = registerWorkbench()
  const editor = workbench.mount()
  document.body.appendChild(editor)
  workbench.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(editor.childElementCount, 0)
  assert.equal(workbench.navigation.childElementCount, 0)
})

function mountWorkbench(t: TestContext, host: TestHost, drafts?: Map<string, unknown>) {
  const restoreDom = installDom(undefined, true)
  const domWindow = globalThis.window as unknown as Window & typeof globalThis
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    const url =
      typeof input === 'string' && input.startsWith('/') ? `${host.base}${input}` : input
    return originalFetch(url, init)
  }) as typeof fetch
  domWindow.fetch = globalThis.fetch

  const workbench = registerWorkbench(drafts)
  const root = workbench.mount()
  document.body.appendChild(root)
  t.after(() => {
    workbench.dispose()
    root.remove()
    globalThis.fetch = originalFetch
    restoreDom()
  })

  const row = (id: string) => workbench.navigation.querySelector<HTMLElement>(`[data-workflow-id="${id}"]`)!
  const rightClick = (id: string, clientX = 100, clientY = 150) => {
    const event = new domWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY })
    row(id).querySelector('.fx-workflow-name')!.dispatchEvent(event)
    assert.ok(event.defaultPrevented)
  }
  const choose = (id: string, action: string) => {
    rightClick(id)
    workbench.navigation.querySelector<HTMLButtonElement>(`.fx-workflow-menu [data-action="${action}"]`)!.click()
  }
  const rename = (id: string) => {
    choose(id, 'rename-workflow')
    const input = row(id).parentElement!.querySelector<HTMLInputElement>('[data-workflow-title]')!
    assert.equal(document.activeElement, input)
    return input
  }
  return { domWindow, workbench, root, row, rightClick, choose, rename }
}

test('returning to the workflow tab picks up Agent creations without replacing the selected editor', async (t) => {
  const mount = setupClient(t, { visual: true })
  const sources = mockEventSource(t)
  let tick!: () => void
  t.mock.method(window, 'setInterval', (callback: () => void, ms: number) => {
    if (ms === 2000) tick = callback
    return 1
  })
  let requests = 0
  const workflows = ['first', 'second', 'chengdu-weather'].map(id => ({ id, graph: { nodes: [], edges: [] } }))
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('/api/runs?')) requests++
    return Response.json(url === '/api/workflows' ? { workflows } : url.startsWith('/api/runs?')
      ? { runs: [], overview: workflows.map(({ id }) => ({ id, triggersEnabled: true })) } : {})
  })
  await mount(['ui-shell', 'ui-workbench'])
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const row = await waitFor(() => find('[data-workflow-id="second"]'), 'workflow tree')
  assert.ok(find('[data-workflow-id="first"][aria-current]'), 'a former example ID has no priority')
  const tree = find('.fx-workflow-tree')
  assert.match(document.title, /^工作流 · /)
  assert.equal(find('main h1').textContent, '工作流编辑器')
  assert.ok(find('aside[aria-label="工作台侧栏"] .fx-nav-resizer'))
  find('.fx-skip-main').click()
  assert.equal(document.activeElement, find('main'))
  assert.equal(window.getComputedStyle(tree).overflowY, 'auto')
  assert.equal(find('.fx-nav-list').contains(tree), false)
  row.click()
  await waitFor(() => find('[data-workflow-id="second"][aria-current]'), 'selected workflow')
  const editor = find('.fx-main')
  const title = find('.fx-workflow-title')
  assert.equal(window.getComputedStyle(title).display, 'none')
  assert.equal(find('.fx-editor .fx-topbar'), null)
  find('[data-nav="plugins"]').click()
  assert.ok(find('[data-nav="plugins"].active'))
  assert.equal(tree.isConnected, false)
  assert.equal(find('.fx-workflow-tree'), null)
  assert.equal(find('.fx-shell-main .fx-editor'), null)
  assert.match(document.title, /^插件 · /)
  const before = requests
  tick()
  tick()
  sources.find(source => source.url === '/api/events')!.emit('run-event', {})
  await sleep(150)
  assert.equal(requests, before, 'neither a timer nor SSE should poll an idle, detached editor')
  workflows.push({ id: 'daily-weather', graph: { nodes: [], edges: [] } })
  find('[data-nav="main"]').click()
  const added = await waitFor(() => find('[data-workflow-id="daily-weather"]'), 'new workflow on return', 1000)
  assert.equal(find('.fx-workflow-tree'), tree)
  assert.equal(requests, before + 1, 'refresh exactly once on reattachment')
  assert.match(document.title, /^工作流 · /)
  assert.ok(find('[data-nav="main"].active'))
  assert.ok(find('.fx-shell-main .fx-editor'))
  assert.ok(find('[data-workflow-id="second"][aria-current]'))
  assert.equal(find('.fx-main'), editor)
  assert.equal(find('.fx-workflow-title'), title)
  assert.equal(title.textContent, 'second')
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  tick()
  assert.equal(requests, before + 1)
  Reflect.deleteProperty(document, 'hidden')
  document.dispatchEvent(new window.Event('visibilitychange'))
  await waitFor(() => requests === before + 2, 'catch up when the document becomes visible')
  added.click()
  assert.ok(find('[data-workflow-id="daily-weather"][aria-current]'))
})

test('desktop canvas gives the first 50px of empty space to window dragging and keeps nodes interactive', async t => {
  const mount = setupClient(t, { visual: true })
  const calls: string[] = []
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async startDragging() { calls.push('drag') },
    async toggleMaximize() { calls.push('maximize') },
  } })
  const graph = { nodes: [{ id: 'task', type: 'delay', config: {} }], edges: [] }
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url === '/api/workflows' ? { workflows: [{ id: 'demo', graph }] } : {}))
  await mount(['ui-shell', 'ui-workbench'])
  const canvas = await waitFor(() => document.querySelector<HTMLElement>('.fx-canvas:has(.fx-node)'))
  const world = canvas.querySelector<HTMLElement>('.fx-world')!
  assert.equal(window.getComputedStyle(canvas).cursor, 'default')
  assert.equal(window.getComputedStyle(canvas.querySelector('.fx-node')!).cursor, 'grab')
  const press = (target: Element, clientY: number, detail = 1) => {
    const init = { bubbles: true, cancelable: true, clientY, detail }
    const down = target.dispatchEvent(new window.MouseEvent('pointerdown', init))
    if (down) target.dispatchEvent(new window.MouseEvent('mousedown', init))
    const panning = canvas.classList.contains('panning')
    target.dispatchEvent(new window.MouseEvent('pointerup', init))
    return panning
  }
  assert.equal(press(canvas, 49), false)
  assert.equal(press(world, 5, 2), false)
  assert.equal(press(canvas, 50), true)
  assert.equal(press(canvas.querySelector('.fx-node')!, 20), false)
  assert.ok(canvas.querySelector('.fx-node.selected'))
  assert.deepEqual(calls, ['drag', 'maximize'])
})

test('compact workflow creation keeps the sidebar open and selects the new row name', async t => {
  const mount = setupClient(t, { visual: true })
  const compact = Object.assign(new window.EventTarget(), { matches: true })
  Object.assign(window, { matchMedia: () => compact })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/nodes') return Response.json({ nodes: [{ name: 'delay' }] })
    if (url.endsWith('/graph')) {
      const { title, nodes, edges } = JSON.parse(String(init.body))
      return Response.json({ workflow: { id: 'new', title, graph: { nodes, edges } } })
    }
    return Response.json({})
  })
  await mount(['ui-shell', 'ui-workbench'])
  const add = await waitFor(() => document.querySelector<HTMLButtonElement>('[data-action="new-workflow"]:enabled'))
  document.querySelector<HTMLElement>('.fx-nav-toggle')!.click()
  add.click()
  const input = await waitFor(() => document.querySelector<HTMLInputElement>('.fx-workflow-item [data-workflow-title]'))
  assert.equal(document.querySelector('.fx-shell-nav')!.getAttribute('data-sidebar'), 'open')
  assert.equal(document.activeElement, input)
  assert.deepEqual([input.selectionStart, input.selectionEnd], [0, input.value.length])
  input.value = '早报'
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  assert.equal(document.querySelector('.fx-workflow-title')!.textContent, '早报')
  assert.equal(document.querySelector('.fx-editor input[data-workflow-title]'), null)
  assert.equal(document.activeElement?.getAttribute('data-workflow-id'), 'new')
  await sleep(0)
})

test('a live Agent edit replaces a manual draft with the scheduled revision without reopening the workbench', async t => {
  const host = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'], workflowDir: makeTempDir() })
  const { definitions } = host.host.ctx
  const sources = mockEventSource(t)
  const { root, row, domWindow, workbench, rename } = mountWorkbench(t, host)
  const changed = () => sources[0].emit('workflows-changed', {})
  await waitFor(() => root.textContent?.includes('还没有工作流'))
  const id = 'weather'
  const step = { id: 'message', type: 'delay', config: { durationMs: 1 } }
  definitions.saveGraph({ id, title: '早报（调试中）', nodes: [step], edges: [] })
  changed()
  const original = await waitFor(() => row(id), 'created by Agent', 1000)
  assert.match(original.textContent, /调试中.*手动/)
  const title = root.querySelector('.fx-workflow-title')!
  const tree = workbench.navigation.querySelector<HTMLElement>('.fx-workflow-tree')!
  tree.scrollTop = 125
  const card = root.querySelector<HTMLElement>('[data-node-id="message"]')!
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true }))
  const graph = {
    id, title: '微信天气早报',
    nodes: [{ id: 'daily', type: 'trigger.schedule', config: { cron: '0 9 * * *', timezone: 'Asia/Shanghai' } }, step],
    edges: [{ id: 'start', from: 'daily', to: 'message' }],
  }
  definitions.saveGraph(graph, { disableTriggers: true })
  changed()
  await waitFor(() => row(id).textContent.includes('已停用'), 'new scheduled graph', 1000)
  assert.equal(row(id), original)
  assert.equal(tree.scrollTop, 125)
  assert.equal(title.textContent, graph.title)
  assert.equal(root.querySelector('.fx-workflow-title'), title)
  assert.ok(root.querySelector('[data-node-id="daily"]'))
  assert.ok(root.querySelector('[data-node-id="message"].selected'))
  const toggle = triggerSwitch(original)
  definitions.setTriggersEnabled(id, true)
  changed()
  await waitFor(() => original.querySelector('time'), 'next run', 1000)
  assert.equal(triggerSwitch(original), toggle)
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.match(original.textContent, /微信天气早报.*已启用.*下次/)
  toggle.click()
  await waitFor(() => !definitions.triggersEnabled(id), 'switch used the new revision', 1000)
  await waitFor(() => toggle.getAttribute('aria-checked') === 'false')

  const input = rename(id)
  input.value = '本地编辑'
  definitions.saveGraph({ id: 'another', nodes: [], edges: [] })
  definitions.setDisplayTitle(id, '另一窗口改名')
  changed()
  await waitFor(() => row('another'), 'concurrent addition')
  assert.equal(input.value, '本地编辑')
  assert.equal(document.activeElement, input)
  assert.equal(row(id), original)
  assert.equal(tree.scrollTop, 125)
  input.value = graph.title
  input.blur()
  sources[0].emit('hello', {})
  await waitFor(() => title.textContent === '另一窗口改名', 'reconnect catches a missed rename', 1000)
  assert.equal(root.querySelector('.fx-workflow-title'), title)
})

test('a remote revision never replaces a local unsaved edit, even while a graph request is in flight', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'local', ['delay', { durationMs: 1 }])
  const host = await hostFor(t, { workflowDir })
  const sources = mockEventSource(t)
  const { root, domWindow } = mountWorkbench(t, host)
  const card = await waitFor(() => root.querySelector<HTMLElement>('[data-node-id="step1"]'))
  host.host.ctx.definitions.saveGraph({ id: 'local', nodes: [], edges: [] })
  const request = globalThis.fetch
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const response = await request(url, init)
    if (url === '/api/workflows/local') {
      started.resolve()
      await release.promise
    }
    return response
  })
  sources[0].emit('workflows-changed', {})
  await started.promise
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true }))
  const field = root.querySelector<HTMLInputElement>('[data-config-key="durationMs"]')!
  field.value = '50'
  field.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  await waitFor(() => root.querySelector('[data-action="save-draft-copy"]'))
  release.resolve()
  sources[0].emit('workflows-changed', {})
  await sleep(250)
  assert.equal(root.querySelector('[data-config-key="durationMs"]'), field)
  assert.equal(field.value, '50')
  assert.ok(root.querySelector('[data-action="save-draft-copy"]'))
})

test('reconnecting an app keeps every recovered workflow marked until individually enabled', async t => {
  const workflowDir = makeTempDir('reconnect-editor-')
  writeSteps(workflowDir, 'first', ['delay', { durationMs: 1 }])
  for (const id of ['daily', 'weekly']) {
    writeSteps(workflowDir, id, ['trigger.schedule', { cron: '0 9 29 2 *' }], ['jira.projects'])
  }
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-workbench', 'flowx-apps', 'flowx-app-jira'],
    plugins: { 'flowx-app-jira': { allowToken: true } } })
  const { definitions } = host.host.ctx
  for (const id of ['daily', 'weekly']) definitions.setDisplayTitle(id, '项目进度')
  const mount = setupClient(t, { visual: true })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://jira.example.org/rest/api/2/myself') return Response.json({ displayName: 'Test' })
    return network(url.startsWith('/') ? host.base + url : url, init)
  })
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  assert.ok((await host.url('/api/apps/jira/bind', { ...post, body: { token: 'test-token', url: 'https://jira.example.org' } })).ok)
  for (const id of ['daily', 'weekly']) definitions.setTriggersEnabled(id, true)
  assert.ok((await host.url('/api/apps/jira/disconnect', post)).ok)
  await mount(['ui-shell', 'ui-workbench', 'ui-projects', 'flowx-apps'])
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  await waitFor(() => find('[data-workflow-id="daily"][aria-current]'), 'another canvas selected')
  const status = (id: string) => find(`.fx-workflow-tree [data-workflow-id="${id}"] .fx-workflow-status`)?.textContent
  assert.match(status('daily')!, /编译错误/)
  assert.doesNotMatch(status('daily')!, /待手动开启/)
  find('[data-nav=apps]').click()
  const connect = await waitFor(() => find('[aria-label="＋ 连接 Jira"]'), 'Jira connect')
  connect.click()
  ;(find('dialog input[type=url]') as HTMLInputElement).value = 'https://jira.example.org'
  ;(find('dialog input[type=password]') as HTMLInputElement).value = 'test-token'
  find('dialog button[type=submit]').click()
  const reminder = await waitFor(() => find('dialog.fx-modal[open]'), 'manual enable reminder')
  assert.match(reminder.textContent, /手动开启.*Jira.*2 个工作流/)
  assert.deepEqual([...reminder.querySelectorAll('li button')].map(b => b.textContent), ['项目进度 · daily', '项目进度 · weekly'])
  find('dialog [data-workflow-id=weekly]').click()
  await waitFor(() => find('[data-nav=main].active') && find('.fx-workflow-tree [data-workflow-id=weekly][aria-current]'),
    'jump to the chosen workflow')
  await waitFor(() => find('[data-action=toggle-triggers][data-id=weekly][aria-checked=false]:enabled'), 'manual switch ready')
  assert.equal(find('dialog.fx-modal'), null)
  assert.equal(definitions.triggersEnabled('weekly'), false)
  await waitFor(() => status('daily') === '待手动开启' && status('weekly') === '待手动开启', 'both sidebar reminders')
  find('[data-action=toggle-triggers][data-id=weekly]').click()
  await waitFor(() => status('weekly')?.startsWith('已启用'), 'user enabled one workflow')
  assert.equal(definitions.triggersEnabled('weekly'), true)
  assert.equal(status('daily'), '待手动开启')
  find('[data-action=toggle-triggers][data-id=weekly]').click()
  await waitFor(() => status('weekly') === '已停用', 'manually disabled workflow has a normal status')
  find('[data-nav=apps]').click()
  find('[data-nav=main]').click()
  find('.fx-workflow-tree [data-workflow-id=daily]').click()
  await waitFor(() => find('[data-workflow-id=daily][aria-current]'), 'open remaining workflow from the sidebar')
  assert.equal(status('daily'), '待手动开启')
  assert.equal(status('weekly'), '已停用')
  assert.equal(definitions.triggersEnabled('daily'), false)
  find('[data-action=toggle-triggers][data-id=daily]').click()
  await waitFor(() => status('daily')?.startsWith('已启用'), 'last reminder cleared')
  assert.equal(find('.fx-workflow-tree .is-pending-enable'), null)
  assert.equal(find('dialog.fx-modal'), null)
})

test('workflow switches target their own row and keep the selected canvas, scroll and focus', async t => {
  const workflowDir = makeTempDir('ui-row-switch-')
  writeSteps(workflowDir, 'alpha', ['delay', { durationMs: 1 }])
  for (const id of ['beta', 'invalid']) {
    writeSteps(workflowDir, id, ['trigger.schedule', { cron: '0 9 * * *' }], ['delay', { durationMs: id === 'invalid' ? -1 : 1 }])
  }
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  definitions.setTriggersEnabled('invalid', false)
  const { root, row } = mountWorkbench(t, host)
  await waitFor(() => row('alpha')?.hasAttribute('aria-current'), 'manual workflow selected')
  const title = root.querySelector('.fx-workflow-title')!
  assert.ok(title.hasAttribute('data-scroll-title'))
  assert.ok(row('beta').querySelector('.fx-workflow-name[data-scroll-title] bdi'))
  assert.ok(!row('beta').hasAttribute('title'))
  assert.equal(root.querySelector('[data-action="toggle-triggers"]'), null)
  assert.equal(triggerSwitch(row('alpha')), null)
  assert.ok(triggerSwitch(row('invalid')).disabled)
  for (const [action, label] of [['toggle-runpanel', '历史'], ['run', '触发']]) {
    const button = root.querySelector<HTMLButtonElement>(`.fx-zoom-bar [data-action="${action}"]`)!
    assert.equal(button.getAttribute('aria-label'), label)
    assert.equal(button.hasAttribute('title'), false)
    assert.ok(button.hasAttribute('data-tooltip'))
    assert.ok(button.querySelector('svg'))
  }
  const tree = row('beta').closest<HTMLElement>('.fx-workflow-tree')!
  const toggle = triggerSwitch(row('beta'))
  assert.match(toggle.getAttribute('aria-label')!, /beta/)
  toggle.focus()
  for (const enabled of [false, true]) {
    tree.scrollTop = 120
    toggle.click()
    tree.scrollTop = 180
    await waitFor(() => toggle.getAttribute('aria-checked') === String(enabled), 'switch saved')
    assert.equal(definitions.triggersEnabled('beta'), enabled)
    assert.equal(triggerSwitch(row('beta')), toggle)
    assert.equal(document.activeElement, toggle)
    assert.equal(tree.scrollTop, 180)
    assert.ok(row('alpha').hasAttribute('aria-current'))
    assert.equal(root.querySelector('.fx-workflow-title'), title)
  }
})

test('the recovery menu enables only the chosen schedule without navigating or replacing the canvas', async t => {
  const workflowDir = makeTempDir('ui-enable-recovered-')
  const ids = ['alpha', 'beta', 'stale', 'blocked']
  for (const id of ids) {
    writeSteps(workflowDir, id, ['trigger.schedule', { cron: '0 9 29 2 *' }], ['delay', { durationMs: 1 }])
  }
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'] })
  const { ctx } = host.host
  const { definitions } = ctx
  const plugin = { kind: 'plugin', name: 'flowx-node-delay' } as const
  for (const id of ids) definitions.pauseTriggers(id, plugin)
  ctx.workflows.takeReadyWorkflows(plugin)
  const { root, row, rightClick, workbench } = mountWorkbench(t, host)
  const action = () => workbench.navigation.querySelector<HTMLButtonElement>('[data-action=enable-workflow]')
  const toggle = () => triggerSwitch(row('alpha'))
  await waitFor(() => row('alpha')?.hasAttribute('aria-current') && row('beta')?.querySelector('.is-pending-enable'), 'ready')
  const title = root.querySelector('.fx-workflow-title')
  const card = root.querySelector('.fx-node[data-node-id=step2]')
  for (const id of ['beta', 'alpha']) {
    rightClick(id)
    assert.equal(action()!.textContent, '开启')
    assert.equal(action()!.nextElementSibling?.textContent, '保持停用')
    action()!.click()
    await waitFor(() => row(id).textContent.includes('已启用') && row(id).querySelector('time'), 'next run after enabling')
    assert.ok(definitions.triggersEnabled(id))
    assert.equal(definitions.triggerPauses().has(id), false)
    assert.ok(row('alpha').hasAttribute('aria-current'))
    assert.equal(root.querySelector('.fx-workflow-title'), title)
    assert.equal(root.querySelector('.fx-node[data-node-id=step2]'), card)
    assert.equal(toggle().getAttribute('aria-checked'), String(id === 'alpha'))
    assert.equal(toggle().disabled, false)
    if (id === 'beta') assert.ok(row('alpha').querySelector('.is-pending-enable'))
    rightClick(id)
    assert.equal(action(), null)
  }
  assert.deepEqual(await ctx.workflows.list(), [])
  rightClick('stale')
  definitions.setTriggersEnabled('stale', false)
  action()!.click()
  await waitFor(() => row('stale').textContent.includes('已停用'), 'another window kept the workflow off')
  assert.equal(definitions.triggersEnabled('stale'), false)
  assert.match(root.querySelector('.fx-toast.error')!.textContent, /自动触发状态已变化/)
  rightClick('blocked')
  ctx.nodes.setPluginState(plugin.name, 'disabled', ['delay'])
  action()!.click()
  await waitFor(() => row('blocked').querySelector('.fx-workflow-warning'), 'dependency lost while menu was open')
  assert.equal(definitions.triggersEnabled('blocked'), false)
  assert.match(root.querySelector('.fx-toast.error')!.textContent, /无法开启定时触发.*已停用/)
})

test('keeping a recovered workflow disabled only clears the chosen reminder and never enables it', async t => {
  const workflowDir = makeTempDir('ui-keep-disabled-')
  for (const id of ['alpha', 'beta', 'invalid', 'off', 'on', 'remote', 'stale']) {
    writeSteps(workflowDir, id, ['trigger.schedule', { cron: '0 9 * * *' }], ['delay', { durationMs: id === 'invalid' ? -1 : 1 }])
  }
  const host = await hostFor(t, { workflowDir })
  const { ctx } = host.host
  const { definitions } = ctx
  const plugin = { kind: 'plugin', name: 'flowx-node-delay' } as const
  for (const id of ['alpha', 'beta', 'invalid', 'remote', 'stale']) definitions.pauseTriggers(id, plugin)
  definitions.setTriggersEnabled('off', false)
  ctx.workflows.takeReadyWorkflows(plugin)
  const enabled: string[] = []
  ctx.on('flowx/triggers-enabled', (id: string) => enabled.push(id))
  const { root, row, rightClick, workbench } = mountWorkbench(t, host)
  const action = () => workbench.navigation.querySelector<HTMLButtonElement>('[data-action=keep-disabled]')
  const marked = (id: string) => row(id)?.querySelector('.is-pending-enable')
  await waitFor(() => marked('alpha') && marked('beta'), 'recovered workflows')
  const title = root.querySelector('.fx-workflow-title')
  for (const id of ['on', 'off', 'invalid']) {
    rightClick(id)
    assert.equal(action(), null)
    assert.equal(workbench.navigation.querySelector('[data-action=enable-workflow]'), null)
  }
  for (const id of ['beta', 'alpha']) {
    rightClick(id)
    assert.equal(action()!.textContent, '保持停用')
    action()!.click()
    await waitFor(() => row(id).textContent.includes('已停用'), 'kept off')
    assert.equal(marked(id), null)
    assert.equal(definitions.triggersEnabled(id), false)
    assert.equal(definitions.triggerPauses().has(id), false)
    assert.ok(row('alpha').hasAttribute('aria-current'))
    assert.equal(root.querySelector('.fx-workflow-title'), title)
    assert.equal(triggerSwitch(row(id)).getAttribute('aria-checked'), 'false')
    if (id === 'beta') assert.ok(marked('alpha'))
    rightClick(id)
    assert.equal(action(), null)
  }
  assert.deepEqual(enabled, [])
  assert.deepEqual(ctx.workflows.takeReadyWorkflows(plugin), [])
  rightClick('stale')
  definitions.setTriggersEnabled('stale', true)
  action()!.click()
  await waitFor(() => root.querySelector('.fx-toast.error')?.textContent.includes('自动触发状态已变化'), 'stale menu rejected')
  assert.equal(definitions.triggersEnabled('stale'), true)
  await waitFor(() => row('stale').textContent.includes('已启用'), 'latest switch state')
  assert.ok(marked('remote'))
  definitions.setTriggersEnabled('remote', false)
  await waitFor(() => row('remote').textContent.includes('已停用'), 'another window kept a workflow disabled')
})

test('the workbench shows deferred reminders on startup and after the final error is saved', async t => {
  const workflowDir = makeTempDir('recovery-checks-')
  for (const id of ['invalid', 'ready', 'manualOff']) {
    writeSteps(workflowDir, id, ['trigger.schedule', { cron: '0 9 * * *' }],
      ['delay', { durationMs: id === 'invalid' ? -1 : 0 }])
  }
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-workbench'] })
  const { definitions } = host.host.ctx
  for (const id of ['invalid', 'ready']) definitions.pauseTriggers(id, { kind: 'plugin', name: 'flowx-node-delay' })
  definitions.setTriggersEnabled('manualOff', false)
  const mount = setupClient(t, { visual: true })
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (path: string, init?: RequestInit) => network(host.base + path, init))
  await mount(['ui-shell', 'ui-workbench'])
  const listed = () => [...document.querySelectorAll<HTMLElement>('.fx-workflow-recovery button')].map(b => b.dataset.workflowId)
  const marked = () => [...document.querySelectorAll<HTMLElement>('.fx-workflow-row')]
    .filter(row => row.querySelector('.is-pending-enable')).map(row => row.dataset.workflowId)
  await waitFor(() => listed().length, 'ready workflow after restart')
  assert.deepEqual(listed(), ['ready'])
  answerModal('关闭')
  assert.deepEqual(marked(), ['ready'])
  const card = document.querySelector('.fx-node.invalid[data-node-id=step2]')!
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
  const input = document.querySelector<HTMLInputElement>('[data-config-key=durationMs]')!
  input.value = '50'
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  await waitFor(() => listed().length, 'fixed workflow after autosave')
  assert.deepEqual(listed(), ['invalid'])
  answerModal('关闭')
  assert.deepEqual(marked(), ['invalid', 'ready'])
  for (const id of ['invalid', 'ready', 'manualOff']) assert.equal(definitions.triggersEnabled(id), false)
})

test('polling discovers new workflows without changing the target of an open deletion dialog', async t => {
  const host = await hostFor(t, { workflowDir: makeTempDir('ui-discover-') })
  const { root, row, choose } = mountWorkbench(t, host)
  assert.equal(root.querySelector('.fx-sidebar'), null)
  await waitFor(() => root.textContent?.includes('还没有工作流'), 'empty workbench')
  assert.equal(root.querySelector('.fx-sidebar'), null)
  const create = (id: string) => host.host.ctx.definitions.saveGraph({ id, nodes: [], edges: [] })
  create('first')
  await waitFor(() => row('first')?.hasAttribute('aria-current'), 'first canvas')
  const editor = root.querySelector('.fx-main')
  choose('first', 'delete-workflow')
  const dialog = modal()
  create('second')
  await waitFor(() => row('second'), 'added canvas')
  assert.equal(root.querySelector('.fx-main'), editor)
  assert.ok(row('first').hasAttribute('aria-current'))
  assert.equal(document.querySelectorAll('[data-workflow-id]').length, 2)
  assert.equal(modal(), dialog)
  answerModal('确认删除')
  await waitFor(() => !row('first'), 'original target deleted')
  assert.ok(row('second').hasAttribute('aria-current'))
  assert.equal(host.host.ctx.definitions.get('first'), undefined)
  assert.ok(host.host.ctx.definitions.get('second'))
})

test('history dialog pages and filters the selected workflow independently of the recent list', async (t) => {
  const workflowDir = makeTempDir('ui-run-picker-')
  writeSteps(workflowDir, 'history', ['delay', { durationMs: 1 }])
  const host = await hostFor(t, { workflowDir })
  const { definitions, runStore } = host.host.ctx
  const revision = definitions.get('history')!.revision
  const workflowInstanceId = definitions.instanceId('history')!
  for (let i = 0; i < 13; i++) {
    const trigger = i < 2 ? { type: 'manual' } : { type: 'schedule', triggerId: 'daily' }
    runStore.append(i === 0 ? 'old-history-0' : `history-${i}`, [
      { type: 'run/created', data: { definitionId: 'history', workflowInstanceId, revision, trigger } },
      i === 0 ? { type: 'run/failed', data: { error: { message: 'old failure' } } }
        : { type: 'run/completed', data: { output: 'sample output' } },
    ])
  }
  const { root, domWindow } = mountWorkbench(t, host)
  const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
  const browse = () => button('[data-action="browse-runs"]').click()
  const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.fx-run-result')]
  const next = () => button('[aria-label="下一页"]')
  const previous = () => button('[aria-label="上一页"]')
  const page = () => root.querySelector<HTMLInputElement>('[aria-label="页码"]')!
  await waitFor(() => button('[data-action="toggle-runpanel"]:enabled'), 'editor ready')
  button('[data-action="toggle-runpanel"]').click()
  await waitFor(() => root.querySelectorAll('.fx-run-row').length === 5, 'limited recent list')
  assert.match(root.querySelector('.fx-run-body')!.textContent!, /sample output/)
  browse()
  await waitFor(() => rows().length === 10, 'first page')
  const first = rows().map((row) => row.dataset.runId)
  assert.equal(root.querySelector('.fx-run-picker select, [data-run-panel]'), null)
  assert.equal(previous().disabled, true)
  assert.match(root.querySelector('.fx-run-pages')!.textContent!, /共 13 条记录/)
  next().click()
  await waitFor(() => rows().length === 3, 'second page')
  assert.equal(next().disabled, true)
  assert.ok(rows().every((row) => !first.includes(row.dataset.runId)))
  button('[data-filter="trigger"][value="manual"]').click()
  await waitFor(() => rows().length === 2, 'manual runs across pages')
  assert.equal(page().value, '1')
  button('[data-filter="status"][value="completed"]').click()
  await waitFor(() => rows().length === 1, 'combined filters')
  assert.equal(rows()[0]!.dataset.runId, 'history-1')
  const search = root.querySelector<HTMLInputElement>('.fx-run-picker input[type="search"]')!
  search.value = 'HISTORY-0'
  search.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
  await waitFor(() => root.querySelector('.fx-run-message')?.textContent?.includes('没有符合'), 'no matches')
  button('[data-filter="status"][value="failed"]').click()
  await waitFor(() => rows()[0]?.dataset.runId === 'old-history-0', 'matching run ID')
  rows()[0]!.click()
  await waitFor(() => root.querySelector('.fx-history-topbar .failed'), 'selected older run')
  assert.equal(root.querySelector('.fx-run-picker'), null)
  browse()
  await waitFor(() => rows()[0]?.getAttribute('aria-current') === 'true', 'reopen at selection')
  assert.equal(rows().length, 1)
  // A background refresh replaces the canvas but must leave this dialog alone.
  const dialog = root.querySelector('dialog')!
  const topbar = root.querySelector('.fx-history-topbar')!
  button('[data-action="refresh-history"]').click()
  await waitFor(() => !topbar.isConnected, 'refreshed canvas')
  assert.equal(root.querySelector('dialog'), dialog)
  assert.equal(dialog.querySelector('input')?.value, 'HISTORY-0')
  assert.equal(document.activeElement, dialog.querySelector('input'))

  button('.fx-run-search .fx-btn-ghost').click()
  await waitFor(() => rows().length === 10, 'reset all filters')
  page().value = '2'
  page().dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  await waitFor(() => rows().length === 3, 'jump to page')
  previous().click()
  await waitFor(() => rows().length === 10, 'previous page')
  root.querySelector('dialog')!.dispatchEvent(new domWindow.Event('cancel'))
  assert.equal(root.querySelector('dialog'), null)
  assert.equal(button('[data-action="browse-runs"]').dataset.runId, 'old-history-0')
  assert.equal(document.activeElement, button('[data-action="browse-runs"]'))
})

test('history queries can retry and a slow response cannot overwrite a newer filter', async (t) => {
  const workflowDir = makeTempDir('ui-history-query-')
  writeSteps(workflowDir, 'empty', ['delay', { durationMs: 1 }])
  const host = await hostFor(t, { workflowDir })
  const { root } = mountWorkbench(t, host)
  const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
  await waitFor(() => button('[data-action="toggle-runpanel"]:enabled'), 'editor ready')
  const fetch = globalThis.fetch
  let release!: (response: Response) => void
  const slow = new Promise<Response>((resolve) => { release = resolve })
  let calls = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/runs?') && !String(url).includes('overview=1')) {
      calls++
      if (calls === 1) return slow
      if (calls === 2) return Response.json({ error: { message: 'offline' } }, { status: 503 })
    }
    return fetch(url, init)
  }
  button('[data-action="toggle-runpanel"]').click()
  button('[data-action="browse-runs"]').click()
  button('[data-filter="trigger"][value="manual"]').click()
  await waitFor(() => root.querySelector('dialog [role="alert"]')?.textContent?.includes('offline'), 'query error')
  button('dialog [role="alert"] button').click()
  await waitFor(() => root.querySelector('.fx-run-message')?.textContent?.includes('没有符合'), 'retried filter')
  release(Response.json({ total: 1, runs: [{ runId: 'stale', status: 'completed' }] }))
  await sleep(0)
  assert.equal(root.querySelector('.fx-run-result'), null)
  button('[aria-label="关闭查询"]').click()
  assert.equal(root.querySelector('dialog'), null)
  assert.ok(button('[data-action="toggle-runpanel"]'))
})

test('live runs open at 100% even for wide graphs, while replay fits the whole graph', async t => {
  t.after(installDom('<!doctype html><main></main>', true))
  const rootEl = document.querySelector('main')!
  const state = createState()
  const nodes = [0, 1600].map(x => ({ id: String(x), type: 'delay', position: { x, y: 100 }, config: {} }))
  Object.assign(state.history, { open: true, workflow: { graph: { nodes, edges: [] } } })
  async function render(status: string, firstLoad: boolean) {
    state.history.run = { status }
    state.fitPending = firstLoad
    renderEditor({ state, rootEl })
    Object.defineProperties(rootEl.querySelector('[data-canvas]')!, {
      clientWidth: { value: 600 }, clientHeight: { value: 500 },
    })
    await new Promise(requestAnimationFrame)
    assert.deepEqual([...rootEl.querySelectorAll('.fx-zoom-bar button')].map(button => button.getAttribute('data-action')), ['fit'])
    return state.zoom
  }
  for (const status of ['running', 'waiting']) {
    state.zoom = 0.7
    assert.equal(await render(status, true), 1)
    assert.match(rootEl.querySelector<HTMLElement>('[data-world]')!.style.transform, /scale\(1\)$/)
    state.zoom = 1.25
    assert.equal(await render(status, false), 1.25)
  }
  assert.equal(await render('completed', true), 0.35)
})

test('live canvas pans only for a new obscured call and keeps the zoom and inspector selection', async (t) => {
  t.after(installDom('<!doctype html><main></main>', true))
  const rootEl = document.querySelector('main')!
  const state = createState()
  const hist = state.history
  const nodes = ['first', 'second'].map((id) => ({ id, type: 'delay', config: {} }))
  Object.assign(state, { zoom: 1.5, panX: 20, panY: 10, fitPending: false })
  Object.assign(hist, { open: true, run: { status: 'running' }, workflow: { graph: { nodes, edges: [] } } })
  const DOMRect = (window as Window & typeof globalThis).DOMRect
  const view = new DOMRect(250, 60, 600, 500)
  const toolbar = new DOMRect(270, 500, 150, 40)
  const pan = () => [state.panX, state.panY]
  // jsdom has no layout. Supply screen-space measurements after mounting
  // but before the frame that also draws the edges.
  async function render(callIndex: number, rect: DOMRect) {
    const graphNodeId = callIndex === 1 ? 'first' : 'second'
    const step = { callIndex, graphNodeId, index: 0, status: hist.run.status, nodeType: 'delay', loops: [] }
    hist.steps = [step]
    hist.byNode = new Map([[graphNodeId, hist.steps]])
    hist.revealedCount = 1
    renderEditor({ state, rootEl })
    rootEl.querySelector('[data-canvas]')!.getBoundingClientRect = () => view
    rootEl.querySelector('.fx-zoom-bar')!.getBoundingClientRect = () => toolbar
    rootEl.querySelector(`[data-node-id="${graphNodeId}"]`)!.getBoundingClientRect = () => rect
    await new Promise(requestAnimationFrame)
    assert.equal(state.zoom, 1.5)
  }
  await render(1, new DOMRect(500, 350, 300, 180))
  assert.deepEqual(pan(), [20, 10], 'visible beside toolbar')
  hist.selectedNodeId = 'first'
  await render(2, new DOMRect(1000, -120, 300, 180))
  assert.deepEqual(pan(), [-580, 320], 'centered in the unobstructed area')
  assert.equal(hist.selectedNodeId, 'first')
  assert.equal(rootEl.querySelector<HTMLElement>('[data-world]')!.style.transform, 'translate(-580px, 320px) scale(1.5)')
  state.panX = 0
  state.panY = 0
  const covered = new DOMRect(260, 360, 300, 180)
  await render(2, covered)
  assert.deepEqual(pan(), [0, 0], 'same call leaves manual panning alone')
  hist.run.status = 'waiting'
  await render(3, covered)
  assert.deepEqual(pan(), [140, -170], 'next iteration behind toolbar')
  hist.run.status = 'completed'
  await render(4, new DOMRect(-500, 800, 300, 180))
  assert.deepEqual(pan(), [140, -170], 'historical view stays put')
})

test('run through a node waits for a fresh detail after two seconds and holds the result for the rest of the minimum', async t => {
  t.after(installDom('<!doctype html><main></main>', true))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 })
  const rootEl = document.querySelector('main')!
  const state = createState()
  const node = { id: 'task', type: 'delay', config: { durationMs: 2100 } }
  const graph = { nodes: [node], edges: [] }
  const workflow = { id: 'example', graph, revision: 'v1' }
  Object.assign(state, {
    workflow, workflows: [workflow], draft: graph, selectedWorkflowId: workflow.id, selectedNodeId: node.id,
    loading: false, fitPending: false, zoom: 1.25, panX: 120, panY: 40,
  })
  const app = { rootEl, state }
  const target = { mode: 'through', nodeId: node.id }
  const run = { runId: 'quick', definitionId: workflow.id, revision: 'v1', target, status: 'running' }
  const data = { graph: { nodeId: node.id }, callIndex: 1, attempt: 1, node: node.type }
  const started = { type: 'step/started', data: { ...data, input: node.config } }
  const completed = { type: 'step/completed', data: { ...data, output: node.config } }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/runs') return Response.json({ runId: run.runId })
    if (url.startsWith('/api/runs?')) {
      const summary = run.runId === 'quick' ? { ...run, status: 'running' } : run
      return Response.json({ runs: [summary], overview: [workflow] })
    }
    return Response.json({ workflow, run, events: run.status === 'running' ? [started] : [started, completed] })
  })
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  renderEditor(app)
  const canvas = rootEl.querySelector('[data-world]')!
  await runWorkflow(app, target)
  await tick(1999)
  run.status = 'completed'
  await tick(1)
  assert.equal(rootEl.querySelector('[data-world]'), canvas, 'a stale running summary did not open a finished run')
  assert.ok(rootEl.querySelector('[data-targeted] [data-section="output"]'))

  run.runId = 'manual'
  run.status = 'running'
  await runWorkflow(app, target)
  await tick(1999)
  await refreshRuns(app, { silent: true })
  assert.equal(rootEl.querySelector('[data-world]'), canvas)
  assert.ok(rootEl.querySelector('[data-active-run] [data-action="cancel-run"]'))
  await tick(1)
  assert.ok(rootEl.querySelector('.fx-history-node.current'))
  assert.equal(rootEl.querySelector('.fx-empty-canvas'), null)
  await tick(100)
  run.status = 'completed'
  await refreshRuns(app, { silent: true })
  assert.ok(rootEl.querySelector('.fx-history-topbar .completed'))
  assert.equal(rootEl.querySelector('[data-playbar], [data-action="cancel-run"]'), null)
  await tick(1899)
  assert.equal(state.history.open, true)
  await tick(1)
  assert.equal(state.history.open, false)
  assert.equal(rootEl.querySelector<HTMLElement>('[data-world]')!.style.transform, 'translate(120px, 40px) scale(1.25)')
  assert.match(rootEl.querySelector('[data-targeted] [data-section="output"]')!.textContent!, /2100/)

  // Explicit navigation takes precedence over both timers.
  run.status = 'running'
  run.runId = 'next'
  await runWorkflow(app, target)
  await tick(100)
  await openHistory(app, run.runId)
  run.status = 'completed'
  await refreshRuns(app, { silent: true })
  closeHistory(app)
  await openHistory(app, run.runId)
  await tick(2500)
  assert.ok(rootEl.querySelector('[data-playbar]'))
})

test('finished live runs restore the editor while completed history stays open', async (t) => {
  const workflowDir = makeTempDir('ui-live-exit-')
  writeSteps(workflowDir, 'approval', ['human.confirm', { question: '继续？' }])
  writeSteps(workflowDir, 'quick', ['delay', { durationMs: 0 }])
  writeSteps(workflowDir, 'invalid', ['delay', { durationMs: -1 }])
  const host = await hostFor(t, { workflowDir })
  const { root, row, domWindow } = mountWorkbench(t, host)
  const action = (name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!
  const transform = () => root.querySelector<HTMLElement>('[data-world]')!.style.transform
  const zoom = (deltaY: number) => root.querySelector('[data-canvas]')!.dispatchEvent(
    new domWindow.WheelEvent('wheel', { bubbles: true, deltaY }))
  await waitFor(() => row('approval'), 'workflows loaded')
  row('approval').click()
  zoom(-100)
  const before = transform()
  action('run').click()
  await waitFor(() => action('resume-wait'), 'live view stays open for a human response')
  zoom(100)
  assert.notEqual(transform(), before)
  action('resume-wait').click()
  await waitFor(() => action('run'), 'editing restored after resume')
  assert.equal(transform(), before)
  assert.equal(root.querySelector('.fx-history-topbar, [data-playbar], [data-run-panel]'), null)
  assert.equal(root.querySelector('.fx-toast')?.textContent, '运行已完成')
  action('toggle-runpanel').click()
  assert.ok(root.querySelector('.fx-run-row .completed'))
  action('open-history').click()
  await waitFor(() => root.querySelector('.fx-history-topbar .completed'), 'explicit playback stays open')
  assert.ok(action('history-play'))
  action('close-history').click()

  // Make both terminal statuses observable on the first GET, even on a slow machine.
  const request = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const response = await request(url, init)
    if (url === '/api/runs' && init?.method === 'POST') await host.host.ctx.workflows.waitForIdle()
    return response
  }
  for (const [id, status] of [['invalid', 'failed'], ['quick', 'completed']] as const) {
    row(id).click()
    const canvas = root.querySelector('[data-world]')
    const button = action('run')
    button.click()
    await waitFor(() => button === action('run') && !button.disabled, id + ' returned to editor')
    assert.equal(root.querySelector('[data-world]'), canvas, 'fast run did not replace the editor')
    if (status === 'failed') assert.match(root.querySelector('.fx-toast')!.textContent, /运行失败：.*durationMs/)
    assert.equal(root.querySelector('.fx-history-topbar, [data-playbar], [data-run-panel]'), null)
    action('toggle-runpanel').click()
    assert.ok(root.querySelector(`.fx-run-row .${status}`))
  }
})

test('opening a specific run never presents the newest execution first, on mount or on return', async t => {
  const restore = installDom(undefined, true)
  const workflows = ['a', 'b'].map(id => ({ id, graph: { nodes: [], edges: [] } }))
  const runs = workflows.flatMap(({ id }) => ['new', 'chosen'].map(suffix => ({
    definitionId: id, runId: id + suffix, status: 'running',
  })))
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('/api/workflows')) return Response.json({ workflows, workflow: workflows.at(-1) })
    if (url.startsWith('/api/runs?')) {
      const id = new URLSearchParams(url.split('?')[1]).get('definitionId')
      return Response.json({ runs: runs.filter(run => run.definitionId === id) })
    }
    const run = runs.find(item => url === '/api/runs/' + item.runId)
    return Response.json(run ? { run, workflow: workflows.find(item => item.id === run.definitionId) } : {})
  })
  const workbench = registerWorkbench()
  const seen = new Set<string>()
  const observe = new window.MutationObserver(() => {
    const id = document.querySelector<HTMLElement>('[data-action="browse-runs"]')?.dataset.runId
    if (id) seen.add(id)
  })
  observe.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-run-id'] })
  t.after(() => { observe.disconnect(); workbench.dispose(); restore() })
  for (const { id } of workflows) {
    const runId = id + 'chosen'
    const root = workbench.mount({ definitionId: id, runId })
    if (!root.isConnected) document.body.append(root)
    await waitFor(() => seen.has(runId), 'selected run ' + runId)
    assert.deepEqual([...seen], [runId])
    seen.clear()
  }
})

test('live canvas follows the selected run and cancels it from the topbar', async (t) => {
  const workflowDir = makeTempDir('ui-live-')
  writeSteps(workflowDir, 'slow', ['delay', { durationMs: 30000 }])
  writeSteps(workflowDir, 'approval', ['human.confirm', { question: '继续？' }], ['delay', { durationMs: 30000 }])
  const host = await hostFor(t, { workflowDir })
  const { workflows } = host.host.ctx
  const { root, row, domWindow } = mountWorkbench(t, host)
  const action = (name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!
  const cancel = () => root.querySelector<HTMLButtonElement>('.fx-topbar [data-action="cancel-run"], [data-active-run] [data-action="cancel-run"]')
  await waitFor(() => row('slow'), 'workflows loaded')
  row('slow').click()
  action('run').click()
  await waitFor(() => root.querySelector('.fx-history-node.current.fx-hstate-running'), 'manual run on canvas')
  const manual = cancel()!.dataset.runId!
  assert.ok(manual)
  assert.match(root.querySelector('.fx-history-scroll')!.textContent!, /手动运行/)
  assert.equal(root.querySelector('[data-run-panel], [data-playbar], .fx-next-step, [data-action="add-node-focus"]'), null)
  root.querySelector('.fx-history-node')!.dispatchEvent(new domWindow.MouseEvent('contextmenu', { bubbles: true }))
  assert.equal(root.querySelector('.fx-node-menu, [data-action="delete-node"]'), null)
  assert.match(root.querySelector('.fx-history-topbar')!.textContent!, /实时运行/)
  assert.equal(row('slow').getAttribute('aria-current'), 'page')
  assert.equal(row('approval').hasAttribute('disabled'), false)

  // A second execution can become the newest one without changing the cancel target.
  const other = await workflows.start('slow', {}, { trigger: { type: 'schedule' } })
  const request = globalThis.fetch
  let loadedOther = false
  globalThis.fetch = async (url, init) => {
    const response = await request(url, init)
    if (url === `/api/runs/${other.runId}`) loadedOther = true
    return response
  }
  await waitFor(() => loadedOther, 'concurrent run loaded by poll')
  globalThis.fetch = request
  assert.equal(cancel()?.dataset.runId, manual)
  cancel()!.click()
  await waitFor(() => root.querySelector('.fx-zoom-bar [data-action=run]'), 'return to editor after cancelling manual run')
  assert.equal(root.querySelector('.fx-toast')?.textContent, '运行已取消')
  assert.equal(cancel()?.dataset.runId, other.runId)
  assert.equal((await workflows.get(manual))?.status, 'cancelled')
  assert.equal((await workflows.get(other.runId))?.status, 'running')
  assert.equal(root.querySelector('[data-playbar]'), null)

  row('approval').click()
  // Push the active run off the first page of recent executions.
  for (let i = 0; i < 6; i++) {
    const { runId } = await workflows.start('slow')
    await workflows.cancel(runId)
  }
  row('slow').click()
  await waitFor(() => cancel()?.dataset.runId === other.runId, 'active run despite newer cancelled records')
  action('close-history').click()
  assert.ok(action('run'))
  assert.equal(cancel()?.dataset.runId, other.runId)
  action('toggle-runpanel').click()
  // The latest cancelled run loads separately from the live run shown above.
  const refresh = await waitFor(() => action('refresh-runs'), 'latest run details ready')
  refresh.click()
  await waitFor(() => root.querySelector('[data-run-panel] .fx-run-event'), 'editor stays open')
  assert.equal(root.querySelector('.fx-history-topbar'), null)
  await workflows.cancel(other.runId)

  row('approval').click()
  const approval = await workflows.start('approval', {}, { trigger: { type: 'schedule' } })
  await waitFor(() => root.querySelector('.fx-history-node.current.fx-hstate-waiting'), 'live waiting run')
  assert.equal(cancel()?.dataset.runId, approval.runId)
  assert.ok(action('resume-wait'))
  action('resume-wait').click()
  await waitFor(() => root.querySelector('.fx-history-node.current.fx-hstate-running[data-node-id="step2"]'), 'resumed step')
  assert.equal(root.querySelectorAll('.fx-history-step').length, 2)
  assert.ok(root.querySelector('.fx-history-node.fx-hstate-completed'))
  cancel()!.click()
  await waitFor(() => root.querySelector('.fx-zoom-bar [data-action=run]'), 'return to editor after cancelling scheduled run')
  assert.equal(cancel(), null)
  assert.equal((await workflows.get(approval.runId))?.status, 'cancelled')
})

test('node edits ask once, keep layout changes live and leave automatic starts off until re-enabled', async t => {
  const workflowDir = makeTempDir('ui-edit-live-')
  writeSteps(workflowDir, 'auto', ['trigger.schedule', { cron: '0 8 * * *' }], ['delay', { durationMs: 30000 }])
  const host = await hostFor(t, { workflowDir })
  const { workflows, definitions } = host.host.ctx
  const run = await workflows.start('auto')
  const { domWindow, root, row } = mountWorkbench(t, host)
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!
  const saved = () => !find('.fx-save-status')?.textContent
  const graph = () => definitions.load(definitions.get('auto')!).graph
  await waitFor(() => find('.fx-history-node.current.fx-hstate-running'), 'live delay')
  find('[data-action="close-history"]').click()
  const pointer = (type: string, clientX = 0) => find('[data-node-id="step2"]')
    .dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX }))
  pointer('pointerdown')
  pointer('pointermove', 50)
  pointer('pointerup', 50)
  await waitFor(saved, 'new position saved')
  assert.ok(graph().nodes[1]!.position)
  const before = definitions.get('auto')!.revision
  pointer('pointerdown')
  pointer('pointerup')
  const duration = () => find('[data-config-key="durationMs"]') as HTMLInputElement
  const change = (value: string) => {
    duration().value = value
    duration().dispatchEvent(new domWindow.Event('input', { bubbles: true }))
  }
  change('30000')
  assert.equal(document.querySelector('.fx-modal'), null)
  // Chrome dispatches change when removing the focused inspector after cancellation.
  const field = duration()
  const panel = find('.fx-editor-panel')
  const remove = panel.remove.bind(panel)
  panel.remove = () => {
    field.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
    remove()
  }
  field.focus()
  field.addEventListener('blur', () => field.dispatchEvent(new domWindow.Event('change', { bubbles: true })))
  change('100')
  assert.match(modal().textContent, /关闭自动触发.*停止.*手动重新开启/)
  answerModal('取消')
  await waitFor(() => duration().value === '30000', 'restore rejected edit')
  const insert = () => {
    find('[data-insert-edge="edge0"]').click()
    find('[data-next-type="bash"]').click()
  }
  insert()
  answerModal('取消')
  assert.equal(root.querySelectorAll('.fx-node').length, 2)
  assert.equal(definitions.get('auto')!.revision, before)
  assert.equal(definitions.triggersEnabled('auto'), true)
  assert.equal((await workflows.get(run.runId))?.status, 'running')

  change('200')
  answerModal('停止并修改')
  await Promise.resolve()
  change('250')
  await waitFor(() => saved() && !find('[data-action="cancel-run"]'), 'run stopped and edits saved')
  assert.equal(document.querySelector('.fx-modal'), null)
  assert.equal(graph().nodes[1]!.config?.durationMs, 250)
  assert.equal((await workflows.get(run.runId))?.status, 'cancelled')
  const toggle = () => triggerSwitch(row('auto'))
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  assert.match(row('auto').textContent!, /已停用/)
  insert()
  await waitFor(saved, 'insert while off')
  assert.equal(document.querySelector('.fx-modal'), null)
  assert.equal(toggle().disabled, true)
  assert.match(toggle().dataset.tooltip!, /请填写「command」/)
  assert.match(row('auto').querySelector('.fx-workflow-warning')!.textContent, /编译错误/)
  assert.match(find('[data-node-warnings]').textContent, /command/)
  assert.ok(find('[data-node-id="bash"]').classList.contains('invalid'))
  assert.equal((find('[data-action="run"]') as HTMLButtonElement).disabled, false)
  const command = find('[data-config-key="command"]') as HTMLInputElement
  command.value = 'echo ok'
  command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
  assert.equal(toggle().disabled, true, 'wait for validation of the saved revision')
  await waitFor(() => saved() && !toggle().disabled, 'command fixed and checked')
  assert.equal(row('auto').querySelector('.fx-workflow-warning'), null)
  assert.equal(find('[data-node-warnings]').textContent, '')
  assert.equal(definitions.triggersEnabled('auto'), false)
  toggle().click()
  await waitFor(() => toggle()?.getAttribute('aria-checked') === 'true', 'explicit re-enable')
  find('[data-action="add-node-focus"]').click()
  find('[data-action="add-node"][data-type="delay"]').click()
  answerModal('停止并修改')
  await waitFor(() => root.querySelectorAll('.fx-node').length === 4, 'confirmed new node')
  await waitFor(saved, 'insert while enabled with no current run')
  assert.equal(document.querySelector('.fx-modal'), null)
  assert.equal(definitions.triggersEnabled('auto'), false)
})

test('a save conflict asks before stopping a workflow re-enabled between polls', async t => {
  const workflowDir = makeTempDir('ui-edit-conflict-')
  writeSteps(workflowDir, 'scheduled', ['trigger.schedule', { cron: '0 8 * * *' }], ['delay', { durationMs: 10 }])
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  definitions.setTriggersEnabled('scheduled', false)
  const saved = () => definitions.load(definitions.get('scheduled')!).graph.nodes[1]!.config?.durationMs
  const { root, domWindow } = mountWorkbench(t, host)
  const card = await waitFor(() => root.querySelector('[data-node-id="step2"]'), 'scheduled delay')
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true }))
  const field = () => root.querySelector<HTMLInputElement>('[data-config-key="durationMs"]')!
  definitions.setTriggersEnabled('scheduled', true)
  const change = async () => {
    field().value = '20'
    field().dispatchEvent(new domWindow.Event('change', { bubbles: true }))
    await waitFor(() => document.querySelector('.fx-modal'), 'save conflict')
    assert.match(modal().textContent, /取消将放弃本次未保存的修改/)
    assert.equal(saved(), 10)
    assert.ok(definitions.triggersEnabled('scheduled'))
  }
  await change()
  answerModal('取消')
  await waitFor(() => field().value === '10', 'draft restored')
  await change()
  answerModal('停止并修改')
  await waitFor(() => saved() === 20 && !root.querySelector('.fx-save-status')?.textContent, 'confirmed draft saved')
  assert.equal(definitions.triggersEnabled('scheduled'), false)
})

test('run history reuses the canvas, shows step details, and plays steps one at a time', async (t) => {
  const workflowDir = makeTempDir('ui-history-')
  writeSteps(workflowDir, 'auto', ['trigger.schedule', { cron: '0 8 * * *' }], ['delay', { durationMs: 1 }])
  writeLoopWorkflow(workflowDir)
  writeConfirmation(workflowDir)
  const host = await hostFor(t, { workflowDir })

  const { definitions } = host.host.ctx
  const originalGraph = definitions.load(definitions.get('loop-test')!).graph
  definitions.saveGraph({ id: 'branch-test', ...originalGraph })

  const workflowsBody = (await (await host.url('/api/workflows')).json()) as {
    workflows: Array<{ id: string; revision: string }>
  }
  const earlier = await host.host.ctx.workflows.start('loop-test')
  await host.host.ctx.workflows.waitForIdle()

  const runResponse = await host.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'loop-test', input: {} },
  })
  assert.equal(runResponse.status, 200, await runResponse.clone().text())
  const { runId } = (await runResponse.json()) as { runId: string }
  await host.host.ctx.workflows.waitForIdle()

  const background = await host.host.ctx.workflows.start('confirmation', { question: 'test' })
  await host.host.ctx.workflows.waitForIdle()
  const { domWindow, workbench, root, row, choose, rename } = mountWorkbench(t, host)
  await waitFor(() => row('loop-test') && triggerSwitch(row('auto')), 'workflow list loaded')
  assert.equal(workbench.navigation.querySelectorAll('[data-workflow-id]').length, workflowsBody.workflows.length)
  assert.ok(workbench.navigation.querySelector('[data-action="new-workflow"]'))
  assert.equal(row('auto').getAttribute('aria-current'), 'page')
  assert.doesNotMatch(workbench.navigation.textContent!, /\bTS\b/)
  assert.match(row('confirmation').textContent!, /等待中/)
  await host.host.ctx.workflows.cancel(background.runId)
  assert.equal(root.querySelector('.fx-topbar select, .fx-topbar [data-live], .fx-topbar [data-action="save"]'), null)
  assert.equal(root.querySelectorAll('[data-action="fit"]').length, 1)
  assert.equal(root.querySelectorAll('.fx-zoom-bar button:not(:has(svg))').length, 0)
  assert.ok(root.querySelector('.fx-zoom-bar [data-action="add-node-focus"]'))
  assert.equal(root.querySelector('[data-run-panel]'), null)
  assert.equal(root.querySelector('[data-hand], [data-action="toggle-hand"], [data-action="save"]'), null)
  const card = root.querySelector<HTMLElement>('.fx-node')!
  const world = root.querySelector<HTMLElement>('[data-world]')!
  const beforePan = world.style.transform
  const beforeLeft = card.style.left
  world.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true, clientX: 40 }))
  domWindow.dispatchEvent(new domWindow.MouseEvent('pointermove', { clientX: 100 }))
  domWindow.dispatchEvent(new domWindow.MouseEvent('pointerup', { clientX: 100 }))
  assert.notEqual(world.style.transform, beforePan)
  assert.equal(card.style.left, beforeLeft)
  assert.equal(root.querySelector('.fx-save-status')?.textContent, '')
  const toggle = () => triggerSwitch(workbench.navigation.querySelector<HTMLElement>('[data-workflow-id][aria-current]')!)
  assert.equal(toggle().getAttribute('aria-checked'), 'true')
  toggle().click()
  await waitFor(() => toggle().getAttribute('aria-checked') === 'false', 'disable automatic triggers')
  assert.equal(host.host.ctx.definitions.triggersEnabled('auto'), false)
  assert.match(row('auto').textContent!, /已停用/)
  assert.match(row('confirmation').textContent!, /手动/)
  row('confirmation').click()
  assert.equal(toggle(), null)
  row('auto').click()
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  row('loop-test').click()
  assert.equal(toggle(), null)
  const historyButton = () => root.querySelector<HTMLElement>('.fx-zoom-bar [data-action="toggle-runpanel"]')!
  assert.equal(historyButton().textContent, '历史')
  historyButton().click()
  await waitFor(() => root.querySelectorAll('.fx-zoom-bar .fx-run-row').length === 2, 'execution history')
  domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(root.querySelector('[data-run-panel]'), null)
  assert.equal(historyButton().getAttribute('aria-expanded'), 'false')

  await t.test('separate plugin instances own their view, state and cleanup', async () => {
    assert.equal(workbench.mount(), root)
    const second = registerWorkbench()
    const other = second.mount()
    document.body.appendChild(other)
    try {
      assert.notEqual(other, root)
      const add = await waitFor(
        () => other.querySelector<HTMLElement>('[data-action="add-node-focus"]'),
        'second workbench ready',
      )
      add.click()
      assert.ok(other.querySelector('.fx-sidebar'))
      for (const action of other.querySelectorAll<HTMLButtonElement>('.fx-palette-add')) {
        const title = action.closest('.fx-palette-card')!.querySelector('.fx-palette-title')!.textContent
        assert.equal(action.getAttribute('aria-label'), `添加 ${title}（${action.dataset.type}）`)
      }
      assert.equal(root.querySelector('.fx-sidebar'), null)
      assert.equal(row('loop-test').getAttribute('aria-current'), 'page')
    } finally {
      second.dispose()
      other.remove()
    }
    assert.equal(other.childElementCount, 0)
    assert.equal(root.querySelectorAll('.fx-node').length, 6)
  })

  const glyph = (selector: string) => root.querySelector(selector + ' svg')?.innerHTML
  const bashIcon = glyph('[data-node-id="hello"] .fx-node-icon')
  assert.ok(bashIcon)
  const showPalette = () => root.querySelector<HTMLElement>('[data-action="add-node-focus"]')!.click()
  assert.equal(root.querySelector('.fx-sidebar'), null)
  showPalette()
  assert.equal(glyph('[data-palette-card="bash"] .fx-palette-icon'), bashIcon)
  domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(root.querySelector('.fx-sidebar'), null)
  const icons = root.querySelectorAll('.fx-node-icon[aria-hidden="true"] svg')
  assert.equal(icons.length, 6)
  assert.equal(new Set([...icons].map((icon) => icon.innerHTML)).size, 4)

  // Open the history canvas from the topbar.
  historyButton().click()
  ;(root.querySelector('[data-action="open-history"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-history-topbar') && root.querySelectorAll('.fx-history-step').length === 5,
    'history canvas with five steps',
  )
  assert.equal(root.querySelectorAll('.fx-history-node').length, 6)
  assert.equal(root.querySelector('.fx-next-step, [data-action="select-node"], .fx-node-controls'), null)
  assert.equal(root.querySelector('.fx-port[data-tooltip], .fx-port[title], .fx-history-node-io [title]'), null)
  assert.equal(root.querySelector('[data-action="toggle-hand"], [data-action="save"]'), null)
  const nodeIds = [...root.querySelectorAll('.fx-history-node')].map(
    (node) => (node as HTMLElement).dataset.nodeId,
  )
  assert.deepEqual(nodeIds.sort(), ['check', 'fallback', 'hello', 'manual', 'repeat', 'summary'])
  const nodeState = (id: string) => {
    const node = root.querySelector(`.fx-history-node[data-node-id="${id}"]`)!
    return [...node.classList].find((name) => name.startsWith('fx-hstate-'))
  }
  assert.equal(nodeState('manual'), 'fx-hstate-entry')
  assert.equal(nodeState('repeat'), 'fx-hstate-completed')
  assert.equal(nodeState('hello'), 'fx-hstate-completed')
  assert.equal(nodeState('check'), 'fx-hstate-completed')
  assert.equal(nodeState('summary'), 'fx-hstate-completed')
  assert.equal(nodeState('fallback'), 'fx-hstate-unexecuted')
  assert.match(root.querySelector('.fx-playbar-count')?.textContent ?? '', /全览 · 共 5 步/)
  assert.match(root.querySelector('.fx-history-node[data-node-id="repeat"]')?.textContent ?? '', /3\/3 轮/)
  await waitFor(() => root.querySelector('.fx-edge-history-active'), 'history edge layer drawn')
  assert.equal(root.querySelectorAll('.fx-edge-history-active').length, 5)
  assert.equal(root.querySelectorAll('.fx-edge-history-dim').length, 1)

  // Selecting a step shows concrete input/output and the previous-step context.
  const rows = [...root.querySelectorAll('.fx-history-step')] as HTMLElement[]
  rows[1]!.click()
  await waitFor(() => root.querySelector('.fx-inspector-title')?.textContent === '打印轮次', 'node inspector')
  assert.equal(glyph('.fx-inspector-icon'), bashIcon)
  const sidebar = root.querySelector('.fx-sidebar')!
  assert.match(sidebar.textContent ?? '', /第 1 轮/)
  assert.match(sidebar.textContent ?? '', /上一步的上下文/)
  assert.match(sidebar.textContent ?? '', /打印轮次 · call #1/)
  assert.equal(root.querySelectorAll('.fx-node.current').length, 1)
  assert.equal((root.querySelector('.fx-node.current') as HTMLElement | null)?.dataset.nodeId, 'hello')
  // Selecting the second loop-body execution animates the route back through
  // the loop node: hello -> repeat (body) -> hello.
  await waitFor(
    () => root.querySelectorAll('.fx-edge-flow-edge').length === 2,
    'loop data-flow route',
  )
  assert.deepEqual(
    [...root.querySelectorAll('.fx-edge-flow-edge')]
      .map((edge) => edge.getAttribute('data-edge-line'))
      .sort(),
    ['edge-body-hello', 'edge-hello-repeat'],
  )
  assert.ok(root.querySelector('[data-flow-path]'))
  assert.ok(root.querySelector('.fx-flow-dot'))

  // Next/previous move the selected execution without losing the overlay.
  ;(root.querySelector('[data-action="history-next"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-playbar-count')?.textContent?.includes('全览 · 第 3 / 5 步'),
    'next step selection',
  )
  assert.match(root.querySelector('.fx-sidebar')?.textContent ?? '', /call #3/)

  root.querySelector<HTMLElement>('[data-action="history-prev"]')!.click()
  assert.match(root.querySelector('.fx-playbar-count')!.textContent!, /全览 · 第 2 \/ 5 步/)
  assert.match(root.querySelector('.fx-sidebar')!.textContent!, /call #2/)

  // Overview resets to the all-steps state; playback walks the run again.
  ;(root.querySelector('[data-action="history-overview"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('.fx-playbar-count')?.textContent?.includes('全览 · 共 5 步') ?? false,
    'overview reset',
  )
  assert.equal(root.querySelectorAll('.fx-history-step.selected').length, 0)
  assert.equal(root.querySelectorAll('.fx-edge-flow-edge').length, 0)
  const speed = root.querySelector<HTMLButtonElement>('[data-history-speed]')!
  speed.click()
  speed.ownerDocument.querySelector<HTMLElement>('[role=option]:last-child')!.click()
  assert.equal(speed.textContent, '4×')
  ;(root.querySelector('[data-action="history-play"]') as HTMLElement).click()
  const playingSpeed = root.querySelector<HTMLButtonElement>('[data-history-speed]')!
  playingSpeed.click()
  await sleep(300)
  assert.ok(playingSpeed.isConnected)
  assert.equal(playingSpeed.getAttribute('aria-expanded'), 'true')
  playingSpeed.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => {
    const text = root.querySelector('.fx-playbar-count')?.textContent ?? ''
    const match = /^第 (\d+) \/ 5 步/.exec(text)
    return Boolean(match && Number(match[1]) >= 1)
  }, 'playback to reveal its first step')
  ;(root.querySelector('[data-action="history-play"]') as HTMLElement).click()
  await waitFor(
    () => root.querySelector('[data-action="history-play"]')?.textContent?.includes('继续'),
    'playback paused mid-run',
  )
  const revealed = Number(
    /第 (\d+) \/ 5 步/.exec(root.querySelector('.fx-playbar-count')?.textContent ?? '')?.[1],
  )
  assert.ok(revealed >= 1 && revealed < 5, `expected partial playback, got ${revealed}`)
  assert.ok(root.querySelectorAll('.fx-node.current').length >= 1)

  assert.equal(root.querySelector('.fx-history-topbar select'), null)
  root.querySelector<HTMLButtonElement>('[data-action="browse-runs"]')!.click()
  const previous = await waitFor(() => root.querySelector<HTMLButtonElement>(
    'dialog [data-run-id="' + earlier.runId + '"]'), 'previous run result')
  assert.equal(root.querySelector<HTMLElement>('dialog [aria-current="true"]')?.dataset.runId, runId)
  previous.click()
  assert.equal(root.querySelector('dialog'), null)
  await waitFor(() => root.querySelectorAll('.fx-history-step').length === 5, 'previous run history')
  const historyBash = root.querySelector<HTMLElement>('.fx-history-node[data-node-id="hello"].fx-hstate-completed')!
  assert.equal(historyBash.style.width, '343px')
  assert.ok(historyBash.matches('.bash-node'))

  withoutMapGroupBy(t)
  root.querySelector<HTMLElement>('.fx-history-node[data-node-id="repeat"]')!.click()
  await waitFor(() => root.querySelectorAll('.fx-history-loop-iteration').length === 3, 'loop inspector')
  assert.deepEqual([...root.querySelectorAll('.fx-history-loop-iteration-head > span:first-child')]
    .map(label => label.textContent), ['第 1 / 3 轮', '第 2 / 3 轮', '第 3 / 3 轮'])

  // Return to the editor and check the selected node's latest-run context.
  ;(root.querySelector('[data-action="close-history"]') as HTMLElement).click()
  await waitFor(() => root.querySelector('.fx-zoom-bar [data-action="run"]'), 'return to editor')
  assert.equal(root.querySelector('.fx-history-topbar'), null)
  const helloNode = root.querySelector('.fx-node[data-node-id="hello"]') as HTMLElement
  assert.equal(helloNode.style.width, historyBash.style.width)
  helloNode.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  helloNode.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  await waitFor(() => root.querySelector('.fx-inspector-title')?.textContent === '打印轮次', 'editor node selected')
  assert.equal(glyph('.fx-inspector-icon'), bashIcon)
  const context = root.querySelector('[data-node-run-context]')
  assert.ok(context)
  assert.match(context.textContent ?? '', /最近运行 · 节点上下文/)
  assert.match(context.textContent ?? '', /上一步/)
  assert.match(context.textContent ?? '', /call #2/)
  const canvas = root.querySelector('[data-canvas]')!
  canvas.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  canvas.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  assert.equal(root.querySelector('.fx-sidebar'), null)

  await t.test('only nearby input ports snap and accept a connection', async () => {
    await waitFor(() => root.querySelector('[data-edge-line]'), 'editor edge layer')
    const output = root.querySelector<HTMLElement>('[data-node-id="summary"] .fx-port.out')!
    assert.equal(output.dataset.tooltip, '拖到目标节点左侧的输入端口')
    assert.equal(output.hasAttribute('title'), false)
    const target = root.querySelector<HTMLElement>('[data-node-id="fallback"]')!
    const input = target.querySelector<HTMLElement>('.fx-port.in')!
    const otherOutput = target.querySelector<HTMLElement>('.fx-port.out')!
    const preview = root.querySelector('#fx-edge-temp')!
    const count = root.querySelectorAll('[data-edge-line]').length
    // jsdom has no layout. Put the input at (300, 200) in screen coordinates.
    input.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
    Object.defineProperties(target, { offsetLeft: { value: 420 }, offsetTop: { value: 160 } })
    Object.defineProperties(input, { offsetLeft: { value: -6 }, offsetWidth: { value: 12 },
      offsetTop: { value: 44 }, offsetHeight: { value: 12 } })
    let hit = target
    document.elementFromPoint = () => hit
    const fire = (type: string, clientX: number) => {
      output.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX, clientY: 200 }))
    }
    fire('pointerdown', 100)
    assert.ok(input.classList.contains('available'))
    assert.equal(root.querySelector('[data-node-id="summary"] .available, .out.available'), null)
    fire('pointermove', 312)
    assert.ok(input.classList.contains('snap-target'))
    assert.equal(target.style.outline, '')
    assert.match(preview.getAttribute('d')!, /, 420 210$/)
    fire('pointermove', 350)
    assert.ok(!input.classList.contains('snap-target'))
    fire('pointerup', 350)
    assert.equal(preview.getAttribute('d'), '')

    fire('pointerdown', 100)
    fire('pointermove', 312)
    hit = otherOutput
    fire('pointerup', 312)
    assert.ok(!input.classList.contains('snap-target'))
    hit = target
    fire('pointerdown', 100)
    fire('pointermove', 312)
    fire('pointercancel', 312)
    assert.equal(root.querySelector('.connecting, .snap-target'), null)
    assert.equal(root.querySelectorAll('[data-edge-line]').length, count)

    fire('pointerdown', 100)
    fire('pointerup', 312)
    await waitFor(() => root.querySelectorAll('[data-edge-line]').length === count + 1, 'new edge')
    const line = root.querySelector('[data-edge-line="edge-1"]')!
    assert.equal(line.getAttribute('stroke'), preview.getAttribute('stroke'))
    const segment = root.querySelector('[data-edge-id="edge-1"]')!
    segment.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    assert.ok(segment.isConnected)
    const midpoint = root.querySelector<HTMLElement>('[data-insert-edge="edge-1"]')!
    const coords = line.getAttribute('d')!.match(/-?[0-9.]+/g)!.map(Number)
    assert.equal(parseFloat(midpoint.style.left), (coords[0]! + coords[6]!) / 2)
    assert.equal(parseFloat(midpoint.style.top), (coords[1]! + coords[7]!) / 2)
    midpoint.dispatchEvent(new domWindow.MouseEvent('click', { bubbles: true, detail: 1 }))
    midpoint.dispatchEvent(new domWindow.MouseEvent('dblclick', { bubbles: true }))
    await waitFor(() => root.querySelectorAll('[data-edge-line]').length === count, 'double-click delete')
    assert.equal(root.querySelector('[data-edge-id="edge-1"]'), null)
    assert.ok(root.querySelector('[data-node-id="fallback"] .in.connected'), 'other incoming edge remains')
    assert.ok(root.querySelector('[data-node-id="summary"] .out:not(.connected)'))
  })

  await t.test('an unconnected node can start a wire while required fields are incomplete', async () => {
    showPalette()
    root.querySelector<HTMLElement>('[data-action="add-node"][data-type="bash"]')!.click()
    const card = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    assert.match(card.querySelector('[role="alert"]')!.textContent, /command/)
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    command.value = 'echo ok'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    assert.equal(card.querySelector('[role="alert"]'), null)
    command.value = '  '
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    assert.ok(card.classList.contains('invalid'))

    const drag = (output: Element, targetId: string) => {
      const port = root.querySelector<HTMLElement>(`[data-node-id="${targetId}"] .in`)!
      document.elementFromPoint = () => port
      port.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
      output.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
      assert.ok(port.classList.contains('available'))
      const stroke = root.querySelector('#fx-edge-temp')!.getAttribute('stroke')
      output.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }))
      return stroke
    }
    drag(card.querySelector('.out')!, 'summary')
    await waitFor(() => root.querySelector('[data-edge-line="edge-1"]'), 'standalone connection')
    const branch = root.querySelector('[data-node-id="check"] [data-port="out:true"]')!
    const color = drag(branch, 'bash')
    await waitFor(() => root.querySelector('[data-edge-line="edge-check-true"]'), 'reconnected branch')
    const yes = root.querySelector('[data-edge-line="edge-check-true"]')!
    const no = root.querySelector('[data-edge-line="edge-check-false"]')!
    assert.equal(yes.getAttribute('stroke'), color)
    assert.notEqual(no.getAttribute('stroke'), color)
    assert.equal(root.querySelectorAll('[data-edge-line]').length, 7)
    assert.match(root.querySelector('.fx-inspector')!.textContent, /Bash 命令/)
  })

  await t.test('the outlet button adds a step and a blank drop inserts into its source branch', async () => {
    const get = (selector: string) => root.querySelector<HTMLElement>(selector)!
    const count = () => root.querySelectorAll('[data-edge-line]').length
    const stepCount = root.querySelectorAll('.fx-node').length
    const edgeCount = count()
    const plus = get('[data-node-id="summary"] .fx-next-step')
    assert.equal(root.querySelectorAll('.fx-next-step').length, root.querySelectorAll('.fx-port.out').length)
    plus.click()
    assert.ok(get('dialog[open]'))
    assert.equal(get('[data-next-type="trigger.manual"]'), null)
    assert.equal(root.querySelectorAll('.fx-node').length, stepCount)
    get('dialog button').click()
    assert.equal(get('dialog'), null)
    assert.equal(count(), edgeCount)
    plus.click()
    const search = get('dialog input') as HTMLInputElement
    search.value = 'human.confirm'
    search.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    assert.equal(root.querySelectorAll('[data-next-type]').length, 1)
    get('[data-next-type="human.confirm"]').click()
    await waitFor(() => count() === edgeCount + 1, 'new step and edge')
    assert.equal(root.querySelectorAll('.fx-node').length, stepCount + 1)
    assert.ok(get('[data-node-id="summary"] .out.connected'))
    assert.ok(get('[data-node-id="confirm"].selected .in.connected'))
    assert.ok(get('[data-node-id="confirm"] .out:not(.connected)'))
    await waitFor(() => !get('.fx-save-status').textContent, 'valid graph saved before adding a loop')

    const branch = get('[data-node-id="check"] [data-port="out:false"]')
    const drop = (hit: HTMLElement, type = 'pointerup') => {
      document.elementFromPoint = () => hit
      branch.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
      branch.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX: 640, clientY: 300 }))
    }
    drop(get('[data-world]'), 'pointercancel')
    assert.equal(get('dialog'), null)
    drop(get('[data-node-id="summary"]'))
    assert.equal(get('dialog'), null)
    drop(get('[data-edge-id="edge-check-false"]'))
    assert.equal(get('dialog'), null)
    drop(get('[data-world]'))
    assert.match(get('dialog').textContent, /检查循环次数 · 否/)
    assert.match(get('dialog').textContent, /次数异常/)
    get('dialog').dispatchEvent(new domWindow.Event('cancel'))
    assert.ok(get('[data-node-id="fallback"] .in.connected'))
    drop(get('[data-canvas]'))
    get('[data-next-type="flow.loop"]').click()
    await waitFor(() => count() === edgeCount + 2, 'new loop connects back to the original downstream')
    assert.ok(get('[data-node-id="fallback"] .in.connected'))
    assert.ok(get('[data-node-id="repeat-2"] [data-port="out:done"].connected'))
    assert.ok(get('[data-node-id="repeat-2"] [data-port="out:body"]:not(.connected)'))
    assert.ok(get('[data-node-id="repeat-2"] .in.connected'))
    assert.equal(root.querySelectorAll('.fx-node').length, stepCount + 2)
    const edge = get('[data-edge-id="edge-check-false"]')
    edge.dispatchEvent(new domWindow.MouseEvent('pointerover', { bubbles: true }))
    assert.ok(get('[data-node-id="check"] [data-port="out:false"].highlight'))
    assert.ok(get('[data-node-id="repeat-2"] .in.highlight'))
    assert.equal(root.querySelectorAll('.fx-port.highlight').length, 2)
    edge.dispatchEvent(new domWindow.MouseEvent('pointerout', { bubbles: true }))
    assert.equal(get('.fx-port.highlight'), null)
  })

  await t.test('an unfinished loop autosaves, reopens without tab storage and only blocks running', async () => {
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'incomplete loop saved')
    assert.equal(workbench.drafts.has('draft:loop-test'), false)
    const saved = definitions.load(definitions.get('loop-test')!).graph
    assert.ok(saved.nodes.some((node) => node.id === 'confirm'))
    assert.ok(saved.nodes.some((node) => node.id === 'repeat-2'))
    row('auto').click()
    assert.equal(root.querySelector('dialog'), null)
    assert.ok(row('auto').hasAttribute('aria-current'))
    row('loop-test').click()
    assert.ok(root.querySelector('[data-node-id="repeat-2"]'))
    assert.equal(root.querySelector('.fx-save-status')!.textContent, '')
    root.querySelector<HTMLElement>('[data-action="run"]')!.click()
    await waitFor(() => root.querySelector('[data-toast-slot]')?.textContent?.includes('画布已保存'), 'run rejected')
    assert.ok(root.querySelector('[data-node-id="repeat-2"]'))

    const reopened = registerWorkbench()
    const editor = reopened.mount()
    document.body.appendChild(editor)
    try {
      const workflowRow = await waitFor(() => reopened.navigation.querySelector<HTMLElement>(
        '[data-workflow-id="loop-test"]'), 'reloaded workflows')
      workflowRow.click()
      assert.ok(editor.querySelector('[data-node-id="repeat-2"]'))
      assert.equal(editor.querySelector('.fx-save-status')!.textContent, '')
    } finally {
      reopened.dispose()
      editor.remove()
    }
    root.querySelector<HTMLElement>('[data-node-id="repeat-2"] [data-action="next-step"]')!.click()
    root.querySelector<HTMLElement>('[data-next-type="delay"]')!.click()
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'unfinished body autosaved')
    assert.match(definitions.load(definitions.get('loop-test')!).incompleteReason!, /return to loop/)
    const input = root.querySelector<HTMLElement>('[data-node-id="repeat-2"] .fx-port.in')!
    const output = root.querySelector<HTMLElement>('[data-node-id="delay"] .fx-port.out')!
    document.elementFromPoint = () => input
    input.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
    output.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    output.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }))
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'closed loop autosaved')
    assert.equal(definitions.load(definitions.get('loop-test')!).incompleteReason, undefined)
    assert.ok(definitions.load(definitions.get('loop-test')!).graph.edges
      .some((edge) => edge.from === 'repeat-2' && edge.fromPort === 'body' && edge.to === 'delay'))
  })

  await t.test('autosaving branch insertions preserves the target, sibling and loop back-edge', async () => {
    const get = (selector: string) => root.querySelector<HTMLElement>(selector)!
    row('branch-test').click()
    await waitFor(() => get('[data-edge-line="edge-check-true"]'), 'fresh workflow')
    const plus = get('[data-insert-edge="edge-check-true"]')
    assert.ok(plus.classList.contains('connected'))
    assert.ok(plus.parentElement!.matches('[data-world]'))
    const segment = get('[data-edge-id="edge-check-true"]')
    segment.dispatchEvent(new domWindow.MouseEvent('pointerover', { bubbles: true }))
    assert.ok(plus.classList.contains('visible'))
    assert.equal(root.querySelectorAll('.fx-next-step.visible').length, 1)
    segment.dispatchEvent(new domWindow.MouseEvent('pointerout', { bubbles: true, relatedTarget: plus }))
    assert.ok(plus.classList.contains('visible'))
    plus.dispatchEvent(new domWindow.MouseEvent('pointerout', { bubbles: true }))
    assert.ok(!plus.classList.contains('visible'))
    plus.click()
    assert.match(get('dialog').textContent, /自动接回「循环完成」/)
    get('dialog button').click()
    assert.equal(get('.fx-save-status').textContent, '')
    plus.click()
    get('[data-next-type="bash"]').click()
    const command = get('[data-config-key="command"]') as HTMLInputElement
    command.value = 'echo inserted'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    get('[data-action="back"]').click()
    assert.equal(get('.fx-sidebar'), null)
    get('[data-insert-edge="edge-1"]').click()
    get('[data-next-type="flow.if"]').click()
    assert.equal(get('[data-action="save"]'), null)
    await waitFor(() => !get('.fx-save-status').textContent, 'autosave inserted steps')
    const body = await (await host.url('/api/workflows/branch-test')).json() as {
      workflow: { graph: {
        nodes: { id: string; position: { x: number } }[]
        edges: { id: string; from: string; to: string; fromPort?: string }[]
      } }
    }
    const { nodes, edges } = body.workflow.graph
    const target = (from: string, port?: string) => edges.find((e) => e.from === from && e.fromPort === port)?.to
    assert.equal(edges.length, 9)
    assert.equal(edges.find((e) => e.id === 'edge-check-true')?.to, 'bash')
    assert.equal(target('check', 'false'), 'fallback')
    assert.equal(target('hello'), 'repeat')
    const condition = target('bash')!
    assert.equal(target(condition, 'true'), 'summary')
    assert.equal(target(condition, 'false'), 'summary')
    const x = (id: string) => nodes.find((n) => n.id === id)!.position.x
    assert.ok(x('bash') >= x('check') + 264 + 80)
    assert.ok(x(condition) >= x('bash') + 343 + 80)
    assert.ok(x('summary') >= x(condition) + 264 + 80)

    // A new first step must be shared by all triggers, but not by a loop's back-edge.
    showPalette()
    get('[data-action="add-node"][data-type="trigger.schedule"]').click()
    assert.ok(toggle(), 'a mixed manual and schedule draft offers the switch')
    const schedule = get('[data-node-id="schedule"] .out')
    const repeat = get('[data-node-id="repeat"] .in')
    document.elementFromPoint = () => repeat
    repeat.getBoundingClientRect = () => new domWindow.DOMRect(294, 194, 12, 12)
    schedule.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    schedule.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }))
    get('[data-insert-edge="edge-manual-repeat"]').click()
    assert.match(get('dialog').textContent, /所有已连接的触发器/)
    get('[data-next-type="human.confirm"]').click()
    answerModal('停止并修改')
    const question = await waitFor(() => get('[data-config-key="question"]') as HTMLInputElement, 'confirmed insertion')
    question.value = '继续？'
    question.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    await waitFor(() => !get('.fx-save-status').textContent, 'autosave shared entry')
    assert.equal(document.querySelector('.fx-modal'), null)
    assert.equal(definitions.triggersEnabled('branch-test'), false)
    const updated = await (await host.url('/api/workflows/branch-test')).json() as typeof body
    const updatedTarget = (from: string) => updated.workflow.graph.edges.find((e) => e.from === from)?.to
    assert.equal(updatedTarget('manual'), 'confirm')
    assert.equal(updatedTarget('schedule'), 'confirm')
    assert.equal(updatedTarget('confirm'), 'repeat')
    assert.equal(updatedTarget('hello'), 'repeat')
    assert.equal(definitions.load(definitions.get('branch-test')!).graph.nodes
      .find((node) => node.id === 'confirm')?.config?.question, '继续？')
  })

  await t.test('one click creates a workflow and the title is editable without a native prompt', async () => {
    const title = () => workbench.navigation.querySelector<HTMLInputElement>('[data-workflow-title]')!
    workbench.navigation.querySelector<HTMLButtonElement>('[data-action="new-workflow"]')!.click()
    await waitFor(() => title()?.value === '未命名工作流', 'new workflow')
    assert.equal(document.activeElement, title())
    assert.equal(title().selectionEnd, title().value.length)
    const id = title().dataset.workflowTitle!
    assert.ok(row(id).hasAttribute('aria-current'))
    assert.equal(toggle(), null)
    title().value = '  每日工作流  '
    title().dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    assert.equal(title(), null)
    assert.equal(document.activeElement, row(id))
    assert.match(row(id).textContent!, /每日工作流/)
    await waitFor(() => host.host.ctx.definitions.get(id)?.title === '每日工作流', 'persist title')
    const cancel = rename(id)
    cancel.value = '取消改动'
    cancel.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(title(), null)
    assert.equal(row(id).querySelector('bdi')!.textContent, '每日工作流')
    const canvas = root.querySelector('[data-world]')
    const tree = workbench.navigation.querySelector<HTMLElement>('.fx-workflow-tree')!
    tree.scrollTop = 95
    const other = rename('confirmation')
    other.value = '确认工作流'
    other.blur()
    await waitFor(() => host.host.ctx.definitions.get('confirmation')?.title === '确认工作流', 'workflow display name')
    assert.equal(tree.scrollTop, 95)
    assert.equal(root.querySelector('[data-world]'), canvas)
    assert.equal(root.querySelector('.fx-workflow-title')!.textContent, '每日工作流')
    assert.ok(row(id).hasAttribute('aria-current'))
  })

  await t.test('drag commits on release and slow saves coalesce edits across navigation', async (t) => {
    const id = workbench.navigation.querySelector<HTMLElement>('[data-workflow-id][aria-current]')!.dataset.workflowId!
    const savedNode = () => definitions.load(definitions.get(id)!).graph.nodes.find((node) => node.id === 'bash')!
    const startX = savedNode().position!.x
    const bash = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    const pointer = (type: string, clientX: number) =>
      bash.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX }))
    const request = globalThis.fetch
    let writes = 0
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    globalThis.fetch = async (url, init) => {
      if (url === `/api/workflows/${id}/graph` && ++writes === 1) await blocked
      return request(url, init)
    }
    t.after(() => { release(); globalThis.fetch = request })
    pointer('pointerdown', 0)
    pointer('pointermove', 40)
    pointer('pointercancel', 40)
    assert.equal(bash.style.left, `${startX}px`)
    pointer('pointerdown', 0)
    pointer('pointermove', 40)
    pointer('pointermove', 60)
    assert.equal(writes, 0)
    pointer('pointerup', 60)
    assert.equal(writes, 1)
    assert.equal(root.querySelector('.fx-sidebar'), null)
    pointer('pointerdown', 60)
    pointer('pointerup', 60)
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    for (const text of ['echo first', 'echo latest']) {
      command.value = text
      command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    }
    row('confirmation').click()
    assert.ok(row('confirmation').hasAttribute('aria-current'))
    assert.equal(root.querySelector('dialog'), null)
    assert.equal(writes, 1)
    release()
    await waitFor(() => savedNode().config?.command === 'echo latest', 'queued graph persisted')
    assert.equal(writes, 2)
    assert.equal(savedNode().position!.x, startX + 60)
    assert.equal(definitions.get(id)?.title, '每日工作流')
    assert.ok(row('confirmation').hasAttribute('aria-current'))
    row(id).click()
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'editor caught up')
    assert.match(root.querySelector('[data-node-id="bash"]')!.textContent, /echo latest/)
  })

  await t.test('failed autosaves retain the draft and retry when the browser is online', async (t) => {
    const id = workbench.navigation.querySelector<HTMLElement>('[data-workflow-id][aria-current]')!.dataset.workflowId!
    const previous = definitions.get(id)!.revision
    const request = globalThis.fetch
    let offline = true
    globalThis.fetch = async (url, init) => {
      if (offline && url === `/api/workflows/${id}/graph`) throw new TypeError('offline')
      return request(url, init)
    }
    t.after(() => { globalThis.fetch = request })
    const node = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
    const title = root.querySelector<HTMLInputElement>('[data-node-title]')!
    title.value = '离线改动'
    title.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
    await waitFor(() => root.querySelector('.fx-save-status.error'), 'offline warning')
    assert.equal(definitions.get(id)!.revision, previous)
    const count = definitions.list().length
    choose(id, 'export-workflow')
    await waitFor(() => root.querySelector('[data-toast-slot]')?.textContent?.includes('无法导出'), 'export rejected')
    choose(id, 'clone-workflow')
    await waitFor(() => root.querySelector('[data-toast-slot]')?.textContent?.includes('无法克隆'), 'clone rejected')
    assert.equal(definitions.list().length, count)
    assert.equal(root.querySelector('[data-node-title]'), title)
    assert.equal(title.value, '离线改动')
    offline = false
    domWindow.dispatchEvent(new domWindow.Event('online'))
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'online retry')
    assert.ok(definitions.load(definitions.get(id)!).graph.nodes.some((item) => item.title === '离线改动'))
    row('confirmation').click()
    row(id).click()
  })

  await t.test('typing preserves focus and a manual run waits for the latest graph', async () => {
    const id = workbench.navigation.querySelector<HTMLElement>('[data-workflow-id][aria-current]')!.dataset.workflowId!
    const node = root.querySelector<HTMLElement>('[data-node-id="bash"]')!
    node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
    const title = root.querySelector<HTMLInputElement>('[data-node-title]')!
    title.focus()
    title.value = '自动保存测试'
    title.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    await waitFor(() => !root.querySelector('.fx-save-status')!.textContent, 'debounced title saved')
    assert.equal(document.activeElement, title)
    assert.ok(definitions.load(definitions.get(id)!).graph.nodes.some((node) => node.title === title.value))
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    command.value = 'echo just-before-run'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    root.querySelector<HTMLElement>('[data-action="run"]')!.click()
    await waitFor(() => root.querySelector('[data-node-run-context] .completed'), 'manual run completed')
    assert.match(root.querySelector('[data-node-run-context]')!.textContent!, /just-before-run/)
    assert.match(root.querySelector('.fx-node .fx-terminal-log')!.textContent!, /just-before-run/)
    assert.equal(root.querySelector('.fx-history-topbar, [data-run-panel], [data-action="cancel-run"]'), null)
  })
})

test('workbench exports pending edits and opens a new workflow only after successful import', async (t) => {
  const workflowDir = makeTempDir('ui-transfer-')
  writeSteps(workflowDir, 'alpha', ['bash', { command: 'echo original' }])
  writeSteps(workflowDir, 'beta', ['delay', { durationMs: 0 }])
  const host = await hostFor(t, { workflowDir })
  const { domWindow, workbench, root, row, choose, rename } = mountWorkbench(t, host)
  await waitFor(() => row('alpha')?.hasAttribute('aria-current'), 'workflow list')
  const downloads: { name: string; text: Promise<string> }[] = []
  t.mock.method(domWindow.HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, text: resolveObjectURL(this.href)!.text() })
    URL.revokeObjectURL(this.href)
  })
  choose('beta', 'export-workflow')
  await waitFor(() => downloads[0], 'download from another row')
  assert.equal(JSON.parse(await downloads[0]!.text).id, 'beta')
  assert.ok(row('alpha').hasAttribute('aria-current'))
  const title = rename('alpha')
  const request = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (url === '/api/workflows/alpha/title') throw new TypeError('offline')
    return request(url, init)
  }
  try {
    title.focus()
    title.value = '保存失败'
    title.blur()
    choose('alpha', 'export-workflow')
    await waitFor(() => root.querySelector('.fx-toast')?.textContent.includes('改名失败'), 'rename rejected')
    assert.equal(row('alpha').querySelector('bdi')!.textContent, 'alpha')
    assert.equal(downloads.length, 1)
  } finally {
    globalThis.fetch = request
  }
  const retry = rename('alpha')
  retry.value = '示例/流程'
  retry.blur()
  const node = root.querySelector<HTMLElement>('[data-node-id="step1"]')!
  node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
  command.value = 'echo before-export'
  command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
  choose('alpha', 'export-workflow')
  const file = await waitFor(() => downloads[1], 'download after autosave')
  const content = await file.text
  assert.equal(file.name, '示例_流程.flowx.json')
  assert.equal(JSON.parse(content).graph.nodes[0].config.command, command.value)

  let selected = '{'
  t.mock.method(domWindow.HTMLInputElement.prototype, 'click', function (this: HTMLInputElement) {
    assert.equal(this.type, 'file')
    Object.defineProperty(this, 'files', { value: [new File([selected], file.name)] })
    this.dispatchEvent(new domWindow.Event('change'))
  })
  const upload = () => workbench.navigation.querySelector<HTMLButtonElement>('[data-action="import-workflow"]')!.click()
  upload()
  await waitFor(() => document.querySelector('.fx-transfer [role=alert]')?.textContent.includes('JSON'), 'invalid JSON rejected')
  document.querySelector<HTMLButtonElement>('[data-transfer="close"]')!.click()
  await sleep(0)
  assert.ok(row('alpha').hasAttribute('aria-current'))
  assert.equal(root.querySelector('[data-config-key="command"]'), command)
  assert.equal(host.host.ctx.definitions.list().length, 2)
  selected = content
  upload()
  const approve = await waitFor(() => document.querySelector<HTMLButtonElement>('[data-transfer="one"]'), 'review')
  assert.match(document.querySelector('.fx-transfer')!.textContent, /before-export/)
  assert.equal(host.host.ctx.definitions.list().length, 2)
  approve.click()
  await waitFor(() => root.querySelector('.fx-toast')?.textContent.includes('已导入'), 'import complete')
  assert.match(root.querySelector('.fx-toast.success')!.textContent!, /本机配置检查通过/)
  const imported = workbench.navigation.querySelector<HTMLInputElement>('[data-workflow-title]')!
  assert.equal(imported.value, '示例/流程（导入）')
  assert.ok(row(imported.dataset.workflowTitle!).hasAttribute('aria-current'))
  assert.match(root.querySelector('[data-node-id="step1"]')!.textContent, /before-export/)
  assert.equal(host.host.ctx.definitions.list().length, 3)
})

test('import marks a foreign Agent project, explains a failed run and clears the warning on a local selection', async t => {
  const host = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex'] })
  const { root, workbench, domWindow } = mountWorkbench(t, host)
  const selected = JSON.stringify({ id: 'morning', graph: { nodes: [
    { id: 'greet', type: 'agent.call', title: '早安问候', config: { project: 'foreign', text: 'hello' } },
  ], edges: [] } })
  t.mock.method(domWindow.HTMLInputElement.prototype, 'click', function (this: HTMLInputElement) {
    Object.defineProperty(this, 'files', { value: [new File([selected], 'morning.flowx.json')] })
    this.dispatchEvent(new domWindow.Event('change'))
  })
  const upload = await waitFor(() => workbench.navigation.querySelector<HTMLButtonElement>('[data-action="import-workflow"]:not(:disabled)'), 'ready')
  upload.click()
  const approve = await waitFor(() => document.querySelector<HTMLButtonElement>('[data-transfer="one"]'), 'review project')
  assert.match(document.querySelector('.fx-transfer [role=alert]')!.textContent, /找不到项目/)
  approve.click()
  const warning = await waitFor(() => root.querySelector('.fx-node.invalid[data-node-id="greet"] .fx-local-issue'), 'project warning')
  assert.match(warning.textContent!, /找不到项目.*重新选择/)
  assert.match(root.querySelector('.fx-toast.error')!.textContent!, /已导入.*1 个节点.*找不到项目/)
  assert.deepEqual(await host.host.ctx.workflows.list(), [])
  root.querySelector<HTMLButtonElement>('[data-action="run"]')!.click()
  await waitFor(() => root.querySelector('.fx-toast.error')?.textContent.includes('运行失败：'), 'failed result')
  assert.match(root.querySelector('.fx-toast.error')!.textContent!, /早安问候.*找不到项目/)
  const card = root.querySelector<HTMLElement>('[data-node-id="greet"]')!
  card.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  card.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  const input = root.querySelector<HTMLInputElement>('[data-config-key="project"]')!
  assert.equal(input.value, 'foreign')
  const set = (value: string) => {
    input.value = value
    input.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  }
  const { projects } = await (await host.url('/api/agent')).json()
  const { definitions } = host.host.ctx
  const id = definitions.list()[0].id
  set(projects[0].id)
  await waitFor(() => definitions.load(definitions.get(id)!).graph.nodes[0].config?.project === projects[0].id, 'local project saved')
  assert.equal(root.querySelector('.fx-node.invalid'), null)
  set('foreign-again')
  await waitFor(() => root.querySelector('.fx-node.invalid .fx-local-issue'), 'rechecked after save')
  set('')
  await waitFor(() => !definitions.load(definitions.get(id)!).graph.nodes[0].config?.project, 'unbound saved')
  assert.equal(root.querySelector('.fx-node.invalid'), null)
  assert.equal(root.querySelector('[data-config-key="project"]'), input)
})

test('workflow menu actions use the chosen row and preserve unrelated editor state', async (t) => {
  const workflowDir = makeTempDir('ui-workflow-menu-')
  writeSteps(workflowDir, 'alpha', ['bash', { command: 'echo original' }])
  writeSteps(workflowDir, 'beta', ['delay', { durationMs: 0 }])
  const host = await hostFor(t, { workflowDir })
  const { definitions, workflows } = host.host.ctx
  await workflows.start('beta')
  await workflows.waitForIdle()
  const { domWindow, workbench, root, row, rightClick, choose, rename } = mountWorkbench(t, host)
  await waitFor(() => row('alpha')?.hasAttribute('aria-current'), 'workflow list')

  await t.test('right-click targets the pointer row without selecting it and dismisses on outside press or scroll', () => {
    const menu = () => workbench.navigation.querySelector<HTMLElement>('.fx-workflow-menu')
    assert.equal(workbench.navigation.querySelector('[data-action="workflow-menu"]'), null)
    rightClick('beta')
    assert.equal(menu()!.style.left, '100px')
    assert.equal(menu()!.style.top, '150px')
    assert.equal(document.activeElement, menu()!.firstElementChild)
    assert.equal(row('beta').getAttribute('aria-expanded'), 'true')
    assert.ok(row('alpha').hasAttribute('aria-current'))
    rightClick('alpha', domWindow.innerWidth - 1, domWindow.innerHeight - 1)
    assert.equal(menu()!.style.transformOrigin, 'right bottom')
    assert.equal(row('beta').getAttribute('aria-expanded'), 'false')
    assert.equal(workbench.navigation.querySelectorAll('.fx-workflow-menu').length, 1)
    root.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    assert.equal(menu(), null)
    rightClick('beta')
    workbench.navigation.querySelector('.fx-workflow-tree')!.dispatchEvent(new domWindow.Event('scroll'))
    assert.equal(menu(), null)
  })

  await t.test('copy ID and dismiss the menu with the keyboard', async () => {
    const current = root.querySelector('.fx-workflow-title')
    row('beta').focus()
    row('beta').dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))
    assert.equal(row('beta').getAttribute('aria-expanded'), 'true')
    document.activeElement!.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    assert.equal(document.activeElement?.getAttribute('data-action'), 'delete-workflow')
    domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(document.activeElement, row('beta'))
    assert.equal(workbench.navigation.querySelector('.fx-workflow-menu'), null)
    let copied = ''
    Object.defineProperty(domWindow.navigator, 'clipboard', {
      value: { writeText: async (id: string) => { copied = id } }, configurable: true,
    })
    choose('beta', 'copy-workflow-id')
    await waitFor(() => root.querySelector('.fx-toast')?.textContent === '已复制工作流 ID', 'ID copied')
    assert.equal(copied, 'beta')
    assert.equal(workbench.navigation.querySelector('.fx-workflow-menu'), null)
    Object.defineProperty(domWindow.navigator, 'clipboard', { value: undefined })
    choose('alpha', 'copy-workflow-id')
    const field = modal().querySelector('textarea')!
    assert.equal(field.value, 'alpha')
    assert.ok(field.readOnly)
    assert.equal(field.selectionStart, 0)
    assert.equal(field.selectionEnd, field.value.length)
    answerModal('关闭')
    assert.equal(root.querySelector('.fx-workflow-title'), current)
  })

  await t.test('clone flushes edits and deleting the source keeps the copy open', async () => {
    const title = () => workbench.navigation.querySelector<HTMLInputElement>('[data-workflow-title]')!
    const id = 'alpha'
    const source = rename(id)
    source.value = '等待克隆'
    source.blur()
    const node = root.querySelector<HTMLElement>('[data-node-id="step1"]')!
    node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
    const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
    command.value = 'echo before-clone'
    command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
    choose(id, 'clone-workflow')
    await waitFor(() => title()?.value === '等待克隆（副本）', 'clone opened')
    const copyId = title().dataset.workflowTitle!
    assert.notEqual(id, copyId)
    assert.equal(document.activeElement, title())
    assert.ok(row(copyId).hasAttribute('aria-current'))
    assert.match(root.querySelector('[data-node-id="step1"]')!.textContent, /before-clone/)
    assert.deepEqual(definitions.load(definitions.get(copyId)!).graph, definitions.load(definitions.get(id)!).graph)
    assert.equal(root.querySelector('[data-run-panel]'), null)
    const current = root.querySelector('[data-world]')
    choose(id, 'delete-workflow')
    assert.ok(modal().textContent.includes('等待克隆') && modal().textContent.includes(id))
    assert.match(modal().textContent, /永久删除画布文件.*执行历史会保留/)
    assert.equal(document.activeElement?.textContent, '取消')
    answerModal('取消')
    await Promise.resolve()
    assert.ok(row(id) && definitions.get(id))
    choose(id, 'delete-workflow')
    answerModal('确认删除')
    await waitFor(() => !row(id), 'non-selected workflow removed')
    assert.equal(definitions.get(id), undefined)
    assert.equal(root.querySelector('[data-world]'), current)
    assert.ok(definitions.get(copyId))
  })

  await t.test('a late autosave cannot recreate the deleted workflow or its draft', async (t) => {
    const copyId = workbench.navigation.querySelector<HTMLElement>('[data-workflow-id][aria-current]')!.dataset.workflowId!
    const request = globalThis.fetch
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let pending: Promise<Response> | undefined
    globalThis.fetch = (url, init) => {
      if (url !== `/api/workflows/${copyId}/graph`) return request(url, init)
      pending = blocked.then(() => request(url, init))
      return pending
    }
    t.after(() => { release(); globalThis.fetch = request })
    const node = root.querySelector<HTMLElement>('[data-node-id="step1"]')!
    node.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    node.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
    const field = root.querySelector<HTMLInputElement>('[data-node-title]')!
    field.value = '迟到的改动'
    field.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
    assert.ok(pending)
    domWindow.dispatchEvent(new domWindow.Event('pagehide'))
    assert.ok(workbench.drafts.has(`draft:${copyId}`))
    choose(copyId, 'delete-workflow')
    answerModal('确认删除')
    await waitFor(() => !row(copyId), 'active copy removed')
    release()
    assert.equal((await pending).status, 412)
    assert.equal(definitions.get(copyId), undefined)
    assert.equal(workbench.drafts.has(`draft:${copyId}`), false)
    assert.ok(row('beta').hasAttribute('aria-current'))
  })

  await t.test('deleting from history closes playback and the last deletion leaves creation available', async () => {
    assert.ok(row('beta').hasAttribute('aria-current'))
    root.querySelector<HTMLElement>('[data-action="toggle-runpanel"]')!.click()
    const run = await waitFor(() => root.querySelector<HTMLElement>('[data-action="open-history"]'), 'existing run')
    run.click()
    await waitFor(() => root.querySelector('[data-action="close-history"]'), 'history opened')
    choose('beta', 'delete-workflow')
    answerModal('确认删除')
    await waitFor(() => !row('beta'), 'removed last workflow')
    assert.equal(root.querySelector('[data-action="close-history"]'), null)
    assert.equal(root.querySelector('.fx-workflow-title')!.textContent, '')
    assert.match(root.textContent!, /还没有工作流/)
    assert.equal(root.querySelector('.fx-sidebar'), null)
    assert.equal(root.querySelector('.fx-zoom-bar'), null)
    workbench.navigation.querySelector<HTMLButtonElement>('[data-action="new-workflow"]')!.click()
    await waitFor(() => workbench.navigation.querySelector('[data-workflow-title]'), 'created after empty state')
    assert.equal(definitions.list().length, 1)
  })

  await t.test('a new workflow survives Escape and a failed deletion, then deletes on confirmation', async t => {
    const id = definitions.list()[0]!.id
    const request = globalThis.fetch
    let deletes = 0
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/workflows/' + id && init?.method === 'DELETE' && ++deletes === 1) {
        return Response.json({ error: { message: 'offline' } }, { status: 503 })
      }
      return request(url, init)
    })
    choose(id, 'delete-workflow')
    assert.match(modal().textContent, /未命名工作流/)
    modal().dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(document.querySelector('.fx-modal'), null)
    assert.equal(document.activeElement, row(id))
    assert.ok(definitions.get(id))
    assert.equal(deletes, 0)
    choose(id, 'delete-workflow')
    answerModal('确认删除')
    await waitFor(() => root.querySelector('.fx-toast')?.textContent?.includes('offline'), 'deletion error')
    assert.ok(row(id).hasAttribute('aria-current'))
    assert.ok(definitions.get(id))
    assert.equal(root.inert, false)
    choose(id, 'delete-workflow')
    answerModal('确认删除')
    await waitFor(() => !row(id), 'newly created workflow deleted')
    assert.equal(definitions.list().length, 0)
    assert.equal(deletes, 2)
  })
})

test('a stale workbench cannot run, overwrite or delete a newer canvas and can save its own copy', async t => {
  const workflowDir = makeTempDir('ui-stale-canvas-')
  writeSteps(workflowDir, 'editing', ['delay', { durationMs: 0 }])
  const host = await hostFor(t, { workflowDir })
  const { definitions, workflows } = host.host.ctx
  const { root, domWindow, choose } = mountWorkbench(t, host)
  await waitFor(() => root.querySelector('[data-node-id="step1"]'), 'original canvas')
  const newer = definitions.saveGraph({
    id: 'editing', nodes: [{ id: 'other', type: 'delay', config: { durationMs: 1 } }], edges: [],
  })
  root.querySelector<HTMLElement>('[data-action="run"]')!.click()
  await waitFor(() => root.querySelector('.fx-toast')?.textContent?.includes('版本'), 'stale run rejected', 1500)
  assert.deepEqual(await workflows.list(), [])
  const card = root.querySelector('[data-node-id="step1"]')!
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true }))
  const field = root.querySelector<HTMLInputElement>('[data-config-key="durationMs"]')!
  field.value = '50'
  field.dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  const saveCopy = await waitFor(() => root.querySelector<HTMLElement>('[data-action="save-draft-copy"]'), 'conflict')
  assert.equal(definitions.get('editing')!.revision, newer.revision)
  saveCopy.click()
  const copy = await waitFor(() => definitions.list().find(w => w.id !== 'editing'), 'draft copied')
  assert.equal(definitions.load(definitions.get(copy.id)!).graph.nodes[0]!.config?.durationMs, 50)
  choose('editing', 'delete-workflow')
  answerModal('确认删除')
  await waitFor(() => root.querySelector('.fx-toast')?.textContent?.includes('删除失败'), 'stale delete rejected')
  assert.equal(definitions.get('editing')!.revision, newer.revision)
})

test('reopening a pending draft after a temporary save failure retries the save', async (t) => {
  const workflowDir = makeTempDir('ui-restore-canvas-')
  writeSteps(workflowDir, 'editing', ['delay', { durationMs: 0 }])
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const current = definitions.get('editing')!
  const draft = definitions.load(current).graph
  const nodes = [...draft.nodes, { id: 'second', type: 'delay' }]
  const drafts = new Map([['draft:editing', {
    revision: current.revision, draft: { nodes, edges: [] }, error: { code: 'NETWORK', retryable: true },
  }]])
  const { root } = mountWorkbench(t, host, drafts)
  await waitFor(() => !drafts.has('draft:editing'), 'pending edit saved')
  await waitFor(() => root.querySelector('[data-node-id="second"]'), 'restored canvas rendered')
  assert.equal(root.querySelector('.fx-save-status')!.textContent, '')
  assert.deepEqual(definitions.load(definitions.get('editing')!).graph, { nodes, edges: [] })
})

test('toolbar deletes the selection and context menu deletes only the clicked node and its edges', async t => {
  const workflowDir = makeTempDir('ui-delete-node-')
  writeLoopWorkflow(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const saved = () => definitions.load(definitions.get('loop-test')!).graph
  const original = saved()
  const { root, domWindow } = mountWorkbench(t, host)
  const card = (id: string) => root.querySelector<HTMLElement>(`.fx-node[data-node-id="${id}"]`)!
  const more = () => root.querySelector<HTMLButtonElement>('.fx-zoom-bar [data-action="more-menu"]')
  const actions = () => root.querySelector<HTMLElement>('.fx-more-menu')!
  const toolbarDelete = () => root.querySelector<HTMLButtonElement>('.fx-more-menu [data-action="delete-node"]')
  const menuDelete = () => root.querySelector<HTMLButtonElement>('.fx-node-menu [data-action="delete-node"]')
  const select = (id: string) => {
    card(id).dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    card(id).dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  }
  const rightClick = (id: string) => {
    const target = card(id).querySelector('.fx-node-title')!
    for (const type of ['pointerdown', 'contextmenu', 'pointerup']) {
      const event = new domWindow.MouseEvent(type, { bubbles: true, button: 2, cancelable: true })
      target.dispatchEvent(event)
      if (type === 'contextmenu') assert.ok(event.defaultPrevented)
    }
    assert.equal(menuDelete()?.textContent, '删除节点')
    assert.equal(root.querySelector('.dragging'), null)
  }
  await waitFor(() => card('manual'), 'loop workflow')
  const toolbar = root.querySelector('.fx-zoom-bar')!
  assert.equal(toolbar.textContent, '添加节点历史触发')
  const history = toolbar.querySelector<HTMLButtonElement>('[data-action="toggle-runpanel"]')!
  const trigger = toolbar.querySelector<HTMLButtonElement>('[data-action="run"]')!
  assert.equal(more(), null)
  select('manual')
  assert.equal(more()?.textContent, '更多')
  assert.equal(actions().hidden, true)
  assert.ok(history.isConnected && trigger.isConnected)
  history.click()
  assert.equal(toolbar.querySelector('.fx-run-head strong')!.textContent, '历史')
  more()!.click()
  assert.equal(toolbar.querySelector('[data-run-panel]'), null)
  assert.equal(actions().hidden, false)
  const add = actions().querySelector<HTMLButtonElement>('[data-action="add-node-focus"]')!
  assert.equal(add.textContent, '添加节点')
  assert.equal(document.activeElement, add)
  assert.equal(toolbarDelete()?.textContent, '删除节点')
  add.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(document.activeElement, toolbarDelete())
  toolbarDelete()!.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.activeElement, more())
  assert.equal(more()!.getAttribute('aria-expanded'), 'false')
  assert.ok(card('manual').classList.contains('selected'))
  more()!.click()
  add.click()
  assert.ok(root.querySelector('[data-palette-search]'))
  assert.equal(more(), null)
  select('manual')
  root.querySelector<HTMLButtonElement>('.fx-inspector-head [data-action="back"]')!.click()
  assert.equal(toolbarDelete(), null)
  rightClick('repeat')
  assert.equal(root.querySelector('.fx-sidebar'), null)
  document.body.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  assert.equal(menuDelete(), null)
  select('manual')
  rightClick('repeat')
  domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(menuDelete(), null)
  assert.ok(card('manual').classList.contains('selected'))
  assert.deepEqual(saved(), original)

  rightClick('repeat')
  menuDelete()!.click()
  assert.equal(menuDelete(), null)
  assert.ok(card('manual').classList.contains('selected'))
  await waitFor(() => saved().nodes.length === 5, 'context menu deletion saved')
  const remaining = original.edges.filter(edge => edge.from !== 'repeat' && edge.to !== 'repeat')
  assert.deepEqual(saved().edges, remaining)
  select('check')
  const run = root.querySelector<HTMLButtonElement>('.fx-zoom-bar [data-action="run-menu"]')!
  run.click()
  more()!.click()
  assert.equal(run.getAttribute('aria-expanded'), 'false')
  document.body.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  assert.equal(actions().hidden, true)
  more()!.click()
  toolbarDelete()!.click()
  assert.equal(toolbarDelete(), null)
  assert.equal(root.querySelector('.fx-sidebar'), null)
  await waitFor(() => saved().nodes.length === 4, 'toolbar deletion saved')
  assert.deepEqual(saved().nodes, original.nodes.filter(node => !['repeat', 'check'].includes(node.id)))
  assert.deepEqual(saved().edges, [])
})

test('WebKit menu clicks delete disconnected nodes without disturbing the scheduled path', async t => {
  const workflowDir = makeTempDir('ui-delete-disconnected-')
  const nodes = [
    { id: 'timer', type: 'trigger.schedule', config: { cron: '0 8 * * *' }, position: { x: 60, y: 260 } },
    { id: 'first', type: 'delay', config: { durationMs: 1 }, position: { x: 450, y: 80 } },
    { id: 'last', type: 'delay', config: { durationMs: 2 }, position: { x: 830, y: 80 } },
  ]
  const edges = [{ id: 'entry', from: 'timer', to: 'first' }, { id: 'next', from: 'first', to: 'last' }]
  writeGraph(workflowDir, { id: 'scheduled', graph: { edges, nodes: [
    ...nodes,
    { id: 'manual', type: 'trigger.manual', position: { x: 100, y: 80 } },
    { id: 'check', type: 'flow.if', config: { left: true }, position: { x: 410, y: 340 } },
  ] } })
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const saved = () => definitions.load(definitions.get('scheduled')!).graph
  const { root, domWindow } = mountWorkbench(t, host)
  const main = document.createElement('main')
  main.tabIndex = -1
  document.body.append(main)
  main.append(root)
  const card = (id: string) => root.querySelector<HTMLElement>(`[data-node-id="${id}"]`)
  const clickDelete = (menu: string, id: string) => {
    const button = root.querySelector<HTMLButtonElement>(`${menu} [data-action="delete-node"]`)!
    const target = button.querySelector('svg')!
    const mouse = (type: string) => target.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, cancelable: true }))
    mouse('pointerdown')
    // WebKit focuses the nearest focusable ancestor on button mousedown.
    if (mouse('mousedown')) main.focus()
    assert.ok(button.isConnected && !button.closest('[hidden]'), 'menu stays open until click')
    assert.ok(card(id), 'press alone does not delete')
    mouse('pointerup')
    mouse('mouseup')
    mouse('click')
    assert.equal(card(id), null)
  }
  const check = await waitFor(() => card('check'), 'disconnected condition')
  assert.ok(check.classList.contains('invalid'))
  card('manual')!.dispatchEvent(new domWindow.MouseEvent('contextmenu', { bubbles: true, button: 2 }))
  clickDelete('.fx-node-menu', 'manual')
  await waitFor(() => saved().nodes.length === 4, 'manual trigger deletion saved')
  card('check')!.querySelector<HTMLButtonElement>('.fx-node-title')!.click()
  root.querySelector<HTMLButtonElement>('[data-action="more-menu"]')!.click()
  clickDelete('.fx-more-menu', 'check')
  await waitFor(() => saved().nodes.length === 3, 'condition deletion saved')
  assert.deepEqual(saved(), { nodes, edges })
})

test('toast announcements survive rerenders and do not repeat on unrelated updates', t => {
  t.after(installDom(undefined, true))
  const rootEl = document.createElement('main')
  document.body.append(rootEl)
  const app = { rootEl, state: createState(), toastTimer: null }
  renderEditor(app)
  const status = rootEl.querySelector('[data-announcements] [role="status"]')!
  const alert = rootEl.querySelector('[data-announcements] [role="alert"]')!
  assert.equal(status.textContent, '')
  assert.equal(alert.textContent, '')
  showToast(app, '已保存', 'success')
  assert.equal(status.textContent, '已保存')
  const text = status.firstChild
  renderEditor(app)
  assert.ok(status.isConnected && alert.isConnected)
  assert.equal(status.firstChild, text)
  assert.equal(rootEl.querySelector('[data-toast-slot]')!.getAttribute('aria-hidden'), 'true')
  showToast(app, '运行失败', 'error')
  assert.equal(status.textContent, '')
  assert.equal(alert.textContent, '运行失败')
})

test('help preserves unfinished JSON, focus and scroll and Run checks even a closed inspector', async t => {
  const workflowDir = makeTempDir('ui-unfinished-config-')
  writeLoopWorkflow(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const saved = () => definitions.load(definitions.get('loop-test')!).graph.nodes.find(n => n.id === 'hello')!.config
  const { root, domWindow } = mountWorkbench(t, host)
  const request = globalThis.fetch
  let launches = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/api/runs') && init?.method === 'POST') {
      launches++
      return Response.json({ message: 'intercepted' }, { status: 409 })
    }
    return request(url, init)
  }
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!
  const env = () => root.querySelector<HTMLTextAreaElement>('[data-config-key="env"]')!
  const input = (text: string) => {
    env().value = text
    env().dispatchEvent(new domWindow.Event('input', { bubbles: true }))
  }
  await waitFor(() => find('[data-node-id="hello"]'), 'load loop')
  find('[data-node-id="hello"] .fx-node-title').click()
  const original = env()
  const name = find('[data-node-title]') as HTMLInputElement
  assert.ok(name.labels?.[0].textContent.includes('节点标题'))
  assert.equal(name.required, true)
  assert.ok((find('[data-config-key="command"]') as HTMLTextAreaElement).required)
  assert.ok(original.labels?.[0].textContent.includes('env'))
  assert.equal(original.required, false)
  input('{"EXAMPLE":')
  assert.equal(find('[data-announcements]').textContent, '')
  const error = original.parentElement!.querySelector('[data-field-error]')!
  assert.ok(error.textContent)
  assert.equal(original.getAttribute('aria-describedby'), error.id)
  const help = find('[data-action="toggle-help"]')
  help.focus()
  find('.fx-side-scroll').scrollTop = 8
  for (const open of [true, false]) {
    help.click()
    assert.equal(help.getAttribute('aria-expanded'), String(open))
    assert.equal(!!find('[data-help-popover]'), open)
    assert.equal(document.activeElement, help)
    assert.equal(find('.fx-side-scroll').scrollTop, 8)
    assert.equal(env(), original)
    assert.equal(env().value, '{"EXAMPLE":')
    assert.equal(env().getAttribute('aria-invalid'), 'true')
    assert.ok(error.textContent)
  }
  find('.fx-panel-close').click()
  assert.equal(env(), null)
  find('[data-action="run"]').click()
  await waitFor(() => env() && document.activeElement === env(), 'focus the first unfinished field')
  assert.match(find('[data-announcements] [role="alert"]').textContent, /修正/)
  assert.equal(env().value, '{"EXAMPLE":')
  assert.equal(env().getAttribute('aria-invalid'), 'true')
  assert.equal(saved()?.env, undefined)
  assert.equal(launches, 0)
  input('{"EXAMPLE":"ok"}')
  assert.equal(env().getAttribute('aria-invalid'), 'false')
  assert.equal(env().parentElement!.querySelector('[data-field-error]')!.textContent, '')
  await waitFor(() => JSON.stringify(saved()?.env) === '{"EXAMPLE":"ok"}', 'save corrected JSON')
  find('[data-action="run"]').click()
  await waitFor(() => launches === 1, 'allow Run only after correction')
})

test('a full editor render restores raw JSON and scroll only for the same inspector', t => {
  t.after(installDom(undefined, true))
  const rootEl = document.createElement('main')
  document.body.append(rootEl)
  const nodes = [{ id: 'a', type: 'custom.task' }, { id: 'b', type: 'custom.task' }]
  const state = Object.assign(createState(), {
    loading: false, workflow: { id: 'example' }, selectedNodeId: 'a', draft: { nodes, edges: [] },
  })
  const app = { rootEl, state }
  const scroll = () => rootEl.querySelector<HTMLElement>('.fx-side-scroll')!
  const config = () => rootEl.querySelector<HTMLTextAreaElement>('[data-config-json]')!
  renderEditor(app)
  config().value = '{"unfinished":'
  onInput(app, { target: config() })
  scroll().scrollTop = 120
  renderEditor(app)
  assert.equal(scroll().scrollTop, 120)
  assert.equal(config().value, '{"unfinished":')
  assert.equal(config().getAttribute('aria-invalid'), 'true')
  state.selectedNodeId = 'b'
  renderEditor(app)
  assert.equal(scroll().scrollTop, 0)
  assert.equal(config().value, '{}')
  assert.equal(scroll().querySelector('.invalid'), null)
  state.selectedNodeId = 'a'
  state.nodeMeta = [{ name: 'custom.task', inputSchema: { properties: { command: { type: 'string' } } } }]
  renderEditor(app)
  assert.equal(rootEl.querySelector<HTMLTextAreaElement>('textarea.invalid[readonly]')!.value, '{"unfinished":')
  rootEl.querySelector<HTMLButtonElement>('textarea.invalid + [data-field-error] + button')!.click()
  assert.equal(state.workflow.invalidFields.size, 0)
  assert.equal(scroll().querySelector('.invalid'), null)
})

test('a plugin node view edits its own fields and resets dependent labels without moving the inspector', async t => {
  t.after(installDom(undefined, true))
  const rootEl = document.createElement('main')
  document.body.append(rootEl)
  const node = { id: 'target', type: 'sample.pick', config: { source: 'old', item: 'old-item' },
    fieldLabels: { item: { value: 'old-item', label: 'Old item' } } }
  const draft = { nodes: [{ id: 'first', title: 'First', type: 'example' }, node],
    edges: [{ id: 'link', from: 'first', to: 'target' }] }
  const view = {
    summary: () => 'Selected ' + node.config.source,
    field({ key, upstream }: { key: string; upstream: () => { title: string }[] }) {
      if (key !== 'source') return
      const input = document.createElement('input')
      input.dataset.configKey = key
      input.value = upstream()[0]!.title
      return [input]
    },
    resetFields: ({ key }: { key: string }) => key === 'source' ? ['item'] : undefined,
  }
  const meta = { name: node.type, plugin: 'sample', inputSchema: { properties: {
    source: { type: 'string' }, item: { type: 'string' },
  } } }
  const workflow = { id: 'example', graph: structuredClone(draft),
    check: { issues: [{ kind: 'local', nodeId: 'target', message: 'Check the connection' }] } }
  const state = Object.assign(createState(), {
    nodeMeta: [meta], loading: false, workflow, selectedNodeId: node.id, draft,
  })
  const app = { rootEl, state }
  const field = () => rootEl.querySelector<HTMLInputElement>('[data-config-key="source"]')!
  const scroll = () => rootEl.querySelector<HTMLElement>('.fx-side-scroll')!
  const summary = () => rootEl.querySelector('[data-node-id="target"] .fx-node-config')!.textContent
  renderEditor(app)
  assert.notEqual(summary(), 'Selected old')
  state.nodeView = (owner: string) => owner === 'sample' ? view : undefined
  refreshNodeSummaries(app)
  assert.equal(summary(), 'Selected old')
  renderEditor(app)
  const warnings = () => rootEl.querySelector<HTMLElement>('[data-node-warnings]')!
  warnings().getBoundingClientRect = () => ({ height: 54 } as DOMRect)
  assert.equal(field().value, 'First')
  field().focus()
  scroll().scrollTop = 80
  onInput(app, { target: field() })
  assert.equal(summary(), 'Selected First')
  assert.deepEqual(node.config, { source: 'First' })
  assert.deepEqual(node.fieldLabels, {})
  assert.equal(scroll().scrollTop, 80)
  assert.equal(document.activeElement, field())
  assert.equal(warnings().style.minHeight, '54px')
  workflow.graph = structuredClone(draft)
  refreshCatalogCards(app, { checksOnly: true })
  assert.equal(warnings().style.minHeight, '')
  assert.equal(warnings().textContent, 'Check the connection')
  assert.equal(scroll().scrollTop, 80)
  assert.deepEqual(draft.edges, [{ id: 'link', from: 'first', to: 'target' }])
  meta.plugin = 'another-plugin'
  renderEditor(app)
  assert.equal(summary(), 'source')
  assert.equal(field().getAttribute('aria-label'), 'source')
  warnings().getBoundingClientRect = () => ({ height: 46 } as DOMRect)
  field().value = 'another value'
  onInput(app, { target: field() })
  assert.equal(warnings().style.minHeight, '46px')
  workflow.check.issues = []
  refreshCatalogCards(app, { checksOnly: true })
  assert.equal(warnings().style.minHeight, '')
  assert.equal(warnings().textContent, '')
})

test('node buttons and inspector edit existing outputs, merges and loop returns without dragging', async t => {
  const workflowDir = makeTempDir('ui-keyboard-graph-')
  writeLoopWorkflow(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const saved = () => definitions.load(definitions.get('loop-test')!).graph
  const { root, domWindow } = mountWorkbench(t, host)
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!
  const title = (id: string) => find(`[data-node-id="${id}"] button.fx-node-title`)
  const open = async (id: string) => {
    title(id).click()
    assert.equal(document.activeElement, find('.fx-node-controls summary'))
    find('.fx-node-controls summary').click()
    await waitFor(() => find('[data-output]'), 'show existing targets')
  }
  const connect = (port: string, id: string) => {
    const row = find(`[data-output="${port}"]`)
    const button = row.querySelector<HTMLButtonElement>('[data-action="connect-node"]')!
    assert.ok(button.disabled)
    row.querySelector<HTMLButtonElement>('.fx-dropdown')!.click()
    const choices = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    assert.ok(!choices.some(item => item.textContent.endsWith(' · manual')))
    assert.ok(!choices.some(item => item.textContent.endsWith(' · ' + find('.fx-node.selected').dataset.nodeId)))
    choices.find(item => item.textContent.endsWith(' · ' + id))!.click()
    assert.ok(!button.disabled)
    button.click()
    assert.equal(document.activeElement, find('.fx-edge-panel .fx-back-btn'))
  }
  await waitFor(() => title('hello'), 'load keyboard controls')
  title('hello').focus()
  title('hello').dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  assert.equal(document.activeElement, title('hello'))
  await open('hello')
  find('[data-direction="ArrowDown"]').click()
  assert.match(find('.fx-move-status').textContent, /向下/)
  await waitFor(() => saved().nodes.find(n => n.id === 'hello')!.position?.y === 56, 'save position')
  assert.deepEqual(saved().nodes.find(n => n.id === 'hello')!.position, { x: 336, y: 56 })
  find('[data-action="inspect-edge"]').click()
  assert.equal(document.activeElement, find('.fx-edge-panel .fx-back-btn'))
  find('[data-action="delete-edge"]').click()
  assert.equal(document.activeElement, title('hello'))
  await waitFor(() => !saved().edges.some(e => e.from === 'hello'), 'remove return edge')
  await open('hello')
  connect('out', 'repeat')
  await waitFor(() => saved().edges.some(e => e.from === 'hello' && e.to === 'repeat'), 'close loop')
  find('.fx-back-btn').click()
  assert.equal(document.activeElement, title('hello'))
  await open('repeat')
  assert.ok(find('[data-output="body"]') && find('[data-output="done"]'))
  await open('check')
  connect('true', 'fallback')
  await waitFor(() => saved().edges.find(e => e.id === 'edge-check-true')?.to === 'fallback', 'reconnect in place')
  assert.equal(saved().edges.find(e => e.id === 'edge-check-false')!.to, 'fallback')
  assert.equal(saved().edges.length, 6)
})

test('a frame updates only incident paths and release supersedes the queued drag position', async t => {
  const workflowDir = makeTempDir('ui-edge-preview-')
  writeLoopWorkflow(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const savedX = () => definitions.load(definitions.get('loop-test')!).graph.nodes.find(n => n.id === 'hello')!.position!.x
  const { root, domWindow } = mountWorkbench(t, host)
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!
  await waitFor(() => find('[data-edge-id="edge-hello-repeat"]'), 'draw loop')
  const card = find('[data-node-id="hello"]')
  const paths = [...root.querySelectorAll('[data-edges] path')]
  const outgoing = find('[data-edge-line="edge-hello-repeat"]')
  const incoming = find('[data-edge-line="edge-body-hello"]')
  const hit = find('[data-edge-id="edge-hello-repeat"]')
  const plus = find('[data-insert-edge="edge-hello-repeat"]')
  const unrelated = t.mock.method(find('[data-edge-line="edge-check-true"]'), 'setAttribute')
  const before = [incoming.getAttribute('d'), outgoing.getAttribute('d'), plus.style.left]
  const frames: FrameRequestCallback[] = []
  t.mock.method(domWindow, 'requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
  const pointer = (type: string, clientX: number) =>
    card.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true, clientX }))
  pointer('pointerdown', 10)
  for (let x = 20; x <= 70; x++) pointer('pointermove', x)
  assert.equal(frames.length, 1)
  assert.equal(card.style.left, '320px')
  frames.shift()!(0)
  assert.equal(card.style.left, '380px')
  assert.notEqual(incoming.getAttribute('d'), before[0])
  assert.notEqual(outgoing.getAttribute('d'), before[1])
  assert.notEqual(plus.style.left, before[2])
  assert.equal(hit.getAttribute('d'), outgoing.getAttribute('d'))
  assert.equal(savedX(), 320)
  pointer('pointermove', 85)
  pointer('pointerup', 90)
  assert.equal(card.style.left, '400px')
  frames.shift()!(16)
  assert.equal(card.style.left, '400px')
  pointer('pointerdown', 90)
  pointer('pointermove', 120)
  pointer('pointercancel', 120)
  frames.shift()!(32)
  assert.equal(card.style.left, '400px')
  assert.equal(unrelated.mock.callCount(), 0)
  assert.ok(paths.every(path => path.isConnected), 'preserve both SVG layers')
  await waitFor(() => savedX() === 400, 'save only the final point')
})

test('only the initiating pointer can pan, drag or connect and interruption rolls back the preview', async t => {
  const workflowDir = makeTempDir('ui-pointer-owner-')
  writeLoopWorkflow(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions } = host.host.ctx
  const saved = () => definitions.load(definitions.get('loop-test')!).graph
  const before = saved()
  const { root, domWindow } = mountWorkbench(t, host)
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!
  const pointer = (target: HTMLElement, type: string, pointerId: number, clientX = 10) => {
    const event = new domWindow.MouseEvent(type, { bubbles: true, clientX, clientY: 45 })
    target.dispatchEvent(Object.assign(event, { pointerId }))
  }
  await waitFor(() => find('[data-node-id="hello"]'), 'load loop')
  const card = find('[data-node-id="hello"]')
  const canvas = find('.fx-canvas')
  const world = find('.fx-world')
  const transform = world.style.transform
  pointer(canvas, 'pointerdown', 1)
  pointer(card, 'pointerdown', 2)
  pointer(root, 'pointermove', 2, 50)
  pointer(root, 'pointerup', 2)
  assert.equal(world.style.transform, transform)
  pointer(root, 'pointermove', 1, 50)
  assert.notEqual(world.style.transform, transform)
  pointer(root, 'pointercancel', 1)
  assert.equal(world.style.transform, transform)
  assert.ok(!canvas.classList.contains('panning'))
  const left = card.style.left
  pointer(card, 'pointerdown', 3)
  pointer(root, 'pointermove', 3, 60)
  pointer(root, 'pointerup', 4)
  await waitFor(() => card.style.left !== left, 'drag preview frame')
  assert.notEqual(card.style.left, left)
  pointer(root, 'lostpointercapture', 3)
  assert.equal(card.style.left, left)
  pointer(card.querySelector<HTMLElement>('.fx-port.out')!, 'pointerdown', 5)
  pointer(root, 'pointermove', 5, 60)
  pointer(root, 'pointerup', 6, 120)
  assert.ok(root.classList.contains('is-connecting'))
  assert.equal(find('.fx-step-picker'), null)
  domWindow.dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.ok(!root.classList.contains('is-connecting'))
  pointer(root, 'pointerup', 5, 120)
  assert.equal(find('.fx-step-picker'), null)
  assert.deepEqual(saved(), before)
})

test('compact editor reserves the full toolbar width and layers both menus above the inspector', async t => {
  const mount = setupClient(t, { visual: true })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  await mount(['ui-shell'])
  const rootEl = document.createElement('main')
  document.body.append(rootEl)
  const node = { id: 'task', type: 'bash', config: {} }
  const state = Object.assign(createState(), {
    loading: false, workflow: { id: 'example' }, selectedNodeId: node.id, draft: { nodes: [node], edges: [] },
  })
  renderEditor({ rootEl, state })
  const find = (selector: string) => rootEl.querySelector<HTMLElement>(selector)!
  const style = (selector: string) => window.getComputedStyle(find(selector))
  assert.equal(style('.fx-canvas').overflow, 'clip')
  for (const selector of ['.fx-canvas-wrap', '.fx-canvas', '.fx-grid']) {
    assert.equal(style(selector).backgroundColor, 'rgba(0, 0, 0, 0)')
  }
  assert.match(style('.fx-grid').backgroundImage, /radial-gradient/)
  assert.equal(style('.fx-canvas').getPropertyValue('touch-action'), 'pinch-zoom')
  // jsdom parses container queries but has no layout engine. Apply the compact
  // rules to the mounted editor and check the cascade against the desktop rules.
  const compact = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
    .find((rule): rule is CSSContainerRule => 'conditionText' in rule && rule.conditionText === 'workbench (width < 560px)')
  assert.ok(compact)
  const sheet = document.createElement('style')
  sheet.textContent = [...compact.cssRules].map(rule => rule.cssText).join('\n')
  document.head.append(sheet)
  assert.equal(style('.fx-editor-panel').position, 'absolute')
  assert.equal(style('.fx-editor-panel').width, 'auto')
  assert.equal(style('.fx-canvas-wrap').overflow, 'visible')
  assert.ok(Number(style('.fx-zoom-bar').zIndex) > Number(style('.fx-editor-panel').zIndex))
  for (const name of ['run-menu', 'more-menu']) {
    const toggle = find(`.fx-zoom-bar [data-action="${name}"]`)
    toggle.focus()
    toggle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    const menu = find('.fx-zoom-bar [role="menu"]:not([hidden])')
    assert.ok(menu.contains(document.activeElement))
    assert.equal(window.getComputedStyle(menu).overflowY, 'auto')
    document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(document.activeElement, toggle)
    assert.ok(menu.hidden)
  }
})

test('node settings keep the default navigation width and reserve scrollbar space when help opens', async t => {
  const mount = setupClient(t, { visual: true })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  await mount(['ui-shell'])
  const node = { id: 'task', type: 'bash', config: {} }
  const state = Object.assign(createState(), {
    loading: false, workflow: { id: 'example' }, selectedNodeId: node.id, draft: { nodes: [node], edges: [] },
  })
  const nav = document.querySelector<HTMLElement>('.fx-shell-nav')!
  const defaultWidth = nav.style.getPropertyValue('--fx-nav-width')
  nav.querySelector('.fx-nav-resizer')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  assert.notEqual(nav.style.getPropertyValue('--fx-nav-width'), defaultWidth)
  for (const open of [false, true]) {
    state.helpNodeId = open ? node.id : null
    const panel = renderEditorPanel(state)
    document.body.append(panel)
    const panelStyle = window.getComputedStyle(panel)
    assert.equal(panelStyle.width, defaultWidth)
    assert.equal(panelStyle.flexGrow, '0')
    assert.equal(panelStyle.flexShrink, '0')
    assert.equal(!!panel.querySelector('[data-help-popover]'), open)
    const style = window.getComputedStyle(panel.querySelector('.fx-side-scroll'))
    assert.equal(style.overflow, 'auto')
    assert.equal(style.scrollbarGutter, 'stable')
    panel.remove()
  }
})

test('node inspector preserves scrolled input and output across polls until the step changes', async t => {
  t.after(installDom('<!doctype html><main></main>', true))
  const rootEl = document.querySelector('main')!
  const state = createState()
  const node = { id: 'task', type: 'bash', config: { command: 'echo 11' } }
  Object.assign(state, {
    loading: false, workflow: { id: 'example' }, selectedWorkflowId: 'example', selectedNodeId: node.id,
    draft: { nodes: [node], edges: [] }, dismissedRunIds: new Set(['first']),
  })
  const app = { state, rootEl, refreshRunsInFlight: false }
  rootEl.append(renderEditorPanel(state))
  assert.equal(rootEl.querySelector('[data-action="delete-node"]'), null)
  assert.equal(rootEl.querySelector('.fx-inspector-head > [data-action="back"]:last-child')?.textContent, '关闭')
  let run = { runId: 'first', status: 'running' }
  const data = { graph: { nodeId: node.id }, callIndex: 1, attempt: 1, node: node.type }
  const events = [
    { type: 'step/started', data: { ...data, input: node.config } },
    { type: 'step/completed', data: { ...data, output: { stdout: 'line\n'.repeat(30) } } },
  ]
  let failDetail = false, detailReads = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('/api/runs?')) return Response.json({ runs: [run] })
    detailReads++
    if (failDetail) throw new Error('temporary failure')
    return Response.json({ run, events })
  })
  const poll = (forceDetail = false) => refreshRuns(app, { silent: true, preservePanel: false, forceDetail })
  const pre = (section: string) => rootEl.querySelector<HTMLElement>('pre[data-section="' + section + '"]')!
  await poll()
  const output = pre('output')
  output.scrollTop = 100
  output.scrollLeft = 15
  pre('input').scrollTop = 10
  await poll()
  await poll(true)
  const before = detailReads
  await Promise.all([poll(), poll(true), poll()])
  await waitFor(() => !app.refreshRunsInFlight)
  assert.equal(detailReads, before + 1, 'a background poll must not swallow an explicit detail refresh')
  assert.equal(pre('output'), output)
  run.status = 'completed'
  failDetail = true
  await poll()
  assert.ok(rootEl.querySelector('.fx-node-run-context-head .running'))
  assert.equal(pre('output'), output)
  failDetail = false
  await poll()
  assert.ok(rootEl.querySelector('.fx-node-run-context-head .completed'))
  assert.equal(pre('input').scrollTop, 10)
  assert.equal(pre('output').scrollTop, 100)
  assert.equal(pre('output').scrollLeft, 15)
  run = { ...run, runId: 'second' }
  await poll()
  assert.equal(pre('output').scrollTop, 0)
})

test('continuous node edits have a maximum save delay, debounce pauses and flush on change', async t => {
  t.after(installDom('<!doctype html><input data-node-title>', true))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const state = createState()
  const node = { id: 'step', type: 'js', title: 'start' }
  const draft = { nodes: [node], edges: [] }
  const workflow = { id: 'edit', graph: draft }
  Object.assign(state, { draft, workflow, selectedNodeId: node.id })
  const app = { state }
  const input = document.querySelector('input')!
  input.addEventListener('input', event => onInput(app, event))
  input.addEventListener('change', event => onChange(app, event))
  const writes: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    writes.push(JSON.parse(String(init.body)).nodes[0].title)
    return Response.json({ workflow })
  })
  const type = (text: string) => {
    input.value = text
    input.dispatchEvent(new window.Event('input'))
  }
  for (let i = 0; i < 10; i++) {
    type('typing-' + i)
    assert.equal(writes.length, 0)
    t.mock.timers.tick(200)
  }
  await state.workflow.edit?.saving
  assert.deepEqual(writes, ['typing-9'])
  type('pause')
  t.mock.timers.tick(399)
  assert.equal(writes.length, 1)
  t.mock.timers.tick(1)
  await state.workflow.edit?.saving
  assert.deepEqual(writes, ['typing-9', 'pause'])
  type('finish')
  input.dispatchEvent(new window.Event('change'))
  await state.workflow.edit?.saving
  t.mock.timers.tick(2500)
  assert.deepEqual(writes, ['typing-9', 'pause', 'finish'])
})

test('node run menu saves edits, isolates live terminal events and restores results in the inspector', async t => {
  const workflowDir = makeTempDir('ui-terminal-')
  writeSteps(workflowDir, 'commands', ['trigger.manual'], ['delay', { durationMs: 0 }],
    ['bash', { command: 'echo before' }], ['human.confirm', { question: 'not reached' }])
  const host = await hostFor(t, { workflowDir })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  const sources = new Map<string, Source>()
  class Source extends EventTarget {
    closed = false
    constructor(url: string) { super(); sources.set(url, this) }
    close() { this.closed = true }
  }
  Object.defineProperty(globalThis, 'EventSource', { value: Source, configurable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'EventSource', previous)
    else delete (globalThis as any).EventSource
  })
  const { root, domWindow } = mountWorkbench(t, host)
  const card = (id: string) => root.querySelector<HTMLElement>('[data-node-id="' + id + '"]')!
  const select = (id: string) => {
    card(id).dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
    card(id).dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  }
  const toggle = () => root.querySelector<HTMLButtonElement>('.fx-zoom-bar [data-action="run-menu"]')
  const item = (mode: string) => root.querySelector<HTMLButtonElement>('.fx-run-menu [data-mode="' + mode + '"]')!
  await waitFor(() => card('step3'), 'canvas')
  select('step1')
  assert.equal(toggle(), null)
  select('step3')
  toggle()!.click()
  assert.equal(root.querySelector<HTMLButtonElement>('.fx-run-menu [role="menuitemcheckbox"]')!.disabled, true)
  assert.equal(document.activeElement, item('through'))
  item('through').dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(document.activeElement, item('only'))
  item('only').dispatchEvent(new domWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.activeElement, toggle())
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'false')

  const command = root.querySelector<HTMLInputElement>('[data-config-key="command"]')!
  command.value = 'echo latest; sleep 0.6; echo warning >&2; exit 7'
  command.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
  toggle()!.click()
  item('only').click()
  const log = await waitFor(() => root.querySelector<HTMLElement>('[data-live-terminal] pre'), 'live terminal')
  const terminal = log.parentElement!
  const line = terminal.querySelector('.fx-terminal-line')!
  const folder = homedir() === process.cwd() ? '~' : basename(process.cwd())
  assert.equal(line.textContent, `${userInfo().username}@${hostname().split('.')[0]} ${folder} % ${command.value}`)
  assert.equal(terminal.querySelector('input, textarea, [contenteditable], [tabindex], .fx-terminal-head'), null)
  assert.equal(toggle()!.disabled, true)
  assert.ok(command.isConnected)
  assert.match(root.querySelector('[data-targeted]')!.textContent!, /echo latest/)
  const { workflows } = host.host.ctx
  const [run] = await workflows.list()
  assert.deepEqual(run!.target, { nodeId: 'step3', mode: 'only' })
  const source = sources.get('/api/runs/' + run!.runId + '/terminal')!
  const push = (attempt: number, chunk: string) => source.dispatchEvent(new MessageEvent('terminal', {
    data: JSON.stringify({ runId: run!.runId, callIndex: 1, attempt, chunks: [{ stream: 'stderr', chunk }] }),
  }))
  push(2, 'wrong attempt')
  assert.equal(log.textContent, '')
  push(1, '<b>live')
  const text = log.querySelector('.stderr')!.firstChild
  push(1, '<b>live</b>\n')
  assert.equal(log.querySelector('.stderr')!.firstChild, text, 'stream appends to the existing text node')
  assert.equal(log.querySelector('b'), null)
  assert.equal(log.querySelector('.stderr')!.textContent, '<b>live</b>\n')
  assert.equal(root.querySelector('[data-targeted] [data-live-output]')!.textContent, log.textContent)
  const transform = () => root.querySelector<HTMLElement>('[data-world]')!.style.transform
  const beforeScroll = transform()
  log.dispatchEvent(new domWindow.WheelEvent('wheel', { deltaY: 100, bubbles: true }))
  assert.equal(transform(), beforeScroll)
  await workflows.waitForIdle()
  sources.get('/api/events')!.dispatchEvent(new Event('run-event'))
  const context = await waitFor(() => root.querySelector('[data-targeted] [data-section="output"]'), 'node output')
  assert.match(context.textContent!, /"exitCode": 7/)
  assert.ok(command.isConnected)
  assert.match(card('step3').querySelector('.fx-terminal-log')!.textContent!, /latest\nwarning/)
  assert.equal(card('step3').querySelector('.fx-terminal-log'), log, 'finishing preserves the terminal and its height')
  assert.equal(terminal.querySelector('.fx-terminal-line'), line)
  assert.equal(terminal.hasAttribute('data-live-terminal'), false)
  assert.equal(terminal.textContent, line.textContent + 'latest\nwarning\n')
  assert.equal(source.closed, true)
  assert.equal((await workflows.get(run!.runId))!.callCount, 1)
  select('step2')
  const originalCard = card('step2')
  toggle()!.click()
  item('through').click()
  await waitFor(() => root.querySelector('[data-targeted] [data-section="output"]')?.textContent?.includes('durationMs'),
    'ordinary step result')
  assert.match(root.querySelector('[data-targeted]')!.textContent!, /运行到此节点/)
  assert.equal(card('step2'), originalCard)
  assert.equal(root.querySelector('.fx-terminal'), null)
  assert.equal((await workflows.list()).length, 2)
})

test('the node menu opts into reuse for one single step and links back to its source', async t => {
  const workflowDir = makeTempDir('ui-reuse-')
  writeSteps(workflowDir, 'reuse', ['bash', { command: 'printf original' }],
    ['bash', { command: 'echo {{input.tag}}-{{step1.stdout}}-{{prev.stdout}}' }])
  const host = await hostFor(t, { workflowDir })
  const { workflows } = host.host.ctx
  const source = await workflows.start('reuse', { tag: 'saved' }, { target: { mode: 'through', nodeId: 'step1' } })
  await workflows.waitForIdle()
  const { root, domWindow } = mountWorkbench(t, host)
  const card = await waitFor(() => root.querySelector<HTMLElement>('[data-node-id="step2"]'), 'second node')
  card.dispatchEvent(new domWindow.MouseEvent('pointerdown', { bubbles: true }))
  card.dispatchEvent(new domWindow.MouseEvent('pointerup', { bubbles: true }))
  const toggle = root.querySelector<HTMLButtonElement>('[data-action="run-menu"]')!
  const reuse = root.querySelector<HTMLButtonElement>('.fx-run-menu [role="menuitemcheckbox"]')!
  const only = root.querySelector<HTMLButtonElement>('.fx-run-menu [data-mode="only"]')!
  toggle.click()
  assert.equal(reuse.getAttribute('aria-checked'), 'false')
  assert.equal(reuse.dataset.source, source.runId)
  reuse.click()
  assert.equal(only.dataset.reuseRunId, source.runId)
  assert.equal(root.querySelector<HTMLElement>('.fx-run-menu [data-mode="through"]')!.dataset.reuseRunId, undefined)
  reuse.click()
  assert.equal(only.dataset.reuseRunId, undefined)
  reuse.click()
  toggle.click()
  toggle.click()
  assert.equal(reuse.getAttribute('aria-checked'), 'false')
  assert.equal(only.dataset.reuseRunId, undefined)
  reuse.click()
  only.click()
  const output = await waitFor(() => root.querySelector('[data-targeted] [data-section="output"]'), 'reused result')
  assert.match(output.textContent!, /saved-original-original/)
  assert.ok(root.querySelector('[data-targeted] [data-action="open-history"][data-run-id="' + source.runId + '"]'))
  const runs = await workflows.list()
  assert.equal(runs.length, 2)
  const single = runs.find(run => run.runId !== source.runId)!
  assert.deepEqual(single.target, { nodeId: 'step2', mode: 'only', reuseRunId: source.runId })
  assert.equal(single.callCount, 1)
})

test('unavailable Weixin keeps its schema and refreshes both warnings and the scheduled switch on binding', async t => {
  const workflowDir = makeTempDir('ui-check-binding-')
  writeSteps(workflowDir, 'notify', ['trigger.schedule', { cron: '0 9 * * *' }], ['weixin.send', { text: '日报' }])
  writeSteps(workflowDir, 'receive', ['trigger.schedule', { cron: '0 9 * * *' }], ['weixin.receive'])
  writeSteps(workflowDir, 'other', ['delay', { durationMs: 5 }])
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-agent',
    'flowx-app-weixin'] })
  const store = connectionStore(host.dataDir)
  const { ctx } = host.host
  const sources = mockEventSource(t)
  ctx.on('flowx/nodes-changed', () => sources[0].emit('nodes-changed', {}))
  const { root, domWindow, row } = mountWorkbench(t, host)
  const warning = (id: string) => row(id).querySelector<HTMLElement>('.fx-workflow-warning')
  const card = await waitFor(() => root.querySelector<HTMLElement>('.fx-node.invalid[data-node-id="step2"]'), 'binding issue')
  const toggle = () => triggerSwitch(row('notify'))
  assert.match(card.textContent, /微信未绑定/)
  assert.equal(card.querySelector('.fx-missing-plugin'), null)
  assert.ok(toggle().disabled)
  assert.match(warning('notify')!.getAttribute('aria-label')!, /微信未绑定/)
  assert.match(warning('receive')!.textContent, /编译错误/)
  assert.equal(warning('other'), null)
  for (const name of ['pointerdown', 'pointerup']) card.dispatchEvent(new domWindow.MouseEvent(name, { bubbles: true }))
  const input = root.querySelector<HTMLTextAreaElement>('[data-config-key="text"]')!
  const panel = root.querySelector('[data-node-warnings]')!
  assert.equal(input.value, '日报')
  assert.match(panel.textContent, /微信未绑定/)
  const bind = () => ctx.plugin({ name: 'bound-weixin', apply(scope) {
    store.save('flowx-app-weixin:weixin', { method: 'qr', sessionId: 'demo', fields: {}, label: 'demo', resourceIds: [] })
    scope.effect(() => () => store.remove('flowx-app-weixin:weixin'))
    scope.provide('weixin', { chatId: 'demo', receive: () => () => {} })
  } })
  const session = bind()
  await waitFor(() => !toggle().disabled && !card.classList.contains('invalid'), 'ready after binding')
  assert.equal(panel.textContent, '')
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  assert.equal(warning('receive'), null)
  ctx.definitions.setTriggersEnabled('notify', true)
  ctx.definitions.setTriggersEnabled('receive', true)
  sources[0].emit('nodes-changed', {})
  await waitFor(() => toggle().getAttribute('aria-checked') === 'true' && row('receive').textContent.includes('已启用'), 'enabled')
  session.dispose()
  await waitFor(() => toggle().disabled && panel.textContent.includes('微信未绑定'), 'binding removed')
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  assert.match(row('receive').textContent, /已停用.*编译错误/)
  assert.match(warning('notify')!.getAttribute('aria-label')!, /微信未绑定/)
  bind()
  await waitFor(() => !toggle().disabled && !warning('receive'), 'cleared on rebind')
  assert.equal(warning('notify'), null)
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  for (const id of ['notify', 'receive']) assert.match(row(id).textContent, /待手动开启/)
  assert.ok(input.isConnected)
  assert.equal(input.value, '日报')
})

test('an Apps disconnect refreshes existing project cards and the sidebar without removing the node type', async t => {
  const workflowDir = makeTempDir('ui-project-binding-')
  writeSteps(workflowDir, 'projects', ['trigger.schedule', { cron: '0 9 29 2 *' }], ['tapd.projects'])
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-tapd'] })
  const { ctx } = host.host
  const store = connectionStore(host.dataDir)
  const bind = () => {
    store.save('flowx-app-tapd:tapd', { method: 'token', fields: {}, accessToken: 'test', label: 'Team', resourceIds: [] })
    ctx.emit('flowx/bindings-changed')
  }
  bind()
  assert.ok((await host.url('/api/workflows/projects/triggers', { method: 'PUT', body: { enabled: true } })).ok)
  const sources = mockEventSource(t)
  ctx.on('flowx/bindings-changed', () => sources[0].emit('nodes-changed', {}))
  const { root, row } = mountWorkbench(t, host)
  const card = await waitFor(() => root.querySelector<HTMLElement>('.fx-node[data-node-id="step2"]'), 'catalog step')
  const toggle = () => triggerSwitch(row('projects'))
  assert.equal(toggle().getAttribute('aria-checked'), 'true')
  assert.ok((await host.url('/api/apps/tapd/disconnect', { method: 'POST', headers: { 'x-flowx-apps': '1' } })).ok)
  await waitFor(() => card.classList.contains('invalid') && toggle().disabled, 'unbound project node')
  assert.match(card.textContent, /TAPD 未绑定/)
  assert.match(row('projects').textContent, /已停用.*编译错误/)
  assert.ok(ctx.nodes.get('tapd.projects'))
  bind()
  await waitFor(() => !card.classList.contains('invalid') && !toggle().disabled, 'project connection restored')
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  assert.doesNotMatch(row('projects').textContent, /编译错误/)
  assert.match(row('projects').textContent, /待手动开启/)
})

test('a runtime failure explains the failed step in the toast and history without creating an editor warning', async t => {
  const workflowDir = makeTempDir('ui-runtime-failure-')
  writeSteps(workflowDir, 'broken', ['trigger.schedule', { cron: '0 9 * * *' }],
    ['js', { code: 'throw new Error("运行时服务不可用")' }])
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-node-js'] })
  host.host.ctx.definitions.setTriggersEnabled('broken', false)
  const { root, row } = mountWorkbench(t, host)
  const action = (name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!
  await waitFor(() => action('run')?.disabled === false, 'editor ready')
  action('run').click()
  await waitFor(() => root.querySelector('.fx-toast.error')?.textContent.includes('运行时服务不可用'), 'runtime error')
  assert.equal(row('broken').querySelector('.fx-workflow-warning'), null)
  assert.equal(root.querySelector('.fx-node.invalid'), null)
  assert.equal(triggerSwitch(row('broken')).disabled, false)
  action('toggle-runpanel').click()
  action('open-history').click()
  await waitFor(() => root.querySelector('.fx-history-error-block')?.textContent.includes('运行时服务不可用'), 'history error')
  assert.equal(root.querySelector('.fx-node-errors'), null)
})

test('disabled, restored and removed nodes update existing cards, automatic triggers and failure reasons', async t => {
  const dataDir = makeTempDir('ui-plugin-state-')
  const name = 'sample-provider'
  const plugin = join(dataDir, 'plugins', name)
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({
    name, version: '1', entry: 'index.mjs', registrations: { nodes: ['sample.query'] },
  }))
  writeFileSync(join(plugin, 'index.mjs'), `
    export const inject = ['nodes']
    export function apply({ nodes }) {
      nodes.register({ name: 'sample.query', input: nodes.z.unknown(), output: nodes.z.null(),
        effect: 'pure', execute() { return null } })
    }
  `)
  writeFileSync(join(dataDir, 'plugin-state.json'), JSON.stringify({ disabled: [name], removed: [] }))
  const workflowDir = makeTempDir('ui-plugin-flow-')
  writeGraph(workflowDir, { id: 'daily', graph: {
    nodes: [
      { id: 'timer', type: 'trigger.schedule', config: { cron: '0 9 * * *' } },
      { id: 'query', type: 'sample.query', title: '查询', config: { city: '成都' } },
    ],
    edges: [{ id: 'a', from: 'timer', to: 'query' }],
  } })
  const options = { dataDir, workflowDir, enabledPlugins: [...BASE_ENABLED, name] }
  const cold = await hostFor(t, options)
  const exported = await (await cold.url('/api/workflows/daily/export')).json()
  assert.equal(exported.plugins[0].name, name)
  assert.equal(cold.host.ctx.definitions.triggersEnabled('daily'), false)
  assert.deepEqual((await (await cold.url('/api/nodes')).json()).disabledNodes, [{ name: 'sample.query', plugin: name }])
  await cold.url('/api/plugins/enabled', { method: 'POST', body: { name, enabled: true } })
  await cold.host.stop()
  const host = await hostFor(t, options)
  const sources = mockEventSource(t)
  host.host.ctx.on('flowx/nodes-changed', () => sources[0].emit('nodes-changed', {}))
  const { root, workbench, row } = mountWorkbench(t, host)
  const card = await waitFor(() => root.querySelector<HTMLElement>('.fx-node[data-node-id="query"]'), 'query card')
  const warning = () => card.querySelector('.fx-missing-plugin')?.textContent
  const change = async (enabled?: boolean) => {
    const response = await host.url('/api/plugins/' + (enabled === undefined ? 'remove' : 'enabled'),
      { method: 'POST', body: { name, enabled } })
    assert.equal(response.status, 200)
  }
  assert.equal(warning(), undefined)
  assert.match(row('daily').textContent, /待手动开启/)
  await change(false)
  await waitFor(() => warning() === '缺少运行插件，请启用', 'disabled in current canvas')
  await waitFor(() => row('daily').textContent.includes('编译错误'), 'sidebar shows unavailable dependency')
  assert.doesNotMatch(row('daily').textContent, /待手动开启/)
  assert.ok(card.classList.contains('invalid'))
  assert.match(card.textContent, /sample-provider/)
  assert.equal(root.querySelector('.trigger-node.invalid'), null)
  root.querySelector<HTMLButtonElement>('[data-action="run"]')!.click()
  await waitFor(() => root.querySelector('.fx-toast.error')?.textContent.includes('sample-provider'), 'failure names provider')
  assert.match(root.querySelector('.fx-toast.error')!.textContent, /运行失败：.*sample.query.*已停用，请启用/)
  await change(true)
  await waitFor(() => !card.classList.contains('invalid'), 'restored plugin clears warning')
  await waitFor(() => row('daily').textContent.includes('待手动开启'), 'sidebar reminder returns after recovery')
  assert.equal(warning(), undefined)
  await change(false)
  await waitFor(() => warning() === '缺少运行插件，请启用', 'disabled again')
  await change()
  await waitFor(() => warning() === '缺少运行插件', 'removed in current canvas')
  assert.ok(card.classList.contains('invalid'))
  assert.ok(card.isConnected)
  assert.equal(card.querySelector('.fx-node-origin'), null)
  assert.equal(workbench.drafts.size, 0)
  root.querySelector<HTMLButtonElement>('[data-action="run"]')!.click()
  await waitFor(() => root.querySelector('.fx-toast.error')?.textContent.endsWith('缺少运行插件'), 'missing plugin reason')
})

test('node catalog events update an open palette without replacing the editor or its search', async t => {
  const workflowDir = makeTempDir('ui-node-catalog-')
  writeConfirmation(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const sources = mockEventSource(t)
  const { root } = mountWorkbench(t, host)
  const button = await waitFor(() => root.querySelector<HTMLElement>('[data-action="add-node-focus"]'), 'palette button')
  button.click()
  const editor = root.querySelector('.fx-main')!
  const search = root.querySelector<HTMLInputElement>('[data-palette-search]')!
  search.value = 'demo.live'
  search.dispatchEvent(new window.Event('input', { bubbles: true }))
  const fiber = host.host.ctx.plugin({
    name: 'demo-plugin', inject: ['nodes'],
    apply(ctx) {
      ctx.nodes.register({ name: 'demo.live', input: z.unknown(), output: z.null(), effect: 'pure', execute: () => null })
    },
  })
  sources[0].emit('nodes-changed', {})
  const card = () => root.querySelector('[data-palette-card="demo.live"]')
  await waitFor(card, 'new plugin node')
  assert.match(card()!.textContent!, /demo-plugin/)
  fiber.dispose()
  sources[0].emit('nodes-changed', {})
  await waitFor(() => !card(), 'unloaded plugin node')
  assert.equal(root.querySelector('[data-palette-search]'), search)
  assert.equal(search.value, 'demo.live')
  assert.ok(editor.isConnected)
})

test('canvas edits retry metadata and loop item handling through the shared autosave guard', async t => {
  const workflowDir = makeTempDir('policies-')
  writeLoopWorkflow(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { root, domWindow } = mountWorkbench(t, host)
  const { definitions } = host.host.ctx
  const saved = (id: string) => definitions.load(definitions.get('loop-test')!).graph.nodes.find(n => n.id === id)!
  const card = (id: string) => root.querySelector<HTMLElement>('[data-node-id="' + id + '"]')!
  const select = (id: string) => {
    for (const type of ['pointerdown', 'pointerup']) card(id).dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true }))
  }
  const field = (key: string) => root.querySelector<HTMLInputElement>('[data-retry-key="' + key + '"]')!
  const edit = (key: string, value: string) => {
    field(key).value = value
    field(key).dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  }
  await waitFor(() => card('check'), 'load loop')
  select('repeat')
  assert.equal(field('maxAttempts'), null)
  const policy = root.querySelector<HTMLButtonElement>('[data-config-key="onError"]')!
  assert.equal(policy.textContent, '停止工作流')
  policy.click()
  const collect = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(e => e.textContent === '收集失败项并继续')!
  collect.click()
  await waitFor(() => saved('repeat').config?.onError === 'collect', 'loop policy saved')
  select('hello')
  assert.equal(field('maxAttempts'), null)
  assert.match(root.querySelector('.fx-inspector')!.textContent!, /外部操作不会自动重试/)
  select('check')
  assert.equal(field('maxAttempts').placeholder, '3')
  edit('maxAttempts', '21')
  assert.equal(field('maxAttempts').getAttribute('aria-invalid'), 'true')
  assert.equal(saved('check').retry, undefined)
  edit('maxAttempts', '4')
  edit('initialDelayMs', '250')
  edit('backoff', '1.5')
  await waitFor(() => saved('check').retry?.backoff === 1.5, 'retry saved')
  assert.deepEqual(saved('check').retry, { maxAttempts: 4, initialDelayMs: 250, backoff: 1.5 })
  assert.equal(saved('check').config?.retry, undefined)
  select('repeat')
  select('check')
  assert.equal(field('maxAttempts').value, '4')
  edit('maxAttempts', '1')
  assert.match(root.querySelector('[data-retry-policy] summary')!.textContent!, /不自动重试/)
  await waitFor(() => saved('check').retry?.maxAttempts === 1, 'disable automatic retries')
  root.querySelector<HTMLButtonElement>('[data-action="reset-retry"]')!.click()
  await waitFor(() => !saved('check').retry, 'restore default policy')
  assert.equal(saved('repeat').config?.onError, 'collect')
})

test('editing retry while a timer is armed asks first and cancels only on confirmation', async t => {
  const workflowDir = makeTempDir('retry-guard-')
  writeSteps(workflowDir, 'guard', ['limited'])
  const host = await hostFor(t, { workflowDir })
  const ctx = host.host.ctx
  ctx.plugin({ inject: ['nodes'], apply(c) {
    c.nodes.register({
      name: 'limited', effect: 'idempotent', input: z.object({}), output: z.string(),
      execute() { throw Object.assign(new Error('busy'), { kind: 'transient', retryAfterMs: 60000 }) },
    })
  } })
  const { runId } = await ctx.workflows.start('guard')
  await ctx.workflows.waitForIdle()
  const path = '/api/workflows/guard/graph'
  const submit = (maxAttempts: number) => host.url(path, { method: 'PUT',
    body: { nodes: [{ id: 'step1', type: 'limited', retry: { maxAttempts } }], edges: [] } })
  assert.equal((await submit(25)).status, 400)
  assert.equal((await submit(5)).status, 409)
  const { root, domWindow } = mountWorkbench(t, host)
  await waitFor(() => root.querySelector('.fx-history-node.fx-hstate-retry_wait'), 'retrying step')
  root.querySelector<HTMLButtonElement>('[data-action="close-history"]')!.click()
  const card = root.querySelector<HTMLElement>('[data-node-id="step1"]')!
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new domWindow.MouseEvent(type, { bubbles: true }))
  const field = () => root.querySelector<HTMLInputElement>('[data-retry-key="maxAttempts"]')!
  const change = () => {
    field().value = '5'
    field().dispatchEvent(new domWindow.Event('change', { bubbles: true }))
  }
  change()
  answerModal('取消')
  await waitFor(() => field().value === '', 'cancel policy edit')
  assert.equal((await ctx.workflows.get(runId))?.status, 'retry_wait')
  change()
  answerModal('停止并修改')
  await waitFor(() => ctx.runStore.read(runId).at(-1)?.type === 'run/cancelled', 'stop on confirmed policy edit')
  assert.equal(ctx.definitions.load(ctx.definitions.get('guard')!).graph.nodes[0]!.retry?.maxAttempts, 5)
})

test('interruption badges and the tray reach older runs across workflows without retrying them', async t => {
  const workflowDir = makeTempDir('ui-interrupted-')
  for (const id of ['alpha', 'beta']) writeSteps(workflowDir, id, ['probe'])
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-shell', 'ui-workbench'] })
  const { ctx } = host.host
  let calls = 0
  ctx.plugin({ inject: ['nodes'], apply(c) {
    c.nodes.register({
      name: 'probe', effect: 'external', input: z.object({}), output: z.string(),
      execute() { calls++; throw Object.assign(new Error('unknown'), { kind: 'uncertain' }) },
    })
  } })
  const { runId } = await ctx.workflows.start('beta')
  await ctx.workflows.start('alpha')
  await ctx.workflows.start('alpha')
  await ctx.workflows.waitForIdle()
  await sleep(5)
  ctx.definitions.setDisplayTitle('beta', '每日简报')
  for (let i = 0; i < 6; i++) {
    ctx.runStore.append('recent-' + i, [
      { type: 'run/created', data: { definitionId: 'beta', workflowInstanceId: ctx.definitions.instanceId('beta')!,
        revision: ctx.definitions.get('beta')!.revision } },
      { type: 'run/completed', data: { output: 'ok' } },
    ])
  }
  const mount = setupClient(t, { visual: true })
  const sources = mockEventSource(t)
  const network = globalThis.fetch
  let details = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const response = await network(url.startsWith('/') ? host.base + url : url, init)
    if (url === '/api/runs/' + runId) details++
    return response
  })
  await mount(['ui-shell', 'ui-workbench'])
  const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const badge = (id: string) => find(`.fx-workflow-tree .fx-interrupted[data-id="${id}"]`)
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.fx-run-result')]
  await waitFor(() => badge('beta')?.textContent === '已中断 1', 'older interruption')
  assert.equal(badge('alpha').textContent, '已中断 2')
  find('[data-workflow-id=alpha]').click()
  const editor = find('.fx-main')
  const tree = find('.fx-workflow-tree')
  tree.scrollTop = 56
  badge('beta').click()
  await waitFor(() => rows().length === 1, 'single workflow')
  assert.equal(rows()[0]!.dataset.runId, runId)
  assert.ok(find('[data-filter=status][value=interrupted][aria-pressed=true]'))
  find('[aria-label=关闭查询]').click()
  assert.equal(find('.fx-main'), editor)
  assert.equal(document.activeElement, badge('beta'))
  assert.equal(tree.scrollTop, 56)
  find('.fx-zoom-bar .fx-interrupted').click()
  await waitFor(() => rows().length === 2, 'active workflow')
  find('[aria-label=关闭查询]').click()
  find('[data-nav=plugins]').click()
  window.dispatchEvent(new window.Event('flowx-open-interrupted'))
  await waitFor(() => rows().length === 3, 'all interruptions from tray')
  assert.doesNotMatch(find('.fx-run-picker').textContent, /undefined/)
  assert.ok(find('[data-nav=main].active'))
  assert.ok(find('[data-workflow-id=alpha][aria-current]'))
  const result = rows().find(row => row.dataset.runId === runId)!
  assert.match(result.textContent, /每日简报/)
  result.click()
  await waitFor(() => find('.fx-history-topbar .interrupted'), 'interrupted history')
  assert.ok(find('[data-workflow-id=beta][aria-current]'))
  const retry = find('[data-action=retry-run]')
  retry.focus()
  const before = details
  sources.find(source => source.url === '/api/events')!.emit('run-event', {})
  await waitFor(() => details > before, 'poll older interruption')
  assert.equal(document.activeElement, retry)
  assert.equal(find('[data-action=retry-run]'), retry)
  find('[data-action=cancel-run]').click()
  await waitFor(() => badge('beta').hidden && find('.fx-history-topbar .cancelled'), 'resolved interruption')
  find('[data-action=close-history]').click()
  assert.ok(find('.fx-zoom-bar .fx-interrupted').hidden)
  assert.equal(badge('alpha').textContent, '已中断 2')
  assert.equal(calls, 3)
})

test('interrupted external work can be verified once through the panel, without another execution', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'check', ['probe'])
  const host = await hostFor(t, { workflowDir })
  const ctx = host.host.ctx
  let calls = 0
  ctx.plugin({ inject: ['nodes'], apply(c) {
    c.nodes.register({
      name: 'probe', effect: 'external', input: z.object({}), output: z.string(),
      execute() { calls++; throw Object.assign(new Error('result unknown'), { kind: 'uncertain' }) },
    })
  } })
  const { runId } = await ctx.workflows.start('check')
  await ctx.workflows.waitForIdle()
  const path = '/api/runs/' + runId
  assert.equal((await host.url(path + '/confirm', { method: 'POST',
    body: { callIndex: 1, attempt: 1, output: 2 } })).status, 400)
  for (const body of [{}, { callIndex: 1 }, { attempt: 1 }, { callIndex: 1, attempt: 0 }]) {
    assert.equal((await host.url(path + '/retry', { method: 'POST', body })).status, 400)
  }
  assert.equal(calls, 1)
  assert.equal((await host.url(path + '/retry', { method: 'POST',
    body: { callIndex: 1, attempt: 2 } })).status, 409)
  const { root } = mountWorkbench(t, host)
  const button = (action: string) => root.querySelector<HTMLButtonElement>('[data-action="' + action + '"]:enabled')
  ;(await waitFor(() => button('toggle-runpanel'), 'run panel')).click()
  const submit = await waitFor(() => button('confirm-run'), 'confirm output')
  button('retry-run')!.click()
  assert.match(modal().textContent, /避免重复写入/)
  modal().querySelector('button')!.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }))
  answerModal('取消')
  assert.ok(submit.isConnected)
  submit.click()
  const input = modal().querySelector('textarea')!
  assert.equal(document.activeElement, input)
  input.value = 'invalid'
  answerModal('提交并继续')
  assert.match(modal().querySelector('[role=alert]')!.textContent, /有效的 JSON/)
  assert.equal(input.value, 'invalid')
  assert.equal((await ctx.workflows.get(runId))!.status, 'interrupted')
  input.value = JSON.stringify('confirmed')
  answerModal('提交并继续')
  await waitFor(() => ctx.runStore.read(runId).at(-1)?.type === 'run/completed', 'confirmed')
  assert.equal((await ctx.workflows.get(runId))!.output, 'confirmed')
  assert.equal((await host.url(path + '/confirm', { method: 'POST',
    body: { callIndex: 1, attempt: 1, output: 'duplicate' } })).status, 409)
  assert.equal(calls, 1)
})

function pluginPackage(name: string, node: string, version = '1') {
  const manifest = { name, version, entry: 'src/index.mjs', hotReload: true }
  const code = [
    "export const inject = ['nodes']",
    'export function apply(ctx) {',
    '  ctx.nodes.register({ name: ' + JSON.stringify(node) + ', input: ctx.nodes.z.unknown(),',
    "    output: ctx.nodes.z.null(), effect: 'pure', execute() { return null } })",
    '} // <b>plain source</b>',
  ].join('\n')
  return { name, version, files: [
    { path: 'plugin.json', contentBase64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    { path: 'src/index.mjs', contentBase64: Buffer.from(code).toString('base64') },
  ] }
}

function dragDirectory(name: string, entries: unknown[]) {
  return { name, isDirectory: true, createReader() {
    const batches = [...entries]
    return { readEntries(done: (files: unknown[]) => void) { done(batches.length ? [batches.shift()] : []) } }
  } }
}

function dropFiles(domWindow: Window & typeof globalThis, entries: unknown[]) {
  const event = new domWindow.Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: {
    items: entries.map(entry => ({ kind: 'file', webkitGetAsEntry: () => entry })),
  } })
  document.body.dispatchEvent(event)
  assert.ok(event.defaultPrevented)
}

const transferButton = (key: string) => document.querySelector<HTMLButtonElement>('[data-transfer="' + key + '"]:enabled')

test('mixed drop reviews files before changes, deduplicates bundles and installs folders before importing workflows', async t => {
  const host = await hostFor(t, { enabledPlugins: null })
  const { root, workbench, domWindow } = mountWorkbench(t, host)
  await waitFor(() => workbench.navigation.querySelector('[data-action="import-workflow"]:enabled'), 'ready')
  const { definitions, nodes } = host.host.ctx
  const pkg = pluginPackage('mixed-one', 'mixed.one')
  const folder = pluginPackage('mixed-two', 'mixed.two')
  const [manifest, source] = folder.files.map(file => ({
    name: basename(file.path), isFile: true,
    file(done: (file: File) => void) { done(new File([Buffer.from(file.contentBase64, 'base64')], this.name)) },
  }))
  const workflow = { id: 'shared', graph: {
    nodes: [{ id: 'one', type: 'mixed.one' }, { id: 'two', type: 'mixed.two' }],
    edges: [{ id: 'join', from: 'one', to: 'two' }],
  }, plugins: [pkg] }
  const entries = [
    new File([JSON.stringify(workflow)], 'team.flowx.json'),
    new File([JSON.stringify(pkg)], 'renamed.json'),
    dragDirectory('two', [manifest, dragDirectory('src', [source])]),
    new File(['{'], 'broken.json'),
    new File([JSON.stringify({ ...workflow, id: 'second' })], 'extra.flowx.json'),
  ]
  dropFiles(domWindow, entries)
  await waitFor(() => transferButton('all'), 'combined review')
  assert.equal(document.querySelectorAll('.fx-transfer [data-kind=plugin]').length, 2)
  assert.equal(document.querySelectorAll('.fx-transfer [data-kind=workflow]').length, 2)
  assert.equal(document.querySelectorAll('.fx-transfer [data-kind=error]').length, 1)
  const select = document.querySelector<HTMLSelectElement>('.fx-transfer select')!
  select.value = '1'
  select.dispatchEvent(new domWindow.Event('change'))
  assert.match(document.querySelector('.fx-transfer pre')!.textContent, /<b>plain source/)
  assert.equal(document.querySelector('.fx-transfer pre b'), null)
  transferButton('close')!.click()
  await sleep(0)
  assert.equal(definitions.list().length, 0)
  assert.equal(nodes.get('mixed.one'), undefined)
  assert.equal(nodes.get('mixed.two'), undefined)

  dropFiles(domWindow, entries)
  await waitFor(() => transferButton('all'), 'review after cancelling')
  document.querySelector<HTMLButtonElement>('.fx-transfer [data-kind=workflow]')!.click()
  assert.match(document.querySelector('.fx-transfer [role=alert]')!.textContent, /mixed.one/)
  transferButton('one')!.click()
  await waitFor(() => definitions.list().length === 1 && transferButton('all'), 'only import workflow')
  assert.equal(nodes.get('mixed.one'), undefined)
  transferButton('all')!.click()
  await waitFor(() => definitions.list().length === 2 && transferButton('close'), 'remaining items')
  assert.ok(nodes.get('mixed.one'))
  assert.ok(nodes.get('mixed.two'))
  assert.equal(document.querySelectorAll('.fx-transfer [data-kind=workflow] .fx-transfer-ok').length, 2)
  assert.equal(transferButton('all'), null)
  transferButton('close')!.click()
  await waitFor(() => root.querySelector('[data-node-id=two]'), 'opened first import')
  assert.equal(root.querySelector('.fx-node.invalid'), null)
  assert.equal(workbench.navigation.querySelectorAll('[data-workflow-id]').length, 2)
  assert.deepEqual(await host.host.ctx.workflows.list(), [])
})

test('same-name plugin files require a choice and cannot supply a host path', async t => {
  const host = await hostFor(t, { enabledPlugins: null })
  const { workbench, domWindow } = mountWorkbench(t, host)
  await waitFor(() => workbench.navigation.querySelector('[data-action="import-workflow"]:enabled'), 'ready')
  const files = ['1', '2'].map(version => new File([JSON.stringify({
    ...pluginPackage('review-option', 'review.option' + version, version), path: '/ignored',
  })], 'review' + version + '.flowx-plugin.json'))
  const event = new domWindow.Event('drop', { cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files } })
  domWindow.dispatchEvent(event)
  await waitFor(() => transferButton('one'), 'version choice')
  assert.equal(transferButton('all'), null)
  assert.match(document.querySelector('.fx-transfer footer')!.textContent, /同名插件/)
  document.querySelectorAll<HTMLButtonElement>('.fx-transfer [data-kind=plugin]')[1].click()
  transferButton('one')!.click()
  await waitFor(() => host.host.ctx.nodes.get('review.option2') && transferButton('close'), 'chosen version installed')
  assert.equal(host.host.ctx.nodes.get('review.option1'), undefined)
  assert.equal(transferButton('all'), null)
  assert.match(document.querySelector('.fx-transfer')!.textContent, /已跳过/)
  transferButton('close')!.click()
  await sleep(40)
})

test('export uses the selected host directory and a drop on another page only navigates after approval', async t => {
  const workflowDir = makeTempDir('transfer-picker-')
  const directory = makeTempDir('transfer-output-')
  writeSteps(workflowDir, 'existing', ['delay', { durationMs: 0 }])
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-workbench'] })
  const mount = setupClient(t, { visual: true })
  const browser = globalThis.window as unknown as Window & typeof globalThis
  Object.assign(browser.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const originalFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (path: string, init?: RequestInit) => {
    if (path === '/api/file-picker/list') {
      assert.equal(JSON.parse(String(init?.body)).mode, 'directory')
      return Promise.resolve(Response.json({ cwd: directory, parent: null, entries: [], total: 0 }))
    }
    return originalFetch(host.base + path, init)
  })
  await mount(['ui-shell', 'ui-workbench', 'flowx-file-picker'])
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  await waitFor(() => find('[data-workflow-id=existing] .fx-workflow-name'), 'ready')
  function startExport() {
    find('[data-workflow-id=existing] .fx-workflow-name')!.dispatchEvent(new browser.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    find('[data-action=export-workflow]')!.click()
  }
  startExport()
  await waitFor(() => find('.fx-file-picker .fx-picker-confirm:enabled'), 'choose export directory')
  find('.fx-file-picker [aria-label=关闭选择器]')!.click()
  await waitFor(() => find('[data-action=import-workflow]:enabled'), 'export cancelled')
  assert.equal(find('.fx-toast'), null)
  startExport()
  const save = await waitFor(() => find('.fx-file-picker .fx-picker-confirm:enabled'), 'choose export directory again')
  save.click()
  await waitFor(() => find('.fx-toast')?.textContent.includes(directory), 'confirmed directory saved')
  find('[data-nav=plugins]')!.click()
  const spec = { id: 'incoming', graph: { nodes: [], edges: [] } }
  dropFiles(browser, [new File([JSON.stringify(spec)], 'incoming.json')])
  const confirm = await waitFor(() => transferButton('one'), 'review on plugins page')
  assert.ok(find('[data-nav=plugins].active'))
  assert.equal(host.host.ctx.definitions.list().length, 1)
  confirm.click()
  await waitFor(() => find('[data-nav=main].active') && find('.fx-toast')?.textContent.includes('已导入'), 'imported canvas')
  assert.equal(host.host.ctx.definitions.list().length, 2)
  assert.equal(document.querySelectorAll('[data-workflow-id]').length, 2)
})

test('two rejected renames restore the last saved workflow title', async t => {
  const workflowDir = makeTempDir('title-queue-')
  writeSteps(workflowDir, 'alpha', ['delay', { durationMs: 0 }])
  const host = await hostFor(t, { workflowDir })
  const { root, row, rename } = mountWorkbench(t, host)
  await waitFor(() => row('alpha')?.hasAttribute('aria-current'))
  const first = Promise.withResolvers<Response>()
  const fetch = globalThis.fetch
  const titles: string[] = []
  globalThis.fetch = async (url, init) => {
    if (url !== '/api/workflows/alpha/title') return fetch(url, init)
    titles.push(JSON.parse(String(init?.body)).title)
    if (titles.length === 1) return first.promise
    throw new TypeError('offline')
  }
  const change = (title: string) => {
    const input = rename('alpha')
    input.value = title
    input.blur()
  }
  change('first')
  await waitFor(() => titles.length === 1)
  change('second')
  first.reject(new TypeError('offline'))
  await waitFor(() => root.querySelector('.fx-toast')?.textContent.includes('改名失败'))
  assert.deepEqual(titles, ['first', 'second'])
  assert.equal(row('alpha').querySelector('bdi')!.textContent, 'alpha')
  assert.equal(root.querySelector('.fx-workflow-title bdi')!.textContent, 'alpha')
})
