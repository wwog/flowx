import type { Context } from '@flowx/kernel'
import { isTerminalStatus, sha256, triggeredWorkflows } from '@flowx/runtime'
import { HttpError } from '@flowx/server'
import type { PluginInfo } from './index.ts'

function affectedWorkflows(ctx: Context, types: Set<string>) {
  const workflows = []
  if (types.size) {
    for (const { nodes, ...workflow } of triggeredWorkflows(ctx, 'automatic')) {
      if (nodes.some(node => types.has(node.type))) workflows.push(workflow)
    }
  }
  return workflows
}

export function pauseDisabledWorkflows(ctx: Context) {
  const owners = new Map(ctx.nodes?.disabledNodes().map(node => [node.name, node.plugin]))
  if (!owners.size) return
  for (const { id, nodes } of triggeredWorkflows(ctx, 'automatic')) {
    const missing = nodes.find(node => owners.has(node.type))
    if (missing) ctx.definitions.pauseTriggers(id, { kind: 'plugin', name: owners.get(missing.type)! })
  }
}

export function stopPlan(ctx: Context, plugin: PluginInfo, remove: boolean) {
  const types = ctx.nodes?.pluginTypes(plugin.name) ?? new Set<string>()
  const workflows = affectedWorkflows(ctx, types)
  // Pinned runs may use older or deleted graphs. Count them separately from trigger changes.
  const runs = types.size && ctx.workflows ? ctx.workflows.runsUsingNodes(types) : []
  if (!runs) throw new HttpError(409, 'PLUGIN_BUSY', '无法核对未结束任务的工作流版本，请检查后重试')
  const stop = runs.filter(run => !isTerminalStatus(run.status)).map(run => run.runId).sort()
  const nodes = [...types].sort()
  workflows.sort((a, b) => a.id.localeCompare(b.id))
  const fingerprint = sha256(JSON.stringify([plugin.name, plugin.version, remove, nodes, workflows, stop]))
  return { nodes, workflows, stop, fingerprint }
}

export async function stopWorkflows(ctx: Context, plugin: PluginInfo, remove: boolean, confirmation: unknown) {
  const plan = stopPlan(ctx, plugin, remove)
  const needsStop = plan.stop.length || plan.workflows.length
  if ((needsStop || confirmation !== undefined) && confirmation !== plan.fingerprint) {
    throw new HttpError(409, 'PLUGIN_STOP_REQUIRED', '请重新核对并确认将停止的关联工作流')
  }
  for (const { id } of plan.workflows) ctx.definitions.pauseTriggers(id, { kind: 'plugin', name: plugin.name })
  if (plan.stop.length) {
    const reason = `运行插件「${plugin.name}」${remove ? '移除' : '停用'}`
    await Promise.all(plan.stop.map(id => ctx.workflows.cancel(id, reason)))
    try {
      await ctx.workflows.waitForIdle(new Set(plan.stop), AbortSignal.timeout(5000))
    } catch {
      throw new HttpError(409, 'PLUGIN_BUSY', '关联工作流已停止，节点仍在清理，请稍后重试')
    }
    // Another window could have started work or re-enabled a trigger during cleanup.
    const current = stopPlan(ctx, plugin, remove)
    if (current.stop.length || current.workflows.length) {
      throw new HttpError(409, 'PLUGIN_STOP_REQUIRED', '已停止确认的任务，关联工作流有新活动，请重新核对')
    }
  }
  return plan.nodes
}
