import test from 'node:test'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError } from '../packages/sdk/src/index.ts'
import { apply as applyNodeBash } from '../packages/node-bash/src/index.ts'
import { apply as applyNodeFlow } from '../packages/node-flow/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

function installOfficialNodes(harness: ReturnType<typeof createCoreHarness>): void {
  harness.ctx.plugin({
    name: 'test-node-flow',
    inject: ['nodes'],
    apply(pluginCtx) {
      applyNodeFlow(pluginCtx)
    },
  })
  harness.ctx.plugin({
    name: 'test-node-bash',
    inject: ['nodes'],
    apply(pluginCtx) {
      applyNodeBash(pluginCtx)
    },
  })
}

interface BashResult {
  command: string
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  ok: boolean
  durationMs: number
}

async function runBash(
  node: { execute(input: unknown, exec: unknown): unknown },
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<BashResult> {
  const controller = new AbortController()
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })
  return (await node.execute(input, { signal: controller.signal })) as BashResult
}

test('bash node returns stdout/stderr/exitCode as data (non-zero does not throw), and supports env/cwd/timeout/abort', async (t) => {
  const harness = createCoreHarness(makeTempDir('bash-node-'), {})
  t.after(() => harness.cleanup())
  installOfficialNodes(harness)
  const node = harness.ctx.nodes.get('bash')
  assert.ok(node)

  const result = await runBash(node, {
    command: 'printf "hello"; printf "oops" >&2; exit 7',
  })
  assert.equal(result.exitCode, 7)
  assert.equal(result.ok, false)
  assert.equal(result.stdout, 'hello')
  assert.equal(result.stderr, 'oops')
  assert.equal(result.signal, null)
  assert.equal(result.command, 'printf "hello"; printf "oops" >&2; exit 7')
  assert.ok(result.durationMs >= 0)

  const echoInputs = await runBash(node, {
    command: 'printf "%s|%s" "$FLOWX_TEST_VAR" "$PWD"',
    cwd: process.cwd(),
    env: { FLOWX_TEST_VAR: 'from-flowx' },
  })
  assert.equal(echoInputs.exitCode, 0)
  assert.equal(echoInputs.stdout, `from-flowx|${realpathSync(process.cwd())}`)

  await assert.rejects(
    runBash(node, { command: 'sleep 5', timeoutMs: 120 }),
    (error: unknown) => error instanceof FlowxError && error.code === 'BASH_TIMEOUT',
  )

  const controller = new AbortController()
  const pending = runBash(node, { command: 'sleep 5' }, controller.signal)
  setTimeout(() => controller.abort(), 80)
  await assert.rejects(
    pending,
    (error: unknown) => error instanceof FlowxError && error.code === 'ABORTED',
  )

  const invalidCwd = await runBash(node, {
    command: 'pwd',
    cwd: join(makeTempDir('bash-no-such-'), 'does-not-exist'),
  }).catch((error: unknown) => error)
  assert.ok(invalidCwd instanceof FlowxError)
  assert.equal(invalidCwd.code, 'BASH_SPAWN_FAILED')
})

test('official-demo example runs bash + flow.if + flow.loop end to end', async (t) => {
  const harness = createCoreHarness(makeTempDir('official-demo-'), {
    workflowDir: join(process.cwd(), 'examples/basic/workflows'),
  })
  t.after(() => harness.cleanup())
  installOfficialNodes(harness)

  const record = harness.definitions.get('official-demo')
  assert.ok(record, 'official-demo example must be registered')
  const definition = harness.definitions.load(record)
  assert.equal(definition.graph.nodes.filter((node) => node.type === 'flow.loop').length, 1)
  assert.equal(definition.graph.nodes.filter((node) => node.type === 'flow.if').length, 1)
  assert.equal(definition.graph.nodes.filter((node) => node.type === 'bash').length, 3)

  const { runId } = await harness.workflows.start('official-demo', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  const output = view?.output as BashResult
  assert.equal(output.exitCode, 0)
  assert.equal(output.ok, true)
  assert.equal(output.stdout, '循环完成，共 3 轮\n')
  assert.equal(output.stderr, '')

  const events = await harness.workflows.getEvents(runId)
  const started = events.filter((event) => event.type === 'step/started')
  assert.deepEqual(
    started.map((event) => event.data.node),
    ['bash', 'bash', 'bash', 'flow.if', 'bash'],
  )
  assert.deepEqual(
    started.slice(0, 3).map((event) => (event.data.input as { command: string }).command),
    [
      'echo "第 0 轮：你好 flowx"',
      'echo "第 1 轮：你好 flowx"',
      'echo "第 2 轮：你好 flowx"',
    ],
  )
  const conditionEvent = started[3]!
  assert.equal((conditionEvent.data.input as { left: unknown }).left, 3)
  assert.equal((conditionEvent.data.input as { operator: string }).operator, 'eq')
  assert.equal((conditionEvent.data.input as { right: unknown }).right, 3)
  const conditionCompleted = events.find(
    (event) => event.type === 'step/completed' && event.data.node === 'flow.if',
  )
  assert.deepEqual(conditionCompleted?.data.output, { result: true })
  assert.equal(
    events.some((event) => event.data.node === 'flow.loop' || event.data.node === 'fallback'),
    false,
  )
  assert.equal(harness.runtime.errors.length, 0)
})

test('flow.loop is an interpreter control and cannot execute as a standalone step', async (t) => {
  const harness = createCoreHarness(makeTempDir('loop-direct-'), {})
  t.after(() => harness.cleanup())
  installOfficialNodes(harness)
  const node = harness.ctx.nodes.get('flow.loop')
  assert.ok(node)
  await assert.rejects(
    (async () => node.execute({ count: 2 }, { signal: new AbortController().signal } as never))(),
    (error: unknown) => error instanceof FlowxError && error.code === 'GRAPH_ONLY_NODE',
  )
})
