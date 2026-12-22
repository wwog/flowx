import type { ProjectOptions } from '@flowx/projects'
import type { Context } from '@flowx/kernel'
import { AppRequestError, invalidBinding, type Connection } from '@flowx/apps'
import { getIssue, jiraApi, projects, read } from './projects.ts'

declare module '@flowx/kernel' {
  interface Context {
    jira: ReturnType<typeof jiraService>
  }
}

type Target = { site?: string; project?: string; issue: string }
type Change =
  | { action: 'comment'; body: string }
  | { action: 'transition'; transition: string }
  | { action: 'assign'; assignee: string }

async function transitions(grant: Connection, site: string, id: string) {
  const data = await read<{ transitions: { id: string; name: string; to: { name: string } }[] }>(
    grant, site, 'issue/' + id + '/transitions')
  return data.transitions.map(t => ({ id: t.id, name: t.name, to: t.to.name }))
}

function selectSite(grant: Connection, requested = '') {
  const site = requested.trim()
  if (!site && grant.resourceIds.length === 1) return grant.resourceIds[0]
  if (grant.resourceIds.includes(site)) return site
  const matches = grant.resourceIds.filter(id => grant.resourceNames?.[id] === site)
  if (matches.length === 1) return matches[0]
  return invalidBinding('请先选择已授权的 Jira 站点')
}

function checkedIssue(grant: Connection, site: string, target: Target) {
  if (target.project && target.issue.split('-')[0].toUpperCase() !== target.project.toUpperCase()) {
    invalidBinding('Jira 事项与所选项目不匹配')
  }
  return getIssue(grant, site, target.issue)
}

export function workspaces(grant: Connection) {
  return grant.resourceIds.map(site => ({
    site,
    name: grant.resourceNames?.[site] ?? (grant.method === 'token' || grant.issuer
      ? new URL(site).host : grant.resourceIds.length === 1 ? grant.label : site),
    account: grant.accountName ?? (grant.method === 'token' || grant.issuer ? grant.label.split(' · ')[0] : undefined),
    reauthorize: grant.method !== 'token' && (!grant.accountName || !grant.writableResourceIds?.includes(site)),
  }))
}

export async function options(grant: Connection, request: ProjectOptions) {
  const { field, project, search, cursor } = request
  if (field === 'site') {
    return { items: workspaces(grant).map(w => ({ value: w.site, label: w.name, description: w.account })) }
  }
  const site = selectSite(grant, request.site)
  if (field === 'project') {
    const list = await projects.list(grant, site)
    return { items: list.map(p => ({ value: p.key, label: p.key + ' · ' + p.name })) }
  }
  if (field === 'issue') {
    if (!project) invalidBinding('请先选择项目')
    const selected = await projects.resolve(grant, site, project)
    const page = await projects.issues(grant, selected, cursor)
    return { items: page.items.map(i => ({ value: i.id, label: i.id + ' · ' + i.title,
      description: [i.status, i.assignee].filter(Boolean).join(' · ') })), next: page.next }
  }
  if (field !== 'transition' && field !== 'assignee') invalidBinding('未知 Jira 字段')
  if (!request.issue) invalidBinding('请先选择事项')
  const issue = await checkedIssue(grant, site, request)
  if (field === 'transition') {
    const list = await transitions(grant, site, issue.id)
    return { items: list.map(t => ({ value: t.id, label: t.to + ' · ' + t.name, description: '当前状态 · ' + issue.status })) }
  }
  const cloud = isCloud(grant, site)
  const query = new URLSearchParams({ issueKey: issue.id, maxResults: '1000' })
  if (search) query.set(cloud ? 'query' : 'username', search)
  type User = { accountId?: string; name?: string; displayName: string; active?: boolean }
  const users = await read<User[]>(grant, site, 'user/assignable/search?' + query)
  return { items: users.flatMap(user => {
    const value = cloud ? user.accountId : user.name
    return value && user.active !== false ? [{ value, label: user.displayName || value, description: value }] : []
  }) }
}

function isCloud(grant: Connection, site: string) {
  return grant.method === 'token' ? new URL(site).hostname.endsWith('.atlassian.net') : !grant.issuer
}

export function jiraService(ctx: Context) {
  async function active() {
    const grant = await ctx.apps.connection('jira')
    if (!grant) throw new Error('请先在 Apps 连接 Jira')
    return grant
  }

  async function current(grant: Connection, signal: AbortSignal) {
    const latest = await active()
    signal.throwIfAborted()
    if (latest.accessToken !== grant.accessToken) throw new Error('Jira 连接已变更，请重新确认')
  }

  return {
    async list(input: { site?: string; project: string; cursor?: string }, signal: AbortSignal) {
      const grant = await active()
      const site = selectSite(grant, input.site)
      const project = await projects.resolve(grant, site, input.project)
      const page = await projects.issues(grant, project, input.cursor)
      await current(grant, signal)
      return { site, project: project.key, items: page.items, next: page.next ?? '' }
    },
    async get(target: Target, signal: AbortSignal) {
      const grant = await active()
      const site = selectSite(grant, target.site)
      const issue = await checkedIssue(grant, site, target)
      const options = await transitions(grant, site, issue.id)
      await current(grant, signal)
      return { site, ...issue, transitions: options }
    },
    async change(target: Target, change: Change, signal: AbortSignal) {
      const grant = await active()
      const site = selectSite(grant, target.site)
      if (grant.method !== 'token' && !grant.writableResourceIds?.includes(site)) {
        throw new Error('Jira 当前仅可读取，请在 Apps 重新授权后再写入')
      }
      // A moved issue can resolve under its old key. Verify the canonical key before any mutation.
      const issue = await checkedIssue(grant, site, target)
      const base = jiraApi(grant, site) + 'issue/' + issue.id + '/'
      const account = grant.method === 'token' && grant.fields.account
      const authorization = account ? 'Basic ' + Buffer.from(account + ':' + grant.accessToken).toString('base64')
        : 'Bearer ' + grant.accessToken
      let route: string
      let body: object
      if (change.action === 'transition') {
        const options = await transitions(grant, site, issue.id)
        const key = change.transition.trim()
        const byId = options.find(t => t.id === key)
        const matches = byId ? [byId] : options.filter(t => t.name === key || t.to === key)
        if (matches.length !== 1) throw new Error('找不到唯一可用的状态流转，请读取事项并使用 transitions 中的流转 ID')
        route = 'transitions'
        body = { transition: { id: matches[0].id } }
      } else if (change.action === 'assign') {
        route = 'assignee'
        const cloud = isCloud(grant, site)
        body = cloud ? { accountId: change.assignee.trim() } : { name: change.assignee.trim() }
      } else {
        route = 'comment'
        body = { body: change.body }
      }
      await current(grant, signal)
      const response = await fetch(base + route, {
        method: route === 'assignee' ? 'PUT' : 'POST', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: { authorization, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }).catch(() => { throw new AppRequestError('未收到 Jira 确认，请先核实事项，避免重复写入', 'uncertain') })
      if (response.status !== (route === 'comment' ? 201 : 204)) {
        const rejected = response.status >= 400 && response.status < 500 && response.status !== 408
        throw new AppRequestError('Jira 未确认写入（HTTP ' + response.status + '），请检查权限、流转条件和事项现状',
          rejected ? 'business' : 'uncertain', response)
      }
      return { site, id: issue.id, action: change.action }
    },
  }
}
