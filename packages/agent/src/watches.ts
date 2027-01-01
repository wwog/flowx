import { randomUUID } from 'node:crypto'
import type { FlowxDatabase } from '@flowx/sqlite'
import type { Chat } from './store.ts'
import type { DispatchSource } from './dispatches.ts'

export type Scope = 'chat' | 'project'
export type Destination = Pick<DispatchSource, 'chat' | 'source' | 'routes' | 'local'>
interface Watch extends Destination {
  id: string
  scope: Scope
  target: string
  title: string
  owner: string
  provider: string
}

// Index by provider ownership and the local ID, never by display name.
// Starting an ordinary turn needs two map lookups, no session or history scan.
export function watchStore(db: FlowxDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_watches (
    id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES agent_channels(chat),
    source TEXT REFERENCES agent_turns(id), scope TEXT NOT NULL, target TEXT NOT NULL,
    title TEXT NOT NULL, routes TEXT NOT NULL, local INTEGER NOT NULL, UNIQUE(chat,scope,target)
  )`)
  const index = new Map<string, Watch>()
  const ids = new Set<string>()
  function key(entry: Pick<Chat, 'provider' | 'owner'>, scope: Scope, target: string) {
    return JSON.stringify([entry.owner, entry.provider, scope, target])
  }
  const rows = db.prepare(`SELECT w.*,c.owner,c.provider FROM agent_watches w JOIN agent_chats c ON w.chat=c.id`).all()
  for (const row of rows) {
    const watch = { ...row, routes: JSON.parse(String(row.routes)), local: !!row.local } as Watch
    index.set(key(watch, watch.scope, watch.target), watch)
    ids.add(watch.id)
  }
  function list(chat?: string) {
    return [...index.values()].filter(w => !chat || w.chat === chat)
  }
  function match(entry: Chat) {
    if (!index.size || entry.channel || entry.worktreeTurn) return
    return index.get(key(entry, 'chat', entry.id)) ?? index.get(key(entry, 'project', entry.project))
  }
  function remove(watch: Watch) {
    db.prepare('DELETE FROM agent_watches WHERE id=?').run(watch.id)
    index.delete(key(watch, watch.scope, watch.target))
    ids.delete(watch.id)
  }
  function add(home: Chat, destination: Destination, scope: Scope, target: string, title: string) {
    const watch = { ...destination, owner: home.owner, provider: home.provider, scope, target, title, id: randomUUID() }
    db.prepare('INSERT INTO agent_watches(id,chat,source,scope,target,title,routes,local) VALUES (?,?,?,?,?,?,?,?)')
      .run(watch.id, home.id, watch.source, scope, target, title, JSON.stringify(watch.routes), Number(watch.local))
    index.set(key(home, scope, target), watch)
    ids.add(watch.id)
    return watch
  }
  return { list, match, add, remove, has: (id: string) => ids.has(id) }
}
