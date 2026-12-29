import type { AppIssueSummary, ProjectConnector } from '@flowx/projects'
import { fetchProfile, invalidBinding, type Connection } from '@flowx/apps'
import { discover, type Workspace } from './discovery.ts'

export const sources = {
  story: { route: 'stories', model: 'Story', label: '需求', fields: 'name,owner,workitem_type_id' },
  task: { route: 'tasks', model: 'Task', label: '任务', fields: 'name,owner' },
  bug: { route: 'bugs', model: 'Bug', label: '缺陷', fields: 'title,current_owner,fixer,resolved,resolution' },
}
export type Kind = keyof typeof sources
export type BugResolution = { fixer?: string; resolved?: string; resolution?: string }
type Item = BugResolution & {
  id: string; workspace_id: string; title?: string; name?: string; description?: string
  status?: string; current_owner?: string; owner?: string; modified?: string; workitem_type_id?: string
}
type Row = Record<string, Item>

// Only return fields the provider supplied. An omitted field is not evidence
// of an unresolved issue, and the current owner need not be the fixer.
export function bugResolution(item: BugResolution, account: string) {
  const fixers = typeof item.fixer === 'string' ? item.fixer.split(';').map(s => s.trim()).filter(Boolean) : undefined
  return {
    ...fixers && { fixers, fixerMatchesAccount: fixers.includes(account.trim()) },
    ...typeof item.resolved === 'string' && { resolvedAt: item.resolved },
    ...typeof item.resolution === 'string' && { resolution: item.resolution },
  }
}

export async function read<T>(grant: Connection, key: string, route: string, fields = {}) {
  if (grant.method === 'qr') invalidBinding('扫码连接不能使用 TAPD 开放接口')
  if (!/^\d+$/.test(key)) invalidBinding('无效的 TAPD 项目编号')
  if (grant.method !== 'token' && !grant.resourceIds.includes(key)) invalidBinding('该项目不在 TAPD 授权范围内')
  const query = new URLSearchParams({ workspace_id: key, ...fields })
  const result = await fetchProfile('https://api.tapd.cn/' + route + '?' + query,
    grant.accessToken, grant.method === 'token' ? grant.fields.account : undefined) as { status: number; data: T }
  if (String(result.status) !== '1') invalidBinding('无法读取 TAPD 数据，请检查项目权限')
  return result.data
}

export function source(name: string): Kind {
  if (!Object.hasOwn(sources, name)) invalidBinding('未知 TAPD 事项类型')
  return name as Kind
}

// A sync shares one grant object across pages, including its per-workflow labels.
const statusMaps = new WeakMap<Connection, Map<string, Promise<Record<string, string>>>>()
export const taskStates = new Map([['open', '未开始'], ['progressing', '进行中'], ['done', '已完成']])

async function summaries(grant: Connection, key: string, kind: Kind, rows: Row[]) {
  const { model, label } = sources[kind]
  const maps = statusMaps.get(grant) ?? new Map<string, Promise<Record<string, string>>>()
  statusMaps.set(grant, maps)
  return Promise.all(rows.map(async row => {
    const item = row[model]
    if (!item || String(item.workspace_id) !== key || !/^\d+$/.test(String(item.id))) {
      invalidBinding('TAPD 事项与项目不匹配')
    }
    const statusKey = item.status || ''
    let status = kind === 'task' ? taskStates.get(statusKey) || statusKey : statusKey
    if (statusKey && kind !== 'task') {
      const type = kind === 'story' ? item.workitem_type_id || '' : ''
      const mapKey = [key, kind, type].join('/')
      if (!maps.has(mapKey)) {
        maps.set(mapKey, read<Record<string, string>>(grant, key, 'workflows/status_map', {
          system: kind, ...(type ? { workitem_type_id: type } : {}),
        }).catch(() => ({})))
      }
      const names = await maps.get(mapKey)
      if (names && Object.hasOwn(names, statusKey)) status = names[statusKey]
    }
    return {
      id: String(item.id), title: item.title || item.name || '', type: label, kind,
      status, statusKey, assignee: (item.current_owner || item.owner || '').split(';').filter(Boolean).join('、'),
      updated: item.modified || '',
      ...kind === 'bug' && bugResolution(item, grant.label),
    } satisfies AppIssueSummary
  }))
}

export const projects: ProjectConnector = {
  streams: { story: '需求', task: '任务', bug: '缺陷' },
  list: discover,
  async resolve(grant, site, key) {
    if (site) invalidBinding('未知 TAPD 站点')
    const info = await read<{ Workspace: Workspace }>(grant, key, 'workspaces/get_workspace_info').catch(async error => {
      if (!grant.resourceIds.includes(key)) throw error
      const bugs = await read<unknown[]>(grant, key, 'bugs', { limit: '1', fields: 'id' })
      if (!Array.isArray(bugs)) throw error
      return { Workspace: { id: key, name: '项目 ' + key } }
    })
    if (String(info?.Workspace?.id) !== key || !info.Workspace.name) invalidBinding('TAPD 项目不匹配')
    return { site: '', key, name: info.Workspace.name }
  },
  async issues(grant, project, cursor = '', stream = 'bug', limit = 30) {
    const kind = source(stream)
    const page = cursor || '1'
    if (!/^[1-9]\d{0,7}$/.test(page)) invalidBinding('无效的分页位置')
    const rows = await read<Row[]>(grant, project.key, sources[kind].route, {
      page, limit: String(limit), order: 'modified desc',
      fields: 'id,workspace_id,status,modified,' + sources[kind].fields,
    })
    const items = await summaries(grant, project.key, kind, rows)
    return items.length === limit ? { items, next: String(Number(page) + 1) } : { items }
  },
  issue: getIssue,
}

export async function getIssue(grant: Connection, project: { key: string }, id: string, stream = 'bug') {
  const kind = source(stream)
  if (!/^\d+$/.test(id)) invalidBinding('请输入 TAPD 事项编号')
  const rows = await read<Row[]>(grant, project.key, sources[kind].route, { id, limit: '1' })
  const item = rows?.[0]?.[sources[kind].model]
  if (!item || String(item.id) !== id) invalidBinding('此项目下未找到该事项')
  const [summary] = await summaries(grant, project.key, kind, rows)
  return { ...summary, description: String(item.description ?? '').slice(0, 32000),
    workitemTypeId: String(item.workitem_type_id || '') }
}
