import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentProvider, IssueLink } from '../packages/agent/src/provider.ts'
import { agentStore } from '../packages/agent/src/store.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'
import { BASE_ENABLED, hostFor, startExampleHost, type TestHost } from './host-helpers.ts'

const issue: IssueLink = { app: 'tapd', id: '19', kind: 'bug', site: '', project: '42', title: '无法登录' }

function api(h: TestHost, path = '', body?: unknown) {
  return h.url('/api/agent' + path, body === undefined ? {} : {
    headers: { 'x-flowx-agent': '1' }, method: 'POST', body,
  })
}
async function read(h: TestHost, path = '', body?: unknown) {
  const res = await api(h, path, body)
  const result = await res.json()
  assert.equal(res.status, 200, JSON.stringify(result))
  return result
}

async function until(check: () => Promise<any>) {
  const end = Date.now() + 8000
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await sleep(15)
  }
  assert.fail('Agent task did not reach the expected state')
}

function register(h: TestHost, run: AgentProvider['run']) {
  h.host.ctx.plugin({ name: 'fixture', inject: ['agents'], apply(ctx) {
    ctx.agents.register({ id: 'fixture', name: 'Fixture', history: 'messages',
      modes: [{ id: 'default', name: 'Default' }], async models() { return [] }, run })
  } })
}

test('Agent nodes without a project keep their own directories, sessions and queue history', async t => {
  const workflowDir = makeTempDir('unbound-agent-')
  const query = { provider: 'fixture', taskKey: 'morning' }
  const input = { ...query, strategy: 'reuse' as const, text: 'Hello' }
  writeSteps(workflowDir, 'greet', ['agent.call', input])
  writeSteps(workflowDir, 'lookup', ['agent.sessions', { ...query, project: '  ' }])
  const enabledPlugins = [...BASE_ENABLED, 'flowx-agent', 'flowx-node-agent']
  let h = await startExampleHost({ enabledPlugins, workflowDir })
  t.after(() => h.host.stop())
  const dirs: string[] = []
  const run: AgentProvider['run'] = async ({ cwd, text }, sink) => {
    dirs.push(cwd)
    sink.item({ id: 'reply', type: 'message', text })
  }
  register(h, run)
  async function execute(name: string) {
    const { workflows } = h.host.ctx
    const { runId } = await workflows.start(name, {})
    await workflows.waitForIdle()
    const result = (await workflows.get(runId))!
    assert.equal(result.status, 'completed', JSON.stringify(result.error))
    return result.output as any
  }
  const [project] = (await read(h)).projects
  const first = await execute('greet')
  assert.equal(first.text, input.text)
  assert.equal(dirs[0], join(h.dataDir, 'agent-workspaces', first.chat))
  assert.ok(existsSync(dirs[0]))
  assert.equal((await execute('lookup')).chat, first.chat)
  const meta = await read(h)
  assert.deepEqual(meta.projects, [project])
  assert.equal(meta.chats[0].project, '')
  assert.equal(meta.tasks[0].projectName, '未绑定项目')
  assert.equal((await read(h, '/tasks/' + first.turn + '/open', {})).chat, first.chat)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  register(h, run)
  assert.equal((await execute('greet')).chat, first.chat)
  assert.equal(dirs[1], dirs[0])
  const { agents } = h.host.ctx
  const origin = { runId: 'test', callIndex: 1 }
  const signal = new AbortController().signal
  const fresh = await agents.call({ ...input, strategy: 'new' }, origin, signal)
  assert.notEqual(dirs[2], dirs[0])
  const bound = await agents.call({ ...input, project: project.id }, origin, signal)
  assert.equal(bound.reused, false)
  assert.equal(dirs[3], project.cwd)
  assert.equal(agents.sessions(query)[0].chat, fresh.chat)
  assert.equal(agents.sessions({ ...query, project: project.id })[0].chat, bound.chat)
  const resume = { ...input, strategy: 'resume' as const, chat: first.chat }
  await assert.rejects(agents.call({ ...resume, project: project.id }, origin, signal), /跨项目/)
  await assert.rejects(agents.call({ ...resume, chat: bound.chat }, origin, signal), /跨项目/)
  await assert.rejects(agents.call({ ...input, worktree: true }, origin, signal), /选择本地项目/)
  await assert.rejects(agents.call({ ...input, issue }, origin, signal), /选择本地项目/)
  assert.equal((await agents.call(resume, origin, signal)).chat, first.chat)
  assert.equal((await read(h, '/turns', { ...resume, project: '' })).chat, first.chat)
  assert.equal((await api(h, '/turns', { ...input, project: '' })).status, 400)
})

