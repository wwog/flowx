import { registerCatalogNodes } from '@flowx/projects/nodes'
import type { Context } from '@flowx/kernel'
import type {} from '@flowx/app-jira'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes', 'jira', 'projects:jira']

function choice(title: string, depends: string[], remoteSearch = false) {
  return { title, appOptions: { app: 'jira', depends, remoteSearch } }
}

const site = z.string().trim().optional().meta({ ...choice('站点', []), description: '单站点可留空' })
const project = z.string().trim().min(1).meta(choice('项目', ['site']))
const target = {
  site,
  project: z.string().trim().optional().meta({ ...choice('项目', ['site']), description: '选择项目筛选事项，直接传事项键时可留空' }),
  issue: z.string().trim().min(1).meta(choice('事项', ['site', 'project'])),
}
const issueFields = ['site', 'project', 'issue']
const summary = {
  id: z.string().describe('事项键，如 APP-123'), title: z.string().describe('事项标题'),
  status: z.string().describe('当前状态'), assignee: z.string().describe('处理人显示名'),
  updated: z.string().describe('最后更新时间'), type: z.string().describe('事项类型'),
}
const siteId = z.string().describe('授权站点 ID')
const result = z.object({ site: siteId, id: summary.id, action: z.string().describe('已执行的操作') })
const writeHelp = '使用 Apps 当前连接，多站点时需指定站点。操作会写入 Jira。运行中断时先在 Jira 核实结果，再决定是否重试。'

export function apply(ctx: Context) {
  registerCatalogNodes(ctx, 'jira', 'Jira', true)
  ctx.nodes.register(defineNode({
    requiresApp: 'jira',
    name: 'jira.list', title: 'Jira · 查询事项', builtin: true, effect: 'idempotent',
    description: '按更新时间倒序读取一个项目的事项。',
    help: '项目键如 APP。返回 items 数组，可用于数组迭代。传入上次的 next 继续翻页，空字符串表示已到末页。',
    input: z.object({ site, project, cursor: z.string().optional().describe('分页游标') }),
    output: z.object({ site: siteId, project: z.string().describe('项目键'), items: z.array(z.object(summary)).describe('事项列表，可传给数组迭代'), next: z.string().describe('下一页游标，末页为空') }),
    execute: (input, exec) => ctx.jira.list(input, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'jira',
    name: 'jira.get', title: 'Jira · 读取事项', builtin: true, effect: 'idempotent',
    description: '获取事项详情、处理人和可用流转。',
    help: '返回 status、description、assigneeId 等字段。transitions 是当前可执行的流转列表，每项包含 id、name 和目标状态 to。',
    input: z.object(target),
    output: z.object({ app: z.literal('jira'), project, ...summary, site: siteId, description: z.string().describe('事项描述'), assigneeId: z.string().describe('处理人账号，可用于指派'),
      transitions: z.array(z.object({ id: z.string().describe('流转 ID'), name: z.string().describe('流转动作'), to: z.string().describe('目标状态') })).describe('当前可用的流转') }),
    async execute(input, exec) {
      const detail = await ctx.jira.get(input, exec.signal)
      return { ...detail, app: 'jira' as const, project: detail.id.split('-')[0] }
    },
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'jira',
    name: 'jira.transition', title: 'Jira · 流转状态', builtin: true, effect: 'external',
    description: '执行当前事项允许的状态流转。',
    help: '输入流转 ID、流转名称或唯一的目标状态名。有重名时请使用 jira.get 返回的流转 ID。' + writeHelp,
    input: z.object({ ...target, transition: z.string().trim().min(1).meta(choice('目标状态', issueFields)) }),
    output: result,
    execute: (input, exec) => ctx.jira.change(input, { action: 'transition', transition: input.transition }, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'jira',
    name: 'jira.comment', title: 'Jira · 添加评论', builtin: true, effect: 'external',
    description: '向事项添加一条评论。',
    help: '评论将按项目默认可见范围发布。' + writeHelp,
    input: z.object({ ...target, body: z.string().trim().min(1).max(32767).meta({ title: '评论内容', editor: 'multiline' }) }),
    output: result,
    execute: (input, exec) => ctx.jira.change(input, { action: 'comment', body: input.body }, exec.signal),
  }))
  ctx.nodes.register(defineNode({
    requiresApp: 'jira',
    name: 'jira.assign', title: 'Jira · 更改处理人', builtin: true, effect: 'external',
    description: '将事项指派给指定用户。',
    help: '选择当前事项可指派的用户。传变量时，Cloud 使用 accountId，Data Center 使用用户名。' + writeHelp,
    input: z.object({ ...target, assignee: z.string().trim().min(1).meta(choice('处理人', issueFields, true)) }),
    output: result,
    execute: (input, exec) => ctx.jira.change(input, { action: 'assign', assignee: input.assignee }, exec.signal),
  }))
}
