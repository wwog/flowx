import { toUSVString } from 'node:util'
import { safeText } from '@flowx/discovery/privacy'
import { HttpError } from '@flowx/server'
import type { FlowxDatabase } from '@flowx/sqlite'
import type { Goal } from './goals.ts'
import type { Turn } from './store.ts'
import type { Request } from './channel-dialog.ts'
import { channelNote } from './channel-progress.ts'

interface Origin {
  chat: string
  source: string | null
  watch?: string | null
  title: string
  project: string
}

export interface DispatchSource extends Origin {
  routes: string[]
  local: boolean
  previous?: string
  goal?: string
  goalRevision?: string
  stage?: Goal['phase']
}

export interface DispatchReport extends Origin {
  approved?: number
  goal?: string | null
  stage?: Goal['phase'] | null
  /** The first target turn identifies the task. Answers can advance its current turn. */
  turn: string
  current: string
  target: string
  afterTurn: string | null
  status: string
  updated: number
  summary: string
  delivery: 'sent' | 'sending' | 'pending' | 'skipped' | 'uncertain' | null
  finished: number
  request?: Request
}

export interface Delegation {
  source: DispatchSource
  change(report: DispatchReport): void
}

function result(last?: Turn['items'][number]) {
  if (last?.type !== 'message' || last.questions?.length || last.phase === 'commentary') return ''
  const text = safeText(last.text).trim()
  return text.length <= 600 ? text : toUSVString(text.slice(0, 599)) + '…'
}

