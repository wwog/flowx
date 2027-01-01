import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { defineNode, z } from '@flowx/sdk'
import { invalid } from './organizer.ts'

const templates = [
  { key: 'briefing', title: '主动简报', trigger: '到达简报或汇总时间', description: '汇总进度和待处理事项，早晚简报只发送变化。' },
  { key: 'delegate', title: '定时委托', trigger: '到达委托时间', description: '检查会话与权限后，按计划提交任务。' },
  { key: 'memory', title: '记忆自主维护', trigger: '个人消息处理完成', description: '整理明确的长期偏好和项目经验，冲突留待确认。暂停后仍可读写 Wiki。' },
  { key: 'goal', title: '持续目标', trigger: '目标就绪或步骤完成', description: '按步骤调度会话，独立只读验收，按需定向修正。暂停不打断在途任务。' },
] as const

export type Automation = typeof templates[number]['key']
const catalog = templates.map(item => ({ ...item, id: 'builtin:pa:' + item.key, node: 'agent.personal.' + item.key }))

export function personalWorkflows(ctx: Context, signal: AbortSignal) {
  const workflows = new Map<Automation, ReturnType<Context['workflows']['builtin']>>()
  const paused = new Set(catalog.filter(item => ctx.storage.get(item.id) === false).map(item => item.key))
  const enabled = (key: Automation) => !paused.has(key)
  // Bind private work to one run, not to model-controlled node config. Even an
  // explicit retry after a crash cannot replay a phone send or a delegation.
  const pending = new Map<string, { key: Automation; execute(): void }>()
  for (const { id, key, node, title, description } of catalog) {
    ctx.nodes?.register(defineNode({
      name: node, title: 'Personal Agent · ' + title, description, builtin: true, effect: 'external',
      builtinWorkflow: id, input: z.object({}), output: z.object({ handled: z.boolean() }),
      checkConfig: (_, __, location) => location.definitionId === id ? undefined : '仅供 Personal Agent 内置工作流使用',
      execute(_, exec) {
        const work = pending.get(exec.runId)
        if (!work || work.key !== key || exec.workflow?.definitionId !== id) throw new Error('无有效的 Personal Agent 调度')
        pending.delete(exec.runId)
        exec.signal.throwIfAborted()
        if (signal.aborted || !enabled(key)) return { handled: false }
        try { work.execute() } catch { throw new Error('Personal Agent 调度失败，请检查目标状态') }
        return { handled: true }
      },
    }))
  }
  ctx.on('flowx/host-ready', () => {
    if (!ctx.workflows) return
    for (const { key, id, title, description, node } of catalog) {
      workflows.set(key, ctx.workflows.builtin({ id, title: 'Personal Agent · ' + title, description,
        graph: { nodes: [{ id: 'action', type: node, config: {} }], edges: [] } }))
    }
  })
  return {
    enabled,
    pausedIds: () => paused.size ? catalog.filter(item => paused.has(item.key)).map(item => item.id) : [],
    list: () => catalog.map(({ key, ...item }) => ({ ...item, enabled: enabled(key),
      revision: workflows.get(key)?.revision, latest: ctx.runStore?.recentRuns?.(1, item.id)[0] })),
    toggle(id: unknown, on: unknown) {
      const item = catalog.find(item => item.id === id)
      if (!item || typeof on !== 'boolean') invalid('请选择内置工作流和启停状态')
      if (on === enabled(item.key)) return
      ctx.storage.set(item.id, on)
      if (on) paused.delete(item.key)
      else {
        paused.add(item.key)
        for (const [run, work] of pending) if (work.key === item.key) pending.delete(run)
      }
      return item.key
    },
    async run(key: Automation, action: () => string, scheduleId?: string) {
      if (signal.aborted || !enabled(key)) return '内置工作流已停用'
      const graph = workflows.get(key)
      // Minimal agent-only hosts have no workflow engine.
      if (!ctx.workflows) return action()
      if (!graph) throw new Error('工作流未就绪')
      const runId = randomUUID()
      let result: string | undefined
      pending.set(runId, { key, execute() { result = action() } })
      try {
        const trigger = scheduleId ? { type: 'schedule', triggerId: scheduleId } : { type: 'personal', triggerId: key }
        await graph.start(null, { runId, trigger })
        await ctx.workflows.waitForIdle(new Set([runId]), signal)
        if (result === undefined && enabled(key)) throw new Error('调度未完成')
        return result ?? '内置工作流已停用'
      } finally { pending.delete(runId) }
    },
  }
}
