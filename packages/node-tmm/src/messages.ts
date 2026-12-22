import { z } from '@flowx/sdk'
import type { Message, Session } from '@flowx/app-tmm'

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,23}$/)
export const actions = z.array(z.object({
  id, label: z.string().trim().min(1).max(20).regex(/^[^\x00-\x1f]+$/),
})).max(4).refine(items => new Set(items.map(item => item.id)).size === items.length, '按钮 ID 不能重复')

export const receipt = z.object({
  account: z.string(), chatId: z.string(), messageId: z.string(), taskId: z.string(),
  actions, sentAt: z.number(), expires: z.number(),
})
export type Receipt = z.infer<typeof receipt>

export const replyTo = z.object({ message: receipt, action: id.optional() })
export const waiting = z.object({
  account: z.string(), since: z.number(), chatId: z.string(), sender: z.string(),
  filter: z.string(), replyTo: replyTo.optional(),
})
type Waiting = z.infer<typeof waiting>

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function card(sent: Receipt, text: string) {
  const buttons = sent.actions.map(({ id, label }, i) =>
    '<button type="button" class="sw-btn-' + (i ? 'neutral' : 'primary') + '" data-sw-action="' + id + '">' +
    escape(label) + '</button>').join('')
  const raw = '<article class="sw-card sw-theme-light" data-sw-vendor="superworkflow" data-sw-card="1"' +
    ' data-sw-interactive="true" data-sw-amid="' + sent.messageId + '" data-sw-chat="' + escape(sent.chatId) +
    '" data-sw-expires="' + sent.expires + '" data-sw-allowed=""><h2 class="sw-title">Flowx</h2>' +
    '<div class="sw-body">' + escape(text).replace(/\r?\n/g, '<br>') + '</div>' +
    '<div class="sw-actions">' + buttons + '</div></article>'
  const body = JSON.stringify({ kind: 'workflow-card', taskId: sent.taskId, raw })
  if (Buffer.byteLength(body) > 24000) throw new Error('TMM 卡片内容过长')
  return body
}

function parse(text?: string) {
  try { return JSON.parse(text || '') } catch { return null }
}

function envelope(message: Message) {
  if (message.msgType % 100 !== 22 || message.content.length > 512000) return
  const data = parse(message.content)
  if (data?.kind) return data
  if (typeof data?.raw === 'string') return parse(Buffer.from(data.raw, 'base64').toString())
  if (Array.isArray(data?.raw)) return parse(Buffer.from(data.raw).toString())
}

function match(wait: Waiting, msg: Message, quote?: Message) {
  if (msg.status !== 9 || !msg.amid || !msg.sender || msg.sequence <= 0 || msg.sendTime < wait.since ||
      (wait.sender && wait.sender !== msg.sender)) return
  const sent = wait.replyTo?.message
  const body = envelope(msg)
  const reply = body?.kind === 'workflow-response' ? body.json : undefined
  const extra = parse(msg.extra)
  if (sent) {
    if (msg.amid === sent.messageId || msg.aChatId !== sent.chatId || extra?.act === 1 ||
        (extra?.mids?.length && extra.mids[0] !== sent.messageId)) return
    const quoted = quote?.amid === sent.messageId && quote.aChatId === sent.chatId && quote.sequence < msg.sequence
    if (!sent.actions.length || extra?.act === 2 || quote) {
      if (!quoted) return
    }
    if (sent.actions.length && (
      msg.sendTime >= sent.expires * 1000 || reply?.cardId !== sent.messageId || reply.taskId !== sent.taskId ||
      !sent.actions.some(a => a.id === reply.action && a.label === reply.label) ||
      (wait.replyTo?.action && wait.replyTo.action !== reply.action)
    )) return
  }
  const label = typeof reply?.label === 'string' ? reply.label : ''
  const action = typeof reply?.action === 'string' ? reply.action : ''
  const text = msg.msgType % 100 === 1 ? parse(msg.content)?.text : label
  if (typeof text !== 'string' || (wait.filter && !text.includes(wait.filter))) return
  return { chatId: msg.aChatId, messageId: msg.amid, sender: msg.sender, text, action, label, type: msg.msgType }
}

// Read SDK history, including replies received between the send receipt and suspension or during downtime.
export async function firstMatch(client: Session, wait: Waiting) {
  if (client.account !== wait.account) return
  const { sdk } = client
  const sent = wait.replyTo?.message
  const self = client.account.split('/')[1]
  let after = 0
  if (sent) {
    const { message } = await sdk.getMessage(sent.messageId)
    if (!message || message.sender !== self || message.aChatId !== wait.chatId ||
        message.amid !== sent.messageId || message.status !== 9) return
    if (sent.actions.length) {
      const body = envelope(message)
      if (body?.kind !== 'workflow-card' || body.taskId !== sent.taskId) return
    }
    after = message.sequence
  }
  const chats = wait.chatId ? [wait.chatId] : (await sdk.getAllChatList())
    .filter(c => c.aChatId && c.displayTime >= wait.since).map(c => c.aChatId)
  let earliest: { time: number; output: NonNullable<ReturnType<typeof match>> } | undefined
  for (const chat of chats) {
    let seq = Number.MAX_SAFE_INTEGER, id = Number.MAX_SAFE_INTEGER
    while (client.current()) {
      const page = await sdk.getOlderMessages(chat, seq, id, 100, false)
      for (const msg of page.messages) {
        if (msg.sequence <= after || msg.aChatId !== chat || (earliest && msg.sendTime > earliest.time)) continue
        if (!sent && msg.sender === self) continue
        const output = match(wait, msg, page.quotedMessages[msg.amid])
        if (output) earliest = { time: msg.sendTime, output }
      }
      const last = page.messages.at(-1)
      if (!last || page.messages.length < 100 || last.sequence <= after || last.sendTime < wait.since ||
          (seq === last.sequence && id === last.id)) break
      seq = last.sequence
      id = last.id
    }
  }
  return earliest?.output
}
