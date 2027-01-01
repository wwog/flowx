import type { Context } from '@flowx/kernel'
import { parseWorkflowCanvas, retryPolicySchema, type WorkflowDefinition, type WorkflowGraphNode } from '@flowx/sdk'
import type { SaveGraphSpec, TriggerPause } from './definitions.ts'
import { canonicalJson } from './json.ts'
import type { NodesService } from './nodes.ts'
import { checkWorkflow, inputSchema, requiredApp, canvasTriggerError } from './checks.ts'

function hasNodeEdits(previous: WorkflowGraphNode[], nodes: WorkflowGraphNode[]): boolean {
  const byId = new Map(previous.map(node => [node.id, node]))
  return nodes.some(node => {
    const old = byId.get(node.id)
    return !old || old.type !== node.type || canonicalJson(old.config ?? {}) !== canonicalJson(node.config ?? {}) ||
      canonicalJson(old.retry ?? {}) !== canonicalJson(node.retry ?? {})
  })
}

export function externalTriggerIds(ctx: Context) {
  const registry = ctx.get<{ list(): { config?: unknown }[] }>('triggers')
  const ids = new Set<string>()
  for (const { config } of registry?.list() ?? []) {
    if (config && typeof config === 'object' && 'action' in config && config.action === 'start' &&
        'definitionId' in config && typeof config.definitionId === 'string') ids.add(config.definitionId)
  }
  return ids
}

export function inspectCanvas({ id, title, description, nodes, edges }: SaveGraphSpec) {
  return parseWorkflowCanvas({ id, title, description, graph: { nodes, edges } })
}

export function setWorkflowTriggers(ctx: Context, id: string, enabled: boolean) {
  const record = enabled && ctx.definitions.get(id)
  if (record) {
    const error = canvasTriggerError(ctx.nodes, ctx.definitions.load(record))
    if (error) throw error
  }
  ctx.definitions.setTriggersEnabled(id, enabled)
  ctx.emit(enabled ? 'flowx/triggers-enabled' : 'flowx/triggers-disabled', id)
}

function hasTriggers(definition: WorkflowDefinition, external?: Set<string>) {
  return external?.has(definition.id) || definition.triggers.some(trigger => trigger.type !== 'manual')
}

// Preview and shutdown use the current graph, never a pinned run.
export function* triggeredWorkflows(ctx: Context, scope: 'canvas' | 'automatic') {
  const external = scope === 'automatic' ? externalTriggerIds(ctx) : undefined
  for (const { id, revision, title } of ctx.definitions?.list() ?? []) {
    if (!ctx.definitions.triggersEnabled(id)) continue
    const definition = ctx.definitions.load(ctx.definitions.get(id, revision)!)
    if (hasTriggers(definition, external)) yield { id, title: title || id, revision, nodes: definition.graph.nodes }
  }
}

// The sidebar and the one-time dialog must agree, even after edits or a partial recovery.
export function checkEditorWorkflow(ctx: Context, definition: WorkflowDefinition, {
  pause, external, restored,
}: { pause?: TriggerPause; external: Set<string>; restored?: TriggerPause }) {
  const dependencies = pause ? { app: new Set<string>(), plugin: new Set<string>() } : undefined
  const check = checkWorkflow(ctx.nodes, definition, { dependencies })
  const needsManualEnable = !!pause && !!dependencies && !check.incompleteReason && !check.issues.length &&
    hasTriggers(definition, pause.kind === 'plugin' ? external : undefined) &&
    dependencies[pause.kind].has(pause.name) && (!restored || dependencies[restored.kind].has(restored.name))
  return { check, needsManualEnable }
}

// The last dependency to recover need not be the one that turned off the switch.
export function takeReadyWorkflows(ctx: Context, options: { restored?: TriggerPause; ids?: ReadonlySet<string> }) {
  const ready: { id: string; title: string }[] = []
  const { restored, ids } = options
  let external: Set<string> | undefined
  for (const [id, pause] of ctx.definitions.triggerPauses()) {
    if (pause.reminded || (ids && !ids.has(id))) continue
    const record = ctx.definitions.get(id)
    if (!record) continue
    const definition = ctx.definitions.load(record)
    external ??= externalTriggerIds(ctx)
    if (!checkEditorWorkflow(ctx, definition, { pause, external, restored }).needsManualEnable) continue
    if (ctx.definitions.takeTriggerReminder(id)) ready.push({ id, title: record.title || id })
  }
  return ready
}

function* canvasDependencies(ctx: Context, appId?: string) {
  const dependencies = new Map(ctx.nodes.entries(true)
    .filter(entry => entry.unavailable?.disableSchedule === true || entry.definition.requiresApp)
    .map(entry => [entry.definition.name, entry]))
  if (!dependencies.size) return
  const unbound = new Map<string, boolean>()
  for (const { id, title, nodes } of triggeredWorkflows(ctx, 'canvas')) {
    for (const { type, config = {} } of nodes) {
      const entry = dependencies.get(type)
      if (!entry) continue
      let app: string | undefined
      try {
        app = requiredApp(entry.definition, config)
      } catch {
        // A broken selector is reported by checkWorkflow, never treated as a disconnect.
      }
      if (appId) {
        if (app !== appId) continue
      } else {
        if (app && !unbound.has(app)) unbound.set(app, ctx.apps?.hasBinding(app) === false)
        if (!app || !unbound.get(app)) {
          if (!entry.unavailable?.disableSchedule) continue
          app = undefined
        }
      }
      yield { id, title, app }
      break
    }
  }
}

