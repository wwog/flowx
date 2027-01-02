import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../packages/agent/src/provider.ts'
import { activity } from '../packages/agent-codex/src/events.ts'
// @ts-expect-error The browser projection is a plain JS module.
import { activityRows, activityRuns, describeActivity, groupSummary } from '../plugins/flowx-agent/client.modules/activity-summary.js'
import { expectFields, expectLength } from './assertions.ts'
import { openChat } from './ui-agent-helpers.ts'
import {
  absent, click, clientTest, expectAttribute, expectCount, expectStyle, expectText, find, fire, mockApi, present,
  visualTest, wait, windowStream,
} from './dom.ts'
import { waitFor } from './helpers.ts'

const runtime = { name: 'flowx_runtime', labels: { flowx_read: '读取 Flowx 资料', flowx_call: '执行 Flowx 操作' },
  url: '', headers: {}, writes: [] }
function call(id: string, target: string, status = 'completed') {
  const item = activity({ id, status, type: 'mcpToolCall', server: runtime.name,
    tool: target.startsWith('action:') ? 'flowx_call' : 'flowx_read', arguments: { id: target } }, runtime)!
  item.tool!.detailsVersion = 1
  return item
}

function command(id: string, text: string, paths: string[] = [], exitCode = 0) {
  return activity({ id, type: 'commandExecution', command: '/bin/zsh -lc "' + text + '"',
    commandActions: paths.map(path => ({ type: 'read', path, name: path.split('/').at(-1) })),
    exitCode, status: exitCode ? 'failed' : 'completed' })!
}

test('activity summaries count distinct paths and preserve integration and title boundaries', () => {
  const edit = (id: string, paths: string[]) => activity({ type: 'fileChange', id, status: 'completed',
    changes: paths.map(path => ({ path, kind: { type: 'update' }, diff: '' })) })!
  const lookup = (id: string, appName: string, actionName: string) => {
    const request = { type: 'mcpToolCall', id, server: 'apps', tool: 'lookup' }
    const started = activity({ ...request, status: 'inProgress', appContext: { appName, actionName } })
    return activity({ ...request, status: 'completed' }, undefined, started)!
  }
  const items = [
    command('cmd', 'pwd'), edit('patch', ['a', 'b', 'c']), edit('more', ['a']),
    lookup('1', 'Tasks', '查询'), lookup('2', 'Tasks', '查询'), lookup('3', 'Docs', '查询'),
    lookup('4', 'Docs', '阅读'), lookup('5', 'Docs', '查询'),
  ]
  const rows = items.map(item => describeActivity(item, false, false))
  assert.deepEqual(groupSummary(rows), {
    glyph: 'integration', text: '已使用 Tasks和Docs 集成已编辑3 个文件已运行一条命令', failed: 0,
  })
  assert.deepEqual(activityRuns(rows, new Set()).map(({ rows }: { rows: unknown[] }) => rows.length), [1, 1, 1, 2, 1, 1, 1])
})

test('Codex exploration, patches, commands and web actions use the same categories in rows and summaries', () => {
  const from = (source: object) => describeActivity(activity({ id: 'event', status: 'completed', ...source }), false, false)
  const exec = (type: string, path: string, query?: string) => from({
    type: 'commandExecution', command: type, cwd: '/repo', commandActions: [{ type, path, query }], exitCode: 0,
  })
  const web = (action: object) => from({ type: 'webSearch', query: 'fallback', action })
  const curl = (args: string, exitCode = 0) => from({ type: 'commandExecution', command: 'curl ' + args, exitCode })
  const patch = (type: string, status = 'completed') => from({ type: 'fileChange', status,
    changes: [{ path: 'src/main.ts', kind: { type }, diff: '' }] })
  const skill = exec('read', '.agents/skills/flow-test/SKILL.md')
  const plugins = exec('read', '/plugins/cache/test/server/1/skills/review/SKILL.md')
  const internal = exec('read', '.codex/skills/.system/internal-knowledge/SKILL.md')
  const book = exec('read', 'docs/SKILL.md')
  const search = exec('search', 'src/modules', 'command')
  const list = exec('listFiles', 'src/components')
  assert.deepEqual([skill.glyph, skill.target, plugins.target, internal.glyph, book.glyph],
    ['tool', 'Flow Test 技能', 'Review 技能', 'knowledge', 'book'])
  expectFields(search, { label: '已在 src/modules 中搜索“command”', heading: '正在搜索 modules 文件夹中的文件' })
  assert.equal(list.heading, '正在列出 components 文件夹中的文件')
  assert.equal(patch('add').label, '已创建 ')
  assert.equal(patch('delete').label, '已删除 ')
  const page = web({ type: 'findInPage', pattern: 'plugin', url: 'https://example.org' })
  assert.equal(page.target, "：'plugin' in https://example.org")
  assert.equal(web({ type: 'openPage', url: 'https://example.org' }).target, '：https://example.org')
  assert.equal(web({ type: 'search', queries: ['site:www.example.org foo', 'bar'] }).target, '：foo | example.org ...')
  const url = 'https://example.org'
  const fetch = curl('-s ' + url)
  assert.deepEqual([page.glyph, fetch.glyph, list.glyph, patch('update').glyph], ['search', 'web', 'folder', 'rename'])
  for (const args of ['http://localhost:8000', 'http://127.0.0.1', '-X POST ' + url, '--json {} ' + url, '-d data ' + url]) {
    assert.equal(curl(args).category, 'command')
  }
  assert.deepEqual(groupSummary([list, page, fetch, curl(url, 2), patch('add', 'declined'), search, patch('update'),
    book, exec('read', '/repo/docs/SKILL.md'), plugins, skill, internal, skill]), {
    glyph: 'tool', failed: 2,
    text: '已加载3 个工具已编辑一个文件已停止创建一个文件已读取一个文件已搜索文件 1 次已列出文件 1 次已运行一条命令已搜索网页 2 次',
  })
})

