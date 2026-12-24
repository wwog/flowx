import type { FlowxDatabase } from '@flowx/sqlite'
import { HttpError } from '@flowx/server'
import type { WorkflowOrigin, IssueLink } from './provider.ts'
import type { Project, Turn } from './store.ts'
import type { Workspace } from './worktree.ts'

export interface TaskOrigin extends WorkflowOrigin {
  worktree?: boolean
  issue?: IssueLink
  undoOf?: string
  followup?: boolean
}

export interface Task extends TaskOrigin {
  turn: string
  chat: string
  project: string
  title: string
  created: number
  status: Turn['status']
  archived: boolean
  workspace?: Workspace
  undoStatus?: Turn['status'] | 'unconfirmed'
}

export function issueKey(issue: IssueLink) {
  return JSON.stringify([issue.app, issue.site, issue.project, issue.kind ?? '', issue.id])
}

export function checkBinding(project: Project, issue: IssueLink) {
  const binding = project.bindings[issue.app]
  if (!binding || binding.site !== issue.site || binding.key !== issue.project ||
    !(issue.app === 'tapd' && ['bug', 'story', 'task'].includes(issue.kind ?? '') && /^\d+$/.test(issue.id) ||
      issue.app === 'jira' && !issue.kind && /^[A-Z][A-Z0-9_]*-\d+$/.test(issue.id) && issue.id.startsWith(binding.key + '-'))) {
    throw new HttpError(400, 'INVALID_ISSUE', '事项与本地项目绑定不匹配，请检查应用、站点、项目和事项编号')
  }
}

export function taskStore(db: FlowxDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), archive_days INTEGER NOT NULL, concurrency INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO agent_settings VALUES (1,3,1);
    CREATE TABLE IF NOT EXISTS agent_tasks (
      turn TEXT PRIMARY KEY REFERENCES agent_workflow_turns(turn), created INTEGER NOT NULL,
      attempt INTEGER NOT NULL, definition_id TEXT, workflow_title TEXT, issue_key TEXT, issue TEXT, worktree INTEGER NOT NULL,
      workspace TEXT, followup INTEGER NOT NULL, undo_of TEXT REFERENCES agent_tasks(turn)
    );
    CREATE INDEX IF NOT EXISTS agent_workflow_step ON agent_workflow_turns(run_id,call_index);
    CREATE INDEX IF NOT EXISTS agent_issue_history ON agent_tasks(issue_key);
    CREATE INDEX IF NOT EXISTS agent_undo ON agent_tasks(undo_of);
  `)
  function settings() {
    return db.prepare('SELECT archive_days AS archiveDays,concurrency FROM agent_settings WHERE id=1').get() as
      { archiveDays: number; concurrency: number }
  }
  function tasks(where: string, ...params: (string | number)[]): Task[] {
    return db.prepare(`SELECT a.turn,a.created,a.attempt,a.definition_id AS definitionId,a.workflow_title AS workflowTitle,
      a.issue,a.worktree,a.workspace,a.followup,a.undo_of AS undoOf,w.run_id AS runId,w.call_index AS callIndex,w.task_key AS taskKey,
      c.project,p.name AS projectName,c.title,c.archived,t.chat,t.status,
      (SELECT CASE WHEN json_extract(r.workspace,'$.merged') IS NOT NULL THEN 'completed'
        WHEN json_extract(r.workspace,'$.applying') THEN 'unconfirmed' ELSE u.status END FROM agent_tasks r JOIN agent_turns u ON u.id=r.turn
       WHERE r.undo_of=a.turn ORDER BY r.rowid DESC LIMIT 1) AS undoStatus
      FROM agent_tasks a JOIN agent_workflow_turns w ON a.turn=w.turn JOIN agent_turns t ON t.id=a.turn
      JOIN agent_named_chats c ON c.id=t.chat JOIN agent_projects p ON p.id=c.project WHERE p.hidden=0 AND ${where}`)
      .all(...params).map(row => ({
        ...row, followup: !!row.followup, archived: !!row.archived, worktree: !!row.worktree,
        issue: row.issue ? JSON.parse(String(row.issue)) : undefined,
        workspace: row.workspace ? JSON.parse(String(row.workspace)) : undefined,
      }) as unknown as Task)
  }
  return {
    settings,
    configure(archiveDays: number, concurrency: number) {
      db.prepare('UPDATE agent_settings SET archive_days=?,concurrency=? WHERE id=1').run(archiveDays, concurrency)
    },
    archive(now = Date.now()) {
      const { archiveDays } = settings()
      if (!archiveDays) return []
      // A workflow may resume a personal chat. Only the first turn determines ownership.
      return db.prepare(`UPDATE agent_chats AS c SET archived=1 WHERE archived=0 AND updated<=?
        AND NOT EXISTS (SELECT 1 FROM agent_chat_pins WHERE chat=c.id)
        AND (SELECT id FROM agent_turns WHERE chat=c.id ORDER BY rowid LIMIT 1) IN (SELECT turn FROM agent_workflow_turns)
        AND NOT EXISTS (SELECT 1 FROM agent_turns WHERE chat=c.id AND status IN ('queued','running'))
        RETURNING id`).all(now - archiveDays * 86400000).map(row => String(row.id))
    },
    create(turn: string, origin: TaskOrigin, created: number) {
      db.prepare(`INSERT INTO agent_workflow_turns(turn,run_id,call_index,task_key) VALUES (?,?,?,?)`)
        .run(turn, origin.runId, origin.callIndex, origin.taskKey || null)
      db.prepare(`INSERT INTO agent_tasks(turn,created,attempt,definition_id,workflow_title,issue_key,issue,worktree,followup,undo_of)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(turn, created, origin.attempt ?? 1, origin.definitionId ?? null, origin.workflowTitle ?? null,
        origin.issue ? issueKey(origin.issue) : null, origin.issue ? JSON.stringify(origin.issue) : null,
        Number(!!origin.worktree), Number(!!origin.followup), origin.undoOf ?? null)
    },
    record(turn: string, workspace: Workspace) {
      db.prepare('UPDATE agent_tasks SET workspace=? WHERE turn=?').run(JSON.stringify(workspace), turn)
    },
    queue() {
      return [...tasks("t.status IN ('running','queued') ORDER BY a.rowid"),
        ...tasks("c.archived=0 AND t.status NOT IN ('running','queued') ORDER BY a.rowid DESC LIMIT 50")]
    },
    forIssue(issue: IssueLink) {
      return tasks('a.issue_key=? ORDER BY a.rowid DESC', issueKey(issue))
    },
    step(runId: string, callIndex: number, attempt: number): Task | undefined {
      return tasks('w.run_id=? AND w.call_index=? AND a.attempt=? AND a.undo_of IS NULL AND a.followup=0',
        runId, callIndex, attempt)[0]
    },
    latest(chat: string): Task | undefined {
      return tasks('c.id=? ORDER BY a.rowid DESC LIMIT 1', chat)[0]
    },
    forChat(chat: string) {
      return tasks('c.id=? ORDER BY a.rowid DESC', chat)
    },
    get(turn: string): Task | undefined {
      return tasks('a.turn=?', turn)[0]
    },
  }
}