export function affectedSchedules(ctx: Context, appId: string) {
  return Array.from(canvasDependencies(ctx, appId), ({ id, title }) => ({ id, title }))
}

export function disableUnavailableSchedules(ctx: Context) {
  if (ctx.get<{ ready: boolean }>('hostLifecycle')?.ready === false) return
  for (const { id, app } of canvasDependencies(ctx)) {
    if (app) ctx.definitions.pauseTriggers(id, { kind: 'app', name: app })
    else ctx.definitions.setTriggersEnabled(id, false)
  }
}

export async function planGraphSave(ctx: Context, spec: SaveGraphSpec) {
  const { id, nodes } = spec
  const next = inspectCanvas(spec)
  const current = ctx.definitions.get(id)
  const previous = current && ctx.definitions.load(current)
  const plan = { disableTriggers: false, stop: [] as string[] }
  if (previous && hasNodeEdits(previous.graph.nodes, nodes)) {
    const instance = ctx.definitions.instanceId(id)
    const runs = await ctx.workflows.listSummaries({ definitionId: id })
    plan.stop = runs.filter(run => run.workflowInstanceId === instance &&
      ['running', 'waiting', 'retry_wait'].includes(run.status)).map(run => run.runId).sort()
    const automatic = externalTriggerIds(ctx).has(id) || previous.triggers.some(t => t.type !== 'manual') ||
      (plan.stop.length > 0 && next.triggers.some(t => t.type !== 'manual'))
    plan.disableTriggers = automatic && ctx.definitions.triggersEnabled(id)
  }
  const addingSchedule = next.triggers.some(t => t.type === 'schedule') && !previous?.triggers.some(t => t.type === 'schedule')
  const addingPluginTrigger = next.triggers.some(t => t.type !== 'manual' && t.type !== 'schedule' &&
    !previous?.triggers.some(old => old.type === t.type))
  return { ...plan, next, addingSchedule, addingPluginTrigger }
}

// Commit the trigger switch with the revision. A failed write must leave live runs alone.
export async function commitGraphSave(ctx: Context, spec: SaveGraphSpec, plan: Awaited<ReturnType<typeof planGraphSave>>) {
  const disableTriggers = plan.disableTriggers || plan.addingPluginTrigger ||
    (plan.addingSchedule && Boolean(canvasTriggerError(ctx.nodes, plan.next)))
  const record = ctx.definitions.saveGraph(spec, { disableTriggers })
  await Promise.all(plan.stop.map(runId => ctx.workflows.cancel(runId, 'workflow edited')))
  return record
}

export function nodeCatalog(registry: NodesService) {
  const outputSchema = (schema: { toJSONSchema(): unknown }) => {
    try {
      return schema.toJSONSchema()
    } catch {
      return null
    }
  }
  const catalog = registry.entries(true).map(({ definition: node, plugin, builtin, unavailable }) => ({
    name: node.name,
    title: node.title ?? node.name,
    description: node.description ?? '',
    help: node.help ?? '',
    effect: node.effect,
    requiresApp: typeof node.requiresApp === 'string' ? node.requiresApp : undefined,
    builtin,
    builtinWorkflow: node.builtinWorkflow,
    plugin,
    unavailable: unavailable?.message,
    fieldRules: node.fieldRules,
    get inputSchema() { return inputSchema(node) },
    get outputSchema() { return outputSchema(node.output) },
  }))
  return {
    retrySchema: retryPolicySchema.toJSONSchema(),
    disabledNodes: registry.disabledNodes(),
    nodes: catalog.filter(node => !node.unavailable && !node.name.startsWith('trigger.')),
    unavailableNodes: catalog.filter(node => node.unavailable),
    triggers: [
      {
        type: 'trigger.schedule',
        title: '定时触发',
        description: '按指定时间或固定间隔启动工作流。',
        help: '在面板选择频率，或直接填写 Cron 表达式。时间按下方时区计算，固定间隔从整点或午夜起算。保存后重新调度。上一次定时运行仍在执行或等待时，本次触发会跳过。手动运行不经过此节点。',
        builtin: true,
        plugin: 'flowx-schedule',
        configSchema: {
          type: 'object',
          required: ['cron'],
          properties: {
            cron: {
              type: 'string',
              title: 'cron 表达式',
              description: '5 段（分 时 日 月 周）或 6 段（含秒）',
              default: '0 * * * *',
            },
            timezone: {
              type: 'string',
              title: '时区',
              default: 'Asia/Shanghai',
            },
            input: {
              type: 'object',
              title: '触发时传入的 input',
              description: '可选，作为工作流 input 传给 run(ctx)',
            },
          },
        },
      },
      {
        type: 'trigger.manual',
        title: '手动触发',
        description: '入口标记；手动运行会跳过所有触发器。',
        help: '只声明工作流入口，不参与实际调度。点击「手动运行」或调用 POST /api/runs 时不会执行任何触发器节点。',
        builtin: true,
        plugin: 'flowx-api',
        configSchema: { type: 'object', properties: {} },
      },
      ...catalog.filter(node => !node.unavailable && node.name.startsWith('trigger.'))
        .map(({ name, title, description, help, builtin, plugin, inputSchema }) =>
          ({ type: name, title, description, help, builtin, plugin, configSchema: inputSchema })),
    ],
  }
}
