import type { FlowxDatabase } from '@flowx/sqlite'
import { normalizeAgentUsage, type Item } from './provider.ts'

export interface InsightOptions {
  days: number
  project?: string
  archived: boolean
  offset: number
  limit: number
  day?: string
  workflow?: string
}

const toolKinds = new Set(['command', 'read', 'search', 'list', 'edit', 'web', 'image', 'tool', 'agent', 'generate', 'dynamic'])

// Persist only bounded categories. The latest snapshot of an item supersedes its start event.
export function toolCounts(items: readonly Item[]): Record<string, number> {
  const counts = new Map<string, number>()
  const seen = new Set<string>()
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (seen.has(item.id)) continue
    seen.add(item.id)
    if (item.type !== 'activity') continue
    const kind = item.tool ? 'tool' : item.action?.type
    if (kind && toolKinds.has(kind)) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return Object.fromEntries(counts)
}

function localDay(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function emptyTotals() {
  return { sessions: 0, turns: 0, failed: 0, tools: 0, measured: 0, partial: 0,
    inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedInputTokens: 0, cacheInputTokens: 0 }
}

function metrics(value: unknown, tools: unknown, failed: boolean) {
  const totals = emptyTotals()
  totals.failed = Number(failed)
  const counts = new Map<string, number>()
  if (tools && typeof tools === 'object') {
    for (const [kind, count] of Object.entries(tools)) {
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0 || !toolKinds.has(kind)) continue
      counts.set(kind, count)
      totals.tools += count
    }
  }
  const usage = normalizeAgentUsage(value)
  if (usage) {
    totals.measured = 1
    totals.partial = Number(usage.partial === true)
    totals.inputTokens = usage.inputTokens
    totals.outputTokens = usage.outputTokens
    totals.totalTokens = usage.totalTokens
    // A provider omitting the cache counter is not reporting zero cache hits.
    if (usage.cachedInputTokens !== undefined) {
      totals.cachedInputTokens = usage.cachedInputTokens
      totals.cacheInputTokens = usage.inputTokens
    }
  }
  return { totals, counts }
}

function bucket() {
  const totals = emptyTotals()
  const chats = new Set<string>()
  function add(id: string, row: ReturnType<typeof emptyTotals>) {
    chats.add(id)
    totals.sessions = chats.size
    totals.turns++
    totals.failed += row.failed
    totals.tools += row.tools
    totals.measured += row.measured
    totals.partial += row.partial
    totals.inputTokens += row.inputTokens
    totals.outputTokens += row.outputTokens
    totals.totalTokens += row.totalTokens
    totals.cachedInputTokens += row.cachedInputTokens
    totals.cacheInputTokens += row.cacheInputTokens
  }
  return { add, totals }
}

// Attribute the individual turn, not the chat title or the current run journal. User follow-ups
// and undo actions inherit run metadata but are not executions of the workflow node.
const workflowJoins = `LEFT JOIN agent_workflow_turns w ON w.turn=t.id
  LEFT JOIN agent_tasks a ON a.turn=t.id`
const projectJoins = `JOIN agent_chats c ON c.id=t.chat JOIN agent_projects p ON p.id=c.project`
// A copied branch prefix is replayable text, not a new execution or an undated turn.
const scope = `WHERE t.source_turn=t.id AND c.archived=? AND p.hidden=0 AND (? IS NULL OR c.project=?)
    AND NOT EXISTS (SELECT 1 FROM agent_channels ch WHERE ch.chat=c.id)`
const workflowKey = `CASE WHEN w.run_id IS NOT NULL AND COALESCE(a.followup,0)=0 AND a.undo_of IS NULL
  THEN COALESCE(NULLIF(a.definition_id,''),'run:' || w.run_id) END`

