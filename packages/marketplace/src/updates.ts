import { isNewer } from '@flowx/plugin-manager'
import type { Listing, Repository } from './catalog.ts'
import { withRepository, type Snapshot } from './repository.ts'

type Index = Pick<Snapshot, 'revision' | 'source' | 'plugins'>
type Candidate = Pick<Listing, 'name' | 'title' | 'description'> & { version: string }
type Update = Candidate & Pick<Index, 'revision' | 'source'> & { repository: Repository; updateFrom: string }

// A later manual refresh or removal takes precedence over an outstanding background read.
export class MarketUpdates {
  private readonly indexes = new Map<string, {
    revision: string; source: Index['source']; entries: Map<string, Candidate>
  }>()
  private readonly pending = new Map<string, AbortController>()
  private readonly failed = new Set<string>()
  private readonly notify: () => void

  constructor(notify: () => void) {
    this.notify = notify
  }

  remember(id: string, { revision, source, plugins }: Index) {
    this.pending.get(id)?.abort()
    this.pending.delete(id)
    this.failed.delete(id)
    const entries = new Map<string, Candidate>()
    for (const { name, version, title, description } of plugins) {
      if (version) entries.set(name, { name, version, title, description })
    }
    this.indexes.set(id, { revision, source, entries })
    this.notify()
  }

  remove(id: string) {
    this.pending.get(id)?.abort()
    this.pending.delete(id)
    this.failed.delete(id)
    this.indexes.delete(id)
    this.notify()
  }

  summary(installed: Map<string, string>, repos: Repository[]) {
    const newest = new Map<string, Update>()
    const repositories: Record<string, number> = {}
    // Ties follow configured order, regardless of which request finished first.
    for (const repository of repos) {
      const index = this.indexes.get(repository.id)
      if (!index) continue
      let count = 0
      for (const [name, updateFrom] of installed) {
        const item = index.entries.get(name)
        if (!item || !isNewer(item.version, updateFrom)) continue
        count++
        const best = newest.get(name)
        if (!best || isNewer(item.version, best.version)) {
          newest.set(name, { ...item, updateFrom, repository, revision: index.revision, source: index.source })
        }
      }
      if (count) repositories[repository.id] = count
    }
    const plugins = [...newest.values()].sort((a, b) => a.name.localeCompare(b.name))
    return { count: plugins.length, repositories, plugins, checking: this.pending.size > 0, failed: [...this.failed] }
  }

  async check(repos: Repository[], configDir: string, signal: AbortSignal) {
    if (this.pending.size) return
    const queue = repos.values()
    for (const repo of repos) this.pending.set(repo.id, new AbortController())
    this.notify()
    const worker = async () => {
      for (const repo of queue) {
        if (signal.aborted) return
        const controller = this.pending.get(repo.id)
        if (!controller) continue
        const request = AbortSignal.any([signal, controller.signal])
        try {
          const index = await withRepository(repo, configDir, request, undefined,
            async ({ revision, source, plugins }) => ({ revision, source, plugins }))
          if (!request.aborted) this.remember(repo.id, index)
        } catch {
          if (request.aborted) continue
          this.pending.delete(repo.id)
          this.indexes.delete(repo.id)
          this.failed.add(repo.id)
          this.notify()
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, repos.length) }, worker))
  }
}
