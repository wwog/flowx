import { fetchProfile, invalidBinding, type AppProject, type Connection, type ProjectConnector } from '@flowx/apps'

type Project = { key: string; name: string }
type Issue = { key: string; fields: { project: Project; summary: string; description?: string } }

function read<T>(grant: Connection, site: string, route: string) {
  // Resolve the destination exclusively from the stored grant, never from user input.
  if (!grant.resourceIds.includes(site)) invalidBinding('请重新选择已授权的 Jira 站点')
  const base = grant.method === 'token' ? grant.fields.url
    : grant.issuer ?? 'https://api.atlassian.com/ex/jira/' + encodeURIComponent(site)
  return fetchProfile(base + '/rest/api/2/' + route, grant.accessToken,
    grant.method === 'token' ? grant.fields.account : undefined) as Promise<T>
}

export const projects: ProjectConnector = {
  async list(grant) {
    const items: AppProject[] = []
    for (const site of grant.resourceIds) {
      let start = 0
      while (start < 5000) {
        const data = await read<{ values: Project[]; isLast: boolean; total: number }>(grant, site,
          'project/search?maxResults=100&startAt=' + start).catch(error => {
          if (start || (grant.method !== 'token' && !grant.issuer)) throw error
          return read<Project[]>(grant, site, 'project').then(values => ({ values, isLast: true, total: values.length }))
        })
        for (const { key, name } of data.values) items.push({ site, key, name })
        start += data.values.length
        if (data.isLast || !data.values.length || start >= data.total) break
      }
    }
    return items
  },
  async resolve(grant, site, key) {
    if (!site && grant.resourceIds.length === 1) site = grant.resourceIds[0]
    if (!/^[A-Z][A-Z0-9_]*$/i.test(key)) invalidBinding('请填写 Jira 项目键')
    const project = await read<Project>(grant, site, 'project/' + key.toUpperCase())
    if (project.key !== key.toUpperCase() || !project.name) invalidBinding('Jira 项目不匹配')
    return { site, key: project.key, name: project.name }
  },
  async issue(grant, project, id) {
    id = id.toUpperCase()
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(id) || !id.startsWith(project.key + '-')) invalidBinding('请输入当前项目的 Jira 工作项键')
    const issue = await read<Issue>(grant, project.site, 'issue/' + id + '?fields=project,summary,description')
    if (issue.key !== id || issue.fields.project.key !== project.key) invalidBinding('Jira 工作项与项目不匹配')
    return { id, title: issue.fields.summary, description: String(issue.fields.description ?? '').slice(0, 32000) }
  },
}
