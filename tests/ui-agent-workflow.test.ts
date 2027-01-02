/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, clientPlugin, installDom, mockEventSource, setupClient, windowStream } from './dom.ts'
import { BASE_ENABLED, hostFor, openSse } from './host-helpers.ts'
import { agentJson, gitProject } from './agent-helpers.ts'
import { makeTempDir, waitFor, writeSteps } from './helpers.ts'

test('the node picker confirms full access, saves it once and clears it when changing scope', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'daily', ['agent.call', { text: 'hello', mode: 'ask' }])
  const h = await hostFor(t, {
    workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-shell', 'ui-workbench', 'flowx-agent', 'flowx-agent-codex'],
  })
  const { agents, definitions } = h.host.ctx
  const project = agents.channelProjects()[0]
  const chat = agents.prepareChannel({ provider: 'codex', name: '微信', title: '本人私聊', project: project.id })()
  const controller = new AbortController()
  agents.attachChannel(chat, controller.signal, { async send() {} })
  const config = () => definitions.load(definitions.get('daily')!).graph.nodes[0].config!
  const restore = installDom(undefined, true)
  mockEventSource(t)
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const original = globalThis.fetch
  let grants = 0
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (url === '/api/agent/workflow-access') grants++
    return original(new URL(url, h.base), init)
  })
  const kernel = await boot({
    plugins: ['ui-shell', 'ui-workbench', 'flowx-agent'].map(clientPlugin), preferences: { lastPage: 'main' },
  })
  t.after(() => {
    controller.abort()
    kernel.disposePlugins()
    restore()
  })
  const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const click = async (selector: string) => (await waitFor(() => find(selector), selector)).click()
  const card = await waitFor(() => find('.fx-node[data-node-id="step1"]'))
  for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
  const mode = '[aria-label="选择权限模式"]'
  const route = '[aria-label="选择同步审批到私聊"]'
  await click(route)
  await click('[data-option="' + chat + '"]')
  assert.match(find(route).textContent, /微信/)
  await waitFor(() => config().approvalChat === chat)
  const panel = find(mode).closest<HTMLElement>('.fx-side-scroll')!
  panel.scrollTop = 310
  const open = async () => {
    await click(mode)
    await click('[data-option="full-access"]')
    return waitFor(() => find('dialog.ag-access[open]'))
  }
  const dialog = await open()
  assert.match(dialog.textContent, /daily.*step1.*自动触发.*极高风险/)
  assert.doesNotMatch(dialog.textContent, /Codex|了解更多/)
  const confirm = 'dialog.ag-access footer button:last-child'
  assert.equal(find(confirm).disabled, true)
  await click('dialog.ag-access footer button:first-child')
  await waitFor(() => !find('dialog.ag-access'))
  assert.equal(grants, 0)
  assert.equal(config().mode, 'ask')
  assert.equal(document.activeElement, find(mode))
  await open()
  await click('dialog.ag-access input')
  await click(confirm)
  await waitFor(() => config().accessGrant)
  assert.equal(config().mode, 'full-access')
  assert.equal(config().approvalChat, undefined)
  assert.equal(find(route).disabled, true)
  assert.equal(find('[data-config-key="accessGrant"]'), null)
  assert.match(card.textContent, /完全访问/)
  assert.equal(panel.isConnected, true)
  assert.equal(panel.scrollTop, 310)
  assert.equal(grants, 1)
  await click('[aria-label="选择本地项目"]')
  await click('[data-option="' + project.id + '"]')
  await waitFor(() => config().project === project.id)
  assert.equal(config().mode, undefined)
  assert.match(card.textContent, /帮我批准/)
  assert.equal(config().accessGrant, undefined)
  assert.equal(find(route).disabled, false)
})

test('workflow dispatch owns the limits and worktree switch, and the card follows saved changes', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'dispatch', ['agent.queue', { concurrency: 2, maxQueued: 4 }],
    ['agent.call', { project: '{{input.project}}', text: 'review' }])
  const h = await hostFor(t, {
    workflowDir, enabledPlugins: [...BASE_ENABLED, 'ui-shell', 'ui-workbench', 'flowx-agent', 'flowx-agent-codex'],
  })
  const restore = installDom(undefined, true)
  mockEventSource(t)
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => original(new URL(url, h.base), init))
  const kernel = await boot({
    plugins: ['ui-shell', 'ui-workbench', 'flowx-agent'].map(clientPlugin), preferences: { lastPage: 'main' },
  })
  t.after(() => {
    kernel.disposePlugins()
    restore()
  })
  const select = async (id: string) => {
    const card = await waitFor(() => document.querySelector<HTMLElement>(`.fx-node[data-node-id="${id}"]`))
    for (const type of ['pointerdown', 'pointerup']) card.dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
    return card
  }
  const field = (key: string) => document.querySelector<HTMLInputElement>(`input[data-config-key="${key}"]`)
  const card = await select('step1')
  await waitFor(() => field('worktree'))
  assert.match(card.textContent, /并发 2 · 最多等待 4/)
  assert.equal(field('concurrency')!.value, '2')
  const limit = field('maxQueued')!
  limit.value = '0'
  limit.dispatchEvent(new window.Event('input', { bubbles: true }))
  field('worktree')!.click()
  const { definitions } = h.host.ctx
  await waitFor(() => {
    const config = definitions.load(definitions.get('dispatch')!).graph.nodes[0].config!
    return config.worktree === true && config.maxQueued === 0
  })
  assert.match(card.textContent, /并发 2 · 最多等待 0 · worktree/)
  await select('step2')
  await waitFor(() => document.querySelector('[data-config-key=text]'))
  for (const key of ['worktree', 'concurrency', 'maxQueued']) assert.equal(field(key), null)
})

