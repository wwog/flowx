import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { blockedCommand } from '@flowx/sdk/commands'
import type { AgentMode } from '../packages/agent/src/provider.ts'
import { foldRun } from '../packages/runtime/src/fold.ts'
import { expectFields } from './assertions.ts'
import { makeTempDir, waitFor } from './helpers.ts'
import { BASE_ENABLED, expectStatus, hostFor } from './host-helpers.ts'

test('shared command policy distinguishes literal operations from descriptions and safe arguments', () => {
  for (const command of [
    'rm -rf path', 'rm -rf>/dev/null path', '2>/dev/null rm -r -f path', 'rm &>out -rf path',
    'find . -exec echo {} \\; -exec rm -rf {} +', 'sudo -u someone /bin/rm -fR path', 'rm --recursive --force .',
    'echo ok && rm -r -f "$ROOT"', 'find . -exec rm -rf {} +', 'ls | xargs -0 rm -fr',
    "/bin/zsh -lc 'cd /tmp; /bin/rm -Rf junk'", 'VAR=yes command rm -f --recursive -- target',
    'echo "$(rm -rf foo)"', 'true\nrm -rf foo', 'mkfs.ext4 /dev/sdb', 'dd if=image of=/dev/rdisk2',
    'diskutil eraseDisk APFS volume disk2', 'wipefs -a /dev/sda',
    'sudo --user root rm -rf tmp', 'env --unset PATH rm -rf tmp', 'timeout 5 rm -rf tmp',
    'nice -n 5 rm -rf tmp', 'fish -c "rm -rf tmp"', 'printf "%s" "$(echo a; (true); rm -rf tmp)"',
    "bash <<'END'\nrm -rf tmp\nEND", "cat <<'END'\nhello\nEND\nrm -rf folder",
    `echo "$(echo ')'; rm -rf x)"`,
  ]) assert.ok(blockedCommand(command), command)
  for (const command of [
    'rm -f report', 'rm -r folder', 'rm -- -rf', 'rg "rm -rf" README.md', "printf '%s' 'rm -rf data'",
    "cat > instructions <<'END'\nrm -rf hello\nEND", 'command -v rm', 'echo "$(echo ok; (true))"',
    'echo ok # rm -rf test', 'dd if=/dev/zero of=file', 'diskutil list', 'npm run build', 'git status',
  ]) assert.equal(blockedCommand(command), false, command)
})

test('Codex pre-tool hook denies explicitly without executing or echoing its input', () => {
  const hook = (input: object) => spawnSync(process.execPath, ['packages/agent-codex/src/command-hook.ts'], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', ...input }), encoding: 'utf8',
  })
  for (const input of [{ tool_name: 'Bash', tool_input: { command: 'rm -rf private' } },
    { tool_name: 'Bash' }, { tool_name: 'mcp__shell__exec', tool_input: { cmd: 'rm -fr private' } },
    { tool_name: 'mcp__shell__exec', tool_input: { command: '/bin/rm', args: ['-rf', 'private'] } },
    { tool_name: 'mcp__shell__exec', tool_input: { argv: ['bash', '-c', 'rm -rf private'] } }]) {
    const result = hook(input)
    assert.equal(result.status, 2)
    assert.doesNotMatch(result.stderr, /private/)
  }
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'pwd' } }).status, 0)
  assert.equal(hook({ tool_name: 'mcp__search', tool_input: { query: 'rm -rf' } }).status, 0)
})

test('registration requires unique mode IDs, explicit policies and unprivileged defaults', async t => {
  const { ctx } = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const ask = { id: 'normal', name: 'Normal', policy: 'ask' } as const
  const full = { id: 'owner', name: 'Owner', policy: 'full-access' } as const
  const confirmed = { ...full, confirmation: 'Allow' }
  ctx.plugin({ name: 'bad-modes', inject: ['agents'], apply(api) {
    for (const modes of [[ask, ask], [ask, full], [confirmed, ask], [ask, confirmed],
      [{ ...ask, policy: 'read-only' }], [{ ...ask, policy: undefined }], [{ ...ask, policy: 'typo' }]]) {
      assert.throws(() => api.agents.register({
        id: 'bad', name: 'Bad', defaultChatMode: modes[1] === confirmed ? 'owner' : undefined,
        modes: modes as AgentMode[], async models() { return [] }, async run() { assert.fail() },
      }), /Invalid agent registration/)
    }
  } })
})

