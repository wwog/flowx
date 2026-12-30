import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Context } from '@flowx/kernel'
import type { JournalEvent } from '@flowx/runtime'
import type { WeixinMessage } from './index.ts'
import { isValidBlobId } from '@flowx/blobs'
import { defineNode, z } from '@flowx/sdk'

const messageType = z.enum(['text', 'image'])
const labels = { text: '文字', image: '图片' }
const waiting = z.object({
  chatId: z.string(), since: z.number(), order: z.number(), filter: z.string(), messageType: z.enum(['any', 'text', 'image']),
  definitionId: z.string(), workflowTitle: z.string().optional(),
})

async function image(ctx: Context, path: string) {
  if (isValidBlobId(path)) {
    if (!ctx.blobs?.has(path)) throw new Error('找不到图片附件')
    return Buffer.from(ctx.blobs.get(path))
  }
  if (!isAbsolute(path)) throw new Error('请填写图片绝对路径或图片附件 ID')
  const file = await open(path, 'r').catch(() => { throw new Error('无法打开图片文件') })
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('请选择不超过 8 MB 的图片文件')
    return await file.readFile()
  } finally {
    await file.close()
  }
}

export function registerNodes(ctx: Context) {
  const key = Symbol('weixin.receive')
  let live: ReturnType<typeof bind> | undefined
  function unavailable() {
    if (live) return
    return ctx.apps?.hasBinding('weixin')
      ? { message: '微信连接已断开，请在「应用」检查连接' }
      : { message: '微信未绑定，请在「应用」绑定微信' }
  }
  ctx.plugin({ name: 'weixin-node-session', inject: ['weixin'], apply(scope) {
    live = bind(scope, key)
    scope.emit('flowx/nodes-changed')
    scope.effect(() => () => {
      live = undefined
      queueMicrotask(() => scope.emit('flowx/nodes-changed'))
    })
  } })
  ctx.nodes.register(defineNode({
    name: 'weixin.send', title: '微信 · 发送消息', builtin: true, effect: 'external',
    requiresApp: 'weixin', unavailable,
    fieldRules: {
      text: { selector: 'messageType', cases: { text: 'required' } },
      path: { selector: 'messageType', cases: { image: 'required' } },
    },
    description: '发送文字或图片到绑定的微信。',
    help: '请先在本人微信给 ClawBot 发一条消息。长文字会分段发送。图片可用本机绝对路径或收取节点返回的图片附件 ID，单张最多 8 MB。发送结果不明时请先核对微信。',
    input: z.strictObject({
      messageType: messageType.default('text').meta({ title: '消息类型', enumLabels: labels, literal: true }),
      text: z.string().max(200000).optional().meta({ title: '消息内容', editor: 'multiline' }),
      path: z.string().trim().optional().meta({ title: '图片路径', description: '本机图片的绝对路径或图片附件 ID' }),
    }),
    output: z.object({ chatId: z.string(), messageId: z.string().describe('首条消息的客户端 ID'), sentAt: z.number() }),
    async execute({ messageType, text, path }, exec) {
      if (!live) throw new Error(unavailable()?.message)
      const { lifetime, session } = live
      const signal = AbortSignal.any([lifetime.signal, exec.signal])
      const source = exec.workflow && { ...exec.workflow, runId: exec.runId }
      if (messageType === 'image') {
        if (!path) throw new Error('请填写图片路径')
        return session.send(await image(ctx, path), signal, source)
      }
      if (!text?.trim()) throw new Error('请填写消息内容')
      return session.send(text, signal, source)
    },
  }))
  ctx.nodes.register(defineNode({
    name: 'weixin.receive', title: '微信 · 收取消息', builtin: true, effect: 'idempotent', resumeKey: key,
    requiresApp: 'weixin', unavailable,
    description: '等待本人微信发来的下一条匹配消息。',
    help: '带图片的消息按图片筛选，包含文字匹配正文或随图文字。最早开始的匹配等待接收消息，智能体不重复回复。图片附件 ID 在 images 中，读取失败时请检查 imageError。取消运行可结束等待。',
    input: z.strictObject({
      messageType: waiting.shape.messageType.default('any').meta({
        title: '消息类型', enumLabels: { any: '全部', ...labels }, literal: true,
      }),
      filter: z.string().optional().meta({ title: '包含文字' }),
    }),
    output: z.object({
      chatId: z.string(), messageId: z.string(), messageType, text: z.string().describe('正文或随图文字'),
      images: z.array(z.object({ id: z.string(), size: z.number(), mime: z.string() })),
      imageError: z.string().describe('图片读取失败原因，正常时为空'),
    }),
    async execute({ filter = '', messageType }, exec) {
      if (!live) throw new Error(unavailable()?.message)
      const { lifetime, restored, session, nextOrder } = live
      await restored
      lifetime.signal.throwIfAborted()
      return exec.suspend({ ...exec.workflow, chatId: session.chatId, since: Date.now(), order: nextOrder(), filter, messageType })
    },
  }))
}

