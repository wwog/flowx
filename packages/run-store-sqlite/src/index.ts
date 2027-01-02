import { statusFromTail, triggerKind, triggerSummary } from '@flowx/runtime'
import type { Context } from '@flowx/kernel'
import type { JournalEvent, NewJournalEvent, RecentRun, RunPageQuery, RunStore, RunSummary } from '@flowx/runtime'
import {
  nowIso,
  openFlowxDatabase,
  withTransaction,
  type FlowxDatabase,
} from '@flowx/sqlite'

// Both projections seek the tail for status without decoding any step payloads.
function runWindow(definitionId?: string) {
  return `FROM run_events first JOIN run_events last ON last.run_id=first.run_id
    AND last.rowid=(SELECT rowid FROM run_events WHERE run_id=first.run_id ORDER BY seq DESC LIMIT 1)
    WHERE first.type='run/created'
    ${definitionId === undefined ? '' : "AND json_extract(first.data,'$.definitionId')=?"}`
}

const terminal = "type IN ('run/completed','run/cancelled','run/failed')"
const sourceSql = `CASE WHEN json_type(first.data, '$.trigger') = 'object' THEN
  coalesce(json_extract(first.data, '$.triggerSummary'), json_extract(first.data, '$.trigger'))
END`

export class SqliteRunStore implements RunStore {
  private readonly db: FlowxDatabase
  private readonly readEvents: ReturnType<FlowxDatabase['prepare']>
  private readonly insertNext: ReturnType<FlowxDatabase['prepare']>

