import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { z, type GraphWorkflowSpec } from '../packages/sdk/src/index.ts'
import { apply as applyFlowNodes } from '../packages/node-flow/src/index.ts'
import { createKernel, type Kernel } from '../packages/kernel/src/index.ts'
import {
  NodesRegistry,
  RuntimeService,
  SqliteDefinitions,
  type AnyNodeDefinition,
  type DefinitionsService,
  type RunStore,
  type WorkflowsService,
} from '../packages/runtime/src/index.ts'
import { SqliteRunStore } from '../packages/run-store-sqlite/src/index.ts'
import {
  closeFlowxDatabase,
  openFlowxDatabase,
  type FlowxDatabase,
} from '../packages/sqlite/src/index.ts'
import { LocalBlobStore } from '../packages/blobs/src/index.ts'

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

export interface CoreHarness {
  kernel: Kernel
  ctx: Kernel['rootContext']
  db: FlowxDatabase
  workflows: WorkflowsService
  definitions: DefinitionsService
  store: RunStore
  runtime: RuntimeService
  cleanup(): void
}

export interface CoreHarnessOptions {
  nodes?: AnyNodeDefinition[]
  workflowDir?: string
  /** Directory for a LocalBlobStore; enables ctx.blobs before runtime starts. */
  blobsDir?: string
  /** Set false to register more plugins before calling runtime.recover() manually. */
  recover?: boolean
}

/**
 * Build a kernel with the four minimal services used by runtime tests.
 * Plugins are registered through the real kernel, so the service wiring
 * (inject + provide + effect disposal) is exercised too.
 */
export function createCoreHarness(dir: string, options: CoreHarnessOptions = {}): CoreHarness {
  const db = openFlowxDatabase(dir)
  const kernel = createKernel()
  const ctx = kernel.rootContext

  ctx.plugin({
    name: 'test-flowx-nodes',
    apply(ctx) { ctx.provide('nodes', new NodesRegistry(ctx)) },
  })
  ctx.plugin({
    name: 'test-test-nodes', inject: ['nodes'],
    apply(ctx) {
      for (const node of options.nodes ?? []) ctx.nodes.register(node)
    },
  })
  const { blobsDir, workflowDir } = options
  if (blobsDir) ctx.plugin({
    name: 'test-flowx-blobs',
    apply(ctx) { ctx.provide('blobs', new LocalBlobStore(blobsDir)) },
  })
  ctx.plugin({
    name: 'test-flowx-definitions',
    apply(ctx) {
      const definitions = new SqliteDefinitions(db)
      ctx.provide('definitions', definitions)
      const errors = workflowDir ? definitions.registerDirectory(workflowDir) : []
      if (errors.length) throw new Error(`workflow registration failed: ${JSON.stringify(errors)}`)
    },
  })
  ctx.plugin({
    name: 'test-flowx-run-store-sqlite',
    apply(ctx) { ctx.provide('runStore', new SqliteRunStore(db)) },
  })
  ctx.plugin({
    name: 'test-flowx-runtime', inject: ['nodes', 'definitions', 'runStore'],
    apply(ctx) {
      const runtime = new RuntimeService(ctx)
      ctx.provide('workflows', runtime)
      ctx.effect(() => () => runtime.shutdown())
    },
  })
  if (options.recover !== false) (ctx.workflows as RuntimeService).recover()

  return {
    kernel,
    ctx,
    db,
    workflows: ctx.workflows,
    definitions: ctx.definitions,
    store: ctx.runStore,
    runtime: ctx.workflows as RuntimeService,
    cleanup() {
      kernel.shutdown()
      closeFlowxDatabase(dir)
    },
  }
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function coreFor(t: TestContext, dir: string, options: CoreHarnessOptions = {}) {
  const harness = createCoreHarness(dir, { workflowDir: dir, ...options })
  t.after(() => harness.cleanup())
  return harness
}

export async function runToIdle(workflows: WorkflowsService, id: string, input?: unknown) {
  const { runId } = await workflows.start(id, input)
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
