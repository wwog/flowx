import type { Context } from '@flowx/kernel'
import { defineNode, z } from '@flowx/sdk'

function choice(title: string, ...depends: string[]) {
  return { title, agentOptions: { depends } }
}

const scope = {
  project: z.string().trim().optional().meta({ ...choice('本地项目'), description: '留空不绑定项目' }),
  provider: z.string().trim().optional().meta({ ...choice('Agent'), default: 'codex' }),
}
const task = z.string().trim().max(512)
const taskLabel = { title: '任务键', description: '例如 tapd:42:bug:{{input.id}}:fix' }
const chat = z.string().describe('Flowx 会话 ID')
const session = z.object({
  chat, title: z.string().describe('会话标题'), running: z.boolean().describe('是否正在运行'),
  updated: z.number().describe('会话最近活动的毫秒时间戳'),
})

export function registerNodes(ctx: Context) {
  ctx.nodes.register(defineNode({
    name: 'agent.call', title: '智能体 · 调用', builtin: true, effect: 'external',
    description: '发送消息并等待智能体回复。',
    requiresApp({ provider }, dynamic) {
      if (dynamic.has('provider')) return
      const id = typeof provider === 'string' ? provider.trim() : ''
      return ctx.agents.requiredApp(id || 'codex')
    },
    checkConfig: (config, dynamic, location) => ctx.agents.checkWorkflow(config, dynamic, location),
    help: '本地项目留空时使用会话独立目录。关联事项和独立 worktree 需要选择项目。new 总是新建。resume 仅续聊指定的 Flowx 会话。reuse 按任务键复用最近关联的会话，未命中则新建。三种方式都可记录任务键。关联事项可传入已绑定项目的 tapd.get 或 jira.get 完整输出。启用独立 worktree 后从当前分支创建工作区，完全访问会自动合并通过检查的变更。由我批准时，在运行详情点「智能体会话」或到智能体队列处理。可选已绑定的本人私聊同步审批。完全访问只在选择时确认，后续运行免审批，仍拦截极高风险命令。中断后请核对执行结果再重试。',
    input: z.object({
      ...scope,
      strategy: z.enum(['new', 'resume', 'reuse']).optional().meta({ title: '会话策略', default: 'new',
        enumLabels: { new: '新建会话', resume: '指定会话续聊', reuse: '按任务复用，未找到则新建' } }),
      taskKey: task.optional().meta(taskLabel),
      issue: z.object({
        app: z.enum(['tapd', 'jira']), project: z.string().min(1), site: z.string().default(''),
        id: z.string().min(1), kind: z.string().optional(), title: z.string().optional(),
      }).optional().meta({ title: '关联事项', description: '传入读取事项节点的输出，如 {{detail}}' }),
      worktree: z.boolean().optional().meta({ title: '使用独立 Git worktree' }),
      chat: z.string().trim().optional().meta({ ...choice('会话', 'project', 'provider'), description: '仅指定会话续聊时填写' }),
      text: z.string().trim().min(1).max(200000).meta({ title: '消息', editor: 'multiline' }),
      mode: z.string().trim().optional().meta({ ...choice('权限模式', 'provider'),
        description: 'Codex 默认帮我批准。在运行详情的「智能体会话」中处理请求。' }),
      accessGrant: z.string().optional().meta({ editor: 'hidden' }),
      approvalChat: z.string().trim().optional().meta({ title: '同步审批到私聊', literal: true,
        description: '留空仅在 Flowx 审批。私聊不可用时仍可在本机处理。',
        agentOptions: { depends: [], selectOnly: true } }),
      model: z.string().trim().optional().meta(choice('模型', 'provider')),
      effort: z.string().trim().optional().meta(choice('推理强度', 'provider', 'model')),
    }),
    output: z.object({
      chat, turn: z.string().describe('Flowx 轮次 ID'), text: z.string().describe('最后一条智能体回复'),
      reused: z.boolean().describe('是否复用了已有会话'),
    }),
    execute(input, exec) {
      return ctx.agents.call({ ...input, provider: input.provider || 'codex', strategy: input.strategy ?? 'new' },
        { ...exec.workflow, nodeId: exec.nodeId, runId: exec.runId, callIndex: exec.callIndex, attempt: exec.attempt }, exec.signal)
    },
  }))

  ctx.nodes.register(defineNode({
    name: 'agent.sessions', title: '智能体 · 查询任务会话', builtin: true, effect: 'idempotent',
    description: '按项目、智能体和任务键查找关联会话。',
    checkConfig: ({ project, provider }, dynamic) => ctx.agents.checkWorkflow({ project, provider }, dynamic),
    help: '本地项目留空时只查询未绑定项目的会话。任务键由工作流定义，建议包含来源、站点、项目、事项类型、编号和用途。最多返回最近关联的 50 条未归档会话。可将 found 交给条件判断，将 chat 交给指定会话续聊。',
    input: z.object({ ...scope, taskKey: task.min(1).meta(taskLabel) }),
    output: z.object({
      found: z.boolean().describe('是否找到会话'), chat: z.string().describe('最近关联的会话 ID，未命中为空'),
      running: z.boolean().describe('最近关联的会话是否正在运行'), items: z.array(session).describe('按关联时间倒序的会话'),
    }),
    execute(input) {
      const items = ctx.agents.sessions({ ...input, provider: input.provider || 'codex' })
      return { found: !!items.length, chat: items[0]?.chat ?? '', running: items[0]?.running ?? false, items }
    },
  }))
}
