import { hasGraphTemplate, parseWorkflowCanvas, type WorkflowGraph } from '@flowx/sdk'
import { blockedCommand } from '@flowx/sdk/commands'
import type { Context } from '@flowx/kernel'
import {
  checkWorkflow, commitGraphSave, externalTriggerIds, inspectCanvas, planGraphSave, setWorkflowTriggers,
  type DefinitionRecord, type SaveGraphSpec,
} from '@flowx/runtime'
import type { Args, Approve } from '../types.ts'
import { fields, id, preview, runOutput } from './helpers.ts'

function snapshot(ctx: Context, record: DefinitionRecord) {
  const { id, revision, title, description } = record
  return { id, revision, title, description, triggersEnabled: ctx.definitions.triggersEnabled(id),
    hasExternalTrigger: externalTriggerIds(ctx).has(id) }
}

function current(ctx: Context, workflowId: string, revision?: string) {
  const record = ctx.definitions.get(workflowId, revision)
  if (!record) throw new Error('Workflow or revision not found')
  return record
}

function guard(ctx: Context, workflowId: string) {
  function version() {
    const record = ctx.definitions.get(workflowId)
    return record && JSON.stringify([ctx.definitions.instanceId(workflowId), snapshot(ctx, record)])
  }
  const expected = version()
  return () => {
    if (version() !== expected) throw new Error('Workflow changed. Read it again.')
  }
}

// workflow.call resolves the child by ID. A parent revision alone cannot
// detect edits or a same-ID replacement while the user is approving the run.
function guardChildren(ctx: Context, graph: WorkflowGraph) {
  const versions = new Map<string, [string | undefined, string | undefined]>()
  const pending = [graph]
  while (pending.length) {
    for (const node of pending.pop()!.nodes) {
      if (node.type !== 'workflow.call') continue
      const target = node.config?.definitionId
      if (typeof target !== 'string' || versions.has(target)) continue
      if (hasGraphTemplate(target)) {
        // The target can depend on a preceding step. Compare the catalog
        // without loading the contents of every possible child.
        const catalog = () => JSON.stringify(ctx.definitions.list().map(({ id, revision }) =>
          [id, revision, ctx.definitions.instanceId(id)]))
        const before = catalog()
        return () => {
          if (catalog() !== before) throw new Error('Workflow catalog changed. Request a new approval.')
        }
      }
      const child = ctx.definitions.get(target)
      versions.set(target, [child?.revision, ctx.definitions.instanceId(target)])
      if (child) pending.push(ctx.definitions.load(child).graph)
    }
  }
  return () => {
    for (const [id, [revision, instance]] of versions) {
      if (ctx.definitions.get(id)?.revision !== revision || ctx.definitions.instanceId(id) !== instance) {
        throw new Error('Child workflow changed. Request a new approval.')
      }
    }
  }
}

function checkCommands(graph?: WorkflowGraph) {
  for (const node of graph?.nodes ?? []) {
    const command = node.config?.command
    if (node.type === 'bash' && typeof command === 'string' && blockedCommand(command)) {
      throw new Error('Flowx blocked a high-risk command in a Bash node.')
    }
  }
}

export async function start(ctx: Context, key: string, input: unknown, approve: Approve, guardCommands: boolean, expectedRevision?: string) {
  const record = current(ctx, key)
  if (expectedRevision !== undefined && record.revision !== expectedRevision) throw new Error('Workflow changed. Read it again.')
  const { incompleteReason, graph } = ctx.definitions.load(record)
  if (incompleteReason) throw new Error(incompleteReason)
  if (guardCommands) checkCommands(graph)
  const check = guard(ctx, key)
  const checkChildren = guardChildren(ctx, graph)
  const warning = key + ' 将实际执行，可能产生外部副作用。'
  await approve('运行工作流', warning + '\n' + JSON.stringify({ input, graph }, null, 2), warning)
  check()
  checkChildren()
  return ctx.workflows.start(key, input, { trigger: { type: 'manual', source: 'agent' }, guardCommands })
}