test('Task center controls the actual queued workflow run without starting an extra Git worktree', async t => {
  const workflowDir = makeTempDir()
  const schedule = { worktree: true, concurrency: 2, maxQueued: 1 }
  writeSteps(workflowDir, 'repair', ['agent.queue', schedule],
    ['agent.call', { project: '{{input.project}}', provider: 'fixture', text: '{{input.name}}' }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const { cwd, project, git } = await gitProject(h)
  const { workflows } = h.host.ctx
  const paths = new Map<string, string>()
  const first = Promise.withResolvers<void>()
  const rest = Promise.withResolvers<void>()
  h.host.ctx.plugin({ name: 'fixture', inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id: 'fixture', name: 'Fixture', history: 'messages',
      modes: [{ id: 'ask', policy: 'ask', name: 'Ask' }], async models() { return [] },
      async run(input) {
        const name = input.text.split('\n').at(-1)!
        paths.set(name, input.cwd)
        await (name === 'first' ? first : rest).promise
      },
    })
  } })
  const start = async (name: string) => (await workflows.start('repair', { project, name })).runId
  const result = async (runId: string) => {
    await workflows.waitForIdle(new Set([runId]), AbortSignal.timeout(5000))
    return (await workflows.get(runId))!
  }
  const tasks = async () => (await agentJson(h, '/tasks/workflows')).tasks
  const mount = setupClient(t, { visual: true, unmountMs: 25 })
  const stream = windowStream(t)
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => original(new URL(url, h.base), init))
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)
  try {
    const a = await start('first')
    const b = await start('second')
    await waitFor(() => paths.size === 2)
    const waiting = await start('waiting')
    await waitFor(async () => (await tasks()).some((row: any) => row.runId === waiting))
    const rejected = await result(await start('overflow'))
    assert.equal(rejected.status, 'failed')
    assert.match(rejected.error!.message, /等待上限/)
    const rows = await tasks()
    assert.deepEqual(rows.map((row: any) => [row.runId, row.status, row.schedule]), [
      [a, 'running', schedule], [b, 'running', schedule], [waiting, 'queued', schedule],
    ])
    assert.equal(new Set([cwd, ...paths.values()]).size, 3)
    assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 3)
    assert.equal(rows[2].workspace, undefined)
    const meta = await agentJson(h)
    assert.equal('tasks' in meta, false)
    assert.equal(meta.chats.length, 3)
    assert.deepEqual((await agentJson(h, '/tasks/center')).chats, [])
    kernel.get('shell').navigate('tasks')
    ;(await waitFor(() => find('[aria-label="工作流调度"]'))).click()
    const cancel = await waitFor(() => find('.ag-task[data-group=queued] [aria-label="取消排队"]'))
    assert.equal(document.querySelectorAll('.ag-task[data-group=running]').length, 2)
    assert.match(find('.ag-task-meta')!.textContent, /并发 2 · 最多等待 1 · worktree/)
    const events = await openSse(h.base + '/api/agent/events')
    try {
      cancel.click()
      const update = await events.waitForEvent(e => e.event === 'refresh', 'cancel queued task')
      stream().emit(update.event, update.data)
      await waitFor(() => find('.ag-task[data-group=interrupted]'))
    } finally { await events.close() }
    assert.equal((await result(waiting)).status, 'cancelled')
    const next = await start('next')
    await waitFor(async () => (await tasks()).some((row: any) => row.runId === next && row.status === 'queued'))
    first.resolve()
    await waitFor(() => paths.has('next'))
    assert.equal((await result(a)).status, 'completed')
    assert.deepEqual([...paths.keys()].sort(), ['first', 'next', 'second'])
    rest.resolve()
    for (const run of [b, next]) assert.equal((await result(run)).status, 'completed')
    assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1)
  } finally {
    first.resolve()
    rest.resolve()
    await workflows.waitForIdle()
  }
})
