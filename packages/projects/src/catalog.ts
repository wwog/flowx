import { randomUUID } from 'node:crypto'
import { HttpError } from '@flowx/server'
import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import type { Connection } from '@flowx/apps'
import type { AppIssueSummary, AppProject, ProjectConnector } from './index.ts'

export type CatalogFilter = { search?: string; type?: string; kind?: string; limit?: number; offset?: number }
type Scope = { owner: string; site: string; project: string }
type Source = Scope & { grant: Connection; api: ProjectConnector; current: () => boolean }
type Stamp = { checked: number; synced: number; reconciled: number; watermark: number; warning: string }
const minute = 60_000

function modified(item: AppIssueSummary) {
  const time = Date.parse(item.updated || '')
  return Number.isFinite(time) ? time : 0
}

// The catalog contains display fields only. Grants and live detail reads stay in Apps.
export function projectCatalog(dataDir: string) {
  const db = openFlowxDatabase(dataDir)
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_catalog (
      owner TEXT, site TEXT, project TEXT, kind TEXT, id TEXT,
      modified INTEGER NOT NULL, payload TEXT NOT NULL, search TEXT NOT NULL, seen TEXT NOT NULL,
      PRIMARY KEY(owner, site, project, kind, id)
    );
    CREATE INDEX IF NOT EXISTS app_catalog_order ON app_catalog(owner, site, project, modified DESC, id);
    CREATE TABLE IF NOT EXISTS app_catalog_sync (
      owner TEXT, site TEXT, project TEXT, kind TEXT,
      checked INTEGER, synced INTEGER, reconciled INTEGER, watermark INTEGER, warning TEXT,
      PRIMARY KEY(owner, site, project, kind)
    );
  `)
  const running = new Map<string, { source: Source; full: boolean; done: Promise<number> }>()
  const scope = 'owner=? AND site=? AND project=?'
  const stream = scope + ' AND kind=?'
  const stamp = db.prepare('SELECT * FROM app_catalog_sync WHERE ' + stream)
  const record = db.prepare('INSERT OR REPLACE INTO app_catalog_sync VALUES (?,?,?,?,?,?,?,?,?)')
  const upsert = db.prepare(`INSERT INTO app_catalog VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(owner,site,project,kind,id) DO UPDATE SET modified=excluded.modified,
      payload=excluded.payload, search=excluded.search, seen=excluded.seen
    WHERE app_catalog.payload<>excluded.payload OR app_catalog.seen<>excluded.seen`)
  const remove = db.prepare('DELETE FROM app_catalog WHERE ' + stream + ' AND seen<>?')
  const keys = (s: Scope) => [s.owner, s.site, s.project]
  const key = (s: Scope) => JSON.stringify(keys(s))

  function clear(owner: string, project?: Scope) {
    for (const [id, job] of running) {
      if (job.source.owner === owner && (!project || (project.project ? id === key(project) : job.source.site === project.site))) {
        running.delete(id)
      }
    }
    for (const table of ['app_catalog', 'app_catalog_sync']) {
      if (project?.project) db.prepare('DELETE FROM ' + table + ' WHERE ' + scope).run(...keys(project))
      else if (project) db.prepare('DELETE FROM ' + table + ' WHERE owner=? AND site=?').run(owner, project.site)
      else db.prepare('DELETE FROM ' + table + ' WHERE owner=?').run(owner)
    }
  }

  function storeProjects(s: Scope, projects: AppProject[]) {
    const ids = new Set(projects.map(row => row.key))
    const existing = db.prepare('SELECT id FROM app_catalog WHERE ' + scope).all(...keys(s))
    for (const { id } of existing) {
      if (!ids.has(String(id))) {
        clear(s.owner, { ...s, project: String(id) })
        db.prepare('DELETE FROM app_catalog WHERE ' + scope + ' AND id=?').run(...keys(s), id)
      }
    }
    for (const { site, key, name } of projects) {
      if (site !== s.site || !key) throw new Error('Project outside catalog')
      upsert.run(...keys(s), '', key, 0, JSON.stringify({ site, key, name }), [key, name].join(' ').toLowerCase(), '')
    }
  }

  function storeIssue(s: Scope, kind: string, item: AppIssueSummary, seen: string) {
    const { id, title, status, assignee, type, updated, statusKey } = item
    const summary = { id, title, status, assignee, type, updated, statusKey, kind }
    upsert.run(...keys(s), kind, id, modified(item), JSON.stringify(summary),
      [id, title, status, assignee, type].join(' ').toLowerCase(), seen)
  }

  async function sync(s: Source, full: boolean) {
    const id = key(s)
    let successes = 0
    const active = () => running.get(id)?.source === s && s.current()
    const streams = s.project && s.api.streams ? Object.entries(s.api.streams) : [['', s.project ? '事项' : '项目']]
    try {
      if (!active()) return 0
      const project = s.project ? await s.api.resolve(s.grant, s.site, s.project) : null
      if (!active()) return 0
      if (project && (project.site !== s.site || project.key !== s.project)) throw new Error('Project mismatch')
      await Promise.all(streams.map(async ([kind, label]) => {
        const args = [...keys(s), kind]
        const prior = stamp.get(...args) as Stamp | undefined
        const reconcile = !project || full || !prior?.reconciled
        const seen = reconcile ? randomUUID() : ''
        let watermark = reconcile ? 0 : prior!.watermark
        try {
          if (!project) {
            const projects = await s.api.list(s.grant, s.site)
            if (!active()) return
            withTransaction(db, () => storeProjects(s, projects))
          } else {
            // Each source has its own high-water mark. Overlap the boundary for
            // timestamp ties and delayed search indexing. Never advance on error.
            let cursor = ''
            const visited = new Set<string>()
            do {
              if (visited.has(cursor) || visited.size >= 2000) throw new Error('Pagination did not finish')
              visited.add(cursor)
              const page = await s.api.issues!(s.grant, project, cursor, kind, 100)
              if (!active()) return
              withTransaction(db, () => {
                for (const item of page.items) {
                  storeIssue(s, kind, item, seen)
                  watermark = Math.max(watermark, modified(item))
                }
              })
              const last = page.items.at(-1)
              if (!reconcile && last && modified(last) && modified(last) < prior!.watermark - 5 * minute) break
              cursor = page.next || ''
            } while (cursor)
          }
          const now = Date.now()
          withTransaction(db, () => {
            if (reconcile && project) remove.run(...args, seen)
            record.run(...args, now, now, reconcile ? now : prior!.reconciled, watermark, '')
          })
          successes++
        } catch (error) {
          if (!active()) return
          const denied = error instanceof HttpError && error.code === 'APP_ACCESS_DENIED'
          if (denied && !project) clear(s.owner, s)
          else if (denied) db.prepare('DELETE FROM app_catalog WHERE ' + stream).run(...args)
          record.run(...args, Date.now(), denied ? 0 : prior?.synced || 0, denied ? 0 : prior?.reconciled || 0,
            denied ? 0 : prior?.watermark || 0, label + (denied ? '无读取权限' : '同步失败'))
        }
      }))
    } catch (error) {
      if (!active()) return 0
      const denied = error instanceof HttpError && error.code === 'APP_ACCESS_DENIED'
      if (denied) clear(s.owner, s)
      for (const [kind] of streams) {
        const args = [...keys(s), kind]
        const prior = stamp.get(...args) as Stamp | undefined
        record.run(...args, Date.now(), prior?.synced || 0, prior?.reconciled || 0, prior?.watermark || 0,
          denied ? '项目无读取权限' : '无法核实项目，请检查连接和项目权限')
      }
    } finally {
      if (running.get(id)?.source === s) running.delete(id)
    }
    return successes
  }

  return {
    clear,
    start(source: Source, full: boolean) {
      const id = key(source)
      const existing = running.get(id)
      if (existing) {
        if (full && !existing.full) throw new HttpError(409, 'SYNC_BUSY', '正在增量同步，请稍后再完整同步')
        return existing.done
      }
      const done = Promise.resolve().then(() => sync(source, full))
      running.set(id, { source, full, done })
      return done
    },
    update(s: Scope, item: AppIssueSummary) {
      const kind = item.kind || ''
      const row = db.prepare('SELECT seen FROM app_catalog WHERE ' + stream + ' AND id=?')
        .get(...keys(s), kind, item.id)
      if (row) storeIssue(s, kind, item, String(row.seen))
    },
    cancel(owner: string) {
      for (const [id, job] of running) if (job.source.owner === owner) running.delete(id)
    },
    read(s: Scope, { search = '', limit = 30, offset = 0, type = '', kind = '' }: CatalogFilter = {}) {
      const args = keys(s)
      const id = key(s)
      const stamps = db.prepare('SELECT * FROM app_catalog_sync WHERE ' + scope).all(...args) as Stamp[]
      const types = s.project ? db.prepare(`SELECT DISTINCT json_extract(payload,'$.type') AS type
        FROM app_catalog WHERE ` + scope + ' ORDER BY type').all(...args).map(row => row.type).filter(Boolean) : []
      const where = scope + ' AND instr(search, ?) > 0' + (type ? " AND json_extract(payload,'$.type')=?" : '') + (kind ? ' AND kind=?' : '')
      const params = [...args, search.toLowerCase(), ...(type ? [type] : []), ...(kind ? [kind] : [])]
      const total = db.prepare('SELECT count(*) AS count FROM app_catalog WHERE ' + where).get(...params)!.count
      const rows = db.prepare('SELECT payload FROM app_catalog WHERE ' + where +
        ' ORDER BY modified DESC, id, kind LIMIT ? OFFSET ?').all(...params, limit, offset)
      return {
        items: rows.map(row => JSON.parse(String(row.payload))), total: Number(total), types, syncing: running.has(id),
        syncedAt: Math.max(0, ...stamps.map(row => row.synced)),
        warnings: [...new Set(stamps.map(row => row.warning).filter(Boolean))],
      }
    },
  }
}
