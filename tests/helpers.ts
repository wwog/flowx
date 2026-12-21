import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GraphWorkflowSpec } from '../packages/sdk/src/index.ts'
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
    inject: [],
    apply(pluginCtx) {
      pluginCtx.provide('nodes', new NodesRegistry(pluginCtx))
    },
  })
  ctx.plugin({
    name: 'test-test-nodes',
    inject: ['nodes'],
    apply(pluginCtx) {
      for (const node of options.nodes ?? []) pluginCtx.nodes.register(node)
    },
  })
  if (options.blobsDir) {
    ctx.plugin({
      name: 'test-flowx-blobs',
      inject: [],
      apply(pluginCtx) {
        pluginCtx.provide('blobs', new LocalBlobStore(options.blobsDir!))
      },
    })
  }
  ctx.plugin({
    name: 'test-flowx-definitions',
    inject: [],
    apply(pluginCtx) {
      const definitions = new SqliteDefinitions(db)
      pluginCtx.provide('definitions', definitions)
      if (options.workflowDir) {
        const errors = definitions.registerDirectory(options.workflowDir)
        if (errors.length > 0) {
          throw new Error(`workflow registration failed: ${JSON.stringify(errors)}`)
        }
      }
    },
  })
  ctx.plugin({
    name: 'test-flowx-run-store-sqlite',
    inject: [],
    apply(pluginCtx) {
      pluginCtx.provide('runStore', new SqliteRunStore(db))
    },
  })
  ctx.plugin({
    name: 'test-flowx-runtime',
    inject: ['nodes', 'definitions', 'runStore'],
    apply(pluginCtx) {
      const runtime = new RuntimeService(pluginCtx)
      pluginCtx.provide('workflows', runtime)
      pluginCtx.effect(() => () => runtime.shutdown())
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