test('Codex surfaces use only public names and do not combine separate computer actions', () => {
  function surface(server: string, data?: object) {
    const item = { id: 'call', type: 'mcpToolCall', server, tool: 'js', status: 'completed' }
    const first = activity({ ...item, arguments: { title: '检查页面', code: 'private' },
      result: { _meta: { 'codex/toolSurface': data, private: true } } })
    const last = activity(item, undefined, first)!
    assert.doesNotMatch(JSON.stringify(last), /private|_meta/)
    return describeActivity(last, false, false)
  }
  const browser = surface('cua_repl', { kind: 'browserUse', backend: 'iab' })
  const chrome = surface('node_repl', { kind: 'browserUse', backend: 'chrome' })
  const app = surface('cua_repl', { kind: 'computerUse', app: { kind: 'displayName', displayName: 'Notes' } })
  const node = surface('node_repl')
  const computer = surface('cua_repl')
  assert.equal(browser.label, '检查页面')
  assert.deepEqual([browser.glyph, chrome.source, app.glyph, node.glyph, computer.glyph],
    ['browser', 'Chrome', 'desktop', 'terminal', 'desktop'])
  assert.equal(surface('third_party', { kind: 'browserUse', backend: 'iab' }).source, 'Third Party')
  assert.equal(groupSummary([browser, app, node, computer]).text, '已使用 浏览器和Notes已运行2 条命令')
  expectLength(activityRuns([browser, browser, app, app], new Set()), 4)
})

test('named Codex actions retain distinct variants and standalone events omit private data', () => {
  const native = (tool: string, args: object, namespace = 'codex_app') => describeActivity(activity({
    id: tool, type: 'dynamicToolCall', namespace, tool, arguments: args, status: 'completed',
  }), false, false)
  const view = native('automation_update', { mode: 'view', id: 'private' })
  const change = native('automation_update', { mode: 'update' })
  const open = native('open_in_codex', { target: { type: 'terminal' } })
  assert.equal(open.glyph, 'terminal')
  assert.equal(native('list_projects', {}, 'another').label, 'List projects')
  assert.deepEqual(groupSummary([view, view, change, open]), {
    glyph: 'clock', text: '已查看自动化已更新自动化已打开终端', failed: 0,
  })
  const agent = activity({ id: 'agent', type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: 'private',
    receiverThreadIds: ['private'], status: 'inProgress' })!
  const image = activity({ id: 'image', type: 'imageGeneration', status: 'in_progress', result: 'private' })!
  assert.equal(describeActivity(agent, true, false).label, '正在启动 1 个子智能体')
  assert.equal(describeActivity(image, true, false).label, '正在生成图像')
  assert.doesNotMatch(JSON.stringify([view, agent, image]), /private/)
})

test('only successful, identical shell executions in one working directory form a run', () => {
  const run = (cwd: string, id: string, exitCode = 0) => describeActivity(activity({
    id, type: 'commandExecution', command: 'pnpm test', cwd, exitCode, status: 'completed',
  }), false, false)
  const rows = [run('/repo', 'a'), run('/repo', 'b'), run('/other', 'c'), run('/other', 'd', 1), run('/other', 'e')]
  assert.equal(groupSummary(rows).text, '已运行5 条命令')
  assert.deepEqual(activityRuns(rows, new Set()).map(({ rows }: { rows: Item[] }) => rows.length), [2, 1, 1, 1])
  expectLength(activityRuns(rows, new Set(['b'])), 5)
})

