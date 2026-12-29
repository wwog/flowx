import { toUSVString } from 'node:util'
import type { FlowxDatabase } from '@flowx/sqlite'
import type { AgentProvider, HistoryMessage, Item } from './provider.ts'

const limit = 64000
const maxTurns = 32
const eligible = `chat=? AND status='completed' AND json_extract(input,'$.to') IS NULL`

export type MessageText = AgentProvider['messageText']

// Read only conversation fields for counts and model history. In particular
// neither path needs to materialize attachments or tool payloads.
export const conversation = `(SELECT json_group_array(json_object('type',value->>'type','text',value->>'text',
    'phase',value->>'phase','questions',value->'questions') ORDER BY key)
  FROM json_each(t.items) WHERE value->>'type' IN ('message','user'))`

export function replay(raw: string, format: MessageText) {
  const items: Item[] = JSON.parse(raw)
  if (!format) return items
  return items.filter(item => {
    if (item.type !== 'message' || item.questions?.length) return true
    item.text = format(item.text, item.phase)
    return !!item.text
  })
}

interface RetainedTurn {
  id: string
  units: number
  partial: boolean
}

// The sender and the preview must agree on message merging, UTF-16 slicing and
// the first excluded turn. Never select tool payloads or binary attachments.
export function historyMessages(db: FlowxDatabase, id: string, format?: MessageText, before?: string, retained?: RetainedTurn[]): HistoryMessage[] {
  const rows = db.prepare(`SELECT id,json_extract(input,'$.text') AS prompt, ${conversation} AS items
    FROM agent_current_turns t WHERE ${eligible}
    AND (? IS NULL OR position < (SELECT position FROM agent_current_turns WHERE id=? AND chat=t.chat))
    ORDER BY position DESC LIMIT ?`)
  const messages: HistoryMessage[] = []
  let remaining = limit
  for (const row of rows.iterate(id, before ?? null, before ?? null, maxTurns)) {
    const prompt = String(row.prompt)
    const replies: HistoryMessage[] = []
    for (const { type, text } of replay(String(row.items), format)) {
      if (!text) continue
      const last = replies.at(-1)
      if (type === 'message' && last?.role === 'assistant') last.text += '\n' + text
      else replies.push({ role: type === 'user' ? 'user' : 'assistant', text })
    }
    const length = replies.reduce((n, item) => n + item.text.length, 0)
    // Only the latest turn may be truncated. Reserve half for its prompt when
    // both sides are too long, then prioritize the most recent replies.
    if (messages.length && prompt.length + length > remaining) break
    const available = remaining
    const size = Math.min(prompt.length, Math.max(remaining - length, remaining / 2))
    remaining -= size
    for (const { role, text } of replies.reverse()) {
      if (!remaining) break
      const part = toUSVString(text.slice(0, remaining))
      messages.push({ role, text: part })
      remaining -= part.length
    }
    if (size) messages.push({ role: 'user', text: toUSVString(prompt.slice(0, size)) })
    if (remaining < available) retained?.push({ id: String(row.id), units: available - remaining, partial: prompt.length + length > available })
    if (remaining <= 0) break
  }
  return messages.reverse()
}

// Counting all eligible turns is only needed by the UI, not on the send path.
export function historyPreview(db: FlowxDatabase, id: string, format?: MessageText) {
  const turns: RetainedTurn[] = []
  historyMessages(db, id, format, undefined, turns)
  const count = db.prepare(`SELECT count(*) AS total FROM agent_current_turns WHERE ${eligible}`).get(id)
  const mode: 'messages' = 'messages'
  return {
    mode, limit, maxTurns, used: turns.reduce((sum, turn) => sum + turn.units, 0),
    retained: turns.length, total: Number(count?.total ?? 0), turns: turns.reverse(),
  }
}
