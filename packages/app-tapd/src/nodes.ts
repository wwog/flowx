import type { Context } from '@flowx/kernel'
import { summary } from '@flowx/projects/nodes'
import { defineNode, z } from '@flowx/sdk'

function choice(title: string, depends: string[]) {
  return z.string().trim().min(1).meta({ title, appOptions: { app: 'tapd', depends } })
}
const scope = { project: choice('项目', []), kind: choice('事项类别', ['project']) }
const target = { ...scope, issue: choice('事项', ['project', 'kind']) }
const project = z.string().describe('项目编号')
const liveSummary = {
  ...summary,
  fixers: z.array(z.string()).optional().describe('缺陷修复人'),
  fixerMatchesAccount: z.boolean().optional().describe('修复人中有与当前连接显示名完全相同的名字，同名或别名需核实'),
  resolvedAt: z.string().optional().describe('TAPD 解决时间原值，按来源时区解读'),
  resolution: z.string().optional().describe('解决方式，统计修复时需排除重复、无效等其他方式'),
}
const result = z.object({ project, id: summary.id, kind: z.string().describe('事项类别标识'),
  action: z.string().describe('已执行的操作') })
const writeHelp = '扫码连接可更新缺陷，其他类别需要具备写权限的个人令牌。请求中断时请先到 TAPD 核实结果，再决定是否重试。'

export function registerNodes(ctx: Context) {
  const read = { requiresApp: 'tapd', builtin: true, effect: 'idempotent' } as const
  const write = { ...read, effect: 'external', output: result } as const
  ctx.nodes.register(defineNode({
    ...read, name: 'tapd.list', title: 'TAPD · 查询事项',
    description: '在线分页查缺陷（bug）、需求（story）或任务（task），含修复人和解决时间。',
    help: '选择项目和类别（缺陷为 bug），按更新时间倒序读取。将 next 传给下一次的 cursor，末页为空。缺少修复字段时用 tapd.get 核对。当前记录不包含完整的历史流转。',
    input: z.object({ ...scope, cursor: z.string().optional().describe('分页游标') }),
    output: z.object({ project, items: z.array(z.object(liveSummary)).describe('事项列表'), next: z.string().describe('下一页游标') }),
    execute: (input, exec) => ctx.tapd.list(input, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    ...read, name: 'tapd.get', title: 'TAPD · 读取事项',
    description: '获取最新详情、状态、处理人和目标状态。',
    help: '可从列表传入 kind 和 id。可选目标按项目工作流读取，实际流转受平台权限和必填字段约束。',
    input: z.object(target),
    output: z.object({ app: z.literal('tapd'), ...liveSummary, project, description: z.string().describe('事项描述'),
      transitions: z.array(z.object({ id: z.string().describe('目标状态标识'), to: z.string().describe('目标状态名称') })).describe('可选目标状态'),
      warnings: z.array(z.string()).describe('读取流转配置的警告') }),
    async execute(input, exec) {
      const detail = await ctx.tapd.get(input, exec.signal)
      return { ...detail, app: 'tapd' as const }
    },
  }))
  ctx.nodes.register(defineNode({
    ...write, name: 'tapd.transition', title: 'TAPD · 流转状态',
    description: '切换到当前事项工作流允许的目标状态。',
    help: '执行前重新查询流转，传入状态标识或唯一名称。' + writeHelp,
    input: z.object({ ...target, transition: choice('目标状态', ['project', 'kind', 'issue']) }),
    execute: (input, exec) => ctx.tapd.change(input, { action: 'transition', transition: input.transition }, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    ...write, name: 'tapd.comment', title: 'TAPD · 添加评论',
    description: '以当前连接账户身份发表评论。', help: writeHelp,
    input: z.object({ ...target, body: z.string().trim().min(1).meta({ title: '评论内容', editor: 'multiline' }) }),
    execute: (input, exec) => ctx.tapd.change(input, { action: 'comment', body: input.body }, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    ...write, name: 'tapd.assign', title: 'TAPD · 更改处理人',
    description: '将当前事项指派给一位项目成员。',
    help: '替换现有处理人，变量传入 TAPD 成员昵称。' + writeHelp,
    input: z.object({ ...target, assignee: choice('处理人', ['project', 'kind', 'issue']) }),
    execute: (input, exec) => ctx.tapd.change(input, { action: 'assign', assignee: input.assignee }, exec.signal),
  }))
}
