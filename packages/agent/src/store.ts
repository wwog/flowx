import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { toUSVString } from 'node:util'
import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import { HttpError } from '@flowx/server'
import type { AppProject } from '@flowx/projects'
import type { HistoryMessage, Item, SessionQuery } from './provider.ts'
import { taskStore, type TaskOrigin } from './tasks.ts'

export interface Project {
  id: string
  self: boolean
  cwd: string
  name: string
  bindings: Record<string, AppProject>
}

export interface Chat {
  id: string
  project: string
  provider: string
  owner: string
  title: string
  session?: string
  completed?: number
  channel?: string
  model?: string
  effort?: string
  mode: string
  updated: number
}

export interface TurnInput {
  text: string
  images: string[]
  to?: string
  localOnly?: boolean
}

export interface Turn {
  id: string
  chat: string
  status: 'queued' | 'running' | 'completed' | 'interrupted' | 'failed'
  items: Item[]
  error?: string
}

export function inputTitle(text: string) {
  return toUSVString(text.split('\n', 1)[0].slice(0, 64))
}

export function directory(path: string) {
  try {
    if (isAbsolute(path) && statSync(path).isDirectory()) return realpathSync(path)
  } catch {}
  throw new HttpError(400, 'BAD_DIRECTORY', '请填写 host 上存在的项目目录绝对路径')
}

export function pluginSourceDir(dataDir: string) {
  return join(dataDir, 'plugin-dev')
}