test('a different provider can use its own mode IDs for host policy and in-process tools', async t => {
  const { ctx, url } = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-agent'] })
  const provider = 'test-agent'
  let calls = 0
  ctx.plugin({ name: provider, inject: ['agents', 'discovery', 'nodes'], apply(api) {
    api.discovery!.register({ name: 'demo', description: 'Demo',
      operation: { input: api.nodes.z.object({ command: api.nodes.z.string() }), execute() { return ++calls } } })
    api.agents.register({ id: provider, name: provider, supportsTools: true, history: 'messages',
      modes: [{ id: 'full-access', policy: 'ask', name: 'Ordinary' },
        { id: 'owner', name: 'Owner', policy: 'full-access', confirmation: 'Confirm owner access' }],
      async models() { return [] },
      async run(input, sink) {
        if (input.text === 'workflow follow-up' || input.text === 'workflow owner') {
          assert.equal(input.policy, input.text === 'workflow owner' ? 'full-access' : 'ask')
          assert.deepEqual(input.tools!.tools.map(t => t.name), ['flowx_read'])
          return
        }
        const call = (command: string) => input.tools!.tools[2].execute({ id: 'action:test-agent/demo', args: { command } })
        if (input.mode === 'owner') {
          assert.equal(input.policy, 'full-access')
          for (const [command, accept] of [['pwd', true], ['rm -rf folder', false]] as const) {
            const response = await sink.ask({ kind: 'command', command, title: 'unrelated title', detail: '' }, sink.signal)
            expectFields(response, { accept, scope: undefined })
            assert.equal((await call(command)).success, accept)
          }
          const aborted = AbortSignal.abort()
          assert.equal((await sink.ask({ kind: 'edit', title: 'stale', detail: '' }, aborted)).accept, false)
        } else {
          assert.equal(input.policy, 'ask')
          assert.equal((await call('pwd')).success, false)
        }
      },
    })
  } })
  const project = (await (await url('/api/agent')).json()).projects[0].id
  const post = async (path: string, body: object) => {
    const res = await expectStatus(url('/api/agent' + path, { method: 'POST', headers: { 'x-flowx-agent': '1' }, body }), 200)
    return res.json()
  }
  for (const mode of ['owner', 'full-access']) {
    const { chat } = await post('/turns', { project, provider, text: 'test', mode, policy: 'full-access', confirmed: true })
    const state = async () => (await url('/api/agent/chats/' + chat)).json()
    const ready = await waitFor(async () => {
      const s = await state()
      return (s.requests.length || s.turns[0].status !== 'running') && s
    })
    if (mode === 'full-access') {
      assert.equal(ready.requests[0].title, '调用插件操作 test-agent/demo')
      await post('/chats/' + chat + '/reply', { request: ready.requests[0].id, accept: false })
      await waitFor(async () => (await state()).turns[0].status !== 'running')
    } else assert.deepEqual(ready.requests, [])
    const turn = (await state()).turns[0]
    assert.equal(turn.status, 'completed', turn.error)
    assert.equal(calls, 1)
    if (mode === 'owner') {
      const result = await ctx.agents.call({ project, provider, chat, text: 'workflow follow-up', strategy: 'resume' },
        { runId: 'followup', callIndex: 1 }, new AbortController().signal)
      assert.ok(result.reused)
    }
  }
  await assert.rejects(ctx.agents.call({ provider, project, strategy: 'new', mode: 'owner', text: 'no' },
    { runId: 'workflow', callIndex: 1 }, new AbortController().signal), /手动确认/)
  const location = { definitionId: 'demo', nodeId: 'step' }
  ctx.definitions.saveGraph({ id: location.definitionId, nodes: [], edges: [] })
  const mode = 'owner'
  const { accessGrant } = await post('/workflow-access', { ...location, provider, project, mode, confirmed: true })
  const config = { provider, project, mode, accessGrant }
  assert.equal(ctx.agents.checkWorkflow(config, new Set(), location), undefined)
  for (const key of ['provider', 'project', 'mode', 'accessGrant']) {
    assert.match(ctx.agents.checkWorkflow(config, new Set([key]), location)!, /手动确认/)
  }
  await ctx.agents.call({ ...config, strategy: 'new', text: 'workflow owner' },
    { ...location, runId: 'workflow', callIndex: 1 }, AbortSignal.timeout(5000))
})

test('full-access guards literal and interpolated Bash commands, including child workflows and resumed runs', async t => {
  const { ctx } = await hostFor(t)
  const marker = join(makeTempDir(), 'should-not-exist')
  const command = 'if false; then rm -rf; fi; touch "' + marker + '"'
  const signal = new AbortController().signal
  const session = ctx.discovery!.session({ scope: 'manage', signal, approval: 'full-access',
    async approve() { assert.fail('no interactive approval') } })
  async function call(action: string, args: object, success = true) {
    const result = await session.tools[2].execute({ id: 'action:' + action, args })
    assert.equal(result.success, success, result.text)
    return success ? JSON.parse(result.text) : result.text
  }
  const bash = (command: string) => ({ id: 'shell', type: 'bash', config: { command } })
  const graph = (node: object) => ({ nodes: [node], edges: [] })
  const id = 'guard'
  assert.match(await call('workflow.create', { id, graph: graph(bash(command)) }, false), /high-risk/)
  assert.equal(ctx.definitions.get(id), undefined)
  await call('workflow.create', { id, graph: graph(bash('{{input.command}}')) })
  await call('workflow.create', { id: 'parent', graph: graph({ id: 'child', type: 'workflow.call',
    config: { definitionId: id, input: '{{input}}' } }) })
  for (const key of [id, 'parent']) {
    const { runId } = await call('run.start', { id: key, input: { command } })
    await ctx.workflows.waitForIdle()
    const view = await ctx.workflows.get(runId)
    assert.equal(view?.status, 'failed')
    if (key === id) assert.equal(view.error?.code, 'COMMAND_BLOCKED')
    assert.equal(existsSync(marker), false)
  }
  const waiting = { nodes: [{ id: 'wait', type: 'human.confirm', config: { question: 'go?' } }, bash('{{input.command}}')],
    edges: [{ id: 'link', from: 'wait', to: 'shell' }] }
  await call('workflow.create', { id: 'waiting', graph: waiting })
  const { runId } = await ctx.workflows.start('waiting', { command })
  await ctx.workflows.waitForIdle()
  const waitId = (await ctx.workflows.get(runId))!.wait!.waitId
  await call('run.resume', { runId, waitId, input: true })
  await ctx.workflows.waitForIdle()
  assert.equal((await ctx.workflows.get(runId))?.error?.code, 'COMMAND_BLOCKED')
  assert.equal(foldRun(runId, await ctx.workflows.getEvents(runId)).guardCommands, true)
  assert.equal(existsSync(marker), false)
})
