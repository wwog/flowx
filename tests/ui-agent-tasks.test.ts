/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { sleep, waitFor } from './helpers.ts'
import { boot, setupClient, windowStream } from './dom.ts'

test('Workflow dispatch lives in Task center, groups prompts and keeps the reading position on refresh', async t => {
  const mount = setupClient(t, { unmountMs: 25, visual: true })
  const stream = windowStream(t)
  const task = (turn: string, status: string, waiting: string | null = null) => ({
    turn, chat: turn, title: turn, status, waiting, project: 'p', created: 1, runId: turn, callIndex: 1,
  })
  const first = { ...task('发送报告', 'running', 'approval'), schedule: { concurrency: 2, maxQueued: 0, worktree: true },
    workspace: { branch: 'refs/heads/demo', path: 'here' } }
  const second = task('选择范围', 'running', 'input')
  const tasks = [first, second, task('汇总', 'running'), task('同步', 'queued'), task('整理', 'completed')]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent/tasks/issue') return Response.json(tasks)
    if (url === '/api/agent/tasks/center') return Response.json({ goals: [], dispatches: [], chats: [] })
    if (url === '/api/agent/tasks/workflows') return Response.json({ tasks, projects: [{ id: 'p', name: 'Demo' }] })
    assert.equal(url, '/api/agent')
    return Response.json({ projects: [{ id: 'p', name: 'Demo', bindings: {} }],
      providers: [], channels: [], chats: tasks.map(t => ({ id: t.chat, title: t.title, project: t.project, waiting: t.waiting })) })
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const wait = (selector: string) => waitFor(() => document.querySelector<HTMLElement>(selector), selector)
  const texts = (selector: string) => [...document.querySelectorAll(selector)].map(el => el.textContent)
  const prompts = ['待审批', '需要用户输入']
  const issue = document.body.appendChild(document.createElement('div'))
  const close = kernel.get('agent.issueTasks')(issue, { app: 'jira', id: '42' })
  await wait('.ag-task-line .input')
  assert.deepEqual(texts('.ag-task-line .ag-chat-prompt'), prompts)
  close()
  kernel.get('shell').navigate('agent', { project: 'p' })
  await wait('.ag-recent .ag-chat .input')
  assert.equal(document.querySelector('[aria-label="智能体队列"]'), null)
  assert.deepEqual(texts('.ag-recent .ag-chat .ag-chat-prompt'), prompts)
  kernel.get('shell').navigate('tasks')
  const button = await wait('[aria-label="工作流调度"]')
  button.click()
  const queue = await wait('.ag-workflow-tasks')
  await wait('.ag-workflow-tasks .ag-task-line .input')
  assert.deepEqual(texts('.ag-workflow-tasks h2'), ['待审批 · 1', '需要用户输入 · 1', '处理中 · 1', '排队中 · 1', '最近结束 · 1'])
  assert.deepEqual(texts('.ag-task-line span'), [...prompts, '处理中', '排队中', '已完成'])
  assert.match(queue.querySelector('.ag-task-meta')!.textContent, /并发 2 · 最多等待 0 · worktree/)
  const details = queue.querySelector('details')!
  details.open = true
  // jsdom has no layout. Model the last row moving up as 52px headings disappear.
  const history = queue.querySelector('.ag-task:last-child')!
  queue.scrollTop = 720
  t.mock.method(queue, 'getBoundingClientRect', () => ({ top: 0, bottom: 300 }))
  t.mock.method(history, 'getBoundingClientRect', () => {
    const top = 520 + queue.querySelectorAll('h2').length * 52 - queue.scrollTop
    return { top, bottom: top + 120 }
  })
  const position = history.getBoundingClientRect().top
  first.waiting = 'input'
  stream().emit('refresh', {})
  await waitFor(() => queue.querySelector('h2')?.textContent === '需要用户输入 · 2')
  assert.deepEqual(texts('.ag-task-line .ag-chat-prompt'), ['需要用户输入', '需要用户输入'])
  assert.equal(queue.querySelector('details'), details)
  assert.ok(details.open)
  assert.equal(history.getBoundingClientRect().top, position)
  first.waiting = second.waiting = null
  stream().emit('refresh', {})
  await waitFor(() => queue.querySelector('h2')?.textContent === '处理中 · 3')
  assert.equal(document.querySelector('.ag-chat-prompt'), null)
  assert.equal(history.getBoundingClientRect().top, position)
  const before = queue.scrollTop
  button.click()
  await sleep(20)
  assert.equal(queue.scrollTop, before)
  assert.equal(queue.querySelector('details'), details)
  const search = await wait('.ag-center input') as HTMLInputElement
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, '同步')
  search.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => queue.querySelectorAll('.ag-task').length === 1)
  assert.equal(queue.scrollTop, 0)
  assert.match(queue.textContent!, /取消排队/)
  ;(await wait('[aria-label="会话与委托"]')).click()
  await waitFor(() => search.value === '')
  assert.equal(document.querySelector('.ag-workflow-tasks'), null)
})

