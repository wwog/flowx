import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { toUSVString } from 'node:util'
import { hidden, safeText } from '@flowx/discovery/privacy'
import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import { HttpError } from '@flowx/server'
import type { AppProject } from '@flowx/projects'
import type { AgentUsage, FileChange, Item, ProjectTurn, SessionQuery } from './provider.ts'
import { conversation, historyMessages, historyPreview, replay, type MessageText } from './history-preview.ts'
import { insights, toolCounts, type InsightOptions } from './insights.ts'
import type { StoredDetails } from './tool-images.ts'
import type { Attachment } from './attachments.ts'
import { taskStore, type TaskOrigin } from './tasks.ts'
import { goalStore } from './goals.ts'
import { noticeStore } from './notices.ts'
import { wikiStore } from './wiki.ts'
import { organizerStore } from './organizer.ts'
import { dispatchStore, type DispatchSource } from './dispatches.ts'
import { watchStore } from './watches.ts'
import { channelHistory } from './channel-history.ts'
import { filePatch } from './file-patch.ts'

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
  worktreeTurn?: string
  channel?: string
  model?: string
  effort?: string
  serviceTier?: string | null
  mode: string
  updated: number
}

export interface TurnInput {
  browserTitles?: Record<string, string>
  text: string
  responses?: Item['responses']
  images: string[]
  files?: Attachment[]
  followupImages?: Record<string, string[]>
  source?: string
  to?: string
  localOnly?: boolean
}

export interface Turn {
  id: string
  chat: string
  status: 'queued' | 'running' | 'completed' | 'interrupted' | 'failed'
  items: Item[]
  durationMs?: number
  activityTitle?: string | null
  usage?: AgentUsage
  changes?: Pick<FileChange, 'path' | 'added' | 'removed'>[]
  patchAction?: 'undo' | 'reapply'
  steerable?: boolean
  steerImages?: boolean
  error?: string
}

