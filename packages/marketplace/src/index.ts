import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import type { PluginInstaller } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { openFlowxDatabase } from '@flowx/sqlite'
import { defaultRepository, repositoryInput, type Repository } from './catalog.ts'
import { catalog, withRepository } from './repository.ts'

function body(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'BAD_REQUEST', '请提交 JSON 对象')
  return value as Record<string, unknown>
}

export const inject = ['server', 'pluginInstaller']

export function apply(ctx: Context, config: unknown) {
  const { dataDir, configDir } = config as { dataDir: string; configDir: string }
  const db = openFlowxDatabase(dataDir)
  db.exec(`CREATE TABLE IF NOT EXISTS marketplace_repositories (
    id TEXT PRIMARY KEY, url TEXT NOT NULL, ref TEXT NOT NULL, dir TEXT NOT NULL, UNIQUE(url, ref, dir)
  )`)
  const installer = ctx.get<PluginInstaller>('pluginInstaller')!
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  const operation = (signal: AbortSignal) => AbortSignal.any([signal, lifetime.signal])
  const repositories = () => [
    defaultRepository,
    ...db.prepare('SELECT id, url, ref, dir FROM marketplace_repositories ORDER BY rowid').all() as unknown as Repository[],
  ]
  function find(id: string) {
    const repo = repositories().find(item => item.id === id)
    if (!repo) throw new HttpError(404, 'MARKET_NOT_FOUND', '未找到市场仓库')
    return repo
  }

  const base = '/api/marketplace/repositories'
  ctx.server.route('GET', base, () => ({ repositories: repositories() }))
  ctx.server.route('POST', base, async request => {
    const repo = { id: randomUUID(), ...repositoryInput(body(request.body)) }
    const duplicate = new HttpError(409, 'MARKET_EXISTS', '该市场仓库已添加')
    if (repositories().some(item => item.url === repo.url && item.ref === repo.ref && item.dir === repo.dir)) throw duplicate
    const signal = operation(request.signal)
    const result = await catalog(repo, configDir, signal)
    signal.throwIfAborted()
    const added = db.prepare('INSERT OR IGNORE INTO marketplace_repositories (id, url, ref, dir) VALUES (?, ?, ?, ?)')
      .run(repo.id, repo.url, repo.ref, repo.dir)
    if (!added.changes) throw duplicate
    return result
  })
  ctx.server.route('DELETE', base + '/:id', request => {
    const repo = find(request.params.id)
    if (repo.id === defaultRepository.id) throw new HttpError(403, 'DEFAULT_MARKET', '默认市场不可移除')
    db.prepare('DELETE FROM marketplace_repositories WHERE id = ?').run(repo.id)
    return { ok: true }
  })
  ctx.server.route('GET', base + '/:id/plugins', request =>
    catalog(find(request.params.id), configDir, operation(request.signal)))
  ctx.server.route('POST', base + '/:id/install', async request => {
    const repo = find(request.params.id)
    const { name, revision } = body(request.body)
    if (typeof name !== 'string' || !name || typeof revision !== 'string' || !revision) {
      throw new HttpError(400, 'BAD_REQUEST', '请选择插件并提供市场版本')
    }
    const signal = operation(request.signal)
    return withRepository(repo, configDir, signal, revision, async snapshot => {
      const entry = snapshot.plugins.find(plugin => plugin.name === name)
      if (!entry) throw new HttpError(404, 'MARKET_PLUGIN_NOT_FOUND', '市场中没有这个插件')
      const dir = await snapshot.pluginDirectory(entry.dir)
      signal.throwIfAborted()
      find(repo.id)
      return installer.installDirectory(dir, entry, signal)
    })
  })
}
