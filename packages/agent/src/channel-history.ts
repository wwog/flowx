import type { BlobStore } from '@flowx/blobs'
import { withTransaction, type FlowxDatabase } from '@flowx/sqlite'
import type { ChannelWorkflowMessage } from './provider.ts'

type Run = Pick<ChannelWorkflowMessage, 'runId' | 'definitionId' | 'workflowTitle'>
interface Receipt {
  channel: string
  text: string
  runs: Run[]
  images: string[]
  filename?: string
  attachmentError?: string
  status?: 'edited' | 'deleted'
}

// Anchor receipts to the last started turn without manufacturing a user
// message or changing the chat's current question.
export function channelHistory(db: FlowxDatabase, touch: (chat: string, time: number) => void) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_channel_workflow_messages (
    id INTEGER PRIMARY KEY, chat TEXT NOT NULL REFERENCES agent_channels(chat),
    direction TEXT NOT NULL, message TEXT NOT NULL, after_turn TEXT REFERENCES agent_turns(id),
    created INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(chat,direction,message)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_channel_timeline ON agent_channel_workflow_messages(chat,id)')
  const columns = 'id,chat,direction,after_turn AS afterTurn,created,data'
  const table = 'agent_channel_workflow_messages'
  function view({ data, ...row }: Record<string, unknown>) {
    const { images, ...content }: Receipt = JSON.parse(String(data))
    return { ...row, afterTurn: row.afterTurn, ...content, imageCount: images.length }
  }
  function record(chat: string, channel: string, input: ChannelWorkflowMessage, blobs?: BlobStore) {
    const { id, action, runId, definitionId, workflowTitle, text = '', filename } = input
    const direction = action === 'received' ? 'received' : 'sent'
    const run = { runId, definitionId, workflowTitle }
    const previous = db.prepare(`SELECT id,data FROM ${table} WHERE chat=? AND direction=? AND message=?`)
      .get(chat, direction, id)
    if (previous) {
      // One Telegram message can start multiple workflows. Keep all run links on one row.
      const data: Receipt = JSON.parse(String(previous.data))
      const known = data.runs.some(r => r.runId === runId)
      if (!known) data.runs.push(run)
      if (action === 'deleted') {
        data.status = action
        data.text = ''
        data.images = []
        delete data.filename
        delete data.attachmentError
      } else if (action === 'edited' && data.status !== 'deleted') {
        data.status = action
        data.text = text
      } else if (known) return
      return view(db.prepare(`UPDATE ${table} SET data=? WHERE id=? RETURNING ${columns}`)
        .get(JSON.stringify(data), previous.id)!)
    }
    if (action === 'edited' || action === 'deleted') return
    const data: Receipt = { channel, text, runs: [run], images: [], filename, attachmentError: input.attachmentError }
    for (const image of input.images ?? []) {
      try {
        if (!blobs) throw new Error('Missing blob store')
        data.images.push(typeof image === 'string' ? image : blobs.put(image).id)
      } catch { data.attachmentError = '图片未能保存，请在原会话中查看。' }
    }
    return append(chat, direction, id, data)
  }
  function append(chat: string, direction: string, id: string, data: Receipt) {
    const now = Date.now()
    return withTransaction(db, () => {
      const row = db.prepare(`INSERT INTO ${table}(chat,direction,message,after_turn,created,data)
        VALUES (?,?,?,(SELECT id FROM agent_turns WHERE chat=? ORDER BY rowid DESC LIMIT 1),?,?)
        RETURNING ${columns}`).get(chat, direction, id, chat, now, JSON.stringify(data))!
      touch(chat, now)
      db.prepare('UPDATE agent_chats SET updated=? WHERE id=?').run(now, chat)
      return view(row)
    })
  }
  return {
    record,
    digest(chat: string, occurrence: string, text: string, channel = '定时汇总') {
      return append(chat, 'summary', occurrence, { channel, runs: [], text, images: [] })
    },
    list(chat: string, limit = -1) {
      return db.prepare(`SELECT ${columns} FROM ${table} WHERE chat=? ORDER BY id DESC LIMIT ?`).all(chat, limit).reverse().map(view)
    },
    image(chat: string, id: number, index: number) {
      const row = db.prepare(`SELECT data FROM ${table} WHERE chat=? AND id=?`).get(chat, id)
      if (row) return (JSON.parse(String(row.data)) as Receipt).images[index]
    },
  }
}
