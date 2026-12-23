export const inject = ['nodes', 'server']

export function repositoryName(value) {
  const name = typeof value === 'string' && value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '')
  if (!name || !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(name) || /^\.+$/.test(name.split('/')[1])) {
    throw new Error('请输入 owner/repo 或 GitHub 仓库地址')
  }
  return name
}

function brief(value) {
  return String(value || '').trim().slice(0, 1500)
}

async function request(path, signal) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Flowx-GitHub' }
  const token = process.env.FLOWX_GITHUB_TOKEN?.trim()
  if (token) headers.Authorization = 'Bearer ' + token
  let response
  try {
    response = await fetch('https://api.github.com/repos/' + path, {
      headers, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error',
    })
  } catch {
    signal.throwIfAborted()
    throw Object.assign(new Error('无法连接 GitHub，请检查网络和仓库地址'), { kind: 'transient' })
  }
  if (!response.ok) {
    const status = response.status
    const limited = status === 429 || (status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
    const message = limited ? 'GitHub 请求额度已用完，请稍后重试' :
      status === 404 ? '仓库不存在或当前没有访问权限' :
      status === 401 || status === 403 ? 'GitHub 授权失败，请检查主机的 FLOWX_GITHUB_TOKEN' : 'GitHub 请求失败（' + status + '）'
    await response.body?.cancel()
    throw Object.assign(new Error(message), { kind: status >= 500 || limited ? 'transient' : 'permanent', status })
  }
  return response.json()
}

async function overview({ repo }, { signal }) {
  const data = await request(repositoryName(repo), signal)
  const name = repositoryName(data.full_name)
  return {
    repo: name, url: 'https://github.com/' + name, description: data.description || '', language: data.language || '',
    defaultBranch: data.default_branch, stars: data.stargazers_count, forks: data.forks_count,
    openIssuesAndPulls: data.open_issues_count, private: data.private, archived: data.archived, pushedAt: data.pushed_at || '',
  }
}

async function list(resource, input, { signal }) {
  const repo = repositoryName(input.repo)
  const release = resource === 'releases'
  const size = resource === 'issues' || input.stableOnly ? 50 : input.limit
  const items = []
  for (let page = 1; page <= 3 && items.length < input.limit; page++) {
    const query = new URLSearchParams({ per_page: size, page })
    if (!release) {
      query.set('state', input.state)
      query.set('sort', 'updated')
      query.set('direction', 'desc')
    }
    const results = await request(repo + '/' + resource + '?' + query, signal)
    for (const row of results) {
      if (resource === 'issues' && row.pull_request) continue
      if (release && (row.draft || (input.stableOnly && row.prerelease))) continue
      const url = new URL(row.html_url)
      if (url.origin !== 'https://github.com') throw new Error('无效的 GitHub 链接')
      const common = { url: url.href, title: row.title || row.name || row.tag_name, body: brief(row.body) }
      if (release) {
        items.push({ ...common, tag: row.tag_name, prerelease: row.prerelease, publishedAt: row.published_at || '' })
      } else {
        const item = {
          ...common, number: row.number, state: row.state, author: row.user?.login || '', updatedAt: row.updated_at,
          createdAt: row.created_at, labels: (row.labels || []).map(label => label.name),
        }
        if (resource === 'pulls') Object.assign(item, {
          draft: !!row.draft, merged: !!row.merged_at, head: row.head.ref, base: row.base.ref,
        })
        items.push(item)
      }
      if (items.length === input.limit) break
    }
    if (results.length < size) break
  }
  return { repo, count: items.length, items }
}

export function apply(ctx) {
  const { z } = ctx.nodes
  const { HttpError } = ctx.server
  const repo = z.string().trim().min(1).describe('GitHub 仓库（owner/repo）')
  const limit = z.number().int().min(1).max(50).default(10).describe('最多返回条数')
  const state = z.enum(['open', 'closed', 'all']).default('open').describe('状态')
  const common = { title: z.string(), url: z.string(), body: z.string() }
  const issueFields = {
    ...common, number: z.number(), state: z.string(), author: z.string(), labels: z.array(z.string()),
    createdAt: z.string(), updatedAt: z.string(),
  }
  const results = fields => z.object({ repo: z.string(), count: z.number(), items: z.array(z.object(fields)) })
  const summary = z.object({
    repo: z.string(), url: z.string(), description: z.string(), language: z.string(), defaultBranch: z.string(),
    stars: z.number(), forks: z.number(), openIssuesAndPulls: z.number(), private: z.boolean(),
    archived: z.boolean(), pushedAt: z.string(),
  })
  function register(resource, title, description, fields, output, help) {
    const input = z.object({ repo, ...fields })
    const execute = resource === 'repository' ? overview : (args, exec) => list(resource, args, exec)
    ctx.nodes.register({
      name: 'github.' + resource, title: 'GitHub · ' + title, effect: 'idempotent', description, input, output, execute,
      help: help + ' 支持 owner/repo 或 GitHub 仓库链接。授权由主机的 FLOWX_GITHUB_TOKEN 提供。',
    })
    route('GET', resource, async ({ query, signal }) => {
      const args = Object.fromEntries(query)
      if (args.limit != null) args.limit = Number(args.limit)
      if (args.stableOnly != null) args.stableOnly = args.stableOnly === 'true'
      return output.parse(await execute(input.parse(args), { signal }))
    })
  }
  function route(method, path, handle) {
    ctx.server.route(method, '/api/github/' + path, async request => {
      try { return await handle(request) }
      catch (error) {
        if (error instanceof z.ZodError) throw new HttpError(400, 'GITHUB_INVALID', '请检查仓库名称、筛选条件和返回数据')
        throw new HttpError(error.status || 400, 'GITHUB_ERROR', error.message)
      }
    })
  }
  register('repository', '仓库概况', '读取仓库简介、星标和最近推送时间。', {}, summary,
    'openIssuesAndPulls 包含未关闭的 Issue 和 PR。')
  register('issues', '查询 Issue', '按更新时间查询议题，排除拉取请求。', { state, limit }, results(issueFields),
    '按状态筛选，最多检查最近 150 条记录。返回 items 数组，body 最多 1500 字符。')
  register('pulls', '查询 PR', '查看拉取请求和分支、草稿及合并状态。', { state, limit },
    results({ ...issueFields, draft: z.boolean(), merged: z.boolean(), head: z.string(), base: z.string() }),
    '按更新时间倒序。查看已合并的 PR 时选 closed，再按 merged 筛选。')
  register('releases', '查询发布版本', '获取版本标签、发布时间和更新说明。',
    { stableOnly: z.boolean().default(false).describe('仅正式版本'), limit },
    results({ ...common, tag: z.string(), publishedAt: z.string(), prerelease: z.boolean() }),
    '按 GitHub 返回顺序读取最多三页，忽略草稿。body 为更新说明的前 1500 字符。')

  const watched = () => ctx.storage.get('watched') || []
  route('GET', 'repositories', () => ({ repos: watched(), authenticated: !!process.env.FLOWX_GITHUB_TOKEN?.trim() }))
  route('POST', 'repositories', async ({ body, signal }) => {
    const data = summary.parse(await overview({ repo: body?.repo }, { signal }))
    signal.throwIfAborted()
    const repos = watched()
    if (!repos.includes(data.repo)) {
      repos.push(data.repo)
      ctx.storage.set('watched', repos)
    }
    return { repos, data }
  })
  route('DELETE', 'repositories', ({ query }) => {
    const name = repositoryName(query.get('repo'))
    const repos = watched().filter(repo => repo !== name)
    ctx.storage.set('watched', repos)
    return { repos }
  })
}