// Keep one receipt across continuations. The target's immutable turn snapshots
// own the actual questions and answers. Only binding IDs are kept for routing.
export function dispatchStore(db: FlowxDatabase, touch: (chat: string, time: number) => void) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_dispatches (
    turn TEXT PRIMARY KEY REFERENCES agent_turns(id), current TEXT NOT NULL UNIQUE REFERENCES agent_turns(id),
    chat TEXT NOT NULL REFERENCES agent_channels(chat), source TEXT REFERENCES agent_turns(id), watch TEXT,
    title TEXT NOT NULL, project TEXT NOT NULL, after_turn TEXT REFERENCES agent_turns(id),
    updated INTEGER NOT NULL, summary TEXT NOT NULL DEFAULT '', delivery TEXT,
    status TEXT NOT NULL DEFAULT 'running', routes TEXT NOT NULL, local INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_goal_turns (
    turn TEXT PRIMARY KEY REFERENCES agent_dispatches(turn), goal TEXT NOT NULL REFERENCES agent_goals(id), stage TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_dispatch_approvals (
    turn TEXT PRIMARY KEY REFERENCES agent_dispatches(turn), count INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_dispatch_goal ON agent_goal_turns(goal);
  CREATE INDEX IF NOT EXISTS agent_dispatch_chat ON agent_dispatches(chat,updated);
  CREATE INDEX IF NOT EXISTS agent_dispatch_batch ON agent_dispatches(chat,source) WHERE source IS NOT NULL;
  CREATE INDEX IF NOT EXISTS agent_dispatch_open ON agent_dispatches(status) WHERE status IN ('running','asyncInput');
  CREATE INDEX IF NOT EXISTS agent_dispatch_unreported ON agent_dispatches(updated) WHERE delivery IS NULL AND routes<>'[]';
  CREATE INDEX IF NOT EXISTS agent_dispatch_sending ON agent_dispatches(delivery) WHERE delivery='sending';
  UPDATE agent_dispatches SET status='interrupted', delivery=CASE WHEN routes='[]' THEN 'skipped' END, updated=unixepoch('subsec')*1000
    WHERE status='running' AND EXISTS (SELECT 1 FROM agent_turns WHERE id=agent_dispatches.current AND status='interrupted');
  UPDATE agent_dispatches SET delivery='uncertain' WHERE delivery='sending';`)
  const columns = `SELECT d.turn,d.current,d.chat,d.source,d.watch,d.project,d.title,d.after_turn AS afterTurn,d.updated,
    g.goal,g.stage,(SELECT count FROM agent_dispatch_approvals WHERE turn=d.turn) AS approved,
    d.summary,d.delivery,d.status,d.status NOT IN ('running','asyncInput') AS finished,t.chat AS target
    FROM agent_dispatches d JOIN agent_turns t ON t.id=d.current LEFT JOIN agent_goal_turns g ON g.turn=d.turn`
  const byId = db.prepare(columns + ' WHERE d.current=?')
  function get(id: string) { return byId.get(id) as unknown as DispatchReport }
  function readSource(row: Record<string, unknown>) {
    const report = get(String(row.current))
    const { chat, source, title, project, watch } = report
    return { report, origin: { chat, source, title, project, watch, stage: report.stage ?? undefined,
      routes: JSON.parse(String(row.routes)) as string[], local: !!row.local } }
  }
  const counted = db.prepare(`SELECT SUM(a.count) AS total FROM agent_goal_turns g
    JOIN agent_dispatch_approvals a ON a.turn=g.turn WHERE g.goal=?`)
  return {
    get,
    goalApprovals(id: string) { return counted.get(id)?.total ?? undefined },
    approved(current: string) {
      db.prepare(`INSERT INTO agent_dispatch_approvals(turn,count)
        SELECT turn,1 FROM agent_dispatches WHERE current=? AND status='running' AND watch IS NULL
        ON CONFLICT(turn) DO UPDATE SET count=count+1`).run(current)
    },
    batch(chat: string, source: string) {
      return db.prepare(columns + ' WHERE d.chat=? AND d.source=? AND d.watch IS NULL AND g.goal IS NULL AND d.delivery IS NULL ORDER BY d.rowid')
        .all(chat, source) as unknown as DispatchReport[]
    },
    recent(chat: string, limit = 30) {
      return db.prepare(columns + ` WHERE d.chat=? AND d.turn IN (
        SELECT turn FROM agent_dispatches WHERE chat=? AND status IN ('running','asyncInput')
        UNION SELECT turn FROM (SELECT turn FROM agent_dispatches WHERE chat=? ORDER BY updated DESC,rowid DESC LIMIT ?)
      ) ORDER BY d.updated DESC,d.rowid DESC`).all(chat, chat, chat, limit) as unknown as DispatchReport[]
    },
    waiting() {
      return db.prepare("SELECT current,routes,local FROM agent_dispatches WHERE status='asyncInput' ORDER BY updated,rowid")
        .all().map(readSource)
    },
    unreported() {
      // A crash can land between committing the final turn and its parent
      // acknowledgement. Only recover results that never entered delivery.
      return db.prepare(`SELECT d.current,d.routes,d.local FROM agent_dispatches d
        WHERE d.updated>? AND d.delivery IS NULL AND d.routes<>'[]' AND d.status NOT IN ('running','asyncInput')
        AND NOT EXISTS (SELECT 1 FROM agent_goal_turns g WHERE g.turn=d.turn) ORDER BY d.updated,d.rowid`)
        .all(Date.now() - 86_400_000).map(readSource)
    },
    start({ chat, source, title, project, previous, routes, local, watch, goal, stage }: DispatchSource, id: string, at: number, status: 'running' | 'asyncInput' = 'running') {
      if (previous) {
        const changed = db.prepare(`UPDATE agent_dispatches SET current=?,updated=?,status='running',delivery=NULL
          WHERE chat=? AND source IS ? AND current=? AND status='asyncInput'
          AND (SELECT chat FROM agent_turns WHERE id=current)=(SELECT chat FROM agent_turns WHERE id=?)`)
          .run(id, at, chat, source, previous, id)
        if (!changed.changes) throw new HttpError(409, 'EXPIRED', '调度任务已变化，请检查最新提问')
        return
      }
      db.prepare(`INSERT INTO agent_dispatches(turn,current,chat,source,watch,title,project,after_turn,updated,routes,local,status)
        VALUES (?,?,?,?,?,?,?,(SELECT id FROM agent_turns WHERE chat=? ORDER BY rowid DESC LIMIT 1),?,?,?,?)`)
        .run(id, id, chat, source, watch ?? null, title, project, chat, at, JSON.stringify(routes), Number(local), status)
      if (goal) db.prepare('INSERT INTO agent_goal_turns(turn,goal,stage) VALUES (?,?,?)').run(id, goal, stage!)
    },
    finish(chat: string, turn: Turn, last?: Turn['items'][number]) {
      const at = Date.now()
      db.prepare(`UPDATE agent_dispatches SET summary=?,updated=?,status=?,
        after_turn=(SELECT id FROM agent_turns WHERE chat=? ORDER BY rowid DESC LIMIT 1)
        WHERE current=? AND status='running'`).run(result(last), at, last?.questions?.length ? 'asyncInput' : turn.status, chat, turn.id)
      touch(chat, at)
    },
    detach(current: string) {
      const row = get(current)
      if (row?.watch && !row.finished) {
        db.prepare('DELETE FROM agent_dispatches WHERE current=?').run(current)
        return row
      }
    },
    dismiss(current: string) {
      db.prepare("UPDATE agent_dispatches SET status='interrupted',updated=? WHERE current=? AND status='asyncInput'")
        .run(Date.now(), current)
      return get(current)
    },
    delivery(current: string, state: NonNullable<DispatchReport['delivery']>) {
      db.prepare('UPDATE agent_dispatches SET delivery=? WHERE current=?').run(state, current)
      return get(current)
    },
    children(chat: string) {
      return db.prepare(`SELECT t.chat AS target,d.chat FROM agent_dispatches d JOIN agent_turns t ON t.id=d.current
        WHERE d.chat=? AND d.watch IS NULL GROUP BY t.chat ORDER BY MIN(d.updated),MIN(d.rowid)`).all(chat)
    },
    list(chat: string, offset?: number) {
      const query = columns + ' WHERE d.chat=?'
      const rows = offset === undefined ? db.prepare(query + ' ORDER BY d.updated,d.rowid').all(chat)
        : db.prepare(query + ' ORDER BY d.updated DESC,d.rowid DESC LIMIT 11 OFFSET ?').all(chat, offset)
      return rows as unknown as DispatchReport[]
    },
  }
}

export function dispatchLabel(report: DispatchReport, english = false) {
  if (english) return (report.watch ? 'Watching · ' : 'Task · ') + (channelNote(report.title) || 'Chat') + ' · ' + report.turn.slice(0, 8)
  return (report.watch ? '关注 · ' : '调度 · ') + (channelNote(report.title) || '目标会话') + ' · ' + report.turn.slice(0, 8)
}

export function dispatchNotice(report: DispatchReport, english = false) {
  const label = dispatchLabel(report, english) + '\n'
  if (english) {
    switch (report.status) {
      case 'stalled': return label + 'Still running, with no new progress for 10 minutes.'
      case 'failed': return label + 'Failed. See Flowx for details.'
      case 'interrupted': return label + 'Interrupted. See Flowx for details.'
      case 'completed': return label + 'Completed. ' + (channelNote(report.summary) || 'See the result in Flowx.')
    }
  }
  switch (report.status) {
    case 'stalled': return label + '已超过 10 分钟没有新进展，任务仍在运行。'
    case 'failed': return label + '执行失败，请在 Flowx 查看详情。'
    case 'interrupted': return label + '已中断，请在 Flowx 查看详情。'
    case 'completed': return label + '已完成。' + (channelNote(report.summary) || '请在 Flowx 查看结果。')
  }
}

const statusNames = new Map(Object.entries({
  blocked: '目标阻塞', paused: '目标暂停', ready: '待执行', cancelled: '已取消', approval: '待审批', input: '待回答', asyncInput: '待回答', stalled: '暂无进展',
  failed: '失败', interrupted: '已中断', running: '运行中', queued: '排队中', completed: '已完成', idle: '空闲',
}))

// Only a small, transport-safe digest. Never read raw errors or tool transcripts.
export function digest(rows: { title: string; project: string; status: string; summary?: string }[], sessions = false) {
  const counts: Record<string, number> = {}
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const label = statusNames.get(row.status) ?? '未知'
    counts[row.status] = (counts[row.status] ?? 0) + 1
    const group = groups.get(label) ?? []
    if (group.length < 10) {
      const result = row.status === 'completed' && row.summary && channelNote(row.summary)
      group.push([channelNote(row.project), channelNote(row.title) || '目标会话', label, result]
        .filter(Boolean).map(s => toUSVString(String(s).slice(0, 80))).join(' · '))
    }
    groups.set(label, group)
  }
  const totals = new Map<string, number>()
  for (const [status, count] of Object.entries(counts)) {
    const label = statusNames.get(status) ?? '未知'
    totals.set(label, (totals.get(label) ?? 0) + count)
  }
  const labels = [...new Set([...statusNames.values(), '未知'])].filter(label => totals.has(label))
  const lines = labels.flatMap(label => groups.get(label)!).slice(0, 10)
  const heading = (sessions ? '会话进展' : '任务汇总') + ' · ' + rows.length + ' 项'
  if (rows.length > lines.length) lines.push('其余 ' + (rows.length - lines.length) + ' 项请在 Flowx 查看')
  const text = [heading, labels.map(label => label + ' ' + totals.get(label)).join(' · '), ...lines].filter(Boolean).join('\n')
  return { counts, total: rows.length, text }
}
