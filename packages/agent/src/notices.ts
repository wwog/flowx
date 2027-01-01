import { withTransaction, type FlowxDatabase } from '@flowx/sqlite'
import { sendWithDeadline } from './channel-dialog.ts'
import type { Destination } from './watches.ts'
import type { AgentChannel } from './provider.ts'

interface Notice {
  id: string
  route: string
  chat: string
  local: number
  text: string
  attempts: number
  state: 'pending' | 'sending' | 'remind'
  goal?: string
  watch?: string
  turns: string
}

// No task, approval, credentials or executable input is replayed here. An
// interrupted external send can only produce a reminder to check Flowx.
export function noticeStore(db: FlowxDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_notices (
    id TEXT NOT NULL, route TEXT NOT NULL, chat TEXT NOT NULL, local INTEGER NOT NULL,
    text TEXT NOT NULL, turns TEXT NOT NULL, goal TEXT, watch TEXT, state TEXT NOT NULL,
    attempts INTEGER NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL,
    PRIMARY KEY(id,route)
  );
  CREATE INDEX IF NOT EXISTS agent_notices_due ON agent_notices(due);
  CREATE INDEX IF NOT EXISTS agent_notices_expiry ON agent_notices(expires);
  UPDATE agent_dispatches SET delivery='uncertain' WHERE current IN (
    SELECT value FROM agent_notices n,json_each(n.turns) WHERE n.state='sending'
  );
  UPDATE agent_notices SET state='remind',text='' WHERE state='sending';`)
  const remove = db.prepare('DELETE FROM agent_notices WHERE id=? AND route=?')
  const pending = db.prepare('SELECT state FROM agent_notices WHERE id=? ORDER BY attempts DESC LIMIT 1')
  const insert = db.prepare(`INSERT OR IGNORE INTO agent_notices
    (id,route,chat,local,text,turns,goal,watch,state,attempts,due,expires) VALUES (?,?,?,?,?,?,?,?,'pending',0,0,?)`)
  const mark = db.prepare(`UPDATE agent_dispatches SET delivery=? WHERE delivery='pending'
    AND current IN (SELECT value FROM json_each(?))`)
  function discard(rows: Record<string, unknown>[]) {
    for (const row of rows) if (row.turns !== '[]' && !pending.get(row.id as string)) mark.run('skipped', row.turns as string)
  }
  return {
    state: (id: string) => pending.get(id)?.state,
    enqueue(id: string, source: Pick<Destination, 'routes' | 'chat' | 'local'> & { watch?: string | null },
      text: string, turns: string[], goal?: string) {
      withTransaction(db, () => {
        const expires = Date.now() + 86_400_000
        if (goal) db.prepare('DELETE FROM agent_notices WHERE goal=? AND id<>?').run(goal, id)
        const batch = JSON.stringify(turns)
        if (turns.length) db.prepare(`UPDATE agent_dispatches SET delivery='pending'
          WHERE delivery IS NULL AND current IN (SELECT value FROM json_each(?))`).run(batch)
        for (const route of source.routes) {
          insert.run(id, route, source.chat, Number(source.local), text, batch, goal ?? null, source.watch ?? null, expires)
        }
      })
    },
    disableCopies() {
      withTransaction(db, () => discard(db.prepare('DELETE FROM agent_notices WHERE local=1 RETURNING id,turns').all()))
    },
    due(now: number, route?: string) {
      withTransaction(db, () => discard(db.prepare('DELETE FROM agent_notices WHERE expires<=? RETURNING id,turns').all(now)))
      return db.prepare(`SELECT * FROM agent_notices WHERE (due<=? OR (? IS NOT NULL AND state='pending')) AND state<>'sending'
        AND (? IS NULL OR route=?) ORDER BY due,rowid LIMIT 32`).all(now, route ?? null, route ?? null, route ?? null) as unknown as Notice[]
    },
    // Commit the receipt together with the final outbox deletion. Otherwise
    // a crash between them could leave a pending task with no message to send.
    finish(row: Notice, delivery: 'skipped' | 'sent' | 'uncertain') {
      return withTransaction(db, () => {
        if (!remove.run(row.id, row.route).changes || pending.get(row.id)) return false
        if (row.turns !== '[]') mark.run(delivery, row.turns)
        return true
      })
    },
    later(row: Notice, now: number) {
      db.prepare('UPDATE agent_notices SET due=? WHERE id=? AND route=?').run(now + 60_000, row.id, row.route)
    },
    claim(row: Notice) {
      return !!db.prepare("UPDATE agent_notices SET state='sending' WHERE id=? AND route=? AND state=?")
        .run(row.id, row.route, row.state).changes
    },
    uncertain(row: Notice) {
      return withTransaction(db, () => {
        const due = Date.now() + Math.min(15, 2 ** Math.min(4, row.attempts)) * 60_000
        const result = db.prepare(`UPDATE agent_notices SET state='remind',text='',attempts=attempts+1,due=?
          WHERE id=? AND route=? AND state='sending'`).run(due, row.id, row.route)
        if (result.changes && row.turns !== '[]') mark.run('uncertain', row.turns)
        return !!result.changes
      })
    },
  }
}

export function deliverNotices(store: ReturnType<typeof noticeStore>, lifetime: AbortSignal, options: {
  channel(route: string): (AgentChannel & { chat: string }) | undefined
  valid(row: Notice): boolean
  english(): boolean
  changed(turns: string[]): void
}) {
  const busy = new Set<string>()
  let copies = new AbortController()
  function flush(route?: string) {
    if (lifetime.aborted) return
    const now = Date.now()
    for (const row of store.due(now, route)) {
      if (busy.has(row.route)) continue
      if (!options.valid(row)) {
        if (store.finish(row, 'skipped')) options.changed(JSON.parse(row.turns))
        continue
      }
      const target = options.channel(row.route)
      if (!target || target.chat !== row.chat || target.sendBlocked?.()) {
        store.later(row, now)
        continue
      }
      if (!store.claim(row)) continue
      busy.add(row.route)
      void send(row, target)
    }
  }
  async function send(row: Notice, target: AgentChannel) {
    const message = row.state === 'pending' ? row.text : options.english()
      ? 'A task update could not be confirmed. Check Task center in Flowx.'
      : '有一条任务通知未确认送达，请在 Flowx 任务中心核对。'
    const turns = JSON.parse(row.turns) as string[]
    const owner = row.local ? AbortSignal.any([lifetime, copies.signal]) : lifetime
    try {
      try { await sendWithDeadline(target.send.bind(target), message, owner) }
      catch {
        if (!owner.aborted && store.uncertain(row)) options.changed(turns)
        return
      }
      if (!owner.aborted && store.finish(row, row.state === 'pending' ? 'sent' : 'uncertain')) options.changed(turns)
    } finally {
      busy.delete(row.route)
      if (!lifetime.aborted) queueMicrotask(() => flush(row.route))
    }
  }
  return Object.assign(flush, {
    disableCopies() {
      store.disableCopies()
      copies.abort()
      copies = new AbortController()
    },
  })
}