test('Workflow queue reserves chats, cancels pending calls, separates projects and interrupts on restart', async t => {
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const entered: string[] = []
  const gate = Promise.withResolvers<void>()
  register(h, async ({ text }) => { entered.push(text); await gate.promise })
  const project = (await read(h)).projects[0].id
  const other = (await read(h, '/projects', { cwd: makeTempDir('other-project-') })).id
  const { agents } = h.host.ctx
  const run = (text: string, signal = new AbortController().signal, id = project) =>
    agents.call({ project: id, provider: 'fixture', text, strategy: 'new', taskKey: text },
      { runId: text, callIndex: 1 }, signal)
  const cancel = new AbortController()
  const first = run('first')
  const second = run('second', cancel.signal)
  const third = run('third')
  const fourth = run('fourth', undefined, other)
  const tasks = (await read(h)).tasks
  assert.deepEqual(entered, ['first', 'fourth'])
  assert.deepEqual(tasks.map((task: any) => task.status), ['running', 'queued', 'queued', 'running'])
  assert.equal(agents.sessions({ project, provider: 'fixture', taskKey: 'second' })[0].running, true)
  cancel.abort()
  await assert.rejects(second)
  assert.equal((await read(h, '/chats/' + tasks[1].chat)).turns[0].status, 'interrupted')
  gate.resolve()
  await Promise.all([first, third, fourth])
  assert.deepEqual(entered, ['first', 'fourth', 'third'])
  const db = openFlowxDatabase(h.dataDir)
  db.prepare("UPDATE agent_turns SET status='queued' WHERE id=?").run(tasks[2].turn)
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.equal((await read(h, '/chats/' + tasks[2].chat)).turns[0].status, 'interrupted')
})

test('cancelled providers cannot send late updates and queued prompts read current bindings', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const store = agentStore(h.dataDir)
  const project = store.projects()[0]
  const entered = Promise.withResolvers<void>()
  const prompts: string[] = []
  register(h, async ({ text }, sink) => {
    prompts.push(text)
    if (text !== 'first') return
    sink.item({ id: 'a', type: 'message', text: 'before' })
    entered.resolve()
    await new Promise(resolve => sink.signal.addEventListener('abort', resolve, { once: true }))
    sink.item({ id: 'a', type: 'message', text: 'late' })
    sink.session('late')
  })
  const run = (text: string, signal: AbortSignal) => h.host.ctx.agents.call(
    { project: project.id, provider: 'fixture', text, strategy: 'new' }, { runId: text, callIndex: 0 }, signal)
  const controller = new AbortController()
  const first = run('first', controller.signal)
  await entered.promise
  const second = run('second', AbortSignal.timeout(5000))
  project.bindings.jira = { site: 'example', key: 'NEW', name: 'project' }
  store.bind(project)
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  await second
  const chat = store.tasks.step('first', 0, 1)!.chat
  assert.deepEqual([store.history(chat)[0].items[0].text, store.chat(chat)?.session, prompts[1]],
    ['before', null, '项目绑定 [{"app":"jira","key":"NEW"}]\n\nsecond'])
})