  constructor(db: FlowxDatabase) {
    this.db = db
    // Preserve JS case folding and trigger classification for external run IDs and plugins.
    db.function('flowx_lower', value => String(value).toLowerCase())
    db.function('flowx_status', type => statusFromTail(String(type)))
    db.function('flowx_trigger', value => triggerKind(value && JSON.parse(String(value))))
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
      CREATE INDEX IF NOT EXISTS run_starts_by_instance
        ON run_events(json_extract(data,'$.workflowInstanceId'),json_extract(data,'$.definitionId'),run_id)
        WHERE type='run/created';
      CREATE INDEX IF NOT EXISTS run_ends ON run_events(run_id) WHERE ${terminal};
      CREATE INDEX IF NOT EXISTS run_wait_ids ON run_events(json_extract(data,'$.waitId'))
        WHERE type='step/waiting';
    `)
    this.readEvents = db.prepare('SELECT seq, ts, type, data FROM run_events WHERE run_id = ? ORDER BY seq')
    this.insertNext = db.prepare(`
      INSERT INTO run_events (run_id, seq, ts, type, data)
      SELECT ?, ?, ?, ?, ?
      WHERE (SELECT COALESCE(MAX(seq), 0) FROM run_events WHERE run_id = ?) = ?
    `)
  }

  appendIfSeq(runId: string, expectedSeq: number, event: NewJournalEvent): JournalEvent | undefined {
    const seq = expectedSeq + 1
    const ts = nowIso()
    const result = this.insertNext.run(runId, seq, ts, event.type, JSON.stringify(event.data), runId, expectedSeq)
    if (!result.changes) return undefined
    return { runId, seq, ts, type: event.type, data: event.data }
  }

  append(runId: string, events: NewJournalEvent[]): JournalEvent[] {
    if (!events.length) return []
    return withTransaction(this.db, () => {
      const tail = this.db.prepare('SELECT MAX(seq) AS seq FROM run_events WHERE run_id=?').get(runId)
      let seq = Number(tail?.seq ?? 0)
      const insert = this.db.prepare('INSERT INTO run_events (run_id, seq, ts, type, data) VALUES (?, ?, ?, ?, ?)')
      return events.map(({ type, data }) => {
        const ts = nowIso()
        insert.run(runId, ++seq, ts, type, JSON.stringify(data))
        return { runId, seq, ts, type, data }
      })
    })
  }

  findWaitRun(waitId: string): string | undefined {
    const row = this.db.prepare(`SELECT run_id FROM run_events
      WHERE type='step/waiting' AND json_extract(data,'$.waitId')=? LIMIT 1`).get(waitId)
    if (row) return String(row.run_id)
  }

  listSummaries(definitionId?: string, unfinishedOnly = false): RunSummary[] {
    // The partial index has one entry per finished run, independent of step count.
    const where = unfinishedOnly ? ` AND NOT EXISTS (SELECT 1 FROM run_events done INDEXED BY run_ends
      WHERE done.run_id=first.run_id AND ${terminal})` : ''
    return this.summaries(runWindow(definitionId) + where, definitionId === undefined ? [] : [definitionId])
  }

  summaryPage({ definitionId, instanceId, status, trigger, search, offset, limit }: RunPageQuery) {
    let from = runWindow(definitionId)
    const args = definitionId === undefined ? [] : [definitionId]
    if (instanceId !== undefined) {
      from += " AND json_extract(first.data,'$.workflowInstanceId')=?"
      args.push(instanceId)
    }
    if (status !== undefined) {
      from += ' AND flowx_status(last.type)=?'
      args.push(status)
    }
    if (search) {
      from += ' AND instr(flowx_lower(first.run_id),?)>0'
      args.push(search)
    }
    if (trigger) {
      from += ` AND flowx_trigger(${sourceSql})=?`
      args.push(trigger)
    }
    // Normally only the requested IDs and two neighbours need sorting. If a
    // timestamp crosses the page boundary, include the entire group before
    // applying JS localeCompare (SQLite's binary order differs for custom IDs).
    let skip = offset ? 1 : 0
    let keys = this.db.prepare(`SELECT first.run_id AS id, last.ts, count(*) OVER () AS total
      ${from} ORDER BY last.ts DESC LIMIT ? OFFSET ?`).all(...args, limit + skip + 1, offset - skip)
    if (keys.length <= skip) {
      const total = keys[0]?.total ?? this.db.prepare('SELECT count(*) AS total ' + from).get(...args)!.total
      return { runs: [], total: Number(total) }
    }
    const total = Number(keys[0]!.total)
    const end = skip + limit
    if ((skip && keys[0]!.ts === keys[1]!.ts) || (keys.length > end && keys[end - 1]!.ts === keys[end]!.ts)) {
      keys = this.db.prepare(`SELECT * FROM (
        SELECT first.run_id AS id, last.ts, rank() OVER by_time - 1 AS start,
          count(*) OVER by_time AS end
        ${from} WINDOW by_time AS (ORDER BY last.ts DESC)
      ) WHERE start < ? AND end > ? ORDER BY ts DESC`).all(...args, offset + limit, offset)
      skip = offset - Number(keys[0]!.start)
    } else {
      keys = keys.slice(skip, end)
      skip = 0
    }
    const ids = keys.sort((a, b) => String(b.ts).localeCompare(String(a.ts)) || String(a.id).localeCompare(String(b.id)))
      .slice(skip, skip + limit).map(row => String(row.id))
    const runs = this.summaries(runWindow() + ' AND first.run_id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)])
    const byId = new Map(runs.map(run => [run.runId, run]))
    return { runs: ids.map(id => byId.get(id)!), total }
  }

  private summaries(from: string, args: string[]): RunSummary[] {
    // The single in-flight call advances callIndex without gaps. Seek the
    // last step instead of counting attempts or loading the full journal.
    const rows = this.db.prepare(`
      SELECT first.run_id, first.ts AS created, last.ts AS updated, last.type,
        json_extract(first.data, '$.definitionId') AS workflow,
        json_extract(first.data, '$.workflowInstanceId') AS instance,
        json_extract(first.data, '$.revision') AS revision,
        json_extract(first.data, '$.target') AS target,
        ${sourceSql} AS source,
        (SELECT json_extract(step.data, '$.callIndex') FROM run_events step
          WHERE step.run_id=first.run_id AND step.type GLOB 'step/*'
          ORDER BY step.seq DESC LIMIT 1) AS calls
      ${from}
    `).all(...args)
    return rows.map(row => {
      const source = row.source && JSON.parse(String(row.source))
      return {
        runId: String(row.run_id), definitionId: String(row.workflow), revision: String(row.revision),
        workflowInstanceId: String(row.instance ?? ''),
        status: statusFromTail(String(row.type)), callCount: Number(row.calls ?? 0),
        createdAt: String(row.created), updatedAt: String(row.updated), trigger: triggerSummary(source),
        ...(row.target ? { target: JSON.parse(String(row.target)) } : {}),
      }
    })
  }

  recentRuns(limit: number, definitionId?: string): RecentRun[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Invalid run window')
    const rows = this.db.prepare(`
      SELECT first.run_id, first.ts AS created, last.ts AS updated, last.type,
        CASE WHEN json_type(first.data,'$.definitionId')='text'
          THEN substr(json_extract(first.data,'$.definitionId'),1,128) END AS workflow
      ${runWindow(definitionId)}
      ORDER BY first.ts DESC, first.rowid DESC LIMIT ?
    `).all(...(definitionId === undefined ? [limit] : [definitionId, limit]))
    return rows.map(row => ({
      runId: String(row.run_id),
      definitionId: row.workflow === null ? null : String(row.workflow),
      status: statusFromTail(String(row.type)),
      createdAt: String(row.created), updatedAt: String(row.updated),
    }))
  }

  read(runId: string): JournalEvent[] {
    const rows = this.readEvents.all(runId) as Array<{ seq: number; ts: string; type: string; data: string }>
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