export function previewTitle(text: string) {
  // Redact before clipping so a credential crossing the limit cannot leak a prefix.
  const line = safeText(text).replaceAll(hidden, '•••').replace(/@Browser\[[a-f0-9]{12}\]/g, '@Browser').replace(/\s+/g, ' ').trim()
  return line.length <= 100 ? line : line.slice(0, 99).replace(/[\uD800-\uDBFF]$/, '') + '…'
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
    CREATE TABLE IF NOT EXISTS agent_chat_service_tiers (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id), tier TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS agent_chat_created AFTER INSERT ON agent_chats
    BEGIN
      INSERT INTO agent_chat_times(chat, started_at) VALUES (NEW.id, NEW.updated);
    END;
    CREATE TABLE IF NOT EXISTS agent_turns (
      id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES agent_chats(id), input TEXT NOT NULL,
      status TEXT NOT NULL, items TEXT NOT NULL, error TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_chat_unread (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id), turn TEXT NOT NULL REFERENCES agent_turns(id)
    );
    CREATE TABLE IF NOT EXISTS agent_chat_questions (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id)
    );
    CREATE TABLE IF NOT EXISTS agent_turn_sessions (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id), session TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_replaced_turns (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id), replacement TEXT NOT NULL REFERENCES agent_turns(id)
    );
    CREATE TABLE IF NOT EXISTS agent_branch_turns (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id), source TEXT NOT NULL REFERENCES agent_turns(id)
    );
    CREATE INDEX IF NOT EXISTS agent_branch_source ON agent_branch_turns(source);
    CREATE TEMP VIEW IF NOT EXISTS agent_current_turns AS
      SELECT t.rowid AS position,t.*,coalesce(b.source,t.id) AS source_turn
      FROM agent_turns t LEFT JOIN agent_branch_turns b ON b.turn=t.id
      WHERE t.id NOT IN (SELECT turn FROM agent_replaced_turns);
    CREATE TABLE IF NOT EXISTS agent_turn_times (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id), duration_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_turn_metrics (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL, usage TEXT, tools TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS agent_metrics_time ON agent_turn_metrics(started_at);
    CREATE TABLE IF NOT EXISTS agent_file_changes (
      turn TEXT NOT NULL REFERENCES agent_turns(id), idx INTEGER NOT NULL, path TEXT NOT NULL,
      added INTEGER NOT NULL, removed INTEGER NOT NULL, preview TEXT NOT NULL, PRIMARY KEY(turn,idx)
    );
    CREATE TABLE IF NOT EXISTS agent_turn_patches (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id) ON DELETE CASCADE,
      diff TEXT NOT NULL, action TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_tool_details (
      turn TEXT NOT NULL REFERENCES agent_turns(id), item TEXT NOT NULL,
      arguments TEXT, result TEXT, PRIMARY KEY(turn,item)
    );
    CREATE TABLE IF NOT EXISTS agent_tool_images (
      turn TEXT NOT NULL, item TEXT NOT NULL, images TEXT NOT NULL, PRIMARY KEY(turn,item),
      FOREIGN KEY(turn,item) REFERENCES agent_tool_details(turn,item) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS agent_channels (
      chat TEXT PRIMARY KEY REFERENCES agent_chats(id), name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_channel_bindings (
      id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES agent_channels(chat),
      name TEXT NOT NULL, title TEXT NOT NULL, scope TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_channel_messages (
      chat TEXT NOT NULL REFERENCES agent_channels(chat), message TEXT NOT NULL,
      turn TEXT NOT NULL REFERENCES agent_turns(id), PRIMARY KEY(chat,message)
    );
    CREATE TABLE IF NOT EXISTS agent_channel_replies (
      chat TEXT NOT NULL REFERENCES agent_channels(chat), message TEXT NOT NULL,
      turn TEXT REFERENCES agent_turns(id), request TEXT, PRIMARY KEY(chat,message)
    );
    CREATE TABLE IF NOT EXISTS agent_workflow_turns (
      turn TEXT PRIMARY KEY REFERENCES agent_turns(id), run_id TEXT NOT NULL, call_index INTEGER NOT NULL, task_key TEXT
    );
    CREATE INDEX IF NOT EXISTS agent_task_key ON agent_workflow_turns(task_key);
    CREATE INDEX IF NOT EXISTS agent_turn_chat ON agent_turns(chat);
    CREATE INDEX IF NOT EXISTS agent_open_turn ON agent_turns(status) WHERE status IN ('queued','running');
    INSERT OR REPLACE INTO agent_chat_unread(chat,turn)
      SELECT chat,id FROM agent_turns WHERE status IN ('queued','running')
      AND chat NOT IN (SELECT chat FROM agent_channels) AND id NOT IN (SELECT turn FROM agent_workflow_turns);
    UPDATE agent_turns SET status='interrupted' WHERE status IN ('queued','running');
  `)
  const tasks = taskStore(db)
  // Resolve the automatic title from the first turn only. A later workflow
  // can resume a personal chat, and a user can give any chat a custom title.
  db.exec(`
    CREATE TEMP VIEW IF NOT EXISTS agent_named_chats AS
    SELECT c.rowid AS position,c.id,c.project,c.provider,c.owner,c.session,c.model,c.effort,c.mode,c.updated,c.archived,
      speed.tier AS serviceTier,a.definition_id AS definitionId,w.run_id AS runId,channel.name AS channel,pins.rowid AS pinOrder,unread.turn AS unreadTurn,
      EXISTS (SELECT 1 FROM agent_current_turns WHERE chat=c.id AND status='completed') AS completed,
      CASE WHEN c.title='' AND a.turn IS NULL AND channel.chat IS NULL THEN t.id END AS previewTurn,
      CASE WHEN c.title<>'' THEN c.title
        WHEN a.turn IS NOT NULL
        THEN coalesce(nullif(trim(a.workflow_title),''),a.definition_id,'工作流') || ' · ' ||
          strftime('%m-%d %H:%M:%S',a.created/1000,'unixepoch','localtime')
        ELSE '新聊天 · ' || strftime('%m-%d %H:%M:%S',times.started_at/1000,'unixepoch','localtime') END AS title
    FROM agent_chats c
    JOIN agent_chat_times times ON times.chat=c.id
    LEFT JOIN agent_channels channel ON channel.chat=c.id
    LEFT JOIN agent_chat_pins pins ON pins.chat=c.id
    LEFT JOIN agent_chat_service_tiers speed ON speed.chat=c.id
    LEFT JOIN agent_chat_unread unread ON unread.chat=c.id
    LEFT JOIN agent_turns t ON t.rowid=(SELECT position FROM agent_current_turns WHERE chat=c.id ORDER BY position LIMIT 1)
    LEFT JOIN agent_tasks a ON a.turn=t.id
    LEFT JOIN agent_workflow_turns w ON w.turn=t.id
  `)
  // Agent and task lists share title previews. Reuse them across refreshes
  // so large image attachments in the same JSON aren't parsed on every update.
  const firstText = db.prepare("SELECT input->>'text' AS text FROM agent_turns WHERE id=?")
  let previews = new Map<string, string>()
  function displayTitle(row: Record<string, unknown>, previous = previews) {
    const id = row.previewTurn
    if (typeof id !== 'string') return String(row.title)
    const preview = previous.get(id) ?? previewTitle(String(firstText.get(id)!.text))
    previews.set(id, preview)
    return preview || String(row.title)
  }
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
  // Delayed turn writes and workflow receipts share the same message clock.
  const messageTime = db.prepare(`UPDATE agent_chat_times SET last_message_at=?
    WHERE chat=? AND (last_message_at IS NULL OR last_message_at<?)`)
  function touch(chat: string, time: number) {
    messageTime.run(time, chat, time)
  }
  const dispatches = dispatchStore(db, touch)
  const goals = goalStore(db)
  const saveTool = db.prepare(`INSERT INTO agent_tool_details(turn,item,arguments,result) VALUES (?,?,?,?)
    ON CONFLICT(turn,item) DO UPDATE SET arguments=coalesce(excluded.arguments,arguments), result=coalesce(excluded.result,result)`)
  const saveImages = db.prepare(`INSERT INTO agent_tool_images(turn,item,images) VALUES (?,?,?)
    ON CONFLICT(turn,item) DO UPDATE SET images=excluded.images`)
  // Only the final conversational message can keep a question open after completion.
  const markQuestion = db.prepare('INSERT INTO agent_chat_questions(chat) VALUES (?)')
  function finalQuestions(turn: string): Item['questions'] {
    const row = db.prepare(`SELECT value->'questions' AS questions FROM agent_current_turns t, json_each(t.items)
      WHERE t.id=? AND t.status='completed' AND value->>'type' IN ('message','user')
      ORDER BY key DESC LIMIT 1`).get(turn)
    return row?.questions ? JSON.parse(String(row.questions)) : undefined
  }
  function replace(turn: Pick<Turn, 'id' | 'chat'>, edit: string) {
    // Keep terminal rows immutable. The new native handle is set only once the next turn starts.
    const result = db.prepare(`INSERT INTO agent_replaced_turns(turn,replacement)
      SELECT id,? FROM agent_current_turns WHERE chat=? AND id<>?
      AND position >= (SELECT position FROM agent_current_turns WHERE chat=? AND id=?)`)
      .run(turn.id, turn.chat, turn.id, turn.chat, edit)
    if (!result.changes) throw new HttpError(409, 'EXPIRED', '原消息已变化')
    db.prepare('DELETE FROM agent_chat_unread WHERE chat=? AND turn IN (SELECT turn FROM agent_replaced_turns)').run(turn.chat)
    db.prepare('UPDATE agent_chats SET session=NULL WHERE id=?').run(turn.chat)
  }
  function saveChat(chat: Chat) {
    db.prepare(`INSERT INTO agent_chats (id,project,provider,owner,title,model,effort,mode,updated)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET model=excluded.model,
      effort=excluded.effort,mode=excluded.mode,updated=excluded.updated`)
      .run(chat.id, chat.project, chat.provider, chat.owner, chat.title, chat.model ?? null, chat.effort ?? null,
        chat.mode, chat.updated)
    if (chat.serviceTier == null) db.prepare('DELETE FROM agent_chat_service_tiers WHERE chat=?').run(chat.id)
    else db.prepare(`INSERT INTO agent_chat_service_tiers(chat,tier) VALUES (?,?)
      ON CONFLICT(chat) DO UPDATE SET tier=excluded.tier`).run(chat.id, chat.serviceTier)
  }
  return {
    add, tasks, selfCwd, finalQuestions, dispatches, goals, notices: noticeStore(db), wiki: wikiStore(db), organizer: organizerStore(db), watches: watchStore(db), workflowMessages: channelHistory(db, touch),
    // Read only indexed pending/unread records. No history scan on a personal prompt.
    attention({ owner, provider }: Chat) {
      return db.prepare(`SELECT
        count(q.chat) AS questions,
        count(CASE WHEN q.chat IS NULL AND t.status='completed' THEN 1 END) AS completed,
        count(CASE WHEN t.status='failed' THEN 1 END) AS failed,
        count(CASE WHEN t.status='interrupted' THEN 1 END) AS interrupted
        FROM (SELECT chat FROM agent_chat_questions UNION SELECT chat FROM agent_chat_unread) a
        JOIN agent_chats c ON c.id=a.chat JOIN agent_projects p ON p.id=c.project
        LEFT JOIN agent_chat_questions q ON q.chat=c.id LEFT JOIN agent_chat_unread u ON u.chat=c.id
        LEFT JOIN agent_turns t ON t.id=u.turn
        WHERE c.owner=? AND c.provider=? AND c.archived=0 AND p.hidden=0
        AND c.id NOT IN (SELECT chat FROM agent_channels)`).get(owner, provider)!
    },
    questionChats() {
      return new Set(db.prepare('SELECT chat FROM agent_chat_questions').all().map(row => String(row.chat)))
    },
    recordReply(chat: string, message: string, turn?: string, request?: string) {
      db.prepare('INSERT INTO agent_channel_replies(chat,message,turn,request) VALUES (?,?,?,?)')
        .run(chat, message, turn ?? null, request ?? null)
    },
    channelMode(chat: string, mode: string) {
      db.prepare('UPDATE agent_chats SET mode=? WHERE id=?').run(mode, chat)
    },
    personalProject(owner: string, provider: string) {
      return db.prepare(`SELECT c.project FROM agent_chats c JOIN agent_channels ch ON ch.chat=c.id
        JOIN agent_projects p ON p.id=c.project WHERE c.owner=? AND c.provider=? AND p.hidden=0 AND ch.name='Personal Agent'`)
        .get(owner, provider)?.project
    },
    personalChat(chat: Chat) {
      return withTransaction(db, () => {
        const existing = db.prepare(`SELECT c.id FROM agent_chats c JOIN agent_channels ch ON ch.chat=c.id
          WHERE c.owner=? AND c.provider=? AND c.project=? AND ch.name=?`)
          .get(chat.owner, chat.provider, chat.project, chat.title)
        if (existing) return String(existing.id)
        saveChat(chat)
        db.prepare('INSERT INTO agent_channels(chat,name) VALUES (?,?)').run(chat.id, chat.title)
        return chat.id
      })
    },
    createBinding(chat: string, name: string, title: string) {
      const id = randomUUID()
      db.prepare('INSERT INTO agent_channel_bindings(id,chat,name,title) VALUES (?,?,?,?)').run(id, chat, name, title)
      return id
    },
    binding(id: string) {
      return db.prepare('SELECT chat,name,title FROM agent_channel_bindings WHERE id=?').get(id) as
        { chat: string; name: string; title: string } | undefined
    },
    bindChannelScope(id: string, scope: string) {
      return db.prepare('UPDATE agent_channel_bindings SET scope=? WHERE id=? AND (scope IS NULL OR scope=?)')
        .run(scope, id, scope).changes
    },
    received(chat: string, message: string) {
      return !!db.prepare(`SELECT 1 FROM agent_channel_messages WHERE chat=? AND message=?
        UNION ALL SELECT 1 FROM agent_channel_replies WHERE chat=? AND message=?
        UNION ALL SELECT 1 FROM agent_channel_workflow_messages WHERE chat=? AND direction='received' AND message=? LIMIT 1`)
        .get(chat, message, chat, message, chat, message)
    },
    hide(id: string) {
      db.prepare('UPDATE agent_projects SET hidden=1 WHERE id=?').run(id)
      return db.prepare(`SELECT id FROM agent_chats WHERE project=? AND archived=0 AND session IS NOT NULL
        AND id NOT IN (SELECT chat FROM agent_channels)`).all(id).map(row => String(row.id))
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
    markRead(id: string, turn: string) {
      // A delayed receipt from another window must not clear a newer result.
      return db.prepare('DELETE FROM agent_chat_unread WHERE chat=? AND turn=?').run(id, turn).changes
    },
    // Only recent ordinary sessions and targets needed to resolve live work / receipts.
    // Avoid opening histories, attachments or provider sessions to build the task center.
    taskChats(ids: ReadonlySet<string>) {
      const previous = previews
      previews = new Map()
      return db.prepare(`WITH recent AS (
        SELECT c.id FROM agent_chats c JOIN agent_projects p ON p.id=c.project
        WHERE c.archived=0 AND p.hidden=0 AND c.id NOT IN (SELECT chat FROM agent_channels)
          AND NOT EXISTS (SELECT 1 FROM agent_workflow_turns WHERE turn=(
            SELECT id FROM agent_current_turns WHERE chat=c.id ORDER BY position DESC LIMIT 1))
        ORDER BY c.updated DESC,c.rowid DESC LIMIT 30
      ) SELECT c.id,c.title,c.previewTurn,c.provider,c.owner,c.channel,c.updated,c.project,
        CASE WHEN p.cwd=? THEN 'flowx' ELSE p.name END AS projectName,
        latest.id AS lastTurn,latest.status AS lastStatus,recent.id IS NOT NULL AS recent
        FROM agent_named_chats c JOIN agent_projects p ON p.id=c.project
        LEFT JOIN recent ON recent.id=c.id
        JOIN agent_turns latest ON latest.rowid=(
          SELECT position FROM agent_current_turns WHERE chat=c.id ORDER BY position DESC LIMIT 1)
        WHERE c.archived=0 AND p.hidden=0 AND latest.id NOT IN (SELECT turn FROM agent_workflow_turns)
          AND c.id IN (SELECT id FROM recent UNION SELECT value FROM json_each(?))`)
        .all(selfCwd, JSON.stringify([...ids])).map(row => ({
          id: String(row.id), project: row.project, projectName: row.projectName, title: displayTitle(row, previous),
          provider: String(row.provider), owner: row.owner, channel: row.channel, updated: row.updated,
          lastTurn: row.lastTurn, lastStatus: row.lastStatus, recent: !!row.recent,
        }))
    },
    runningChats(ids: ReadonlySet<string>) {
      // Keep launch order and omit message previews from the navigation badge.
      return db.prepare(`SELECT c.id,c.project,c.title,c.channel,
          CASE WHEN p.cwd=? THEN 'flowx' ELSE p.name END AS projectName
        FROM json_each(?) j JOIN agent_named_chats c ON c.id=j.value
        JOIN agent_projects p ON p.id=c.project
        ORDER BY j.key`).all(selfCwd, JSON.stringify([...ids])).map(row => ({ ...row, id: String(row.id) }))
    },
    chats(archived = false, canResume?: (chat: Chat) => boolean,
      sessionState?: (chat: Chat) => { available: boolean; canSync?: boolean; canRelease?: boolean } | undefined,
      provider?: Pick<Chat, 'owner' | 'provider'>, target?: string) {
      const previous = previews
      if (!target) previews = new Map()
      return db.prepare(`SELECT c.id,project,provider,title,previewTurn,definitionId,runId,model,effort,serviceTier,mode,updated,owner,session,
        pinOrder,completed,unreadTurn,latest.id AS lastTurn,latest.status AS lastStatus,
        EXISTS(SELECT 1 FROM agent_dispatches d JOIN agent_goal_turns g ON g.turn=d.turn WHERE d.current=latest.id) AS managed
        FROM agent_named_chats c LEFT JOIN agent_turns latest ON latest.rowid=(
          SELECT t.position FROM agent_current_turns t WHERE t.chat=c.id ORDER BY t.position DESC LIMIT 1)
        WHERE archived=? AND channel IS NULL AND (? IS NULL OR (provider=? AND owner=?)) ${target ? 'AND c.id=?' : ''}
          AND project IN (SELECT id FROM agent_projects WHERE hidden=0) ORDER BY pinOrder DESC,updated DESC`)
        .all(Number(archived), provider?.provider ?? null, provider?.provider ?? null, provider?.owner ?? null, ...(target ? [target] : []))
        .map(row => {
          const { owner, session, completed, definitionId, runId, pinOrder, previewTurn, ...summary } = row
          return { ...summary, managed: !!row.managed, lastTurn: row.lastTurn as string | null, lastStatus: row.lastStatus, updated: row.updated, unreadTurn: row.unreadTurn,
            id: String(row.id), project: String(row.project), mode: String(row.mode), title: displayTitle(row, previous), pinned: pinOrder != null,
            workflowRun: runId ? { definitionId, runId } : null,
            ...sessionState?.(row as unknown as Chat),
            resumable: !!canResume?.(row as unknown as Chat) }
        })
    },
    channels() {
      // Channel history belongs to the binding even after the project is hidden.
      return db.prepare(`SELECT c.id,c.project,p.name AS projectName,c.provider,c.title,c.model,c.effort,c.serviceTier,c.mode,c.updated,
          c.channel,c.pinOrder,c.unreadTurn FROM agent_named_chats c JOIN agent_projects p ON p.id=c.project
          WHERE c.channel IS NOT NULL ORDER BY pinOrder DESC,c.updated DESC,c.position DESC`).all()
        .map(({ pinOrder, ...row }) => ({ ...row, id: String(row.id), pinned: pinOrder != null }))
    },
    restore(id: string) {
      return db.prepare(`UPDATE agent_chats SET archived=0,updated=? WHERE id=? AND archived=1
        AND id NOT IN (SELECT chat FROM agent_channels)`).run(Date.now(), id).changes
    },
    chat(id: string, includeArchived = false) {
      // The latest workflow task decides whether manual follow-ups need a new worktree.
      return db.prepare(`SELECT c.*,
        (SELECT CASE WHEN a.worktree THEN a.turn END FROM agent_turns t JOIN agent_tasks a ON a.turn=t.id
         WHERE t.chat=c.id ORDER BY t.rowid DESC LIMIT 1) AS worktreeTurn
        FROM agent_named_chats c WHERE id=? AND (archived=0 OR ? OR channel IS NOT NULL)`)
        .get(id, Number(includeArchived)) as unknown as Chat | undefined
    },
    // Only inspect the requested transcript. Deltas replace the same message in items.
    chatSummary(id: string, format?: MessageText) {
      const summary = db.prepare(`SELECT started_at AS startedAt, last_message_at AS lastMessageAt,
        (SELECT count(*) FROM agent_current_turns WHERE chat=c.id) +
        (SELECT count(*) FROM agent_channel_workflow_messages WHERE chat=c.id) AS messageCount
        FROM agent_chats c LEFT JOIN agent_chat_times a ON a.chat=c.id WHERE c.id=?`).get(id)!
      let messageCount = Number(summary.messageCount)
      const rows = db.prepare(`SELECT ${conversation} AS items FROM agent_current_turns t WHERE chat=?`)
      for (const row of rows.iterate(id)) {
        for (const item of replay(String(row.items), format)) if (item.type === 'user' || item.text) messageCount++
      }
      return { startedAt: summary.startedAt, lastMessageAt: summary.lastMessageAt, messageCount }
    },
    edit(id: string, title: string | null, archive: boolean) {
      db.prepare('UPDATE agent_chats SET title=coalesce(?,title), archived=? WHERE id=?').run(title, Number(archive), id)
    },
    branch(entry: Chat, target: string, mode: string) {
      return withTransaction(db, () => {
        const end = db.prepare(`SELECT position FROM agent_current_turns
          WHERE chat=? AND id=? AND status='completed'`).get(entry.id, target)
        if (!end) throw new HttpError(409, 'EXPIRED', '这条回复已变化或尚未完成，无法创建分支')
        const id = randomUUID()
        const updated = Date.now()
        saveChat({ ...entry, id, mode, updated, title: toUSVString(('分支 · ' + entry.title).slice(0, 100)) })
        // Each branch owns its turns. Only immutable display data follows the
        // original turn ID, never the handle used to resume or edit a thread.
        const prefix = db.prepare(`SELECT id,source_turn FROM agent_current_turns
          WHERE chat=? AND position<=? ORDER BY position`).all(entry.id, end.position)
        const copy = db.prepare(`INSERT INTO agent_turns(id,chat,input,status,items,error)
          SELECT ?,?,input,status,items,error FROM agent_turns WHERE id=?`)
        const link = db.prepare('INSERT INTO agent_branch_turns(turn,source) VALUES (?,?)')
        for (const row of prefix) {
          const turn = randomUUID()
          copy.run(turn, id, row.id)
          link.run(turn, row.source_turn)
        }
        if (finalQuestions(target)?.length) markQuestion.run(id)
        touch(id, updated)
        return id
      })
    },
    suggestTitle(id: string, turn: string, title: string) {
      // A late suggestion must never overwrite a rename or reorder the conversation.
      return db.prepare(`UPDATE agent_chats SET title=? WHERE id=? AND title=''
        AND EXISTS (SELECT 1 FROM agent_current_turns WHERE chat=? AND id=?)`).run(title, id, id, turn).changes
    },
    sessions(query: SessionQuery, owner: string, messages: boolean) {
      // Order by the last association, independent of later manual messages and wall-clock ties.
      return db.prepare(`SELECT c.id AS chat,c.title,c.updated FROM agent_workflow_turns w
        JOIN agent_current_turns t ON t.id=w.turn JOIN agent_named_chats c ON c.id=t.chat
        WHERE w.task_key=? AND c.project=? AND c.provider=? AND c.owner=? AND c.archived=0
          AND (t.status IN ('running','queued') OR CASE WHEN ? THEN t.status='completed' ELSE c.session IS NOT NULL END)
        GROUP BY c.id ORDER BY MAX(w.rowid) DESC LIMIT 50`)
        .all(query.taskKey, query.project ?? '', query.provider, owner, Number(messages)) as unknown as { chat: string; title: string; updated: number }[]
    },
    watchTitle(id: string) {
      const row = db.prepare('SELECT title,previewTurn FROM agent_named_chats WHERE id=?').get(id)
      if (!row) return
      if (typeof row.previewTurn === 'string') return previewTitle(String(firstText.get(row.previewTurn)!.text)) || String(row.title)
      return safeText(String(row.title))
    },
    ordinary(id: string) {
      return !db.prepare('SELECT 1 FROM agent_turns t JOIN agent_workflow_turns w ON w.turn=t.id WHERE t.chat=? LIMIT 1').get(id)
    },
    editInput(chat: string, turn: string) {
      // A workflow step and its run link must never disappear through a chat edit.
      // Branches share a prefix. Reverting any shared turn would also erase
      // provider-only images needed by its descendants. Replay text instead.
      const row = db.prepare(`SELECT input, (SELECT session FROM agent_turn_sessions WHERE turn=t.id
          AND NOT EXISTS (SELECT 1 FROM agent_branch_turns WHERE source=t.id)) AS session
        FROM agent_current_turns t WHERE chat=? AND id=?
        AND NOT EXISTS (SELECT 1 FROM agent_workflow_turns w JOIN agent_turns a ON a.id=w.turn
          WHERE a.chat=t.chat AND a.rowid>=t.position)`).get(chat, turn)
      if (!row) throw new HttpError(409, 'EXPIRED', '消息已变化或后续包含工作流任务，无法编辑')
      return { input: JSON.parse(String(row.input)) as TurnInput, session: row.session as string | null }
    },
    reverted(chat: string) {
      // The provider moved back, but has not yet accepted the replacement.
      db.prepare('UPDATE agent_chats SET session=NULL WHERE id=?').run(chat)
    },
    incompleteImport(chat: string, session: string) {
      const row = db.prepare(`SELECT t.id FROM agent_current_turns t
        JOIN agent_turn_sessions s ON s.turn=t.id
        LEFT JOIN agent_turn_times d ON d.turn=t.id
        WHERE t.chat=? AND s.session=? AND t.status='interrupted' AND d.duration_ms IS NULL
          AND t.input->>'imported'=1 AND t.input->>'stoppedAt' IS NULL AND t.source_turn=t.id`).get(chat, session)
      return row?.id as string | undefined
    },
    appendProjectTurns(chat: string, session: string, turns: ProjectTurn[], incomplete?: string) {
      const last = turns.at(-1)
      if (!last) return
      withTransaction(db, () => {
        const updated = last.completedAt ?? last.startedAt ?? Date.now()
        const changed = db.prepare(`UPDATE agent_chats SET session=?, updated=max(updated,?)
          WHERE id=? AND session=? AND archived=0
          AND NOT EXISTS (SELECT 1 FROM agent_turns WHERE chat=? AND status IN ('queued','running'))`)
          .run(last.session, updated, chat, session, chat)
        if (!changed.changes) throw new HttpError(409, 'EXPIRED', '会话已变化，请重试')
        const insert = db.prepare('INSERT INTO agent_turns(id,chat,input,status,items) VALUES (?,?,?,?,?)')
        const record = db.prepare('INSERT INTO agent_turn_sessions(turn,session) VALUES (?,?)')
        const duration = db.prepare('INSERT INTO agent_turn_times(turn,duration_ms) VALUES (?,?)')
        db.prepare('DELETE FROM agent_chat_questions WHERE chat=?').run(chat)
        // Imported turns are history, not Flowx jobs, usage, or approval requests.
        const unread = turns.findLast(turn => turn.status !== 'interrupted')
        for (const [index, turn] of turns.entries()) {
          const id = randomUUID()
          const stoppedAt = turn.status === 'interrupted' ? turn.completedAt : undefined
          insert.run(id, chat, JSON.stringify({ ...turn.input, sentAt: turn.startedAt, stoppedAt, imported: true }), turn.status, JSON.stringify(turn.items))
          record.run(id, turn.session)
          if (turn.durationMs != null) duration.run(id, turn.durationMs)
          if (turn.session === session) {
            // Leave the snapshot immutable, including any branch that copied it.
            // A delayed read receipt for it cannot acknowledge the final reply.
            if (index !== 0 || !incomplete) throw new HttpError(409, 'EXPIRED', '会话已变化，请重试')
            db.prepare('INSERT INTO agent_replaced_turns(turn,replacement) VALUES (?,?)').run(incomplete, id)
            db.prepare('DELETE FROM agent_chat_unread WHERE chat=? AND turn=?').run(chat, incomplete)
          }
          if (turn === unread) db.prepare('INSERT OR REPLACE INTO agent_chat_unread(chat,turn) VALUES (?,?)').run(chat, id)
          if (turn === last && finalQuestions(id)?.length) markQuestion.run(chat)
        }
        touch(chat, updated)
      })
    },
    start(chat: Chat, turn: Turn, input: TurnInput, origin?: TaskOrigin, message?: string, edit?: string, dispatch?: DispatchSource) {
      withTransaction(db, () => {
        saveChat(chat)
        // Once a worktree task is queued, even a failed setup requires the
        // next follow-up to use a worktree. Keep the old per-turn references.
        if (origin?.worktree) db.prepare('UPDATE agent_chats SET session=NULL WHERE id=?').run(chat.id)
        db.prepare('DELETE FROM agent_chat_questions WHERE chat=?').run(chat.id)
        db.prepare("INSERT INTO agent_turns(id,chat,input,status,items) VALUES (?,?,?,?,'[]')")
          .run(turn.id, chat.id, JSON.stringify({ ...input, sentAt: chat.updated }), turn.status)
        if (dispatch) dispatches.start(dispatch, turn.id, chat.updated)
        if (dispatch?.goal && !dispatch.previous) goals.bind(dispatch.goal, dispatch.goalRevision!, turn.id, chat.id)
        if (edit) replace(turn, edit)
        touch(chat.id, chat.updated)
        // Capture the enqueue time once; later chat edits must not move past activity between days.
        db.prepare('INSERT INTO agent_turn_metrics(turn,started_at) VALUES (?,?)').run(turn.id, chat.updated)
        if (message) db.prepare('INSERT INTO agent_channel_messages(chat,message,turn) VALUES (?,?,?)')
          .run(chat.id, message, turn.id)
        if (origin) tasks.create(turn.id, origin, chat.updated)
      })
    },
    attachImages(turn: string, images: string[], item?: string) {
      // Images live in the input snapshot so streamed deltas never resend the base64.
      const path = item ? '$.followupImages."' + item + '"' : '$.images'
      const result = db.prepare(`UPDATE agent_turns SET input=json_set(input,?,json(?))
        WHERE id=? AND status='running'`).run(path, JSON.stringify(images), turn)
      if (!result.changes) throw new Error('图片所属的轮次已结束')
    },
    session(id: string, session: string, turn?: string, edit?: string) {
      withTransaction(db, () => {
        if (turn && edit) replace({ id: turn, chat: id }, edit)
        db.prepare('UPDATE agent_chats SET session=? WHERE id=?').run(session, id)
        if (turn) db.prepare('INSERT OR REPLACE INTO agent_turn_sessions(turn,session) VALUES (?,?)').run(turn, session)
      })
    },
    activity(chat: string, turn: string, item: string): Item | undefined {
      const row = db.prepare(`SELECT i.value FROM agent_current_turns t, json_each(t.items) i
        WHERE t.chat=? AND t.id=? AND i.value->>'id'=? AND i.value->>'type'='activity'`).get(chat, turn, item)
      if (row) return JSON.parse(String(row.value))
    },
    activitySession(chat: string, turn: string) {
      const row = db.prepare(`SELECT s.session FROM agent_current_turns t JOIN agent_turn_sessions s ON s.turn=t.source_turn
        WHERE t.chat=? AND t.id=? AND t.status='completed'`).get(chat, turn)
      if (row) return String(row.session)
    },
    activityIds(chat: string, turn: string) {
      const rows = db.prepare(`SELECT i.value->>'id' AS id FROM agent_current_turns t, json_each(t.items) i
        WHERE t.chat=? AND t.id=?`).all(chat, turn)
      return new Set(rows.map(row => String(row.id)))
    },
    generationSession(chat: string, turn: string, item: string) {
      const row = db.prepare(`SELECT s.session FROM agent_current_turns t JOIN agent_turn_sessions s ON s.turn=t.source_turn,
        json_each(t.items) i WHERE t.chat=? AND t.id=? AND i.value->>'id'=? AND i.value->>'type'='activity'
        AND i.value->>'$.action.type'='generate' AND i.value->>'status'='completed'`).get(chat, turn, item)
      if (row) return String(row.session)
    },
    toolDetails(chat: string, turn: string, item: string): StoredDetails | undefined {
      const row = db.prepare(`SELECT d.arguments,d.result,i.images FROM agent_tool_details d JOIN agent_current_turns t ON t.source_turn=d.turn
        LEFT JOIN agent_tool_images i ON i.turn=d.turn AND i.item=d.item
        WHERE t.chat=? AND t.id=? AND d.item=?`).get(chat, turn, item)
      if (row) return { arguments: row.arguments as string ?? undefined, result: row.result as string ?? undefined,
        images: row.images ? JSON.parse(String(row.images)) : undefined }
    },
    filePreview(chat: string, turn: string, index: number) {
      const row = db.prepare(`SELECT f.preview FROM agent_file_changes f JOIN agent_current_turns t ON t.source_turn=f.turn
        WHERE t.chat=? AND t.id=? AND f.idx=?`).get(chat, turn, index)
      if (row) return JSON.parse(String(row.preview))
    },
    // Copied branch turns share previews, never the original's write action.
    patch(chat: string, turn: string, action: string) {
      const row = db.prepare(`SELECT p.diff FROM agent_turn_patches p JOIN agent_current_turns t ON t.id=p.turn
        WHERE t.chat=? AND t.id=? AND p.action=?`).get(chat, turn, action)
      if (!row) throw new HttpError(409, 'PATCH_UNAVAILABLE', '本轮更改不可用或已在其他窗口操作')
      return String(row.diff)
    },
    patched(turn: string, action: 'undo' | 'reapply') {
      const next = action === 'undo' ? 'reapply' : 'undo'
      db.prepare('UPDATE agent_turn_patches SET action=? WHERE turn=? AND action=?').run(next, turn, action)
      return next
    },
    save(turn: Turn, messageAt?: number, details?: ReadonlyMap<string, StoredDetails>, changes?: FileChange[],
      { clearSession = false, direct, origin, delegation, disrupted }: { clearSession?: boolean; disrupted?: boolean; direct?: boolean; origin?: TaskOrigin; delegation?: { source: DispatchSource } } = {}) {
      withTransaction(db, () => {
        const saved = db.prepare("UPDATE agent_turns SET status=?,items=?,error=? WHERE id=? AND status IN ('queued','running')")
          .run(turn.status, JSON.stringify(turn.items), turn.error ?? null, turn.id)
        if (!saved.changes) return
        db.prepare('UPDATE agent_turn_metrics SET usage=?,tools=? WHERE turn=?')
          .run(turn.usage ? JSON.stringify(turn.usage) : null, JSON.stringify(toolCounts(turn.items)), turn.id)
        for (const [id, value] of details ?? []) {
          saveTool.run(turn.id, id, value.arguments ?? null, value.result ?? null)
          if (value.images) saveImages.run(turn.id, id, JSON.stringify(value.images))
        }
        if (messageAt !== undefined) touch(turn.chat, messageAt)
        if (turn.status !== 'running' && turn.status !== 'queued') {
          const last = turn.status === 'completed' && !origin && !direct
            ? turn.items.findLast(item => item.type === 'message' || item.type === 'user') : undefined
          if (last?.questions?.length) markQuestion.run(turn.chat)
          if (delegation) dispatches.finish(delegation.source.chat, turn, last)
          if (!direct && (turn.status !== 'interrupted' || disrupted)) {
            db.prepare('INSERT OR REPLACE INTO agent_chat_unread(chat,turn) VALUES (?,?)').run(turn.chat, turn.id)
          }
          if (turn.durationMs != null) {
            db.prepare('INSERT INTO agent_turn_times(turn,duration_ms) VALUES (?,?)').run(turn.id, turn.durationMs)
          }
          if (changes?.length) {
            const insert = db.prepare('INSERT INTO agent_file_changes(turn,idx,path,added,removed,preview) VALUES (?,?,?,?,?,?)')
            changes.forEach(({ path, added, removed, preview }, index) =>
              insert.run(turn.id, index, path, added, removed, JSON.stringify(preview)))
            const diff = turn.status === 'completed' && !origin?.worktree && filePatch(changes)
            if (diff) {
              db.prepare("INSERT INTO agent_turn_patches(turn,diff,action) VALUES (?,?,'undo')").run(turn.id, diff)
              turn.patchAction = 'undo'
            }
          }
          // A completed workflow advanced the local transcript outside the interactive thread.
          db.prepare('UPDATE agent_chats SET updated=?, session=CASE WHEN ? THEN NULL ELSE session END WHERE id=?')
            .run(Date.now(), Number(clearSession && turn.status === 'completed'), turn.chat)
        }
      })
    },
    messages(id: string, format?: MessageText, before?: string) { return historyMessages(db, id, format, before) },
    preview(id: string, format?: MessageText) { return historyPreview(db, id, format) },
    insights(options: InsightOptions) { return insights(db, options) },
    latestTurn(id: string) {
      return db.prepare('SELECT id FROM agent_current_turns WHERE chat=? ORDER BY position DESC LIMIT 1').get(id)?.id
    },
    // Only an interactive turn with its own native position can be sampled.
    // In particular, never follow a copied branch back into the original thread.
    suggestionSession(chat: string, turn: string) {
      const row = db.prepare(`SELECT s.session, t.items FROM agent_current_turns t
        JOIN agent_turn_sessions s ON s.turn=t.id
        JOIN agent_chats c ON c.id=t.chat AND c.session=s.session
        WHERE t.chat=? AND t.id=? AND t.status='completed'
          AND NOT EXISTS (SELECT 1 FROM agent_workflow_turns WHERE turn=t.id)`).get(chat, turn)
      if (!row) return
      const last = (JSON.parse(String(row.items)) as Item[]).findLast(item =>
        item.type === 'message' || item.type === 'user' || item.action?.type === 'compact')
      if (last?.type === 'message' && !last.questions?.length && last.text.trim()) return String(row.session)
    },
    history(id: string, format?: MessageText, limit = -1) {
      return db.prepare(`SELECT t.id,t.chat,t.input,t.items,t.status,t.error, d.duration_ms AS durationMs, w.run_id AS runId, w.call_index AS callIndex, w.task_key AS taskKey,
        m.started_at AS startedAt, m.usage, p.action AS patchAction,
        (SELECT json_group_array(json_object('path',path,'added',added,'removed',removed) ORDER BY idx)
         FROM agent_file_changes WHERE turn=t.source_turn) AS changes
        FROM agent_current_turns t LEFT JOIN agent_workflow_turns w ON w.turn=t.id
        LEFT JOIN agent_turn_metrics m ON m.turn=t.id
        LEFT JOIN agent_turn_patches p ON p.turn=t.id
        LEFT JOIN agent_turn_times d ON d.turn=t.source_turn WHERE t.chat=? ORDER BY t.position DESC LIMIT ?`).all(id, limit).reverse()
        .map(row => ({ ...row, id: String(row.id), input: JSON.parse(String(row.input)),
          usage: row.usage ? JSON.parse(String(row.usage)) : undefined,
          items: replay(String(row.items), format), changes: row.changes === '[]' ? undefined : JSON.parse(String(row.changes)) }))
    },
  }
}