// Stop waiting after a short interval. A started run belongs to the runtime.
async function runResult(ctx: Context, signal: AbortSignal, launch: () => Promise<{ runId: string }>, temporary = false) {
  let runId: string | undefined
  try {
    runId = (await launch()).runId
    const timeout = AbortSignal.timeout(temporary ? 10_000 : 1000)
    try {
      await ctx.workflows.waitForIdle(new Set([runId]), AbortSignal.any([signal, timeout]))
    } catch (error) {
      if (!timeout.aborted) throw error
    }
    signal.throwIfAborted()
    const view = await ctx.workflows.get(runId)
    if (!view) throw new Error('Run not found')
    return { runId, status: view.status, output: runOutput(runId, view.output, temporary ? 16_384 : 1024),
      error: preview(view.error, 2048),
      ...['waiting', 'running', 'retry_wait', 'interrupted'].includes(view.status) &&
        { next: { id: 'action:run.inspect', args: { runId } } } }
  } catch (error) {
    signal.throwIfAborted()
    return { runId, status: runId ? 'unknown' : 'not_started', error: error instanceof Error ? error.message : 'Run failed' }
  }
}

export async function temporary(ctx: Context, op: 'node' | 'temporary', args: Args, approve: Approve, signal: AbortSignal, guardCommands: boolean) {
  const graph = op === 'node'
    ? { nodes: [{ id: 'step', type: id(args.type, 'type'), ...args.config !== undefined && { config: args.config } }], edges: [] }
    : args.graph
  if (Buffer.byteLength(JSON.stringify(graph)) > 126 * 1024) throw new Error('Reduce graph size to 126 KiB or less')
  const definition = parseWorkflowCanvas({ id: 'temporary', graph: graph as WorkflowGraph })
  if (definition.triggers.length) throw new Error('Omit triggers for a one-off run')
  if (guardCommands) checkCommands(definition.graph)
  const dependencies = { app: new Set<string>(), plugin: new Set<string>() }
  const info = checkWorkflow(ctx.nodes, definition, { locale: 'en', dependencies })
  if (info.issues.length || info.incompleteReason) return { ok: false, status: 'not_started', ...info }
  const bindings = [...dependencies.app].map(app => [app, ctx.apps?.bindingEpoch(app)] as const)
  const checkChildren = guardChildren(ctx, definition.graph)
  const types = new Set(definition.graph.nodes.map(node => node.type))
  const entries = [...types].map(type => {
    const node = ctx.nodes.get(type)
    if (!node) throw new Error('Node changed. Read it again.')
    return node
  })
  const summary = entries.map(node => node.name + (node.effect === 'external' ? '（外部操作）' : '')).join('、')
    + '\n实际执行并保留运行记录，可能产生外部副作用。'
  await approve(op === 'node' ? '运行节点' : '运行临时工作流',
    summary + '\n' + JSON.stringify({ graph, input: args.input }, null, 2), summary)
  signal.throwIfAborted()
  checkChildren()
  if (entries.some(node => ctx.nodes.get(node.name) !== node)) throw new Error('Node changed. Read it again.')
  if (bindings.some(([app, epoch]) => ctx.apps?.bindingEpoch(app) !== epoch)) throw new Error('App binding changed. Read it again.')
  const latest = checkWorkflow(ctx.nodes, definition, { locale: 'en' })
  if (latest.issues.length || latest.incompleteReason) return { ok: false, status: 'not_started', ...latest }
  const result = await runResult(ctx, signal,
    () => ctx.workflows.startTemporary(definition.graph, args.input, { guardCommands }), true)
  return { ...result, ok: ['completed', 'running', 'waiting', 'retry_wait'].includes(result.status) }
}