test('Settings, issue history, restored Agent chat, workflow dispatch and run snapshot share the same task identity', async t => {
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
  let settings = { syncReplies: false, archiveDays: 3, promptSuggestions: true, scrollDate: true }
  let undo = 0
  let pinned = false
  let personal = '手动聊天'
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
    if (path === '/api/agent/archive') return Response.json([{ id: task.chat, title: task.title, project: task.project }])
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
    if (path === '/api/agent/chats/chat/pin') {
      assert.equal(data.pinned, !pinned)
      pinned = data.pinned
      return Response.json({ ok: true })
    }
    if (path === '/api/agent/chats/personal/edit') {
      assert.deepEqual(data, data.archive ? { archive: true } : { title: '新的会话名' })
      personal = data.title ?? ''
      return Response.json({ ok: true })
    }
    if (path === '/api/agent/tasks/center') return Response.json({ goals: [], dispatches: [], chats: [] })
    if (path === '/api/agent/tasks/workflows') return Response.json({ tasks: [task], projects: [{ id: 'p', name: 'Demo' }] })
    if (path === '/api/agent') return Response.json({
      settings, providers: [], sources: [], projects: [{ id: 'p', name: 'Demo', bindings: {} }],
      channels: [], chats: task.archived ? [] : [
        { id: task.chat, title: task.title, project: 'p', provider: 'test', pinned, workflowRun: { definitionId: workflow.id, runId: task.runId } },
        ...(personal ? [{ id: 'personal', title: personal, project: 'p', provider: 'test', workflowRun: null }] : []),
      ],
    })
    if (path === '/api/agent/chats/personal') return Response.json({ requests: [], turns: [
      { id: 'other', status: 'completed', input: { images: [], text: '手动内容' }, items: [] },
    ] })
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
  await click('.fx-theme-options button[value=dark]')
  assert.equal(document.documentElement.style.colorScheme, 'dark')
  await click('[data-section=agent]')
  const field = await wait('input[aria-label=工作流会话归档天数]') as HTMLInputElement
  assert.equal(document.querySelector('input[aria-label=每个项目的并发数]'), null)
  const toggle = await wait('[aria-labelledby=ag-promptSuggestions][aria-checked=true]')
  const date = await wait('[aria-labelledby=ag-scrollDate][aria-checked=true]')
  const pane = await wait('.fx-settings')
  pane.scrollTop = 72
  toggle.click()
  assert.equal(await wait('[aria-labelledby=ag-promptSuggestions][aria-checked=false]'), toggle)
  assert.ok(settings.promptSuggestions)
  assert.equal(date.getAttribute('aria-checked'), 'true')
  date.click()
  await wait('[aria-labelledby=ag-scrollDate][aria-checked=false]')
  assert.ok(settings.scrollDate)
  await click('[aria-labelledby=ag-syncReplies][aria-checked=false]')
  await wait('[aria-labelledby=ag-syncReplies][aria-checked=true]')
  assert.equal(field.value, '3')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, '7')
  field.dispatchEvent(new window.Event('input', { bubbles: true }))
  await click('.fx-pref-actions button')
  await wait('.fx-pref-actions [role=status]')
  assert.deepEqual(settings, { syncReplies: true, archiveDays: 7, promptSuggestions: false, scrollDate: false })
  assert.equal(pane.scrollTop, 72)
  assert.equal(await wait('[aria-labelledby=ag-promptSuggestions][aria-checked=false]'), toggle)
  const archive = [...pane.querySelectorAll('button')].find(b => b.textContent === '已归档对话')
  assert.ok(archive)
  archive.click()
  await wait('.ag-dialog [aria-label="恢复"]')
  assert.match((await wait('.ag-dialog')).textContent, /修复登录/)
  await click('.ag-dialog [aria-label="关闭"]')
  await click('[data-nav=apps]')
  await click('.fx-apps-account')
  await click('.fx-explorer-row')
  await click('.fx-explorer-item .fx-btn')
  await wait('[aria-label="智能体撤回"]')
  assert.match((await wait('.ag-task')).textContent!, /已归档/)
  await click('[aria-label="智能体撤回"]')
  assert.match((await wait('.fx-modal')).textContent, /main.*abc123/)
  await click('.fx-modal button')
  assert.equal(undo, 0)
  assert.ok(document.querySelector('.fx-explorer dialog[open]'))
  await click('[aria-label="智能体会话"]')
  assert.equal((await wait('.ag-user')).textContent, '原会话内容')
  assert.equal(task.archived, false)
  await click('.ag-nested [aria-label="手动聊天"]')
  await wait('.ag-nested .selected [aria-label="手动聊天"]')
  const tree = await wait('.ag-tree')
  tree.scrollTop = 75
  const contextMenu = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 300 })
  assert.equal((await wait('.ag-nested .ag-workflow')).dispatchEvent(contextMenu), false)
  const menu = await wait('.ag-chat-menu')
  assert.deepEqual([...menu.querySelectorAll('[role=menuitem]')].map(item => item.textContent), ['置顶', '重命名', '归档'])
  assert.equal(document.querySelector('.ag-chat .ag-hover'), null)
  assert.equal(menu.style.left, '120px')
  assert.equal(menu.style.top, '300px')
  assert.equal(menu.style.transformOrigin, '0px 0px')
  await click('[role=menuitem][aria-label="置顶"]')
  await wait('.ag-tree > .ag-chat .ag-pinned')
  assert.equal(tree.firstElementChild!.textContent, '置顶')
  assert.equal(tree.scrollTop, 75)
  assert.equal(document.querySelectorAll('.ag-pinned').length, 2)
  assert.equal(document.querySelector('.ag-chat.selected')?.textContent, '手动聊天')
  const pinnedLabel = await wait('.ag-tree > .ag-chat .ag-label')
  pinnedLabel.getBoundingClientRect = () => new window.DOMRect(40, 180, 200, 31)
  pinnedLabel.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))
  const unpin = await wait('[role=menuitem][aria-label="取消置顶"]')
  assert.equal(unpin.parentElement!.style.left, '52px')
  assert.equal(unpin.parentElement!.style.top, '211px')
  unpin.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(15)
  assert.equal(document.querySelector('[role=menu]'), null)
  assert.equal(document.activeElement, pinnedLabel)
  pinnedLabel.dispatchEvent(contextMenu)
  await click('[role=menuitem][aria-label="取消置顶"]')
  await wait('.ag-recent .ag-chat .ag-label[aria-label="修复登录"]')
  await sleep(15)
  assert.equal(document.querySelector('.ag-pinned'), null)
  assert.equal(tree.scrollTop, 75)
  assert.equal(document.querySelector('.ag-chat.selected')?.textContent, '手动聊天')
  for (const selector of ['.ag-nested .ag-chat', '.ag-recent .ag-chat']) {
    const mark = await wait(selector + ' button.ag-workflow')
    assert.ok(mark.querySelector('svg path'))
    assert.equal(mark.hasAttribute('title'), false)
    const label = await wait(selector + ' .ag-workflow + .ag-label')
    assert.equal(label.querySelector('[data-scroll-title]')?.textContent, task.title)
    assert.equal(label.getAttribute('aria-description'), '工作流创建')
    mark.click()
    assert.match((await wait('.fx-history-kv')).textContent!, /run-19/)
    await wait('[data-workflow-id=repair][aria-current]')
    await click('[data-nav=agent]')
    assert.equal((await wait('.ag-user')).textContent, '手动内容')
    await wait('.ag-nested .selected [aria-label="手动聊天"]')
  }
  await click('.ag-nested .ag-workflow + .ag-label')
  await click('[aria-label="TAPD · 19，查看事项"]')
  await wait('.fx-explorer-description')
  await click('.fx-explorer-detail button')
  await click('[data-nav=agent]')
  await click('[data-nav=tasks]')
  await click('[aria-label="工作流调度"]')
  assert.match((await wait('.ag-task')).textContent!, /缺陷修复/)
  await click('[aria-label=执行历史]')
  assert.match((await wait('.fx-history-kv')).textContent!, /run-19/)
  await wait('[data-workflow-id=repair][aria-current]')
  await click('[data-action=history-select-step]')
  const back = [...document.querySelectorAll<HTMLButtonElement>('.fx-history-sidebar button')]
    .find(button => button.textContent === '智能体会话')
  assert.ok(back)
  back.click()
  assert.equal((await wait('.ag-user')).textContent, '原会话内容')
  await click('[data-nav=tasks]')
  await click('[aria-label="工作流调度"]')
  await click('[aria-label="智能体撤回"]')
  await click('.fx-modal .fx-btn-danger')
  await wait('.ag-user')
  assert.equal(undo, 1)

  const other = await wait('.ag-nested [aria-label="手动聊天"]')
  other.dispatchEvent(contextMenu)
  const pin = await wait('.ag-chat-menu [aria-label="置顶"]')
  pin.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  const rename = await wait('.ag-chat-menu [aria-label="重命名"]')
  assert.equal(document.activeElement, rename)
  rename.click()
  const name = await wait('#ag-dialog-value') as HTMLInputElement
  assert.equal(name.value, '手动聊天')
  assert.equal(document.querySelector('.ag-chat-menu'), null)
  assert.equal(document.querySelector('.ag-dialog .ag-danger'), null)
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(name, '新的会话名')
  name.dispatchEvent(new window.Event('input', { bubbles: true }))
  await click('.ag-dialog button[type=submit]')
  const renamed = await wait('.ag-recent .ag-chat [aria-label="新的会话名"]')
  assert.equal(document.querySelectorAll('.ag-chat [aria-label="新的会话名"]').length, 2)
  renamed.dispatchEvent(contextMenu)
  await click('.ag-chat-menu [aria-label="归档"]')
  for (let i = 0; i < 100 && renamed.isConnected; i++) await sleep(10)
  assert.equal(document.querySelector('.ag-chat [aria-label="新的会话名"]'), null)
  assert.equal(document.querySelector('.ag-chat.selected')?.textContent, task.title)
})
