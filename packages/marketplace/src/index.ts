import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { isNewer, type PluginInstaller } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import { defaultRepository, repositoryInput, type Repository } from './catalog.ts'
import { catalog, snapshotCatalog, withRepository, type Catalog } from './repository.ts'
import { MarketUpdates } from './updates.ts'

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

  const notify = () => ctx.emit('flowx/client-invalidate', 'marketplace')
  const updates = new MarketUpdates(ctx.storage,
    (repo, signal, previous) => catalog(repo, configDir, signal, previous), notify)
  ctx.on('flowx/plugins-changed', notify)
  const check = () => updates.check(repositories(), lifetime.signal)
  ctx.on('flowx/host-ready', check)
  ctx.server.route('GET', '/api/marketplace/updates', () => updates.summary(installer.installedVersions(), repositories()))
  ctx.server.route('POST', '/api/marketplace/updates/refresh', () => {
    check()
    return { ok: true }
  })

  function listings(result: Catalog) {
    const versions = installer.installedVersions()
    return { ...result, plugins: result.plugins.map(item => {
      const current = versions.get(item.name)
      return current && isNewer(item.version, current) ? { ...item, updateFrom: current } : item
    }) }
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
    withTransaction(db, () => {
      const added = db.prepare('INSERT OR IGNORE INTO marketplace_repositories (id, url, ref, dir) VALUES (?, ?, ?, ?)')
        .run(repo.id, repo.url, repo.ref, repo.dir)
      if (!added.changes) throw duplicate
      updates.remember(result)
    })
    notify()
    return listings(result)
  })
  ctx.server.route('DELETE', base + '/:id', request => {
    const repo = find(request.params.id)
    if (repo.id === defaultRepository.id) throw new HttpError(403, 'DEFAULT_MARKET', '默认市场不可移除')
    withTransaction(db, () => {
      db.prepare('DELETE FROM marketplace_repositories WHERE id = ?').run(repo.id)
      updates.remove(repo.id)
    })
    notify()
    return { ok: true }
  })
  ctx.server.route('POST', base + '/:id/refresh', request => {
    updates.check([find(request.params.id)], lifetime.signal)
    return { ok: true }
  })
  ctx.server.route('GET', base + '/:id/plugins', async request => {
    const repo = find(request.params.id)
    return listings(await updates.getCatalog(repo.id))
  })

  // Downloads run independently. Queue only the operations that share the
  // plugin manager's exclusive lock, never the wait for user approval.
  let installing = Promise.resolve()
  for (const action of ['preview', 'install', 'update']) {
    ctx.server.route('POST', base + '/:id/' + action, async request => {
      const repo = find(request.params.id)
      const data = body(request.body)
      const { revision } = data
      const batch = action !== 'install' && Array.isArray(data.items)
      const items = batch ? data.items as unknown[] : [data]
      if (typeof revision !== 'string' || !revision || !items.length) {
        throw new HttpError(400, 'BAD_REQUEST', '请选择插件并提供市场版本')
      }
      const seen = new Set<string>()
      const choices = items.map(value => {
        const { name, updateFrom, fingerprint } = body(value)
        if (typeof name !== 'string' || !name || seen.has(name) ||
            (action === 'update' && (typeof fingerprint !== 'string' || !fingerprint || !updateFrom)) ||
            (updateFrom !== undefined && (action === 'install' || typeof updateFrom !== 'string' || !updateFrom))) {
          throw new HttpError(400, 'BAD_REQUEST', '请核对插件名称、本地版本和审批信息')
        }
        seen.add(name)
        return { name, updateFrom, fingerprint }
      })
      const signal = operation(request.signal)
      const previous = updates.revision(repo.id)
      const preview = action === 'preview'
      return withRepository(repo, configDir, signal, revision, async snapshot => {
        const reviewed = preview ? { revision: snapshot.revision, source: snapshot.source } : {}
        const entries = new Map(snapshot.plugins.map(entry => [entry.name, entry]))
        const results = []
        for (const choice of choices) {
          try {
            const entry = entries.get(choice.name)
            if (!entry) throw new HttpError(404, 'MARKET_PLUGIN_NOT_FOUND', '市场中没有这个插件')
            const dir = await snapshot.pluginDirectory(entry.dir)
            const task = installing.then(() => {
              signal.throwIfAborted()
              find(repo.id)
              return installer.installDirectory(dir, entry, signal, { ...choice, preview })
            })
            installing = task.then(() => {}, () => {})
            const result = await task
            if (!batch) return { ...result, ...reviewed }
            results.push(result)
          } catch (error) {
            signal.throwIfAborted()
            if (!batch || !(error instanceof HttpError)) throw error
            results.push({ name: choice.name, error: { code: error.code, message: error.message } })
          }
        }
        return { results, ...reviewed }
      }, {
        preview,
        async changed(snapshot) {
          if (previous === snapshot.revision || updates.revision(repo.id) !== previous) return
          const result = await snapshotCatalog(repo, snapshot, signal)
          signal.throwIfAborted()
          find(repo.id)
          if (updates.revision(repo.id) !== previous) return
          updates.remember(result)
          notify()
        },
      })
    })
  }
}
