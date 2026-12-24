import type { PluginStorage } from '@flowx/kernel'
import { isNewer } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import type { Listing, Repository } from './catalog.ts'
import type { Catalog } from './repository.ts'

type Candidate = Pick<Listing, 'name' | 'title' | 'description' | 'types'> & { version: string }
type Update = Candidate & Pick<Catalog, 'revision' | 'source' | 'repository'> & { updateFrom: string }
type ReadCatalog = (repo: Repository, signal: AbortSignal, previous?: Catalog) => Promise<Catalog>

export class MarketUpdates {
  private readonly indexes = new Map<string, {
    revision: string; source: Catalog['source']; entries: Map<string, Candidate>
  }>()
  private readonly pending = new Map<string, { controller: AbortController; done: PromiseWithResolvers<void> }>()
  private readonly queue: Repository[] = []
  private workers = 0
  private readonly failed = new Set<string>()
  private readonly storage: PluginStorage
  private readonly read: ReadCatalog
  private readonly notify: () => void

  constructor(storage: PluginStorage, read: ReadCatalog, notify: () => void) {
    this.storage = storage
    this.read = read
    this.notify = notify
  }

  private cached(id: string) {
    return this.storage.get('catalog:' + id) as Catalog | undefined
  }

  // Only a cold read waits for Git. Closing a view never cancels the host's refresh.
  async getCatalog(id: string) {
    const cached = this.cached(id)
    if (cached) return cached
    await this.pending.get(id)?.done.promise
    const result = this.cached(id)
    if (!result) throw new HttpError(503, 'MARKET_UNAVAILABLE', '无法读取市场索引，请刷新重试')
    return result
  }

  // Keep thumbnails in SQLite and only retain the fields needed by the badges.
  private index({ repository, revision, source, plugins }: Catalog) {
    const entries = new Map<string, Candidate>()
    for (const { name, version, title, description, types } of plugins) {
      if (version) entries.set(name, { name, version, title, description, types })
    }
    this.indexes.set(repository.id, { revision, source, entries })
  }

  private restore(id: string) {
    const cached = this.cached(id)
    if (cached && !this.indexes.has(id)) this.index(cached)
    return cached
  }

  revision(id: string) {
    return this.indexes.get(id)?.revision
  }

  remember(result: Catalog) {
    const id = result.repository.id
    this.storage.set('catalog:' + id, result)
    this.index(result)
    this.failed.delete(id)
  }

  remove(id: string) {
    this.storage.delete('catalog:' + id)
    const job = this.pending.get(id)
    job?.controller.abort()
    job?.done.resolve()
    this.pending.delete(id)
    this.failed.delete(id)
    this.indexes.delete(id)
  }

  summary(installed: Map<string, string>, repos: Repository[]) {
    const newest = new Map<string, Update>()
    const repositories: Record<string, number> = {}
    // Ties follow configured order, regardless of which request finished first.
    const catalogs = repos.map(repository => {
      // A repository can still be queued behind the first three reads.
      if (!this.indexes.has(repository.id)) this.restore(repository.id)
      const index = this.indexes.get(repository.id)
      const updateFrom: Record<string, string> = {}
      const state = { repository, revision: index?.revision, checking: this.pending.has(repository.id), updateFrom }
      if (!index) return state
      let count = 0
      for (const [name, current] of installed) {
        const item = index.entries.get(name)
        if (!item || !isNewer(item.version, current)) continue
        updateFrom[name] = current
        count++
        const best = newest.get(name)
        if (!best || isNewer(item.version, best.version)) {
          newest.set(name, { ...item, updateFrom: current, repository, revision: index.revision, source: index.source })
        }
      }
      if (count) repositories[repository.id] = count
      return state
    })
    const plugins = [...newest.values()].sort((a, b) => a.name.localeCompare(b.name))
    return { count: plugins.length, repositories, plugins, catalogs, checking: this.pending.size > 0, failed: [...this.failed] }
  }

  check(repos: Repository[], signal: AbortSignal) {
    if (signal.aborted || (repos.length > 1 && this.pending.size)) return
    const queued = this.queue.length
    for (const repo of repos) {
      if (this.pending.has(repo.id)) continue
      this.pending.set(repo.id, { controller: new AbortController(), done: Promise.withResolvers<void>() })
      this.queue.push(repo)
    }
    if (this.queue.length === queued) return
    this.notify()
    while (this.workers < 3 && this.queue.length) void this.worker(signal)
  }

  private async worker(signal: AbortSignal) {
    this.workers++
    try {
      while (this.queue.length) {
        const repo = this.queue.shift()!
        const job = this.pending.get(repo.id)
        if (!job) continue
        const request = AbortSignal.any([signal, job.controller.signal])
        let previous: Catalog | undefined
        try {
          request.throwIfAborted()
          previous = this.restore(repo.id)
          const result = await this.read(repo, request, previous)
          // A concurrent preview may already have saved a newer snapshot.
          if (request.aborted || this.revision(repo.id) !== previous?.revision) continue
          if (result === previous) this.failed.delete(repo.id)
          else this.remember(result)
        } catch {
          if (!request.aborted && this.revision(repo.id) === previous?.revision) this.failed.add(repo.id)
        } finally {
          this.pending.delete(repo.id)
          job.done.resolve()
          if (!request.aborted) this.notify()
        }
      }
    } finally {
      this.workers--
    }
  }
}
