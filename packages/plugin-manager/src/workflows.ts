import type { Context } from '@flowx/kernel'
import { externalTriggerIds, isTerminalStatus, sha256 } from '@flowx/runtime'
import { HttpError } from '@flowx/server'
import type { PluginInfo } from './index.ts'

// Only the current graph controls future triggers. A run may still use an older
// graph, even after the user deletes the workflow.
function referencingWorkflows(ctx: Context, types: Set<string>) {
  const external = externalTriggerIds(ctx)
  const workflows = []
  for (const { id, title, revision } of ctx.definitions?.list() ?? []) {
    const definition = ctx.definitions.load(ctx.definitions.get(id, revision)!)
    if (!definition.graph.nodes.some(node => types.has(node.type))) continue
    const automatic = external.has(id) || definition.triggers.some(t => t.type !== 'manual')
    workflows.push({ id, title: title || id, revision, disableTriggers: automatic && ctx.definitions.triggersEnabled(id) })
  }
  return workflows
}

export function pauseDisabledWorkflows(ctx: Context) {
  const types = new Set(ctx.nodes?.disabledNodes().map(node => node.name))
  if (!types.size) return
  for (const workflow of referencingWorkflows(ctx, types)) {
    if (workflow.disableTriggers) ctx.definitions.setTriggersEnabled(workflow.id, false)
  }
}

export function stopPlan(ctx: Context, plugin: PluginInfo, remove: boolean) {
  const types = ctx.nodes?.pluginTypes(plugin.name) ?? new Set<string>()
  const workflows = types.size ? referencingWorkflows(ctx, types) : []
  const runs = types.size && ctx.workflows ? ctx.workflows.runsUsingNodes(types) : []
  if (!runs) throw new HttpError(409, 'PLUGIN_BUSY', '无法核对未结束任务的工作流版本，请检查后重试')
  const stop = runs.filter(run => !isTerminalStatus(run.status)).map(run => run.runId).sort()
  for (const { definitionId: id, revision } of runs) {
    if (workflows.some(workflow => workflow.id === id)) continue
    const title = ctx.definitions.get(id, revision)?.title || id
    workflows.push({ id, title, revision, disableTriggers: false })
  }
  const nodes = [...types].sort()
  workflows.sort((a, b) => a.id.localeCompare(b.id))
  const fingerprint = sha256(JSON.stringify([plugin.name, plugin.version, remove, nodes, workflows, stop]))
  return { nodes, workflows, stop, fingerprint }
}

export async function stopWorkflows(ctx: Context, plugin: PluginInfo, remove: boolean, confirmation: unknown) {
  const plan = stopPlan(ctx, plugin, remove)
  const needsStop = plan.stop.length || plan.workflows.some(workflow => workflow.disableTriggers)
  if ((needsStop || confirmation !== undefined) && confirmation !== plan.fingerprint) {
    throw new HttpError(409, 'PLUGIN_STOP_REQUIRED', '请重新核对并确认将停止的关联工作流')
  }
  for (const workflow of plan.workflows) {
    if (workflow.disableTriggers) ctx.definitions.setTriggersEnabled(workflow.id, false)
  }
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
    if (current.stop.length || current.workflows.some(workflow => workflow.disableTriggers)) {
      throw new HttpError(409, 'PLUGIN_STOP_REQUIRED', '已停止确认的任务，关联工作流有新活动，请重新核对')
    }
  }
  return plan.nodes
}