clientTest('Agent follows expanding tools from the bottom until the reader scrolls away', async (mount, t) => {
  const observers = new Map<Element, () => void>()
  Object.assign(window, { ResizeObserver: class {
    callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe(node: Element) { observers.set(node, this.callback) }
    disconnect() {
      for (const [node, callback] of observers) if (callback === this.callback) observers.delete(node)
    }
  } })
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: project.id, title: '工具', mode: 'ask', provider: 'codex' }
  const turn = { id: 't', chat: chat.id, input: { text: '检查交互' }, status: 'running',
    items: [command('one', 'pwd'), call('two', 'action:workflow.get')] }
  const details = Promise.withResolvers<Response>()
  windowStream(t)
  await openChat(t, mount, {
    project, chat, provider: { id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] },
    history: () => ({ turns: [turn], requests: [] }),
  }, url => {
    if (url === '/api/agent/chats/c/tool-details') return details.promise
  })
  const group = await wait('.ag-group-toggle')
  const feed = await wait('.ag-messages')
  const resize = observers.get(feed.firstElementChild!)!
  let height = 900
  let top = 0
  Object.defineProperties(feed, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(height - 400, value) } },
  })
  const scroll = (gap: number) => {
    feed.scrollTop = height - 400 - gap
    fire(feed, 'scroll')
  }
  function grow(by: number, expected: number) {
    height += by
    resize()
    assert.equal(feed.scrollTop, expected)
  }
  resize()
  assert.equal(feed.scrollTop, 500)
  group.click()
  const tool = await wait('.ag-activity:last-child > button')
  grow(5, 505)
  grow(92, 597)
  grow(1, 598)
  tool.click()
  await wait('.ag-tool-payload')
  grow(50, 648)
  details.resolve(Response.json({ arguments: '参数', result: '返回结果' }))
  await wait('pre[aria-label="返回结果"]')
  grow(220, 868)
  present('.ag-latest[inert]')

  // A scroll can reach the viewport before its event is delivered.
  feed.scrollTop -= 12
  grow(34, 856)
  fire(feed, 'scroll')
  grow(66, 856)
  present('.ag-latest[inert]')
  grow(1, 856)
  await wait('.ag-latest:not([inert])')
  scroll(25)
  await wait('.ag-latest[inert]')
  grow(10, 944)
  scroll(24)
  grow(55, 1034)
  scroll(190)
  tool.click()
  await wait('.ag-activity:last-child > button[aria-expanded=false]')
  grow(-80, 844)
  tool.click()
  await wait('.ag-activity:last-child > button[aria-expanded=true]')
  grow(80, 844)
  await click('.ag-latest:not([inert])')
  grow(36, 1070)
})

