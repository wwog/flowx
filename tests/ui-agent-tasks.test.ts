/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { sleep } from './helpers.ts'
// @ts-expect-error browser client is a plain JS module
import { boot } from '../packages/client-kernel/src/kernel.js'

test('Settings, issue history, restored Agent chat, queue and run snapshot share the same task identity', async t => {
  const dom = new JSDOM('<div id="flowx-root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  const { window } = dom
  const { document } = window
  const globals = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'SVGElement', 'requestAnimationFrame']
  for (const name of globals) Object.assign(globalThis, { [name]: (window as any)[name] })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { assert.ok(this.isConnected); this.open = true },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new window.Event('close')) },
  })
  const workflow = { id: 'repair', title: '缺陷修复', graph: {
    nodes: [{ id: 'fix', type: 'agent.call', config: {}, position: { x: 100, y: 100 } }], edges: [],
  } }
  const issue = { app: 'tapd', site: '', project: '42', kind: 'bug', id: '19' }
  const task = { runId: 'run-19', definitionId: 'repair', workflowTitle: workflow.title, callIndex: 4,
    turn: 'turn', chat: 'chat', title: '修复登录', created: 1, status: 'completed', project: 'p', issue,
    archived: true, canUndo: true, workspace: { branch: 'refs/heads/main', path: 'here', merged: 'abc123' } }
  let settings = { archiveDays: 3, concurrency: 1 }
  let undo = 0
  t.mock.method(globalThis, 'fetch', async (path: string, init?: RequestInit) => {
    const data = init?.body && JSON.parse(String(init.body))
    if (path === '/flowx/storage/ui-workbench') return Response.json({ entries: [] })
    if (path === '/flowx/storage/ui-shell?key=theme') {
      assert.equal(init?.method, 'PUT')
      assert.deepEqual(data, { value: 'dark' })
      return Response.json({ ok: true })
    }
    if (path === '/api/agent/settings') {
      if (data) settings = data
      return Response.json(settings)
    }
    if (path === '/api/agent/tasks/issue') {
      assert.deepEqual(data, issue)
      return Response.json([task])
    }
    if (path === '/api/agent/tasks/step') {
      assert.deepEqual(data, { runId: task.runId, callIndex: 4, attempt: 2 })
      return Response.json({ chat: task.chat, project: task.project, turn: task.turn })
    }
    if (path === '/api/agent/tasks/turn/open') {
      task.archived = false
      return Response.json({ chat: task.chat, project: task.project })
    }
    if (path === '/api/agent/tasks/turn/undo') {
      undo++
      return Response.json({ chat: task.chat, project: task.project })
    }
    if (path === '/api/agent') return Response.json({
      tasks: [task], settings, providers: [], sources: [], projects: [{ id: 'p', name: 'Demo', bindings: {} }],
      channels: [], chats: task.archived ? [] : [{ id: task.chat, title: task.title, project: 'p', provider: 'test' }],
    })
    if (path === '/api/agent/chats/chat') return Response.json({ requests: [], turns: [
      { id: task.turn, status: 'completed', input: { images: [], text: '原会话内容' }, items: [], task },
    ] })
    if (path === '/api/apps' || path === '/api/apps?local=1') return Response.json([{ id: 'tapd', view: 'projects', name: 'TAPD',
      icon: '/api/apps/tapd/icon', category: '项目', status: 'connected', workspaces: [{ name: 'Test', site: '' }] }])
    if (path === '/api/apps/tapd/catalog') return Response.json({ total: 1, items: data.project
      ? [{ id: issue.id, kind: 'bug', title: task.title }] : [{ key: '42', name: 'Demo' }] })
    if (path === '/api/apps/tapd/issue') return Response.json({ title: task.title, description: '事项详情' })
    if (path === '/api/workflows') return Response.json({ workflows: [{ ...workflow, id: 'other' }, workflow] })
    if (path === '/api/nodes') return Response.json({ nodes: [] })
    if (path.startsWith('/api/runs?')) return Response.json({ runs: [] })
    if (path === '/api/runs/run-19') return Response.json({ run: { runId: task.runId, definitionId: 'repair',
      status: 'completed', revision: '012345678', createdAt: new Date(0).toISOString() }, workflow, events: ['step/started', 'step/completed'].map(type => ({ type,
        ts: new Date(0).toISOString(), data: { node: 'agent.call', callIndex: 4, attempt: 2, graph: { nodeId: 'fix' } } })) })
    throw new Error(path)
  })
  const plugins = ['ui-shell', 'ui-workbench', 'flowx-apps', 'ui-projects', 'flowx-agent'].map(name =>
    ({ name, url: new URL('../plugins/' + name + '/client.js', import.meta.url).href }))
  const kernel = await boot({ plugins })
  t.after(async () => {
    for (const { context } of [...kernel.plugins.values()].reverse()) context.dispose()
    await sleep(10)
    dom.window.close()
    for (const name of globals) Reflect.deleteProperty(globalThis, name)
  })
  const wait = async (selector: string) => {
    for (let i = 0; i < 200; i++) {
      const node = document.querySelector<HTMLElement>(selector)
      if (node) return node
      await sleep(10)
    }
    assert.fail(selector + ' not found ' + document.body.textContent?.slice(-300))
  }
  const click = async (selector: string) => (await wait(selector)).click()
  await click('[data-nav=settings]')
  await wait('[aria-label=启动页面]')
  await click('[data-section=appearance]')
  await click('.fx-theme-options button[value=dark]')
  assert.equal(document.documentElement.style.colorScheme, 'dark')
  await click('[data-section=agent]')
  const field = await wait('input[aria-label=工作流会话归档天数]') as HTMLInputElement
  assert.equal(field.value, '3')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, '7')
  field.dispatchEvent(new window.Event('input', { bubbles: true }))
  await click('.fx-pref-actions button')
  await wait('.fx-pref-actions [role=status]')
  assert.deepEqual(settings, { archiveDays: 7, concurrency: 1 })
  await click('[data-nav=apps]')
  await click('.fx-apps-account')
  await click('.fx-explorer-row')
  await click('.fx-explorer-item .fx-btn')
  await wait('[aria-label="Agent 撤回"]')
  assert.match((await wait('.ag-task')).textContent!, /已归档/)
  await click('[aria-label="Agent 撤回"]')
  assert.match((await wait('.fx-modal')).textContent, /main.*abc123/)
  await click('.fx-modal button')
  assert.equal(undo, 0)
  assert.ok(document.querySelector('.fx-explorer dialog[open]'))
  await click('[aria-label="Agent 会话"]')
  assert.equal((await wait('.ag-user')).textContent, '原会话内容')
  assert.equal(task.archived, false)
  await click('[aria-label=查看事项]')
  await wait('.fx-explorer-description')
  await click('.fx-explorer-detail button')
  await click('[data-nav=agent]')
  await click('[aria-label="Agent 队列"]')
  assert.match((await wait('.ag-task')).textContent!, /缺陷修复/)
  await click('[aria-label=执行历史]')
  assert.match((await wait('.fx-history-kv')).textContent!, /run-19/)
  await wait('[data-workflow-id=repair][aria-current]')
  await click('[data-action=history-select-step]')
  const back = [...document.querySelectorAll<HTMLButtonElement>('.fx-history-sidebar button')]
    .find(button => button.textContent === 'Agent 会话')
  assert.ok(back)
  back.click()
  assert.equal((await wait('.ag-user')).textContent, '原会话内容')
  await click('[aria-label="Agent 队列"]')
  await click('[aria-label="Agent 撤回"]')
  await click('.fx-modal .fx-btn-danger')
  await wait('.ag-user')
  assert.equal(undo, 1)
})
