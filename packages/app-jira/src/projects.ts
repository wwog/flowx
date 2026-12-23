import type { AppProject, ProjectConnector } from '@flowx/projects'
import { fetchProfile, invalidBinding, type Connection } from '@flowx/apps'

type Project = { key: string; name: string }
type Issue = {
  key: string
  fields: {
    project: Project
    summary: string
    description?: string
    status?: { name: string }
    assignee?: { displayName: string; accountId?: string; name?: string }
    updated?: string
    issuetype?: { name: string }
  }
}

export function jiraApi(grant: Connection, site: string) {
  // The selected site is a lookup key, never a client-supplied destination.
  if (!grant.resourceIds.includes(site)) invalidBinding('请重新选择已授权的 Jira 站点')
  if (grant.method === 'qr') invalidBinding('无效的 Jira 授权')
  const base = grant.method === 'token' ? grant.fields.url
    : grant.issuer ?? 'https://api.atlassian.com/ex/jira/' + encodeURIComponent(site)
  return base + '/rest/api/2/'
}

export function read<T>(grant: Connection, site: string, route: string) {
  if (grant.method === 'qr') invalidBinding('无效的 Jira 授权')
  return fetchProfile(jiraApi(grant, site) + route, grant.accessToken,
    grant.method === 'token' ? grant.fields.account : undefined) as Promise<T>
}

function summary(issue: Issue, project: string) {
  const { key, fields } = issue
  if (fields.project.key !== project || !key.startsWith(project + '-')) invalidBinding('Jira 事项与项目不匹配')
  return {
    id: key, title: fields.summary, status: fields.status?.name ?? '',
    assignee: fields.assignee?.displayName ?? '', updated: fields.updated ?? '', type: fields.issuetype?.name ?? '',
  }
}

const columns = 'project,summary,status,assignee,updated,issuetype'

export async function getIssue(grant: Connection, site: string, id: string) {
  id = id.toUpperCase()
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(id)) invalidBinding('请填写 Jira 事项键，如 APP-123')
  const issue = await read<Issue>(grant, site, 'issue/' + id + '?fields=' + columns + ',description')
  if (issue.key !== id) invalidBinding('Jira 事项键已变化，请重新确认')
  return {
    ...summary(issue, id.split('-')[0]),
    description: String(issue.fields.description ?? '').slice(0, 32000),
    assigneeId: issue.fields.assignee?.accountId ?? issue.fields.assignee?.name ?? '',
  }
}

export const projects = {
  async list(grant, selected) {
    const items: AppProject[] = []
    for (const site of selected ? [selected] : grant.resourceIds) {
      let start = 0
      while (true) {
        if (start >= 200_000) throw new Error('Jira project pagination did not finish')
        const data = await read<{ values: Project[]; isLast: boolean; total: number }>(grant, site,
          'project/search?maxResults=100&startAt=' + start).catch(error => {
          if (start || (grant.method === 'oauth' && !grant.issuer)) throw error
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
  async issues(grant, project, cursor = '', _kind = '', limit = 30) {
    const { site, key } = project
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) invalidBinding('请填写 Jira 项目键')
    const cloud = grant.method === 'token' ? new URL(site).hostname.endsWith('.atlassian.net') : grant.method === 'oauth' && !grant.issuer
    const query = new URLSearchParams({ jql: 'project = "' + key + '" ORDER BY updated DESC, key DESC',
      fields: columns, maxResults: String(limit) })
    if (cloud && cursor) query.set('nextPageToken', cursor)
    if (!cloud) {
      if (cursor && !/^\d{1,9}$/.test(cursor)) invalidBinding('无效的分页位置')
      query.set('startAt', cursor || '0')
    }
    const page = await read<{ issues: Issue[]; total: number; nextPageToken?: string; isLast?: boolean }>(
      grant, site, (cloud ? 'search/jql?' : 'search?') + query)
    const items = page.issues.map(issue => summary(issue, key))
    const offset = Number(cursor) + items.length
    const next = cloud ? (!page.isLast && page.nextPageToken) : (items.length && offset < page.total && String(offset))
    return next ? { items, next } : { items }
  },
  async issue(grant, project, id) {
    if (!id.toUpperCase().startsWith(project.key + '-')) invalidBinding('请输入当前项目的 Jira 工作项键')
    return getIssue(grant, project.site, id)
  },
} satisfies ProjectConnector
