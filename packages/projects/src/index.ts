import type { Context } from '@flowx/kernel'
import type { Connector, Connection } from '@flowx/apps'
import { HttpError } from '@flowx/server'
import { projectCatalog, type CatalogFilter } from './catalog.ts'

export interface AppProject {
  site: string
  key: string
  name: string
}

export interface AppIssueSummary {
  id: string
  title: string
  status?: string
  assignee?: string
  updated?: string
  type?: string
  kind?: string
  statusKey?: string
}

export interface AppIssue extends AppIssueSummary {
  description: string
}

export type IssueChange =
  | { action: 'comment'; body: string }
  | { action: 'transition'; transition: string }
  | { action: 'assign'; assignee: string }

export interface IssuePage {
  items: AppIssueSummary[]
  next?: string
}

export interface ProjectOptions {
  field: string
  site: string
  project: string
  issue: string
  kind: string
  search: string
  cursor: string
}

export interface ProjectConnector {
  options?(grant: Connection, request: ProjectOptions): Promise<{
    items: { value: string; label: string; description?: string }[]
    next?: string
  }>
  list(grant: Connection, site?: string): Promise<AppProject[]>
  /** Each stream pages independently in descending update order. */
  streams?: Record<string, string>
  issues(grant: Connection, project: AppProject, cursor?: string, kind?: string, limit?: number): Promise<IssuePage>
  resolve(grant: Connection, site: string, key: string): Promise<AppProject>
  issue(grant: Connection, project: AppProject, id: string, kind?: string): Promise<AppIssue>
}

type CatalogTarget = { site?: string; project?: string }
type CatalogPage = ReturnType<ReturnType<typeof projectCatalog>['read']> & { site: string }

export interface ProjectService {
  id: string
  name: string
  projects(): Promise<AppProject[]>
  project(site: string, key: string): Promise<AppProject>
  catalog(input: CatalogTarget & CatalogFilter): Promise<CatalogPage>
  sync(input: CatalogTarget & { full?: boolean }, signal: AbortSignal): Promise<CatalogPage>
  detail(input: CatalogTarget & { project: string; issue: string; kind?: string }): Promise<AppIssue & { site: string }>
  issue(project: AppProject, issueId: string): Promise<AppIssue>
}

export function projectSources(ctx: Context) {
  return ctx.kernel.serviceNames().filter(key => key.startsWith('projects:')).map(key => {
    const { id, name } = ctx.get<ProjectService>(key)!
    return { id, name }
  })
}