export async function workflow(ctx: Context, action: string, args: Args, approve: Approve, signal: AbortSignal, guardCommands: boolean) {
  const definitions = ctx.definitions
  const key = id(args.id, 'id')
  if (action === 'get') {
    const record = current(ctx, key, args.revision === undefined ? undefined : id(args.revision, 'revision'))
    const { graph, incompleteReason } = definitions.load(record)
    return { ...snapshot(ctx, record), graph, incompleteReason }
  }
  const previous = definitions.get(key)
  const check = guard(ctx, key)
  if (action === 'create') {
    if (previous) throw new Error('Workflow exists. Use get before update.')
  } else if (action !== 'validate') {
    if (!previous || previous.revision !== args.revision) throw new Error('Use get and supply the current revision')
  }
  if (action === 'delete' || action === 'triggers') {
    if (action === 'delete') {
      const warning = '将删除画布文件，保留运行历史。'
      await approve('删除工作流', key + ' ' + (previous?.title ?? '') + '\n' + warning, key + ' ' + warning)
      check()
      definitions.deleteGraph(key)
      return { deleted: key }
    }
    if (typeof args.enabled !== 'boolean') throw new Error('enabled must be boolean')
    if (guardCommands && args.enabled && previous) checkCommands(definitions.load(previous).graph)
    await approve(args.enabled ? '开启自动触发' : '关闭自动触发', key + ' ' + (previous?.title ?? ''), key)
    check()
    setWorkflowTriggers(ctx, key, args.enabled)
    return { id: key, triggersEnabled: args.enabled }
  }
  const graph = action === 'update' && args.graph === undefined && previous
    ? definitions.load(previous).graph : args.graph
  if (!graph || typeof graph !== 'object' || !('nodes' in graph) || !('edges' in graph) ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('Provide complete graph.nodes and graph.edges arrays')
  if (args.title !== undefined && typeof args.title !== 'string') throw new Error('title must be a string')
  if (args.description !== undefined && typeof args.description !== 'string') throw new Error('description must be a string')
  const spec: SaveGraphSpec = { id: key, title: args.title, description: args.description, nodes: graph.nodes, edges: graph.edges }
  const diagnostics = (definition: ReturnType<typeof inspectCanvas>) => {
    const check = checkWorkflow(ctx.nodes, definition, { locale: 'en' })
    const missing = new Set(check.issues.filter(i => i.kind === 'plugin').map(i => i.nodeId))
    const missingNodes = [...new Set(spec.nodes.filter(n => missing.has(n.id)).map(n => n.type))]
    return { ...check, missingNodes }
  }
  if (action === 'validate') return diagnostics(inspectCanvas(spec))
  if (args.verify !== undefined && typeof args.verify !== 'boolean') throw new Error('verify must be boolean')
  const run = args.run
  if (run !== undefined) {
    if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error('run must be an object')
    fields(run as Args, 'input')
    if (args.verify === false) throw new Error('Validation is required before execution')
  }
  const verify = args.verify || run !== undefined
  if (Buffer.byteLength(JSON.stringify(spec)) > 126 * 1024) throw new Error('Reduce workflow size to 126 KiB or less')
  const plan = await planGraphSave(ctx, spec)
  if (guardCommands) checkCommands(plan.next.graph)
  const info = diagnostics(plan.next)
  if (verify && (info.issues.length || info.incompleteReason)) return { ok: false, saved: false, ...info }
  // A new timer must not start just because an agent saved its configuration.
  const disableTriggers = plan.disableTriggers || (!previous && externalTriggerIds(ctx).has(key)) ||
    (plan.next.triggers.some(t => t.type !== 'manual') &&
      (!previous || !definitions.load(previous).triggers.some(t => t.type !== 'manual')))
  check()
  const summary = [
    key, disableTriggers && '将关闭自动触发', plan.stop.length && '将停止运行 ' + plan.stop.join(', '),
  ].filter(Boolean).join('\n')
  await approve(action === 'create' ? '创建工作流' : '更新工作流',
    summary + '\n' + JSON.stringify(spec, null, 2),
    summary + '\n节点类型 ' + [...new Set(spec.nodes.map(n => n.type))].join('、') + '\n完整配置请在 Flowx 核对。')
  check()
  const latest = await planGraphSave(ctx, spec)
  signal.throwIfAborted()
  check()
  if (latest.disableTriggers !== plan.disableTriggers || JSON.stringify(latest.stop) !== JSON.stringify(plan.stop)) {
    throw new Error('Active runs changed. Submit again.')
  }
  if (verify) {
    const checked = diagnostics(latest.next)
    if (checked.issues.length || checked.incompleteReason) return { ok: false, saved: false, ...checked }
  }
  const record = await commitGraphSave(ctx, spec, { ...latest, disableTriggers })
  const saved = { ...snapshot(ctx, record), ...info, stopped: plan.stop.length }
  if (!run) return saved
  const result = await runResult(ctx, signal,
    () => start(ctx, record.id, (run as Args).input, approve, guardCommands, record.revision))
  const ok = ['completed', 'running', 'waiting', 'retry_wait'].includes(result.status)
  return { ...saved, saved: true, run: result, ok }
}