export function insights(db: FlowxDatabase, options: InsightOptions) {
  const { days, day, workflow, offset, limit } = options
  const project = options.project ?? null
  const params = [Number(options.archived), project, project]
  const now = new Date()
  const midnight = (delta: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta)
  const daily = new Map<string, ReturnType<typeof bucket>>()
  for (let i = 1 - days; i <= 0; i++) daily.set(localDay(midnight(i)), bucket())

  // Historical turns without a timestamp cannot be assigned to any specific day.
  const undated = db.prepare(`SELECT COUNT(*) AS n FROM agent_current_turns t ${projectJoins} ${workflow ? workflowJoins : ''} ${scope}
    AND NOT EXISTS (SELECT 1 FROM agent_turn_metrics m WHERE m.turn=t.id)
    AND t.input->>'imported' IS NOT 1
    ${workflow ? `AND ${workflowKey}=?` : ''}`).get(...params, ...(workflow ? [workflow] : []))
  const query = db.prepare(`SELECT m.started_at,m.tools,m.usage,t.id,t.chat,t.status,w.run_id,${workflowKey} AS workflow
    FROM agent_turn_metrics m JOIN agent_current_turns t ON t.id=m.turn ${projectJoins} ${workflowJoins} ${scope}
    AND m.started_at>=? AND m.started_at<? ORDER BY m.started_at DESC, t.position DESC`)
  const overall = bucket()
  const byWorkflow = new Map<string, { summary: ReturnType<typeof bucket>; runs: Set<string> }>()
  const byRun = new Map<string, { summary: ReturnType<typeof bucket>; workflow: string; chat: string; turn: string }>()
  const byChat = new Map<string, { summary: ReturnType<typeof bucket>; turn: string }>()
  const byTool = new Map<string, number>()
  for (const row of query.iterate(...params, midnight(1 - days).getTime(), midnight(1).getTime())) {
    const key = localDay(new Date(Number(row.started_at)))
    const matchesDay = !day || key === day
    const matchesWorkflow = !workflow || row.workflow === workflow
    if (!matchesWorkflow && !matchesDay) continue
    const chat = String(row.chat)
    const { totals, counts } = metrics(row.usage ? JSON.parse(String(row.usage)) : null,
      JSON.parse(String(row.tools)), row.status === 'failed')
    // Each facet ignores its own selection, so alternate choices remain visible.
    if (matchesWorkflow) daily.get(key)?.add(chat, totals)
    if (!matchesDay) continue
    if (typeof row.workflow === 'string' && typeof row.run_id === 'string') {
      const group = byWorkflow.get(row.workflow) ?? { summary: bucket(), runs: new Set<string>() }
      group.runs.add(row.run_id)
      group.summary.add(chat, totals)
      byWorkflow.set(row.workflow, group)
      if (matchesWorkflow) {
        const run = byRun.get(row.run_id) ?? { summary: bucket(), workflow: row.workflow, chat, turn: String(row.id) }
        run.summary.add(chat, totals)
        byRun.set(row.run_id, run)
      }
    }
    if (!matchesWorkflow) continue
    overall.add(chat, totals)
    // The newest matching turn can differ from the newest turn in this conversation.
    const session = byChat.get(chat) ?? { summary: bucket(), turn: String(row.id) }
    session.summary.add(chat, totals)
    byChat.set(chat, session)
    for (const [name, n] of counts) byTool.set(name, (byTool.get(name) ?? 0) + n)
  }
  return {
    undated: Number(undated?.n ?? 0), totals: overall.totals,
    days: Array.from(daily, ([day, group]) => ({ day, ...group.totals })),
    workflows: Array.from(byWorkflow, ([workflow, group]) => ({ workflow, runs: group.runs.size, ...group.summary.totals }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.turns - a.turns),
    runs: Array.from(byRun, ([runId, { summary, ...target }]) => ({ runId, ...target, ...summary.totals }))
      .sort((a, b) => b.totalTokens - a.totalTokens).slice(0, 50),
    chats: [...byChat].slice(offset, offset + limit).map(([id, { turn, summary }]) => ({ id, turn, ...summary.totals })),
    count: byChat.size,
    tools: Array.from(byTool, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
  }
}
