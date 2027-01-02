import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { z, type GraphWorkflowSpec } from '../packages/sdk/src/index.ts'
import { apply as applyFlowNodes } from '../packages/node-flow/src/index.ts'
import { createKernel } from '../packages/kernel/src/index.ts'
import * as registry from '../plugins/flowx-nodes/src/index.ts'
import * as runtimePlugin from '../plugins/flowx-runtime/src/index.ts'
import * as runStore from '../plugins/flowx-run-store-sqlite/src/index.ts'
import * as blobs from '../plugins/flowx-blobs/src/index.ts'
import { SqliteDefinitions, type AnyNodeDefinition, type RuntimeService, type WorkflowsService, type StartOptions } from '../packages/runtime/src/index.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { setTimeout as sleep } from 'node:timers/promises'

export { sleep }

const createdTempDirs = new Set<string>()

// Test files run in their own node:test process, so this removes all temp
// data directories (including SQLite WAL files) when that file finishes.
process.once('exit', () => {
  for (const dir of createdTempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort cleanup
    }
  }
})

export function makeTempDir(prefix = 'flowx-test-'): string {
  const root = join(process.cwd(), '.tmp')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, prefix))
  createdTempDirs.add(dir)
  return dir
}

export function writeGraph(directory: string, spec: GraphWorkflowSpec): void {
  writeFileSync(join(directory, spec.id + '.flowx.json'), JSON.stringify(spec))
}

export function writeSteps(
  directory: string,
  id: string,
  ...steps: [type: string, config?: Record<string, unknown>][]
): void {
  const nodes = steps.map(([type, config], index) => ({ id: 'step' + (index + 1), type, config }))
  const edges = nodes.slice(1).map((node, i) => ({ id: 'edge' + i, from: nodes[i]!.id, to: node.id }))
  writeGraph(directory, { id, graph: { nodes, edges } })
}

export function writeConfirmation(directory: string): void {
  writeSteps(directory, 'confirmation', ['human.confirm', { question: '{{input.question}}' }])
}

export function writeLoopWorkflow(directory: string): void {
  writeGraph(directory, {
    id: 'loop-test',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', position: { x: 60, y: 330 } },
        { id: 'repeat', type: 'flow.loop', config: { count: 3 }, position: { x: 320, y: 320 } },
        { id: 'hello', type: 'bash', title: '打印轮次', position: { x: 320, y: 40 },
          config: { command: 'echo "第 {{loop.index}} 轮"' } },
        { id: 'check', type: 'flow.if', title: '检查循环次数', position: { x: 600, y: 430 },
          config: { left: '{{repeat.count}}', operator: 'eq', right: 3 } },
        { id: 'summary', type: 'bash', title: '循环完成', position: { x: 900, y: 350 },
          config: { command: 'echo "循环完成，共 {{repeat.count}} 轮"' } },
        { id: 'fallback', type: 'bash', title: '次数异常', position: { x: 900, y: 540 },
          config: { command: 'exit 1' } },
      ],
      edges: [
        { id: 'edge-manual-repeat', from: 'manual', to: 'repeat' },
        { id: 'edge-body-hello', from: 'repeat', fromPort: 'body', to: 'hello' },
        { id: 'edge-hello-repeat', from: 'hello', to: 'repeat' },
        { id: 'edge-done-check', from: 'repeat', fromPort: 'done', to: 'check' },
        { id: 'edge-check-true', from: 'check', fromPort: 'true', to: 'summary' },
        { id: 'edge-check-false', from: 'check', fromPort: 'false', to: 'fallback' },
      ],
    },
  })
}

export type CoreHarness = ReturnType<typeof createCoreHarness>

export interface CoreHarnessOptions {
  nodes?: AnyNodeDefinition[]
  workflowDir?: string
  /** Directory for a LocalBlobStore; enables ctx.blobs before runtime starts. */
  blobsDir?: string
  /** Set false to register more plugins before calling runtime.recover() manually. */
  recover?: boolean
}

// Use the shipping service plugins. Only directory loading differs: a broken
// fixture must fail the test instead of being logged and skipped at startup.
export function createCoreHarness(dir: string, options: CoreHarnessOptions = {}) {
  const db = openFlowxDatabase(dir)
  const kernel = createKernel()
  const ctx = kernel.rootContext
  const definitions = new SqliteDefinitions(db)
  const errors = definitions.registerDirectory(options.workflowDir ?? dir)
  if (errors.length) throw new Error(`workflow registration failed: ${JSON.stringify(errors)}`)

  ctx.plugin({ name: 'flowx-nodes', ...registry })
  ctx.plugin({ name: 'test-test-nodes', inject: ['nodes'], apply(ctx) {
    for (const node of options.nodes ?? []) ctx.nodes.register(node)
  } })
  if (options.blobsDir) ctx.plugin({ name: 'flowx-blobs', ...blobs }, { dataDir: dir, directory: options.blobsDir })
  ctx.plugin({ name: 'flowx-definitions', apply(ctx) { ctx.provide('definitions', definitions) } })
  ctx.plugin({ name: 'flowx-run-store-sqlite', ...runStore }, { dataDir: dir })
  ctx.plugin({ name: 'flowx-runtime', ...runtimePlugin })
  const runtime = ctx.workflows as RuntimeService
  if (options.recover !== false) runtime.recover()

  return {
    kernel, ctx, db, workflows: ctx.workflows, definitions, store: ctx.runStore, runtime,
    cleanup() {
      kernel.shutdown()
      closeFlowxDatabase(dir)
    },
  }
}

export function coreFor(t: TestContext, dir: string, options: CoreHarnessOptions = {}) {
  const harness = createCoreHarness(dir, options)
  t.after(() => harness.cleanup())
  return harness
}

export async function runToIdle(workflows: WorkflowsService, id: string, input?: unknown, options?: StartOptions) {
  const { runId } = await workflows.start(id, input, options)
  await workflows.waitForIdle()
  const view = await workflows.get(runId)
  if (!view) throw new Error('Missing run ' + runId)
  return view
}

export const echoNode: AnyNodeDefinition = {
  name: 'echo', effect: 'pure',
  input: z.object({ text: z.string() }), output: z.object({ text: z.string() }),
  execute: ({ text }) => ({ text }),
}

export function installFlowNodes({ ctx }: CoreHarness) {
  ctx.plugin({ name: 'test-node-flow', inject: ['nodes'], apply: applyFlowNodes })
}

export async function waitFor<T>(
  probe: () => T | undefined | false | null | Promise<T | undefined | false | null>,
  label = 'condition',
  timeoutMs = 6000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(10)
  }
}