function bind(ctx: Context, key: symbol) {
  const session = ctx.weixin
  let order = 0
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() })
  const pending = new Map<string, { runId: string; wait: z.infer<typeof waiting>; controller: AbortController }>()
  function watch(id: string, runId: string, payload: unknown) {
    const parsed = waiting.safeParse(payload)
    if (parsed.success && parsed.data.chatId === session.chatId) {
      order = Math.max(order, parsed.data.order)
      pending.set(id, { runId, wait: parsed.data, controller: new AbortController() })
    }
  }
  function forget(id: string) {
    pending.get(id)?.controller.abort()
    pending.delete(id)
  }
  ctx.on('flowx/run-event', ({ runId, event }: { runId: string; event: JournalEvent }) => {
    const { node, waitId, payload } = event.data
    if (event.type === 'step/waiting' && node === 'weixin.receive') watch(String(waitId), runId, payload)
    if (event.type === 'wait/resolved') forget(String(waitId))
    if (event.type === 'run/cancelled') for (const [id, item] of pending) if (item.runId === runId) forget(id)
  })
  const restored = ctx.workflows.listWaits({ onlyOpen: true }).then(waits => {
    for (const wait of waits) {
      if (wait.node === 'weixin.receive') watch(wait.waitId, wait.runId, wait.payload)
    }
  })

  async function receive(message: WeixinMessage) {
    await restored
    const type = message.hasImages ? 'image' : 'text'
    // Two runs can start waiting within the same millisecond, even across restart.
    for (const [id, { wait, runId, controller }] of [...pending].sort((a, b) => a[1].wait.order - b[1].wait.order)) {
      if (message.waitId && id !== message.waitId) continue
      if (message.createdAt < wait.since || !message.text.includes(wait.filter) ||
          (wait.messageType !== 'any' && wait.messageType !== type)) continue
      const signal = AbortSignal.any([controller.signal, lifetime.signal])
      signal.throwIfAborted()
      // Claim before download and resume. Redelivery can only finish this same wait.
      message.claim(id)
      const images = []
      let imageError = ''
      if (message.hasImages) {
        try {
          const blobs = ctx.blobs
          if (!blobs) throw new Error('Missing blob store')
          const files = await message.images(signal)
          signal.throwIfAborted()
          for (const { bytes, mime } of files) images.push({ ...blobs.put(bytes), mime })
        } catch {
          imageError = '无法读取微信图片，请检查附件存储、图片格式和大小。'
        }
      }
      lifetime.signal.throwIfAborted()
      if (controller.signal.aborted) return true
      await ctx.workflows.resume(id, {
        chatId: session.chatId, messageId: message.messageId, text: message.text, messageType: type, images, imageError,
      }, key)
      session.recordWorkflowMessage({ action: 'received', id: message.messageId, text: message.text,
        runId, definitionId: wait.definitionId, workflowTitle: wait.workflowTitle,
        images: images.map(image => image.id), attachmentError: imageError || undefined })
      return true
    }
    return false
  }
  ctx.effect(() => session.receive(receive))
  return { session, lifetime, restored, nextOrder: () => ++order }
}
