import { fetchProfile, invalidBinding, type AppProject, type Connection, type ProjectConnector } from '@flowx/apps'

type Workspace = { id: string | number; name: string; company_id?: string | number }
type Bug = { id: string; workspace_id: string; title: string; description?: string }

async function read<T>(grant: Connection, key: string, route: string, fields = {}) {
  if (!/^\d+$/.test(key)) invalidBinding('请填写数字格式的 TAPD 项目 ID')
  const query = new URLSearchParams({ workspace_id: key, ...fields })
  const result = await fetchProfile('https://api.tapd.cn/' + route + '?' + query,
    grant.accessToken, grant.method === 'token' ? grant.fields.account : undefined) as { status: number; data: T }
  if (String(result.status) !== '1') invalidBinding('TAPD 无法读取项目，请检查项目 ID 和权限')
  return result.data
}

function check(grant: Connection, key: string) {
  if (grant.method !== 'token' && !grant.resourceIds.includes(key)) invalidBinding('该项目不在 TAPD 授权范围内')
}

export const projects: ProjectConnector = {
  async list(grant) {
    const key = grant.resourceIds[0]
    if (!key) return [] // A personal token need not have a seed workspace.
    const items = new Map<string, AppProject>()
    items.set(key, { site: '', key, name: '项目 ' + key })
    if (grant.method !== 'token') return [...items.values()]
    // Bug-only credentials can still bind the seed or a manually entered ID.
    const info = await read<{ Workspace: Workspace }>(grant, key, 'workspaces/get_workspace_info').catch(() => null)
    const ws = info?.Workspace
    if (ws?.name) items.set(key, { site: '', key, name: ws.name })
    if (ws?.company_id) {
      for (let page = 1; page <= 25; page++) {
        const rows = await read<{ Workspace: Workspace }[]>(grant, String(ws.company_id), 'workspaces/sub_workspaces',
          { limit: '200', page: String(page) }).catch(() => [])
        const before = items.size
        for (const { Workspace: w } of rows) {
          if (w?.name && /^\d+$/.test(String(w.id))) items.set(String(w.id), { site: '', key: String(w.id), name: w.name })
        }
        if (rows.length < 200 || before === items.size) break
      }
    }
    return [...items.values()]
  },
  async resolve(grant, site, key) {
    check(grant, key)
    const bugs = await read<unknown[]>(grant, key, 'bugs', { limit: '1', fields: 'id' })
    if (!Array.isArray(bugs)) invalidBinding('无法读取 TAPD 项目')
    const info = await read<{ Workspace: Workspace }>(grant, key, 'workspaces/get_workspace_info').catch(() => null)
    return { site: '', key, name: info?.Workspace?.name || '项目 ' + key }
  },
  async issue(grant, project, id) {
    check(grant, project.key)
    if (!/^\d+$/.test(id)) invalidBinding('请输入 TAPD 缺陷 ID')
    const rows = await read<{ Bug: Bug }[]>(grant, project.key, 'bugs', { id, limit: '1' })
    const bug = rows?.[0]?.Bug
    if (!bug || String(bug.id) !== id || String(bug.workspace_id) !== project.key) invalidBinding('此项目下未找到该缺陷')
    return { id, title: bug.title, description: String(bug.description ?? '').slice(0, 32000) }
  },
}
