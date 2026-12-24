import type { Context } from '@flowx/kernel'
import type {} from '@flowx/app-tapd'
import { registerCatalogNodes, summary } from '@flowx/projects/nodes'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes', 'tapd', 'projects:tapd']

function choice(title: string, depends: string[]) {
  return z.string().trim().min(1).meta({ title, appOptions: { app: 'tapd', depends } })
}
const scope = { project: choice('项目', []), kind: choice('事项类别', ['project']) }
const target = { ...scope, issue: choice('事项', ['project', 'kind']) }
const project = z.string().describe('项目编号')
const result = z.object({ project, id: summary.id, kind: z.string().describe('事项类别标识'),
  action: z.string().describe('已执行的操作') })
const writeHelp = '扫码连接可更新缺陷，其他类别需要具备写权限的个人令牌。请求中断时请先到 TAPD 核实结果，再决定是否重试。'

export function apply(ctx: Context) {
  registerCatalogNodes(ctx, 'tapd', 'TAPD')
  ctx.nodes.register(defineNode({
    requiresApp: 'tapd',
    name: 'tapd.list', title: 'TAPD · 查询事项', builtin: true, effect: 'idempotent',
    description: '在线分页查询需求、任务或缺陷。',
    help: '选择项目和类别，按更新时间倒序读取。将 next 传给下一次的 cursor，末页为空。',
    input: z.object({ ...scope, cursor: z.string().optional().describe('分页游标') }),
    output: z.object({ project, items: z.array(z.object(summary)).describe('事项列表'), next: z.string().describe('下一页游标') }),
    execute: (input, exec) => ctx.tapd.list(input, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'tapd',
    name: 'tapd.get', title: 'TAPD · 读取事项', builtin: true, effect: 'idempotent',
    description: '获取最新详情、状态、处理人和目标状态。',
    help: '可从列表传入 kind 和 id。可选目标按项目工作流读取，实际流转受平台权限和必填字段约束。',
    input: z.object(target),
    output: z.object({ app: z.literal('tapd'), ...summary, project, description: z.string().describe('事项描述'),
      transitions: z.array(z.object({ id: z.string().describe('目标状态标识'), to: z.string().describe('目标状态名称') })).describe('可选目标状态'),
      warnings: z.array(z.string()).describe('读取流转配置的警告') }),
    async execute(input, exec) {
      const detail = await ctx.tapd.get(input, exec.signal)
      return { ...detail, app: 'tapd' as const }
    },
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'tapd',
    name: 'tapd.transition', title: 'TAPD · 流转状态', builtin: true, effect: 'external',
    description: '切换到当前事项工作流允许的目标状态。',
    help: '执行前重新查询流转，传入状态标识或唯一名称。' + writeHelp,
    input: z.object({ ...target, transition: choice('目标状态', ['project', 'kind', 'issue']) }), output: result,
    execute: (input, exec) => ctx.tapd.change(input, { action: 'transition', transition: input.transition }, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'tapd',
    name: 'tapd.comment', title: 'TAPD · 添加评论', builtin: true, effect: 'external',
    description: '以当前连接账户身份发表评论。', help: writeHelp,
    input: z.object({ ...target, body: z.string().trim().min(1).meta({ title: '评论内容', editor: 'multiline' }) }), output: result,
    execute: (input, exec) => ctx.tapd.change(input, { action: 'comment', body: input.body }, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'tapd',
    name: 'tapd.assign', title: 'TAPD · 更改处理人', builtin: true, effect: 'external',
    description: '将当前事项指派给一位项目成员。',
    help: '替换现有处理人，变量传入 TAPD 成员昵称。' + writeHelp,
    input: z.object({ ...target, assignee: choice('处理人', ['project', 'kind', 'issue']) }), output: result,
    execute: (input, exec) => ctx.tapd.change(input, { action: 'assign', assignee: input.assignee }, exec.signal),
  }))
}
