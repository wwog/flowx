import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError } from '../packages/sdk/src/index.ts'
import { apply as applyNodeBash } from '../packages/node-bash/src/index.ts'
import { nodeCatalog } from '../packages/runtime/src/index.ts'
import { coreFor, installFlowNodes, makeTempDir } from './helpers.ts'

function officialNodes(t: TestContext, dir = makeTempDir()) {
  const harness = coreFor(t, dir)
  installFlowNodes(harness)
  harness.ctx.plugin({ name: 'test-node-bash', inject: ['nodes'], apply: applyNodeBash })
  return harness
}

test('the catalog only requires fields the user must supply, preserving schema defaults', t => {
  const { nodes } = nodeCatalog(officialNodes(t).ctx.nodes)
  const condition = nodes.find(node => node.name === 'flow.if')!
  const input = condition.inputSchema as { required?: string[]; properties: { operator: { default: string } } }
  assert.equal(input.properties.operator.default, 'truthy')
  assert.ok(!input.required?.includes('operator'))
  assert.deepEqual((condition.outputSchema as { required: string[] }).required, ['result'])
  assert.deepEqual((nodes.find(node => node.name === 'bash')!.inputSchema as { required: string[] }).required, ['command'])
})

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
  const harness = officialNodes(t)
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
    (error: unknown) => error instanceof FlowxError && error.code === 'BASH_TIMEOUT' && error.kind === 'uncertain',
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

test('bash timeout stops background jobs holding the output pipes after the shell exits', {
  skip: process.platform === 'win32',
}, async t => {
  const cwd = makeTempDir('bash-background-')
  const harness = officialNodes(t, cwd)
  await assert.rejects(runBash(harness.ctx.nodes.get('bash')!, {
    command: '(sleep 1; touch finished) & exit 0', cwd, timeoutMs: 250,
  }), { code: 'BASH_TIMEOUT', kind: 'uncertain' })
  assert.equal(existsSync(join(cwd, 'finished')), false)
})

test('flow.loop is an interpreter control and cannot execute as a standalone step', async (t) => {
  const harness = officialNodes(t)
  const node = harness.ctx.nodes.get('flow.loop')
  assert.ok(node)
  await assert.rejects(
    (async () => node.execute({ count: 2 }, { signal: new AbortController().signal } as never))(),
    (error: unknown) => error instanceof FlowxError && error.code === 'GRAPH_ONLY_NODE',
  )
})