test('Automatic archive uses first turn ownership, respects active chats and resets on restoration', async t => {
  const dir = makeTempDir('agent-archive-')
  const store = agentStore(dir)
  const project = store.projects()[0].id
  const origin = { runId: 'run', callIndex: 1, issue }
  const day = 86400000
  for (const id of ['user', 'flow', 'pending', 'busy']) {
    const chat = { id, project, title: id, mode: 'test', provider: 'test', owner: 'test', updated: 1 }
    const turn = { chat: id, id, items: [], status: 'running' as const }
    const input = { text: id, images: [] }
    store.start(chat, turn, input, id === 'user' ? undefined : origin)
    store.save({ ...turn, status: 'completed' })
    store.start(chat, { ...turn, id: id + '2', status: id === 'pending' ? 'queued' : 'running' }, input, id === 'user' ? origin : undefined)
    if (['flow', 'user'].includes(id)) store.save({ ...turn, id: id + '2', status: 'completed' })
  }
  const now = Date.now()
  assert.deepEqual(store.tasks.archive(now + 2 * day), [])
  assert.deepEqual(store.tasks.archive(now + 3 * day), ['flow'])
  assert.ok(store.restore('flow'))
  assert.ok(store.chat('flow')!.updated >= now)
  store.tasks.configure(0, 2)
  assert.deepEqual(store.tasks.archive(now + 10 * day), [])
  const enabledPlugins = ['flowx-server', 'flowx-agent']
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  assert.deepEqual(await read(h, '/settings'), { archiveDays: 3, concurrency: 1 })
  assert.equal((await api(h, '/settings', { archiveDays: -1, concurrency: 1 })).status, 400)
  assert.equal((await api(h, '/settings', { archiveDays: 1, concurrency: 1.5 })).status, 400)
  await read(h, '/settings', { archiveDays: 5, concurrency: 2 })
  await h.host.stop()
  h = await startExampleHost({ enabledPlugins, dataDir: h.dataDir })
  assert.deepEqual(await read(h, '/settings'), { archiveDays: 5, concurrency: 2 })
})

