import type { Context } from '@flowx/kernel'
import type {} from '@flowx/apps'
import { defineNode, z } from '@flowx/sdk'

export const inject = ['nodes', 'apps']

function choice(title: string, depends: string[], remoteSearch = false) {
  return { title, appOptions: { catalog: true, depends, remoteSearch } }
}

const scope = {
  app: z.string().trim().min(1).meta(choice('应用', [])),
  site: z.string().trim().optional().meta({ ...choice('站点', ['app']), description: 'TAPD 和单站点连接可留空' }),
}
const project = z.string().trim().min(1).meta(choice('项目', ['app', 'site'], true))
const projectFields = ['app', 'site', 'project']
const filters = {
  search: z.string().trim().max(512).optional().meta({ title: '关键词' }),
  offset: z.number().int().nonnegative().optional().meta({ title: '起始位置', description: '默认从 0 开始' }),
  limit: z.number().int().min(1).max(100).optional().meta({ title: '每页数量', description: '默认 30，最多 100' }),
}
const location = {
  app: z.string().describe('应用标识'),
  site: z.string().describe('站点 ID，TAPD 为空'),
}
const projectKey = z.string().describe('项目键或项目编号')
const metadata = {
  ...location,
  total: z.number().describe('匹配的本地记录总数'),
  syncedAt: z.number().describe('最近成功同步时间，毫秒时间戳，未同步为 0'),
  warnings: z.array(z.string()).describe('各类别的同步警告'),
}
const pagination = {
  next: z.number().describe('下一页的起始位置，末页为 0'),
  hasMore: z.boolean().describe('是否还有下一页'),
}
const summary = {
  id: z.string().describe('事项键或编号'), title: z.string().describe('事项标题'),
  kind: z.string().optional().describe('读取详情用的类别标识，如 story、task、bug'),
  type: z.string().optional().describe('事项类型名称'), status: z.string().optional().describe('状态名称'),
  statusKey: z.string().optional().describe('原始状态标识'), assignee: z.string().optional().describe('处理人'),
  updated: z.string().optional().describe('最后修改时间'),
}
const localHelp = '仅读取本机已同步数据。将 items 传给数组迭代。hasMore 为真时，可将 next 传给下一次查询的 offset。'
const syncHelp = '等待同步结束后返回本地总数、时间和警告。全部失败时节点报错。可用定时触发器安排执行时间。'

export function apply(ctx: Context) {
  ctx.nodes.register(defineNode({
    name: 'apps.syncProjects', title: 'Apps · 同步项目', builtin: true, effect: 'idempotent',
    description: '同步 Jira 或 TAPD 的项目清单。',
    help: '新增和更新可见项目，移除已不可见项目及其本地事项。事项内容由同步事项节点单独获取。' + syncHelp,
    input: z.object(scope), output: z.object(metadata),
    async execute(input, exec) {
      const { site, total, syncedAt, warnings } = await ctx.apps.sync(input, exec.signal)
      return { app: input.app, site, total, syncedAt, warnings }
    },
  }))
  ctx.nodes.register(defineNode({
    name: 'apps.syncIssues', title: 'Apps · 同步事项', builtin: true, effect: 'idempotent',
    description: '按项目增量同步 Jira 或 TAPD 事项。',
    help: '首次同步会遍历全部事项。勾选完整同步可核对删除和迁移。项目选项来自本地项目清单。' + syncHelp,
    input: z.object({ ...scope, project, full: z.boolean().optional().meta({ title: '完整同步' }) }),
    output: z.object({ ...metadata, project: projectKey }),
    async execute(input, exec) {
      const { site, total, syncedAt, warnings } = await ctx.apps.sync(input, exec.signal)
      return { app: input.app, site, project: input.project, total, syncedAt, warnings }
    },
  }))
  ctx.nodes.register(defineNode({
    name: 'apps.projects', title: 'Apps · 查询本地项目', builtin: true, effect: 'idempotent',
    description: '按名称或编号搜索本地项目。',
    help: localHelp + '迭代时可把每个项目的 key 交给同步事项节点。',
    input: z.object({ ...scope, ...filters }),
    output: z.object({ ...metadata, ...pagination, items: z.array(z.object({
      site: location.site, key: projectKey, name: z.string().describe('项目名称'),
    })).describe('本地项目列表') }),
    async execute(input) {
      const { site, total, syncedAt, warnings, items } = await ctx.apps.catalog(input)
      const next = (input.offset ?? 0) + items.length
      return { app: input.app, site, total, syncedAt, warnings, items, hasMore: next < total, next: next < total ? next : 0 }
    },
  }))
  ctx.nodes.register(defineNode({
    name: 'apps.issues', title: 'Apps · 查询本地事项', builtin: true, effect: 'idempotent',
    description: '按类型、编号、标题、状态或处理人查找本地事项。',
    help: localHelp + '可将单条的 id 和 kind 传入读取事项详情节点。',
    input: z.object({ ...scope, project, type: z.string().trim().optional().meta(choice('事项类型', projectFields)), ...filters }),
    output: z.object({ ...metadata, project: projectKey, ...pagination,
      items: z.array(z.object(summary)).describe('本地事项列表，按更新时间倒序') }),
    async execute(input) {
      const { site, total, syncedAt, warnings, items } = await ctx.apps.catalog(input)
      const next = (input.offset ?? 0) + items.length
      return { app: input.app, site, project: input.project, total, syncedAt, warnings, items, hasMore: next < total, next: next < total ? next : 0 }
    },
  }))
  ctx.nodes.register(defineNode({
    name: 'apps.get', title: 'Apps · 读取事项详情', builtin: true, effect: 'idempotent',
    description: '在线读取 Jira 或 TAPD 单条事项的最新内容。',
    help: '项目和事项选项来自本地列表。TAPD 请指定需求、任务或缺陷，Jira 可留空。读取成功会更新已有本地摘要。',
    input: z.object({ ...scope, project,
      kind: z.string().trim().optional().meta({ ...choice('事项类别', projectFields), description: 'TAPD 必选，Jira 留空' }),
      issue: z.string().trim().min(1).meta(choice('事项', [...projectFields, 'kind'], true)),
    }),
    output: z.object({ ...location, project: projectKey, ...summary, description: z.string().describe('事项描述') }),
    async execute(input) {
      return { app: input.app, project: input.project, ...await ctx.apps.detail(input) }
    },
  }))
}