visualTest('Agent renders the same integration, read and command groups live and in completed history', async (mount, t) => {
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: 'p', title: '审查通知', mode: 'ask', provider: 'codex' }
  const turn = { id: 't', chat: chat.id, input: { text: '更新通知' }, status: 'running' }
  const intro: Item = { id: 'intro', type: 'message', phase: 'commentary', text: '先看工作流。' }
  const final: Item = { id: 'final', type: 'message', phase: 'final_answer', text: '完成。' }
  const first = { ...call('skill', 'skill:workflow-development'),
    activityLabel: { summary: '读取现有工作流定义', past: '已读取现有工作流定义' } }
  const items = [
    intro, first, command('read', 'cat docs/rules.md', ['docs/rules.md']), call('get', 'action:workflow.get'),
    call('send', 'node:telegram.send'), call('js', 'node:js'), call('runs', 'runs'), call('update', 'schema:update'),
    call('recent', 'action:run.recent'), command('failed', 'rg reviews && rg pending', [], 1),
    call('inspect', 'action:run.inspect'), command('one', 'rg first'), command('two', 'rg second'),
    command('chain', 'cat a && cat b && cat c | head; cat d', ['a', 'b', 'c', 'd']), command('last', 'head -40 a'),
  ]
  const requests: string[] = []
  const stream = windowStream(t)
  const update = (items: object[], status = 'running') => stream().emit('turn', { turn: { ...turn, items, status }, requests: [] })
  const kernel = await openChat(t, mount, {
    project, chat,
    provider: { id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] },
    history: () => ({ turns: [{ ...turn, items }], requests: [] }),
  }, (url, init) => {
    if (url === '/api/agent/chats/c/tool-details') {
      const { item } = JSON.parse(String(init.body))
      requests.push(item)
      return { arguments: item, result: 'result ' + item }
    }
  })
  const rows = (group: Element) => [...group.querySelectorAll<HTMLElement>('.ag-activity-row')]
  const icon = (button: Element) => button.querySelector('svg:first-child path')!.getAttribute('d')
  const description = '已使用 Flowx Runtime 集成已读取一个文件已运行5 条命令'
  function checkList(group: Element) {
    const buttons = rows(group)
    assert.deepEqual(buttons.map(button => button.textContent), [
      'Flowx read', '已读取 rules.md', 'Flowx call', 'Flowx read · 4 次调用', 'Flowx call',
      '命令执行失败（/bin/zsh -lc "rg reviews && rg pending"）', 'Flowx call',
      '已运行 rg first', '已运行 rg second', '已运行 /bin/zsh -lc "cat a && cat b && cat c | head; cat d"', '已运行 head -40 a',
    ])
    assert.equal(icon(group.querySelector('.ag-group-toggle')!), icon(buttons[0]))
    for (const i of [2, 3, 4, 6]) assert.equal(icon(buttons[i]), icon(buttons[0]))
    assert.equal(icon(buttons[5]), icon(buttons[9]))
    assert.equal(new Set([0, 1, 5].map(i => icon(buttons[i]))).size, 3)
    return buttons
  }
  const toggle = await wait('.ag-group-toggle')
  assert.equal(toggle.textContent, description)
  assert.match(toggle.dataset.tooltip!, /读取现有工作流定义.*1 项未成功/)
  expectAttribute(toggle, 'aria-expanded', 'false')
  toggle.click()
  await wait('.ag-count')
  const live = checkList(find('.ag-activity-group'))
  live[5].click()
  assert.equal((await wait('.ag-panel footer')).textContent, '退出代码 1')
  assert.deepEqual(requests, [])

  // No generated label for the next group. It must still have a description.
  const following = [{ ...intro, id: 'more' }, command('quoted', "cat 'a||b' && cat b", ['a||b', 'b']),
    command('again', 'cat b', ['b']), command('or', 'cat a || cat b', ['a', 'b'])]
  update([...items, ...following, final], 'completed')
  const steps = await wait('.ag-steps')
  assert.equal(steps.dataset.tooltip, '已执行 17 项操作')
  steps.click()
  const history = await wait('.ag-history-group')
  const headers = [...document.querySelectorAll<HTMLElement>('.ag-history-group .ag-group-toggle')]
  assert.deepEqual(headers.map(el => el.textContent), [description, '已读取2 个文件已运行一条命令'])
  assert.ok(headers.every(button => button.getAttribute('aria-expanded') === 'false'))
  absent('.ag-process .ag-activity-list')
  headers[0].click()
  await wait('.ag-count')
  expectAttribute(headers[1], 'aria-expanded', 'false')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  await waitFor(() => headers[1].textContent === 'Read 2 files · Ran one command')
  assert.equal(headers[0].textContent, 'Used Flowx Runtime integration · Read one file · Ran 5 commands')
  expectAttribute(headers[0], 'aria-expanded', 'true')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  await waitFor(() => headers[0].textContent === description)
  const calls = checkList(history)[3]
  expectAttribute(calls, 'aria-expanded', 'false')
  calls.click()
  const second = await wait('[aria-label="第 2 次调用 · node:js"]')
  expectAttribute(second, 'aria-expanded', 'false')
  absent('.ag-panel')
  assert.deepEqual(requests, [])
  second.click()
  assert.equal((await wait('pre[aria-label="返回结果"]')).textContent, 'result js')
  assert.deepEqual(requests, ['js'])
  calls.click()
  await waitFor(() => !second.isConnected)
  calls.click()
  expectAttribute((await wait('[aria-label="第 2 次调用 · node:js"]')), 'aria-expanded', 'false')
  absent('.ag-panel')
  headers[1].click()
  await waitFor(() => headers[1].getAttribute('aria-expanded') === 'true')
  headers[0].click()
  await waitFor(() => !rows(history).length)
  expectAttribute(headers[1], 'aria-expanded', 'true')
  headers[0].click()
  await wait('.ag-count')
  checkList(history)
  assert.deepEqual(requests, ['js'])

  // A call can become eligible for merging while its arguments are open.
  const a = call('a', 'node:a')
  const b = call('b', 'node:b', 'inProgress')
  update([a, b])
  const active = await wait('.ag-activity-group .ag-group-toggle')
  active.click()
  const inspecting = await wait('.ag-activity-row.active')
  inspecting.focus()
  inspecting.click()
  const args = await wait('pre[aria-label="调用参数"]')
  expectStyle(args, { overscrollBehaviorY: 'auto' })
  args.scrollTop = 32
  const done = { ...b, status: 'completed', tool: { ...b.tool!, detailsVersion: 2 } }
  update([a, done, call('c', 'node:c'), call('d', 'node:d', 'failed'), call('e', 'node:e')])
  await waitFor(() => requests.length === 3)
  assert.equal(document.activeElement, inspecting)
  assert.equal(find('pre[aria-label="调用参数"]'), args)
  assert.equal(args.scrollTop, 32)
  assert.deepEqual(requests, ['js', 'b', 'b'])
  expectLength(rows(find('.ag-activity-group')), 5)
  active.click()
  await waitFor(() => !find('.ag-activity-row'))
  active.click()
  assert.equal((await wait('.ag-count')).textContent, ' · 3 次调用')
  expectLength(rows(find('.ag-activity-group')), 3)
  assert.equal(find('.ag-result')?.textContent, '失败')

  // Reuse the same live group while the owner changes. Only the current
  // operation animates, even if a previous notification is still in flight.
  const read = { ...command('first', 'cat a', ['a']), status: 'inProgress' }
  const search = { ...read, id: 'search', action: { type: 'search' as const, target: 'abc' } }
  const motion = (name: string) => wait('.ag-group-toggle [data-motion="' + name + '"]')
  update([read])
  await motion('reading')
  update([read, search])
  await motion('search')
  const header = find('.ag-group-toggle')
  assert.equal(header.textContent, '正在搜索 abc')
  header.click()
  await wait('.ag-activity-row.active')
  expectCount('[data-motion]', 1)
  expectCount('.ag-messages .ag-shimmer', 1)
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  fire(document, 'visibilitychange')
  await waitFor(() => !find('[data-motion]'))
  Reflect.deleteProperty(document, 'hidden')
  fire(document, 'visibilitychange')
  await motion('search')
  update([read, search, intro])
  await wait('.ag-working')
  assert.ok(!find('[data-motion]'))
  const compact = activity({ id: 'compact', type: 'contextCompaction', status: 'completed' })!
  const one = command('one', 'pwd')
  const two = command('two', 'pwd')
  update([one, compact, { ...two, status: 'inProgress' }])
  await motion('code-thinking')
  expectCount('.ag-group-toggle', 2)
  assert.ok(find('.ag-live-work').textContent!.includes('上下文已压缩'))
  update([one, two])
  await wait('.ag-group-toggle[aria-label="处理中"][data-tooltip="已运行2 条命令"]')
  assert.ok(!find('[data-motion]'))
  find('.ag-group-toggle').click()
  ;(await wait('[aria-label="已运行 pwd · 2 次运行"]')).click()
  ;(await wait('[aria-label="第 2 次运行 · pwd"]')).click()
  assert.equal((await wait('.ag-command')).textContent, '$ pwd')
  absent('.ag-activity-list [aria-expanded][data-tooltip]')
  update([one, two, final], 'completed')
  await wait('.ag-steps')
  assert.ok(!find('[data-motion]'))
})

