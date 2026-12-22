import type { Context } from '@flowx/kernel'
import type { JournalEvent, NewJournalEvent, RecentRun, RunStore } from '@flowx/runtime'
import {
  nowIso,
  openFlowxDatabase,
  withTransaction,
  type FlowxDatabase,
} from '@flowx/sqlite'

export class SqliteRunStore implements RunStore {
  private readonly db: FlowxDatabase

  constructor(db: FlowxDatabase) {
    this.db = db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      )
    `)
    this.db.exec('CREATE INDEX IF NOT EXISTS run_events_type ON run_events (run_id, type)')
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS run_starts_by_time ON run_events(ts) WHERE type='run/created';
      CREATE INDEX IF NOT EXISTS run_starts_by_workflow ON run_events(json_extract(data,'$.definitionId'),ts)
        WHERE type='run/created';
    `)
  }

  recentRuns(limit: number, definitionId?: string): RecentRun[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Invalid run window')
    // A single driver only leaves a wait via wait/resolved or cancellation.
    // A retry timer or interruption is also represented by the tail event.
    // The tail of a valid journal therefore determines its current status.
    const sql = `SELECT run_id, ts, CASE WHEN json_type(data,'$.definitionId')='text'
        THEN substr(json_extract(data,'$.definitionId'),1,128) END AS workflow
      FROM run_events WHERE type='run/created'
      ${definitionId === undefined ? '' : "AND json_extract(data,'$.definitionId')=?"}
      ORDER BY ts DESC, rowid DESC LIMIT ?`
    const rows = this.db.prepare(sql).all(...(definitionId === undefined ? [limit] : [definitionId, limit]))
    const tail = this.db.prepare('SELECT type, ts FROM run_events WHERE run_id=? ORDER BY seq DESC LIMIT 1')
    const statuses: Record<string, RecentRun['status']> = {
      'run/completed': 'completed', 'run/failed': 'failed', 'run/cancelled': 'cancelled',
      'run/interrupted': 'interrupted', 'step/waiting': 'waiting',
      'run/retry-scheduled': 'retry_wait',
    }
    return rows.map(row => {
      const last = tail.get(row.run_id)!
      return {
        runId: String(row.run_id),
        definitionId: row.workflow === null ? null : String(row.workflow),
        status: statuses[String(last.type)] ?? 'running',
        createdAt: String(row.ts), updatedAt: String(last.ts),
      }
    })
  }

  append(runId: string, events: NewJournalEvent[]): JournalEvent[] {
    if (events.length === 0) return []
    return withTransaction(this.db, () => {
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM run_events WHERE run_id = ?')
        .get(runId) as { seq?: number } | undefined
      let seq = Number(maxRow?.seq ?? 0)
      const insert = this.db.prepare(
        'INSERT INTO run_events (run_id, seq, ts, type, data) VALUES (?, ?, ?, ?, ?)',
      )
      const appended: JournalEvent[] = []
      for (const event of events) {
        seq += 1
        const ts = nowIso()
        const serialized = JSON.stringify(event.data)
        insert.run(runId, seq, ts, event.type, serialized)
        appended.push({ runId, seq, ts, type: event.type, data: event.data })
      }
      return appended
    })
  }

  read(runId: string): JournalEvent[] {
    const rows = this.db
      .prepare('SELECT seq, ts, type, data FROM run_events WHERE run_id = ? ORDER BY seq')
      .all(runId) as Array<{ seq: number; ts: string; type: string; data: string }>
    return rows.map((row) => ({
      runId,
      seq: Number(row.seq),
      ts: String(row.ts),
      type: String(row.type),
      data: JSON.parse(String(row.data)) as Record<string, unknown>,
    }))
  }

  listRunIds(): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT run_id FROM run_events ORDER BY run_id')
      .all() as Array<{ run_id: string }>
    return rows.map((row) => String(row.run_id))
  }
}

export interface RunStorePluginConfig {
  dataDir: string
}

export const inject: string[] = []

export function apply(ctx: Context, config: unknown): void {
  const dataDir = (config as Partial<RunStorePluginConfig> | undefined)?.dataDir
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new Error('flowx-run-store-sqlite requires config.dataDir')
  }
  const db = openFlowxDatabase(dataDir)
  ctx.provide('runStore', new SqliteRunStore(db))
}
