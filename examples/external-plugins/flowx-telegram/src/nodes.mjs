import { randomBytes } from 'node:crypto'
import { upload } from './api.mjs'

const targetHelp = '聊天 ID 留空发给本人，群组须先在 Apps 授权。'
const labels = { text: '文字', image: '图片', file: '文件' }

export function registerNodes(ctx, current) {
  const { z } = ctx.nodes
  const resumeKey = Symbol('telegram')
  const chatId = z.string().trim().optional().meta({ title: '聊天 ID', description: '留空为本人私聊，群组 ID 见 Apps' })
  const messageId = z.string().regex(/^[1-9]\d*$/).meta({ title: '消息 ID' })
  const text = z.string().min(1).max(4096).meta({ title: '消息内容', editor: 'multiline' })
  const messageType = z.enum(['text', 'image', 'file'])
  const message = z.object({
    chatId: z.string(), messageId: z.string(), userId: z.string(), text: z.string(), messageType,
    attachmentId: z.string(), filename: z.string(), mime: z.string(), size: z.number(), attachmentError: z.string(),
  })
  const output = z.object({ chatId: z.string(), messageId: z.string(), messageIds: z.array(z.string()) })
  const receive = z.strictObject({
    chatId,
    messageType: z.enum(['any', 'text', 'image', 'file']).default('any').meta({
      title: '消息类型', enumLabels: { any: '全部', ...labels }, literal: true,
    }),
    filter: z.string().optional().meta({ title: '包含文字' }),
  })
  const trigger = z.strictObject({
    chatId: chatId.meta({ title: '聊天 ID', description: '留空为本人私聊', literal: true }),
    messageType: receive.shape.messageType,
    filter: z.string().optional().meta({ title: '消息前缀', description: '例如 /report，留空匹配全部', literal: true }),
  })
  function register(node) {
    ctx.nodes.register({ requiresApp: 'telegram', effect: 'external', ...node })
  }
  async function context(input, exec) {
    const live = await current()
    const id = live.target(input.chatId)
    const signal = AbortSignal.any([live.signal, exec.signal])
    signal.throwIfAborted()
    return { live, id, api: live.api, signal }
  }
  register({
    name: 'telegram.send', title: 'Telegram · 发送消息', description: '发送文字、图片或文件。',
    help: targetHelp + '文字每 4096 字符分段，输出首条 messageId 和全部 messageIds。图片支持 JPEG、PNG，文件和图片最多 8 MB，说明最多 1024 字符。结果不明时请先核对聊天记录。',
    fieldRules: {
      text: { selector: 'messageType', cases: { text: 'required', image: 'optional', file: 'optional' } },
      path: { selector: 'messageType', cases: { image: 'required', file: 'required' } },
      filename: { selector: 'messageType', cases: { file: 'optional' } },
    },
    input: z.strictObject({
      chatId, messageType: messageType.default('text').meta({ title: '消息类型', enumLabels: labels, literal: true }),
      text: z.string().max(200000).optional().meta({ title: '文字或说明', editor: 'multiline' }),
      path: z.string().trim().optional().meta({ title: '主机绝对路径或附件 ID' }),
      filename: z.string().trim().max(200).optional().meta({ title: '文件名' }),
    }),
    output,
    async execute(input, exec) {
      const { id, api, signal } = await context(input, exec)
      let messages
      if (input.messageType === 'text') {
        messages = await api.sendText(id, input.text || '', signal)
      } else {
        if (!input.path || Array.from(input.text || '').length > 1024) throw new Error('请检查文件路径和说明长度')
        messages = [await upload(api, ctx.blobs, input, id, signal)]
      }
      const messageIds = messages.map(m => String(m.message_id))
      return { chatId: id, messageId: messageIds[0], messageIds }
    },
  })
  register({
    name: 'telegram.edit', title: 'Telegram · 编辑消息', description: '修改机器人发出的文字。',
    help: targetHelp + '填写原消息 ID 和完整的新文字，每条最多 4096 字符。',
    input: z.strictObject({ chatId, messageId, text }), output: z.object({ chatId: z.string(), messageId: z.string() }),
    async execute(input, exec) {
      const { id, api, signal } = await context(input, exec)
      await api.call('editMessageText', { chat_id: id, message_id: Number(input.messageId), text: input.text,
        link_preview_options: { is_disabled: true } }, signal)
      return { chatId: id, messageId: input.messageId }
    },
  })
  register({
    name: 'telegram.delete', title: 'Telegram · 删除消息', description: '删除指定聊天中的消息。',
    help: targetHelp + '删除后无法撤销，受 Telegram 消息时限和机器人权限限制。',
    input: z.strictObject({ chatId, messageId }), output: z.object({ deleted: z.boolean() }),
    async execute(input, exec) {
      const { id, api, signal } = await context(input, exec)
      await api.call('deleteMessage', { chat_id: id, message_id: Number(input.messageId) }, signal)
      return { deleted: true }
    },
  })
  register({
    name: 'telegram.confirm', title: 'Telegram · 交互确认', description: '发出按钮，等待本人确认或拒绝。',
    help: targetHelp + '仅绑定本人可选择。输出 approved 布尔值，可接条件判断。取消运行后按钮失效。',
    input: z.strictObject({ chatId, question: text.meta({ title: '问题', editor: 'multiline' }) }),
    output: z.object({ approved: z.boolean(), chatId: z.string(), messageId: z.string(), userId: z.string() }),
    resumeKey,
    async execute(input, exec) {
      const { live, id, api, signal } = await context(input, exec)
      const nonce = randomBytes(16).toString('hex')
      const [msg] = await api.sendText(id, input.question, signal, {
        inline_keyboard: [[{ text: '确认', callback_data: 'yes:' + nonce }, { text: '拒绝', callback_data: 'no:' + nonce }]],
      })
      signal.throwIfAborted()
      live.target(id)
      return exec.suspend({ binding: live.binding, chatId: id, messageId: String(msg.message_id), nonce })
    },
  })
  register({
    name: 'telegram.receive', title: 'Telegram · 收取消息', description: '等待本人的下一条匹配消息。',
    help: targetHelp + '最早开始的匹配等待独占消息。筛选正文或随附说明，附件保存到本机，返回 attachmentId，失败原因见 attachmentError。',
    input: receive, output: message, resumeKey, effect: 'idempotent',
    async execute(input, exec) {
      const { live, id } = await context(input, exec)
      const order = (ctx.storage.get('order') ?? 0) + 1
      ctx.storage.set('order', order)
      return exec.suspend({ binding: live.binding, chatId: id, order, since: Math.floor(Date.now() / 1000),
        messageType: input.messageType, filter: input.filter || '' })
    },
  })
  register({
    name: 'trigger.telegram', title: 'Telegram · 消息触发', description: '本人发来匹配消息时启动工作流。',
    help: '聊天 ID 留空仅接收本人私聊。群组须授权且只接受本人发言。前缀区分大小写，等待节点优先。使用 {{input.text}}、{{input.chatId}}、{{input.messageId}}、{{input.attachmentId}} 读取消息。保存后开启自动触发。',
    input: trigger, output: message, effect: 'pure',
    execute() { throw new Error('消息触发器只能用作工作流入口') },
  })
  ctx.plugin({
    name: 'telegram-trigger-info', inject: ['triggers'],
    apply(scope) {
      scope.triggers.register({ name: 'telegram', title: 'Telegram · 消息触发', plugin: 'flowx-telegram' })
    },
  })
  return { resumeKey, trigger }
}