test('Codex shell steps retain one output and approval, distinguish conditional chains and use the recorded duration', () => {
  const actions = [{ type: 'read', name: 'foo.ts', path: 'src/foo.ts', command: 'cat src/foo.ts' },
    { type: 'search', query: 'bar', command: 'rg bar' }]
  const shell = (text: string, status = 'completed', commandActions = actions) => activity({
    type: 'commandExecution', id: 'shell', command: text, commandActions, status, cwd: '/repo', aggregatedOutput: 'one output',
  })!
  const full = 'cat src/foo.ts && rg bar'
  const split = shell(full)
  const rows = activityRows(split, false, false)
  assert.deepEqual(rows.map((r: any) => [r.type, r.target || r.label]), [['read', 'foo.ts'], ['search', '已对“bar”进行搜索']])
  assert.ok(rows.every((row: any) => row.item === split && row.original === full))
  assert.equal(new Set(rows.map((row: any) => row.key)).size, 2)
  for (const source of [shell(full, 'failed'), shell(full, 'declined'), shell('cat src/foo.ts || rg bar'),
    shell(full + '; cat another')]) {
    assert.deepEqual(activityRows(source, false, false).map((r: any) => r.type), ['command'])
  }
  expectLength(activityRows(shell(full, 'inProgress'), true, true), 1)
  const one = shell('cat src/foo.ts || echo failed', 'completed', [actions[0]])
  assert.equal(activityRows(one, false, false)[0].type, 'read')
  const failed = activityRows(shell('cat src/foo.ts; rg bar', 'failed'), false, false)
  assert.deepEqual(failed.map((r: any) => r.type), ['read', 'search'])
  assert.equal(groupSummary(failed).failed, 1)
  const repeated = ['first', 'second'].flatMap(id => activityRows(activity({
    id, type: 'commandExecution', command: "/bin/zsh -lc 'pwd'", commandActions: [{ type: 'unknown', command: 'pwd' }],
    status: 'completed', exitCode: 0,
  }), false, false))
  expectLength(activityRuns(repeated, new Set()), 1)
  const timed = activity({ type: 'commandExecution', id: 't', command: 'pnpm test', durationMs: 138981, status: 'completed' })
  assert.equal(activityRows(timed, false, false)[0].label, '已在 2m 18s 内运行 ')
})

test('file activities split by real paths and render per-edit statistics, including raw, renamed and clipped files', () => {
  const patch = (changes: object[]) => activityRows(activity({ id: 'patch', type: 'fileChange', changes, status: 'completed' }), false, false)
  const changed = { path: 'src/a、b.ts', kind: { type: 'update' }, diff: '@@ -8,2 +8,3 @@\n-old\n+next\n+extra\n tail' }
  const mixed = patch([changed, { path: 'a.txt', kind: { type: 'add' }, diff: 'one\nb.txt\n+three\n' },
    { path: 'b.txt', kind: { type: 'delete' }, diff: 'removed\n' },
    { ...changed, kind: { type: 'update', move_path: 'renamed.ts' } }])
  assert.deepEqual(mixed.map((r: any) => [r.label, r.target, r.edit.added, r.edit.removed]), [
    ['已编辑 ', 'a、b.ts', 2, 1], ['已创建 ', 'a.txt', 3, 0], ['已删除 ', 'b.txt', 0, 1], ['已编辑 ', 'renamed.ts', 2, 1],
  ])
  assert.deepEqual(mixed[0].edit.preview.lines, [['gap', 7], ['-', 8, 'old'], ['+', 8, 'next'], ['+', 9, 'extra'], [' ', 10, 'tail']])
  const sameName = patch([changed, { ...changed, path: 'other/a、b.ts' }])
  assert.equal(groupSummary([...sameName, ...patch([changed])]).text, '已编辑2 个文件')
  const clipped = patch([{ path: 'big', kind: { type: 'add' }, diff: '123456789\n'.repeat(4000) }, changed])
  assert.equal(clipped[0].edit.added, 4000)
  assert.ok(clipped[0].edit.preview.truncated)
  assert.deepEqual(clipped[1].edit.preview, mixed[0].edit.preview)
})

