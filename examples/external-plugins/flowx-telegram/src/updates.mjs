import { createHash } from 'node:crypto'
import { imageType } from './api.mjs'

function incoming(raw) {
  if (!Number.isSafeInteger(raw.message_id) || !Number.isSafeInteger(raw.date)) return
  const photo = raw.photo?.at(-1)
  const file = photo || raw.document
  if (!file && !raw.text) return
  return {
    chatId: String(raw.chat.id), userId: String(raw.from.id), messageId: String(raw.message_id),
    messageType: photo ? 'image' : file ? 'file' : 'text', text: raw.text || raw.caption || '',
    filename: file?.file_name || (photo ? 'photo.jpg' : ''), mime: file?.mime_type || '',
    attachment: file && { id: file.file_id, size: file.file_size || 0 },
  }
}

async function materialize(ctx, live, { attachment, ...message }) {
  const data = { ...message, attachmentId: '', size: 0, attachmentError: '' }
  if (attachment) {
    try {
      const bytes = await live.api.download(attachment, live.signal)
      live.target(message.chatId)
      if (message.messageType === 'image') data.mime = imageType(bytes)
      const blob = ctx.blobs.put(bytes)
      data.attachmentId = blob.id
      data.size = blob.size
    } catch {
      data.attachmentError = '附件读取失败，请检查格式、8 MB 限制及附件存储。'
    }
  }
  return data
}

async function callback(ctx, live, key, query) {
  const msg = query.message
  const chatId = String(msg?.chat?.id)
  const messageId = String(msg?.message_id)
  const userId = String(query.from?.id)
  const match = /^(yes|no):([0-9a-f]{32})$/.exec(query.data)
  let text = '此操作不可用或已处理'
  if (match && userId === live.saved.owner && (chatId === userId || live.saved.groups.some(g => g.id === chatId))) {
    const waits = await ctx.workflows.listWaits({ onlyOpen: true })
    const wait = waits.find(w => w.node === 'telegram.confirm' && w.payload.binding === live.binding &&
      w.payload.nonce === match[2] && w.payload.chatId === chatId && w.payload.messageId === messageId)
    if (wait) {
      live.target(chatId)
      const approved = match[1] === 'yes'
      await ctx.workflows.resume(wait.waitId, { approved, chatId, messageId, userId }, key)
      text = approved ? '已确认' : '已拒绝'
    }
  }
  await live.api.call('answerCallbackQuery', { callback_query_id: query.id, text }, live.signal).catch(() => {})
}

async function select(ctx, live, nodes, msg, date) {
  const matches = config => (config.chatId || live.saved.owner) === msg.chatId &&
    (config.messageType === 'any' || config.messageType === msg.messageType)
  const waits = await ctx.workflows.listWaits({ onlyOpen: true })
  live.target(msg.chatId)
  const wait = waits.filter(({ node, payload: p }) => node === 'telegram.receive' &&
    p.binding === live.binding && p.since <= date && matches(p) && msg.text.includes(p.filter))
    .sort((a, b) => a.payload.order - b.payload.order)[0]
  if (wait) return { waitId: wait.waitId }
  const starts = []
  for (const record of ctx.definitions.list()) {
    const { id, revision } = record
    if (!ctx.definitions.triggersEnabled(id)) continue
    const def = ctx.definitions.load(record)
    for (const trigger of def.triggers) {
      if (trigger.type !== 'telegram' || !def.graph.edges.some(edge => edge.from === trigger.id)) continue
      const config = nodes.trigger.safeParse(trigger.config)
      if (config.success && matches(config.data) && msg.text.startsWith(config.data.filter || '')) {
        starts.push({ id, revision, triggerId: trigger.id })
        break
      }
    }
  }
  if (starts.length) return { starts }
  if (live.saved.chat && msg.chatId === live.saved.owner && msg.messageType !== 'file') {
    return { chat: live.saved.chat }
  }
}

export async function dispatch(ctx, live, nodes, update) {
  if (update.callback_query) return callback(ctx, live, nodes.resumeKey, update.callback_query)
  const raw = update.message
  if (!raw || !live.authorize(raw)) return
  const msg = incoming(raw)
  if (!msg) return
  // The cursor is committed after the consumer. Pin the routing decision first
  // so a crash cannot deliver the same message to a different wait or Agent.
  const saved = ctx.storage.get('delivery')
  const route = saved?.id === update.update_id ? saved.route : await select(ctx, live, nodes, msg, raw.date)
  live.target(msg.chatId)
  if (!route) return
  ctx.storage.set('delivery', { id: update.update_id, route })
  if (route.chat) {
    if (route.chat === live.saved.chat) live.agent(msg)
    return
  }
  const input = await materialize(ctx, live, msg)
  if (route.waitId) {
    const wait = await ctx.workflows.getWait(route.waitId)
    if (wait?.status !== 'open') return
    live.target(msg.chatId)
    await ctx.workflows.resume(wait.waitId, input, nodes.resumeKey)
    return
  }
  let issue = ''
  for (const { id, revision, triggerId } of route.starts) {
    live.target(msg.chatId)
    if (!ctx.definitions.triggersEnabled(id) || ctx.definitions.get(id)?.revision !== revision) continue
    const runId = 'telegram-' + createHash('sha256').update(JSON.stringify([live.binding, msg.chatId, msg.messageId, id])).digest('hex')
    try {
      await ctx.workflows.start(id, input, { runId, trigger: { type: 'telegram', definitionId: id, triggerId } })
    } catch (error) {
      if (error.code === 'RUN_ALREADY_EXISTS') continue
      // A rejected canvas cannot consume this event. For a storage failure
      // keep the cursor and replay the pinned route with the same run IDs.
      if (!['INVALID_GRAPH', 'NODE_NOT_FOUND', 'SCHEMA_VALIDATION'].includes(error.code)) throw error
      issue = '未能启动工作流，请检查画布及自动触发开关。'
    }
  }
  return issue
}