export function agentStore(dataDir: string, defaultProjectDir?: string) {
  const db = openFlowxDatabase(dataDir)
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_projects (
      id TEXT PRIMARY KEY, cwd TEXT UNIQUE NOT NULL, name TEXT NOT NULL, bindings TEXT NOT NULL, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS agent_chats (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES agent_projects(id), provider TEXT NOT NULL,
      owner TEXT NOT NULL, session TEXT, title TEXT NOT NULL, model TEXT, effort TEXT, mode TEXT NOT NULL,
      updated INTEGER NOT NULL, archived INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS agent_chat_times (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id), started_at INTEGER, last_message_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS agent_chat_pins (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id)
    );
    CREATE TRIGGER IF NOT EXISTS agent_chat_created AFTER INSERT ON agent_chats
    BEGIN
      INSERT INTO agent_chat_times(chat, started_at) VALUES (NEW.id, NEW.updated);
    END;
    CREATE TABLE IF NOT EXISTS agent_turns (
      id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES agent_chats(id), input TEXT NOT NULL,
      status TEXT NOT NULL, items TEXT NOT NULL, error TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_channels (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id), name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_channel_scopes (
      chat TEXT PRIMARY KEY REFERENCES agent_channels(chat), scope TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_channel_messages (
      chat TEXT NOT NULL REFERENCES agent_channels(chat), message TEXT NOT NULL,
      turn TEXT NOT NULL REFERENCES agent_turns(id), PRIMARY KEY(chat,message)
    );
    CREATE TABLE IF NOT EXISTS agent_workflow_turns (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id), run_id TEXT NOT NULL, call_index INTEGER NOT NULL, task_key TEXT
    );
    CREATE INDEX IF NOT EXISTS agent_task_key ON agent_workflow_turns(task_key);
    CREATE INDEX IF NOT EXISTS agent_turn_chat ON agent_turns(chat);
    CREATE INDEX IF NOT EXISTS agent_open_turn ON agent_turns(status) WHERE status IN ('queued','running');
    UPDATE agent_turns SET status='interrupted' WHERE status IN ('queued','running');
  `)
  const tasks = taskStore(db)
  // Resolve the automatic title from the first turn only. A later workflow
  // can resume a personal chat, and a user can give any chat a custom title.
  db.function('agent_input_title', text => inputTitle(String(text)))
  db.exec(`
    CREATE TEMP VIEW IF NOT EXISTS agent_named_chats AS
    SELECT c.id,c.project,c.provider,c.owner,c.session,c.model,c.effort,c.mode,c.updated,c.archived,
      a.definition_id AS definitionId,w.run_id AS runId,
      CASE WHEN a.turn IS NOT NULL AND c.title=agent_input_title(substr(t.input->>'text',1,64))
        THEN coalesce(nullif(trim(a.workflow_title),''),a.definition_id,'工作流') || ' · ' ||
          strftime('%m-%d %H:%M:%S',a.created/1000,'unixepoch','localtime')
        ELSE c.title END AS title
    FROM agent_chats c
    LEFT JOIN agent_turns t ON t.rowid=(SELECT rowid FROM agent_turns WHERE chat=c.id ORDER BY rowid LIMIT 1)
    LEFT JOIN agent_tasks a ON a.turn=t.id
    LEFT JOIN agent_workflow_turns w ON w.turn=t.id
  `)
  function add(path: string) {
    const cwd = directory(path)
    const row = db.prepare(`INSERT INTO agent_projects(id,cwd,name,bindings) VALUES (?,?,?,'{}')
      ON CONFLICT(cwd) DO UPDATE SET hidden=0 RETURNING id`).get(randomUUID(), cwd, basename(cwd) || cwd)!
    return row.id as string
  }
  const initial = defaultProjectDir ?? pluginSourceDir(dataDir)
  if (!defaultProjectDir) mkdirSync(initial, { recursive: true })
  const selfCwd = directory(initial)
  if (!db.prepare('SELECT 1 FROM agent_projects LIMIT 1').get()) add(selfCwd)
  // The empty key groups unbound chats for queueing and history. It is never a selectable directory.
  db.exec("INSERT OR IGNORE INTO agent_projects(id,cwd,name,bindings) VALUES ('','','未绑定项目','{}')")
  const completed = `EXISTS (SELECT 1 FROM agent_turns WHERE chat=c.id AND status='completed') AS completed`
  const channel = '(SELECT name FROM agent_channels WHERE chat=c.id) AS channel'
  const messageTime = db.prepare(`INSERT INTO agent_chat_times(chat,last_message_at) VALUES (?,?)
    ON CONFLICT(chat) DO UPDATE SET last_message_at=excluded.last_message_at`)
  function saveChat(chat: Chat) {
    db.prepare(`INSERT INTO agent_chats (id,project,provider,owner,title,model,effort,mode,updated)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET model=excluded.model,
      effort=excluded.effort,mode=excluded.mode,updated=excluded.updated`)
      .run(chat.id, chat.project, chat.provider, chat.owner, chat.title, chat.model ?? null, chat.effort ?? null,
        chat.mode, chat.updated)
  }
  return {
    add, tasks, selfCwd,
    createChannel(chat: Chat, name: string) {
      withTransaction(db, () => {
        saveChat(chat)
        db.prepare('INSERT INTO agent_channels(chat,name) VALUES (?,?)').run(chat.id, name)
      })
    },
    bindChannelScope(chat: string, scope: string) {
      db.prepare('INSERT OR IGNORE INTO agent_channel_scopes(chat,scope) VALUES (?,?)').run(chat, scope)
      return db.prepare('SELECT scope FROM agent_channel_scopes WHERE chat=?').get(chat)?.scope === scope
    },
    received(chat: string, message: string) {
      return !!db.prepare('SELECT 1 FROM agent_channel_messages WHERE chat=? AND message=?').get(chat, message)
    },
    hide(id: string) {
      db.prepare('UPDATE agent_projects SET hidden=1 WHERE id=?').run(id)
    },
    bind(project: Project) {
      db.prepare('UPDATE agent_projects SET bindings=? WHERE id=?').run(JSON.stringify(project.bindings), project.id)
    },
    projects(id?: string): Project[] {
      const where = id === undefined ? 'ORDER BY rowid' : 'AND id=?'
      return db.prepare("SELECT id,cwd,name,bindings FROM agent_projects WHERE hidden=0 AND id<>'' " + where)
        .all(...(id === undefined ? [] : [id]))
        .map(row => ({ ...row, self: row.cwd === selfCwd, name: row.cwd === selfCwd ? 'flowx' : row.name,
          bindings: JSON.parse(String(row.bindings)) }) as Project)
    },
    pin(id: string, pinned: boolean) {
      if (pinned) db.prepare('INSERT OR IGNORE INTO agent_chat_pins(chat) VALUES (?)').run(id)
      else db.prepare('DELETE FROM agent_chat_pins WHERE chat=?').run(id)
    },
    chats(archived = false, canResume?: (chat: Chat) => boolean) {
      return db.prepare(`SELECT id,project,provider,title,definitionId,runId,model,effort,mode,updated,owner,session,
        pins.rowid AS pinOrder,${completed} FROM agent_named_chats c LEFT JOIN agent_chat_pins pins ON pins.chat=c.id
        WHERE archived=? AND id NOT IN (SELECT chat FROM agent_channels)
          AND project IN (SELECT id FROM agent_projects WHERE hidden=0) ORDER BY pinOrder DESC,updated DESC`).all(Number(archived))
        .map(row => {
          const { owner, session, completed, definitionId, runId, pinOrder, ...summary } = row
          return { ...summary, id: String(row.id), title: String(row.title), pinned: pinOrder != null,
            workflowRun: runId ? { definitionId, runId } : null,
            resumable: !!canResume?.(row as unknown as Chat) }
        })
    },
    channels() {
      // Channel history belongs to the binding even after the project is hidden.
      return db.prepare(`SELECT c.id,c.project,p.name AS projectName,c.provider,c.title,c.model,c.effort,c.mode,c.updated,
          a.name AS channel,pins.rowid AS pinOrder FROM agent_channels a JOIN agent_chats c ON c.id=a.chat
          LEFT JOIN agent_chat_pins pins ON pins.chat=c.id
          JOIN agent_projects p ON p.id=c.project ORDER BY pinOrder DESC, c.updated DESC, c.rowid DESC`).all()
        .map(({ pinOrder, ...row }) => ({ ...row, id: String(row.id), pinned: pinOrder != null }))
    },
    restore(id: string) {
      return db.prepare(`UPDATE agent_chats SET archived=0,updated=? WHERE id=? AND archived=1
        AND id NOT IN (SELECT chat FROM agent_channels)`).run(Date.now(), id).changes
    },
    chat(id: string, includeArchived = false) {
      return db.prepare(`SELECT *,${completed},${channel} FROM agent_named_chats c
        WHERE id=? AND (archived=0 OR ? OR id IN (SELECT chat FROM agent_channels))`).get(id, Number(includeArchived)) as unknown as Chat | undefined
    },
    // Only inspect the requested transcript. Deltas replace the same message in items.
    chatSummary(id: string) {
      return db.prepare(`SELECT started_at AS startedAt, last_message_at AS lastMessageAt,
        (SELECT count(*) FROM agent_turns WHERE chat=c.id) +
        (SELECT count(*) FROM agent_turns t, json_each(t.items) i
          WHERE t.chat=c.id AND i.value->>'type'='message' AND length(i.value->>'text')>0) AS messageCount
        FROM agent_chats c LEFT JOIN agent_chat_times a ON a.chat=c.id WHERE c.id=?`).get(id)
    },
    edit(id: string, title: string, archive: boolean) {
      db.prepare('UPDATE agent_chats SET title=?, archived=? WHERE id=?').run(title, Number(archive), id)
    },
    sessions(query: SessionQuery, owner: string, messages: boolean) {
      // Order by the last association, independent of later manual messages and wall-clock ties.
      return db.prepare(`SELECT c.id AS chat,c.title,c.updated FROM agent_workflow_turns w
        JOIN agent_turns t ON t.id=w.turn JOIN agent_named_chats c ON c.id=t.chat
        WHERE w.task_key=? AND c.project=? AND c.provider=? AND c.owner=? AND c.archived=0
          AND (t.status IN ('running','queued') OR CASE WHEN ? THEN t.status='completed' ELSE c.session IS NOT NULL END)
        GROUP BY c.id ORDER BY MAX(w.rowid) DESC LIMIT 50`)
        .all(query.taskKey, query.project ?? '', query.provider, owner, Number(messages)) as unknown as { chat: string; title: string; updated: number }[]
    },
    start(chat: Chat, turn: Turn, input: TurnInput, origin?: TaskOrigin, message?: string) {
      withTransaction(db, () => {
        saveChat(chat)
        db.prepare("INSERT INTO agent_turns(id,chat,input,status,items) VALUES (?,?,?,?,'[]')")
          .run(turn.id, chat.id, JSON.stringify(message ? { ...input, source: chat.channel } : input), turn.status)
        messageTime.run(chat.id, chat.updated)
        if (message) db.prepare('INSERT INTO agent_channel_messages(chat,message,turn) VALUES (?,?,?)')
          .run(chat.id, message, turn.id)
        if (origin) tasks.create(turn.id, origin, chat.updated)
      })
    },
    attachImages(turn: string, images: string[]) {
      const result = db.prepare(`UPDATE agent_turns SET input=json_set(input,'$.images',json(?))
        WHERE id=? AND status='running'`).run(JSON.stringify(images), turn)
      if (!result.changes) throw new Error('图片所属的轮次已结束')
    },
    session(id: string, session: string) {
      db.prepare('UPDATE agent_chats SET session=? WHERE id=?').run(session, id)
    },
    save(turn: Turn, messageAt?: number) {
      withTransaction(db, () => {
        const saved = db.prepare("UPDATE agent_turns SET status=?,items=?,error=? WHERE id=? AND status IN ('queued','running')")
          .run(turn.status, JSON.stringify(turn.items), turn.error ?? null, turn.id)
        if (!saved.changes) return
        if (messageAt !== undefined) messageTime.run(turn.chat, messageAt)
        if (turn.status !== 'running' && turn.status !== 'queued') {
          db.prepare('UPDATE agent_chats SET updated=? WHERE id=?').run(Date.now(), turn.chat)
        }
      })
    },
    messages(id: string): HistoryMessage[] {
      // Only read conversational text. Tool details, binary attachments and approvals stay local.
      const rows = db.prepare(`SELECT json_extract(input,'$.text') AS prompt,
          (SELECT group_concat(json_extract(value,'$.text'), char(10) ORDER BY key)
           FROM json_each(t.items) WHERE json_extract(value,'$.type')='message') AS reply
        FROM agent_turns t WHERE chat=? AND status='completed' AND json_extract(input,'$.to') IS NULL
        ORDER BY rowid DESC LIMIT 32`)
      const messages: HistoryMessage[] = []
      let remaining = 64000
      for (const row of rows.iterate(id)) {
        const user = String(row.prompt)
        const reply = String(row.reply ?? '')
        if (messages.length && user.length + reply.length > remaining) break
        const size = Math.min(user.length, Math.max(remaining - reply.length, remaining / 2))
        if (reply) messages.push({ role: 'assistant', text: toUSVString(reply.slice(0, remaining - size)) })
        messages.push({ role: 'user', text: toUSVString(user.slice(0, size)) })
        remaining -= user.length + reply.length
        if (remaining <= 0) break
      }
      return messages.reverse()
    },
    history(id: string) {
      return db.prepare(`SELECT t.*, w.run_id AS runId, w.call_index AS callIndex, w.task_key AS taskKey
        FROM agent_turns t LEFT JOIN agent_workflow_turns w ON w.turn=t.id WHERE t.chat=? ORDER BY t.rowid`).all(id)
        .map(row => ({ ...row, id: String(row.id), input: JSON.parse(String(row.input)), items: JSON.parse(String(row.items)) }))
    },
  }
}
