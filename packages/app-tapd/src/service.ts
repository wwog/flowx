import type { Context } from '@flowx/kernel'
import { AppRequestError, invalidBinding, type Connection } from '@flowx/apps'
import type { ProjectOptions, ProjectService } from '@flowx/projects'
import type { WebProjects } from './web.ts'
import { profile } from './discovery.ts'
import { getIssue, projects, read, source, sources, taskStates, type Kind } from './projects.ts'

declare module '@flowx/kernel' {
  interface Context {
    tapd: ReturnType<typeof tapdService>
  }
}

type Selection = { project: string; kind: string }
type Target = Selection & { issue: string }
export type Change = { action: 'transition'; transition: string } | { action: 'assign'; assignee: string } |
  { action: 'comment'; body: string }

async function members(grant: Connection, project: string) {
  const users = await read<{ UserWorkspace: { user: string; name?: string } }[]>(
    grant, project, 'workspaces/users', { fields: 'user' })
  return users.flatMap(({ UserWorkspace: user }) => user?.user ? [{
    value: user.user, label: user.name || user.user, description: user.user,
  }] : [])
}

async function transitions(grant: Connection, project: string, kind: Kind, status: string, type: string) {
  if (!status) return []
  if (kind === 'task') return [...taskStates].filter(([key]) => key !== status).map(([id, to]) => ({ id, to }))
  const fields = { system: kind, ...(kind === 'story' && type ? { workitem_type_id: type } : {}) }
  const [rules, names] = await Promise.all([
    read<{ StepPrevious: string; StepNext: string }[]>(grant, project, 'workflows/all_transitions', fields),
    read<Record<string, string>>(grant, project, 'workflows/status_map', fields),
  ])
  const next = rules.filter(rule => rule.StepPrevious === status && rule.StepNext && rule.StepNext !== status)
  return [...new Set(next.map(rule => rule.StepNext))].map(id => ({ id, to: names[id] || id }))
}

export async function options(grant: Connection, input: ProjectOptions, web?: WebProjects) {
  const api = web?.projects ?? projects
  const { project, field } = input
  if (field === 'project') {
    const items = await api.list(grant)
    return { items: items.map(p => ({ value: p.key, label: p.name, description: p.key })) }
  }
  if (field === 'kind') return { items: Object.entries(api.streams!).map(([value, label]) => ({ value, label })) }
  const kind = source(input.kind)
  const selected = await api.resolve(grant, '', project)
  if (field === 'issue') {
    const page = await api.issues(grant, selected, input.cursor, kind)
    return { items: page.items.map(i => ({ value: i.id, label: i.title, description: [i.id, i.status].join(' · ') })), next: page.next }
  }
  if (field === 'assignee') return { items: await (web?.members ?? members)(grant, project) }
  if (field !== 'transition') invalidBinding('未知 TAPD 字段')
  const issue = await api.issue(grant, selected, input.issue, kind)
  const type = 'workitemTypeId' in issue ? String(issue.workitemTypeId) : ''
  const next = web ? await web.transitions(grant, project, issue)
    : await transitions(grant, project, kind, issue.statusKey || '', type)
  return { items: next.map(t => ({ value: t.id, label: t.to, description: t.id })) }
}

export function tapdService(ctx: Context, directory: ProjectService, web?: WebProjects) {
  async function active() {
    const grant = await ctx.apps.connection('tapd')
    if (!grant || !ctx.apps.isCurrent('tapd', grant)) throw new Error('请先在 Apps 验证 TAPD 连接')
    return grant
  }
  function current(grant: Connection, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!ctx.apps.isCurrent('tapd', grant)) throw new Error('TAPD 连接已变更，请重试')
  }
  return {
    async list(input: Selection & { cursor?: string }, signal: AbortSignal) {
      const grant = await active()
      const api = grant.method === 'qr' && web ? web.projects : projects
      const selected = await api.resolve(grant, '', input.project)
      const page = await api.issues(grant, selected, input.cursor, source(input.kind))
      current(grant, signal)
      return { project: selected.key, items: page.items, next: page.next || '' }
    },
    async get(input: Target, signal: AbortSignal) {
      const grant = await active()
      const issue = await directory.detail(input)
      const type = 'workitemTypeId' in issue ? String(issue.workitemTypeId) : ''
      const warnings: string[] = []
      const next = await (grant.method === 'qr' && web ? web.transitions(grant, input.project, issue)
        : transitions(grant, input.project, source(input.kind), issue.statusKey || '', type))
        .catch(() => { warnings.push('未能读取工作流配置'); return [] })
      current(grant, signal)
      return { ...issue, project: input.project, transitions: next, warnings }
    },
    async change(input: Target, change: Change, signal: AbortSignal) {
      const grant = await active()
      if (grant.method === 'qr' && web) {
        const project = await web.projects.resolve(grant, '', input.project)
        const issue = await web.projects.issue(grant, project, input.issue, input.kind)
        current(grant, signal)
        await web.change(grant, project.key, issue, change, signal)
        return { project: project.key, kind: 'bug', id: issue.id, action: change.action }
      }
      if (grant.method !== 'token') throw new Error('TAPD 网页授权只支持读取，请改用具备写权限的个人令牌')
      const kind = source(input.kind)
      const project = await projects.resolve(grant, '', input.project)
      const issue = await getIssue(grant, project, input.issue, kind)
      const author = (await profile(grant.accessToken, grant.fields.account)).nick
      if (!author) throw new Error('无法确认 TAPD 操作人')
      const body = new URLSearchParams({ workspace_id: project.key })
      let route = sources[kind].route
      if (change.action === 'comment') {
        body.set('author', author)
        body.set('entry_type', kind === 'bug' ? 'bug' : route)
        body.set('entry_id', issue.id)
        body.set('description', change.body)
        route = 'comments'
      } else {
        body.set('id', issue.id)
        body.set('current_user', author)
        if (change.action === 'assign') {
          const users = await members(grant, project.key)
          if (!users.some(u => u.value === change.assignee)) throw new Error('处理人不在此 TAPD 项目中')
          body.set(kind === 'bug' ? 'current_owner' : 'owner', change.assignee + ';')
        } else {
          const choices = await transitions(grant, project.key, kind, issue.statusKey, issue.workitemTypeId)
          const matches = choices.filter(t => t.id === change.transition || t.to === change.transition)
          if (matches.length !== 1) throw new Error('未找到唯一可用的目标状态，请重新读取 TAPD 事项')
          body.set('status', matches[0].id)
          if (kind !== 'task') {
            for (const check of ['transition', 'condition', 'required_fields', 'access']) {
              body.set('is_validate_workflow_' + check, '1')
            }
          }
        }
      }
      current(grant, signal)
      const authorization = grant.fields.account
        ? 'Basic ' + Buffer.from(grant.fields.account + ':' + grant.accessToken).toString('base64')
        : 'Bearer ' + grant.accessToken
      const response = await fetch('https://api.tapd.cn/' + route, {
        method: 'POST', redirect: 'error', body, headers: { authorization, accept: 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      }).catch(() => { throw new AppRequestError('未收到 TAPD 确认，请先核实结果，避免重复写入', 'uncertain') })
      const result = await response.json().catch(() => null)
      if (!response.ok || String(result?.status) !== '1') {
        const rejected = response.ok && result?.status != null ||
          response.status >= 400 && response.status < 500 && response.status !== 408
        throw new AppRequestError('TAPD 未确认写入，请核实事项、操作权限和流转必填字段',
          rejected ? 'business' : 'uncertain', response)
      }
      return { project: project.key, kind, id: issue.id, action: change.action }
    },
  }
}