async function gitProject(h: TestHost) {
  const cwd = makeTempDir('worktree-repo-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  const file = join(cwd, 'file')
  writeFileSync(file, 'old\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  const project = (await read(h, '/projects', { cwd })).id
  const bindings = { tapd: { site: '', key: '42', name: 'Test' } }
  openFlowxDatabase(h.dataDir).prepare('UPDATE agent_projects SET bindings=? WHERE id=?').run(JSON.stringify(bindings), project)
  return { cwd, git, file, project }
}

test('Independent worktrees can share two slots but the same issue stays serialized', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const { project } = await gitProject(h)
  const release = Promise.withResolvers<void>()
  const entered = new Map<string, string>()
  register(h, async ({ text, cwd }) => {
    const name = text.split('\n').at(-1)!
    entered.set(name, cwd)
    if (name === 'first') await release.promise
  })
  const run = (text: string, id: string) => h.host.ctx.agents.call({
    project, provider: 'fixture', text, strategy: 'new', worktree: true, issue: { ...issue, id },
  }, { runId: text, callIndex: 1 }, new AbortController().signal)
  const first = run('first', '19')
  const other = run('other', '20')
  const repeat = run('repeat', '19')
  try {
    await until(async () => entered.has('first'))
    assert.equal((await read(h)).tasks.find((task: any) => task.runId === 'other').status, 'queued')
    await read(h, '/settings', { concurrency: 2, archiveDays: 3 })
    await until(async () => entered.has('other'))
    await other
    assert.notEqual(entered.get('first'), entered.get('other'))
    assert.equal(entered.has('repeat'), false)
    assert.equal((await read(h)).tasks.find((task: any) => task.runId === 'repeat').status, 'queued')
  } finally {
    release.resolve()
    await Promise.all([first, other, repeat])
  }
  assert.ok(entered.has('repeat'))
  for (const path of entered.values()) assert.equal(existsSync(path), false)
})

test('Issue worktrees require review, restore the original chat and undo only the chosen repair on the latest branch', async t => {
  const workflowDir = makeTempDir('worktree-flow-')
  writeSteps(workflowDir, 'repair', ['agent.call', {
    project: '{{input.project}}', issue: '{{input.issue}}', text: 'fix 19', provider: 'fixture', worktree: true,
  }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-node-agent'] })
  const { cwd, git, project, file } = await gitProject(h)
  const paths: string[] = []
  register(h, async (prompt, sink) => {
    assert.notEqual(prompt.cwd, cwd)
    paths.push(prompt.cwd)
    const undo = prompt.text.includes('git diff ')
    if (undo) assert.ok(existsSync(join(prompt.cwd, 'later')))
    writeFileSync(join(prompt.cwd, 'file'), undo ? 'old\n' : 'fixed\n')
    sink.item({ id: 'done', type: 'message', text: 'done' })
  })
  const { workflows } = h.host.ctx
  const wrong = await workflows.start('repair', { project, issue: { ...issue, project: '41' } })
  await workflows.waitForIdle()
  assert.equal((await workflows.get(wrong.runId))?.status, 'failed')
  const { runId } = await workflows.start('repair', { project, issue })
  const history = () => read(h, '/tasks/issue', issue)
  const task = await until(async () => (await history())[0])
  async function review(chat: string) {
    const info = await until(async () => {
      const data = await read(h, '/chats/' + chat)
      if (data.turns[0].error) assert.fail(data.turns[0].error)
      return data.requests[0]
    })
    assert.match(info.detail, /fixed/)
    return () => read(h, '/chats/' + chat + '/reply', { request: info.id, accept: true })
  }
  assert.equal(task.runId, runId)
  assert.equal(task.definitionId, 'repair')
  const step = { runId, callIndex: task.callIndex, attempt: 1 }
  assert.equal((await read(h, '/tasks/step', step)).chat, task.chat)
  assert.equal((await api(h, '/tasks/step', { ...step, attempt: 2 })).status, 404)
  assert.deepEqual(await read(h, '/tasks/issue', { ...issue, kind: 'story' }), [])
  const approve = await review(task.chat)
  assert.equal(readFileSync(file, 'utf8'), 'old\n')
  await approve()
  await workflows.waitForIdle()
  const result = (await workflows.get(runId))!
  assert.equal(result.status, 'completed', result.error?.message)
  assert.equal(readFileSync(file, 'utf8'), 'fixed\n')
  assert.equal(existsSync(paths[0]), false)
  assert.equal((await history())[0].workspace.merged, git('rev-parse', 'HEAD'))
  await read(h, '/chats/' + task.chat + '/edit', { archive: true })
  assert.equal((await history())[0].archived, true)
  const path = '/tasks/' + task.turn
  assert.equal((await read(h, path + '/open', {})).chat, task.chat)
  assert.equal((await read(h, '/chats/' + task.chat)).turns[0].task.issue.title, issue.title)
  writeFileSync(join(cwd, 'later'), 'keep')
  git('add', '.')
  git('commit', '-qm', 'later')
  const undo = await read(h, path + '/undo', {})
  assert.notEqual(undo.chat, task.chat)
  assert.equal((await api(h, path + '/undo', {})).status, 409)
  await (await review(undo.chat))()
  await until(async () => (await history())[0].status === 'completed')
  assert.equal(readFileSync(file, 'utf8'), 'old\n')
  assert.equal(readFileSync(join(cwd, 'later'), 'utf8'), 'keep')
  assert.equal((await api(h, path + '/undo', {})).status, 409)
  assert.equal(git('rev-list', '--count', 'HEAD'), '4')
  assert.equal((await history())[0].undoOf, task.turn)
  assert.equal((await history())[1].canUndo, false)
  assert.equal((await read(h, '/tasks/step', step)).chat, task.chat)

  // An approval for one target commit cannot authorize a different result.
  const stale = await workflows.start('repair', { project, issue })
  const next = await until(async () => (await history()).find((row: any) => row.runId === stale.runId))
  const accept = await review(next.chat)
  git('commit', '-qm', 'another change', '--allow-empty')
  const latest = git('rev-parse', 'HEAD')
  await accept()
  await workflows.waitForIdle()
  assert.equal((await workflows.get(stale.runId))?.status, 'failed')
  assert.equal(git('rev-parse', 'HEAD'), latest)
  assert.equal(readFileSync(file, 'utf8'), 'old\n')
  assert.equal((await history())[0].canUndo, false)
  assert.ok(existsSync(paths[2]))
  git('worktree', 'remove', paths[2])
})
