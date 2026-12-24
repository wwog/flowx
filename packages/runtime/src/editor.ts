import type { Context } from '@flowx/kernel'
import { parseWorkflowCanvas, retryPolicySchema, type WorkflowGraphNode } from '@flowx/sdk'
import type { SaveGraphSpec } from './definitions.ts'
import { canonicalJson } from './json.ts'
import { missingNodeError, type NodesService } from './nodes.ts'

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
    const missing = ctx.definitions.load(record).graph.nodes.find(node =>
      !node.type.startsWith('trigger.') && !ctx.nodes.get(node.type))
    if (missing) throw missingNodeError(ctx.nodes, missing.type)
  }
  ctx.definitions.setTriggersEnabled(id, enabled)
}

export async function planGraphSave(ctx: Context, spec: SaveGraphSpec) {
  const { id, nodes } = spec
  const next = inspectCanvas(spec)
  const current = ctx.definitions.get(id)
  const previous = current && ctx.definitions.load(current)
  const plan = { disableTriggers: false, stop: [] as string[] }
  if (previous && hasNodeEdits(previous.graph.nodes, nodes)) {
    const runs = await ctx.workflows.listSummaries({ definitionId: id })
    plan.stop = runs.filter(run => ['running', 'waiting', 'retry_wait'].includes(run.status)).map(run => run.runId).sort()
    const automatic = externalTriggerIds(ctx).has(id) || previous.triggers.some(t => t.type !== 'manual') ||
      (plan.stop.length > 0 && next.triggers.some(t => t.type !== 'manual'))
    plan.disableTriggers = automatic && ctx.definitions.triggersEnabled(id)
  }
  return { ...plan, next }
}

// Commit the trigger switch with the revision. A failed write must leave live runs alone.
export async function commitGraphSave(ctx: Context, spec: SaveGraphSpec, plan: { disableTriggers: boolean; stop: string[] }) {
  const record = ctx.definitions.saveGraph(spec, { disableTriggers: plan.disableTriggers })
  await Promise.all(plan.stop.map(runId => ctx.workflows.cancel(runId, 'workflow edited')))
  return record
}

export function nodeCatalog(registry: NodesService) {
  const schemaOf = (schema: unknown, io: 'input' | 'output'): unknown => {
    const candidate = schema as { toJSONSchema?: (options: { io: typeof io }) => unknown } | undefined
    if (!candidate || typeof candidate.toJSONSchema !== 'function') return null
    try {
      return candidate.toJSONSchema({ io })
    } catch {
      return null
    }
  }
  return {
    retrySchema: retryPolicySchema.toJSONSchema(),
    disabledNodes: registry.disabledNodes(),
    nodes: registry.entries().map(({ definition: node, plugin, builtin }) => ({
      name: node.name,
      title: node.title ?? node.name,
      description: node.description ?? '',
      help: node.help ?? '',
      effect: node.effect,
      builtin,
      plugin,
      inputSchema: schemaOf(node.input, 'input'),
      outputSchema: schemaOf(node.output, 'output'),
    })),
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
    ],
  }
}