export function registerProjects(ctx: Context, dataDir: string, connector: Connector,
  provider: ProjectConnector | ((grant: Connection) => ProjectConnector)) {
  const select = typeof provider === 'function' ? provider : () => provider
  const { id, name } = connector
  const owner = ctx.fiber.name + ':' + id
  const catalog = projectCatalog(dataDir)
  ctx.apps.register(connector, () => catalog.clear(owner))
  ctx.effect(() => () => catalog.cancel(owner))

  async function query<T>(read: (grant: Connection) => Promise<T>) {
    try {
      const grant = await ctx.apps.connection(id)
      if (!grant) throw new HttpError(409, 'NOT_BOUND', '请先在「应用」连接 ' + name)
      if (!ctx.apps.isCurrent(id, grant)) throw new HttpError(409, 'NOT_BOUND', '请在「应用」重新验证连接')
      const result = await read(grant)
      if (!ctx.apps.isCurrent(id, grant)) throw new HttpError(409, 'SUPERSEDED', '连接已变更，请重试')
      return result
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(502, 'PROJECT_FAILED', '读取项目失败，请检查项目编号、网络和应用权限')
    }
  }

  function source(grant: Connection, target: CatalogTarget, signal?: AbortSignal) {
    const spaces = connector.workspaces?.(grant) ?? []
    const site = target.site || (spaces.length === 1 ? spaces[0].site : '')
    if (!spaces.some(item => item.site === site)) throw new HttpError(400, 'INVALID_SITE', '请选择已连接的站点')
    return { owner, site, project: target.project || '', api: select(grant), grant,
      current: () => !signal?.aborted && ctx.apps.isCurrent(id, grant) }
  }

  function accessCatalog<T>(input: CatalogTarget, read: (s: ReturnType<typeof source>) => T | Promise<T>, signal?: AbortSignal) {
    return query(async grant => read(source(grant, input, signal)))
  }

  async function detail(s: ReturnType<typeof source>, id: string, kind?: string) {
    const project = await s.api.resolve(s.grant, s.site, s.project)
    const issue = await s.api.issue(s.grant, project, id, kind)
    if (s.current()) catalog.update({ ...s, project: project.key }, issue)
    return issue
  }

  const service: ProjectService = {
    id, name,
    projects: () => query(grant => select(grant).list(grant)),
    project: (site, key) => query(grant => select(grant).resolve(grant, site, key)),
    issue: (project, issueId) => query(grant => select(grant).issue(grant, project, issueId)),
    catalog: input => accessCatalog(input, s => ({ site: s.site, ...catalog.read(s, input) })),
    sync: (input, signal) => accessCatalog(input, async s => {
      signal.throwIfAborted()
      const successes = await catalog.start(s, !!input.full)
      signal.throwIfAborted()
      const page = catalog.read(s)
      if (!successes) throw new HttpError(502, 'SYNC_FAILED', page.warnings.join('、') || '同步已中断，请重试')
      return { site: s.site, ...page }
    }, signal),
    detail: input => accessCatalog(input, async s => {
      if (s.api.streams && !Object.hasOwn(s.api.streams, input.kind || '')) {
        throw new HttpError(400, 'INVALID_SELECTION', '请选择事项类别')
      }
      return { ...await detail(s, input.issue, input.kind || undefined), site: s.site }
    }),
  }
  ctx.provide('projects:' + id, service)

  // Resolve each selection against the active connection. No browser-supplied
  // upstream URL, project object or authorization header is forwarded.
  for (const action of ['projects', 'issues', 'issue', 'options', 'catalog']) {
    ctx.server.route('POST', '/api/apps/' + id + '/' + action, req => {
      ctx.apps.checkRequest(req)
      const body = req.body as Record<string, unknown> | undefined
      function field(name: string, max = 512) {
        const value = body?.[name] ?? ''
        if (typeof value !== 'string' || value.length > max) throw new HttpError(400, 'INVALID_SELECTION', '请选择有效的项目和事项')
        return value.trim()
      }
      const site = field('site', 2048)
      return query<unknown>(async grant => {
        const api = select(grant)
        const target = { site, project: field('project') }
        if (action === 'options' && body?.catalog === true) {
          const name = field('field')
          if (name === 'site') {
            return { items: (connector.workspaces?.(grant) ?? []).filter(w => w.site)
              .map(w => ({ value: w.site, label: w.name, description: w.account })) }
          }
          const s = source(grant, target)
          if (name === 'kind') return { items: Object.entries(api.streams ?? {}).map(([value, label]) => ({ value, label })) }
          if (name !== 'project' && name !== 'issue' && name !== 'type') {
            throw new HttpError(400, 'INVALID_SELECTION', '未知目录字段')
          }
          if (name !== 'project' && !s.project) throw new HttpError(400, 'INVALID_SELECTION', '请先选择项目')
          const kind = field('kind')
          if (name === 'issue' && api.streams && !Object.hasOwn(api.streams, kind)) {
            throw new HttpError(400, 'INVALID_SELECTION', '请先选择事项类别')
          }
          const offset = Number(field('cursor'))
          if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'INVALID_SELECTION', '分页位置无效')
          const page = catalog.read(s, { search: field('search'), offset, kind })
          if (name === 'type') return { items: page.types.map(value => ({ value, label: value })) }
          const items = page.items.map(row => row.key
            ? { value: row.key, label: row.key + ' · ' + row.name }
            : { value: row.id, label: row.id + ' · ' + row.title, description: row.status })
          return { items, next: offset + items.length < page.total ? String(offset + items.length) : undefined }
        }
        if (action === 'options') {
          if (!api.options) throw new HttpError(400, 'INVALID_SELECTION', '此应用不提供字段选项')
          return api.options(grant, {
            field: field('field'), site, project: field('project'), issue: field('issue'), kind: field('kind'),
            search: field('search', 128), cursor: field('cursor', 8192),
          })
        }
        if (!api.issues || !connector.workspaces?.(grant).some(item => item.site === site)) {
          throw new HttpError(400, 'INVALID_SITE', '请重新选择已连接的站点')
        }
        if (action === 'catalog') {
          const mode = field('mode') || 'local'
          const limit = body?.limit ?? 30
          const offset = body?.offset ?? 0
          if (!['sync', 'local', 'full'].includes(mode) || typeof limit !== 'number' ||
            !Number.isInteger(limit) || limit < 1 || limit > 100 ||
            typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
            throw new HttpError(400, 'INVALID_SELECTION', '无效的同步选项')
          }
          const s = source(grant, target)
          const filter = { search: field('search'), limit, offset, type: field('type') }
          if (mode !== 'local') void catalog.start(s, mode === 'full').catch(() => {
            // The browser reads per-stream failures from the local catalog.
          })
          return catalog.read(s, filter)
        }
        if (action === 'projects') return api.list(grant, site)
        if (action === 'issue') return detail(source(grant, target), field('id'), field('kind') || undefined)
        const project = await api.resolve(grant, site, target.project)
        return api.issues(grant, project, field('cursor', 8192), field('kind') || undefined)
      })
    })
  }

  return service
}