clientTest('Agent replays a background command at completion, keeps interleaved image views separate and reuses the reply diff card', async (mount, t) => {
  const project = { id: 'p', name: 'project', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '文件', mode: 'ask', provider: 'codex' }
  const cmd = (id: string) => command(id, 'echo ' + id)
  const message = (id: string) => ({ id, type: 'message', text: id, phase: 'commentary' })
  const image = (id: string) => ({ id, type: 'activity', text: '/tmp/view.png', action: { type: 'image' }, status: 'completed' })
  const names = ['README.md', 'docs/agent.md', 'docs/architecture.md', 'docs/workbench.md']
  const edit = activity({ id: 'files', type: 'fileChange', status: 'completed', changes: names.map((path, i) => ({
    path, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old' + i + '\n+new' + i + '\n',
  })) })!
  const steps = [
    { type: 'list', command: 'ls', path: 'turn-rail' },
    { type: 'read', command: 'cat check.mjs', path: 'check.mjs' },
    ...[1, 2, 3, 4].map(i => ({ type: 'search', command: 'rg test' + i, target: 'test' + i })),
  ]
  const start = { ...cmd('start'), activityLabel: { summary: '检查', past: '已检查' } }
  const tail = Array.from({ length: 7 }, (_, i) => cmd('next' + i))
  const turn = { id: 't', chat: 'c', status: 'completed', input: { text: 'hello' },
    items: [cmd('bg'), message('note'), start, image('one'), cmd('compound'), edit, ...tail, image('two'),
      { id: 'steer', type: 'user', text: '补充' }, image('three'), { ...message('answer'), phase: 'final_answer' }] }
  let reads = 0
  await openChat(t, mount, {
    project, chat, provider: { id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准' }] },
    history: () => ({ turns: [turn], requests: [] }),
  }, url => {
    if (url === '/api/agent/chats/c/activity-order') {
      reads++
      return Response.json([{ id: 'note' }, { id: 'start' }, { id: 'one' }, { id: 'compound', action: { type: 'command', steps } },
        { id: 'files' }, ...tail.map(({ id }) => ({ id })), { id: 'bg', action: { type: 'command', durationMs: 138981 } }, { id: 'two' }])
    }
  })
  const expand = await wait('.ag-steps')
  assert.equal(reads, 0)
  expand.click()
  const header = await wait('.ag-history-group:not(.ag-viewed) .ag-group-toggle')
  assert.equal(reads, 1)
  assert.equal(header.textContent, '已编辑4 个文件已读取一个文件已搜索文件 4 次已列出文件 1 次已运行9 条命令')
  assert.deepEqual([...document.querySelectorAll('.ag-viewed .ag-group-label')].map(n => n.textContent),
    ['已查看 2 张图像', '已查看 1 张图像'])
  header.click()
  await wait('.ag-activity-row .ag-change-stats')
  const files = [...document.querySelectorAll<HTMLButtonElement>('.ag-activity-row:has(.ag-change-stats)')]
  assert.deepEqual(files.map(b => b.textContent), names.map(p => '已编辑 ' + p.split('/').at(-1) + '+1-1'))
  expectText('.ag-activity:last-child .ag-summary', '已在 2m 18s 内运行 echo bg')
  files[2].click()
  const card = await wait('.ag-inline-diff')
  expectStyle(card.querySelector('.ag-diff-body')!, { overscrollBehaviorY: 'auto' })
  expectAttribute(card, 'aria-label', 'docs/architecture.md')
  assert.deepEqual([...card.querySelectorAll('code')].map(n => n.textContent), ['old2', 'new2'])
  absent('.ag-output')
  expectAttribute(find('.ag-viewed button'), 'aria-expanded', 'false')
  expectAttribute(files[1], 'aria-expanded', 'false')
})

visualTest('only visible browser cards separate live and recorded work groups', async (mount, t) => {
  const stream = windowStream(t)
  const project = { id: 'p', name: 'project', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '网页', mode: 'auto', provider: 'direct' }
  const browser = (id: string, action: string) => ({ id, type: 'activity', status: 'completed', text: id,
    tool: { name: 'flowx_browser', browser: { session: 'one', action } } })
  const first = { ...command('first', 'npm view vite version'), activityLabel: { summary: '适配组件', past: '已适配组件' } }
  const start = [command('before', 'pwd'), browser('open', 'open'), command('after', 'ls'),
    browser('shot', 'screenshot'), command('check', 'npm test'),
    { id: 'intro', type: 'message', phase: 'commentary', text: '现在检查组件。' }, browser('nav', 'navigate'), first]
  const more = Array.from({ length: 6 }, (_, i) => [browser('shot' + i, 'screenshot'), command('c' + i, 'echo ' + i)]).flat()
  const items = [...start, ...more, browser('end', 'finish')]
  const turn = { id: 't', chat: chat.id, input: { text: '检查网页' }, status: 'running', items: start }
  const update = (items: object[], status = 'running') => stream().emit('turn', { turn: { ...turn, items, status }, requests: [] })
  await openChat(t, mount, {
    project, chat, provider: { id: 'direct', name: 'Direct', modes: [{ id: 'auto', name: '自动' }] },
    history: () => ({ turns: [turn], requests: [] }),
  }, url => {
    if (url === '/api/agent/chats/c/activity-order') return Response.json([{ id: 'c1' }, { id: 'c0' }])
  })
  const labels = () => [...document.querySelectorAll('.ag-group-label')].map(el => el.textContent)
  const header = await wait('.ag-group-toggle[aria-label="适配组件"]')
  const card = await wait('.ag-browser')
  assert.deepEqual(labels(), ['已运行一条命令', '已运行2 条命令', '适配组件'])
  const { gap, paddingBlockStart } = window.getComputedStyle(header.closest('.ag-live-work')!)
  assert.equal(gap, '16px')
  assert.equal(paddingBlockStart, gap)
  assert.equal(window.getComputedStyle(card).marginBlockStart, gap)
  header.click()
  const row = await wait('.ag-activity-row[aria-label="已运行 npm view vite version"]')
  assert.equal(row.hasAttribute('data-tooltip'), false)
  row.focus()
  row.click()
  const panel = await wait('.ag-panel')
  const list = window.getComputedStyle(row.closest('.ag-activity-list')!)
  expectFields(list, { gap: '12px', marginTop: '12px' })
  update(items)
  await waitFor(() => card.textContent!.includes('end'))
  assert.equal(document.activeElement, row)
  assert.equal(find('.ag-panel'), panel)
  expectCount('.ag-activity-row', 7)
  assert.deepEqual(labels(), ['已运行一条命令', '已运行2 条命令', '已适配组件'])
  expectCount('.ag-live-work', 2)
  assert.equal(header.dataset.tooltip, '已运行7 条命令')
  update(items, 'interrupted')
  const stopped = await wait('.ag-stopped')
  expectStyle(stopped, { display: 'block' })
  assert.equal(window.getComputedStyle(stopped).marginBlockStart, gap)
  assert.equal(stopped.textContent, '已停止')
  update([...items, { id: 'final', type: 'message', phase: 'final_answer', text: '完成' }], 'completed')
  const steps = await wait('.ag-steps')
  assert.equal(steps.dataset.tooltip, '已执行 10 项操作')
  steps.click()
  const history = await wait('.ag-group-toggle[aria-label="已运行7 条命令"]')
  assert.equal(window.getComputedStyle(history.closest('.ag-process')!).gap, gap)
  assert.equal(find('.ag-browser'), card)
  expectCount('.ag-history-group', 3)
  assert.equal(history.hasAttribute('data-tooltip'), false)
  history.click()
  await wait('.ag-history-group .ag-activity-list')
  assert.deepEqual([...document.querySelectorAll('.ag-activity-list .ag-summary')].map(el => el.textContent),
    ['已运行 npm view vite version', '已运行 echo 1', '已运行 echo 0', '已运行 echo 2', '已运行 echo 3', '已运行 echo 4', '已运行 echo 5'])
  absent('.ag-activity-row[data-tooltip]')
  card.querySelector<HTMLButtonElement>('.ag-browser-steps')!.click()
  await waitFor(() => card.querySelectorAll('.ag-activity-row').length === 10)
  const stepsStyle = window.getComputedStyle(card.querySelector('.ag-activity-list')!)
  expectFields(stepsStyle, { overscrollBehaviorY: 'auto', gap: '12px', marginTop: '12px' })
})

visualTest('browser activity stays in place through takeover, history and tab closure', async (mount, t) => {
  const project = { id: 'p', name: 'project', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '网页', mode: 'auto', provider: 'direct' }
  const step = (id: string, text: string) => ({ id, type: 'activity', status: 'completed', text,
    tool: { name: 'flowx_browser', browser: { session: 'one', tab: 'tab', action: id } } })
  const items = [{ type: 'message', phase: 'commentary', id: 'intro', text: '我会检查页面' },
    step('open', '打开测试页'), step('click', '检查按钮')]
  const turn = { id: 't', chat: chat.id, input: { text: '检查网页' }, status: 'running', items }
  const stream = windowStream(t)
  mockApi(t, url => {
    if (url === '/api/agent') return { projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'direct', name: 'Direct', modes: [{ id: 'auto', name: '自动' }] }] }
    if (url === '/api/agent/models/direct') return []
    if (url === '/api/agent/chats/c') return { turns: [turn], requests: [] }
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const listeners = new Set<() => void>()
  let focused = ''
  const preview = 'data:image/jpeg;base64,AA=='
  let state: { id: string, session: string, running: boolean, paused: boolean, visible: boolean, preview?: string,
    handoff?: { pending: boolean, title: string, reason: string } } | undefined =
    { id: 'tab', session: 'one', running: true, paused: false, visible: true, preview }
  const change = () => listeners.forEach(listener => listener())
  kernel.plugins.get('ui-shell').context.provide('agent.browser', {
    subscribe(callback: () => void) { listeners.add(callback); return () => listeners.delete(callback) },
    snapshot: () => state,
    focus(id: string) { focused = id },
    toggle(id: string) { assert.equal(id, state!.id); state = { ...state!, visible: true, paused: !state!.paused }; change() },
  })
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const card = await wait('.ag-browser')
  assert.match(card.textContent!, /检查按钮/)
  assert.equal(card.dataset.mode, 'live')
  assert.match(card.textContent!, /浏览器已在侧边面板中打开/)
  absent('.ag-working')
  state = { ...state, running: false }
  change()
  assert.equal((await wait('.ag-working')).textContent, '正在思考')
  state = { ...state, running: true }
  change()
  await waitFor(() => card.dataset.mode === 'live' && !find('.ag-working'))
  const control = await wait('.ag-browser-control')
  assert.equal(card.querySelector('img'), null)
  state = { ...state, visible: false }
  change()
  await waitFor(() => card.querySelector('.ag-browser-viewport img')?.getAttribute('src') === preview, 'inline preview')
  assert.equal(card.querySelector('.ag-browser-open img'), null)
  assert.doesNotMatch(card.textContent!, /浏览器已在侧边面板中打开/)
  assert.match(find('article').textContent!, /我会检查页面/)
  assert.equal(find('.ag-group-toggle')?.textContent, undefined)
  control.click()
  await waitFor(() => control.textContent === '交还控制', 'user takeover')
  assert.match(card.textContent!, /需要你操作/)
  state = { ...state, visible: false, preview: undefined }
  change()
  await waitFor(() => control.textContent === '在侧边栏打开浏览器', 'reopen before returning control')
  assert.match(card.textContent!, /接管期间已暂停预览/)
  control.click()
  assert.equal(focused, 'tab')
  assert.equal(state.paused, true)
  focused = ''
  state = { ...state, visible: true }
  change()
  await waitFor(() => control.textContent === '交还控制', 'panel restored')
  control.click()
  await waitFor(() => control.textContent === '接管', 'agent resumed')
  const failed = { ...step('wait', '等待结果'), status: 'failed', detail: 'Text did not appear' }
  stream().emit('turn', { turn: { ...turn, items: [...items, failed] }, requests: [] })
  await waitFor(() => card.textContent!.includes('失败'), 'recoverable browser error')
  assert.equal(card.dataset.mode, 'live')
  assert.equal(control, card.querySelector('.ag-browser-control'))
  // A requested handoff opens the page, without silently returning control.
  for (const [reason, button, title] of [['authentication', '完成登录', '需要你操作'], ['captcha', '完成验证', '需要你操作'],
    ['other', '接管', '请确认预约']]) {
    state = { ...state, paused: true, visible: false, preview, handoff: { pending: true, title: '请确认预约', reason } }
    change()
    await waitFor(() => card.dataset.mode === 'handoff' && control.textContent === button, reason)
    assert.equal(card.querySelector('.ag-browser-copy span')?.textContent, title)
    assert.equal(card.querySelector('img')?.getAttribute('src'), preview)
    control.click()
    assert.equal(focused, 'tab')
    assert.equal(state.paused, true)
    focused = ''
  }
  // Steering does not create a second browser session or a second handoff.
  state = { ...state, paused: true, handoff: { pending: true, title: '登录', reason: 'authentication' } }
  const steered = [...items, { type: 'user', id: 'follow', text: '继续' }, step('takeover', '等待登录')]
  stream().emit('turn', { turn: { ...turn, items: steered }, requests: [] })
  await wait('.ag-steer')
  expectCount('.ag-browser', 1)
  expectCount('.ag-browser-control', 1)
  assert.equal(find('.ag-browser-control'), control)
  assert.equal(control.textContent, '完成登录')
  expectCount('article [role=status]', 1)
  const handoff = [...steered, { type: 'message', id: 'handoff', phase: 'final_answer', text: '请先完成登录' }]
  stream().emit('turn', { turn: { ...turn, items: handoff, status: 'completed' }, requests: [] })
  await wait('.ag-reply-actions')
  assert.equal(card.dataset.mode, 'handoff')
  assert.equal(control.textContent, '完成登录')
  // Commentary may separate two batches in the same browser session.
  state = { ...state, paused: true, visible: true, preview: undefined, handoff: undefined }
  const resumed = [...items, { type: 'message', id: 'progress', phase: 'commentary', text: '继续检查' },
    { ...step('takeover', '等待勾选'), status: 'inProgress' }]
  stream().emit('turn', { turn: { ...turn, items: resumed }, requests: [] })
  await waitFor(() => card.textContent!.includes('需要你操作') && find('article').textContent!.includes('继续检查'),
    'one card through commentary')
  assert.match(find('article').textContent!, /继续检查/)
  expectCount('.ag-browser', 1)
  expectCount('.ag-browser-control', 1)
  assert.equal(card.querySelector('img'), null)
  state = { ...state, paused: false, running: false, preview }
  change()
  const complete = [...items, step('finish', '已检查测试页'), { type: 'message', id: 'answer', text: '完成', phase: 'final_answer' }]
  stream().emit('turn', { turn: { ...turn, items: complete, status: 'completed' }, requests: [] })
  await waitFor(() => card.textContent!.includes('已检查测试页'), 'browser summary')
  expectCount('.ag-browser', 1)
  assert.equal(find('.ag-steps, .ag-browser-control, .ag-group-toggle')?.className, undefined)
  assert.equal(card.dataset.mode, 'summary')
  assert.equal(card.querySelector('.ag-browser-frame'), null)
  const thumb = card.querySelector<HTMLImageElement>('.ag-browser-open img')!
  assert.deepEqual([thumb.width, thumb.height], [60, 40])
  expectAttribute(thumb, 'src', preview)
  const open = await wait('.ag-browser-open') as HTMLButtonElement
  open.click()
  assert.equal(focused, 'tab')
  const steps = await wait('.ag-browser-steps')
  steps.click()
  await waitFor(() => card.querySelectorAll('.ag-activity-row').length === 3, 'all browser steps')
  state = undefined
  change()
  await waitFor(() => open.disabled, 'closed tab')
  assert.equal(card, find('.ag-browser'))
  expectLength(card.querySelectorAll('img'), 0)
})
