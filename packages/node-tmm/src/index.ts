import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import type { JournalEvent } from '@flowx/runtime'
import { defineNode, z } from '@flowx/sdk'
import { send } from '@flowx/app-tmm'
import { actions, card, firstMatch, receipt, replyTo, waiting } from './messages.ts'

export const inject = ['nodes', 'workflows', 'tmm']
const chat = { title: '会话', appOptions: { app: 'tmm', depends: [] } }

export function apply(ctx: Context) {
  const key = Symbol('tmm.receive')
  ctx.nodes.register(defineNode({
    name: 'tmm.send', title: 'TMM · 发送消息', builtin: true, effect: 'external',
    description: '发送文本，可添加操作按钮。',
    help: '收到发送成功回执后立即继续。添加 1 至 4 个按钮后发送交互卡片，按钮有效期为 24 小时。需要回复时，在后续的「TMM · 收取消息」中选择本节点。',
    input: z.object({
      chatId: z.string().trim().min(1).meta(chat),
      text: z.string().min(1).refine(t => !!t.trim()).meta({ title: '消息内容', editor: 'multiline' }),
      actions: actions.optional().meta({ title: '操作按钮', editor: 'tmm-actions' }),
    }),
    output: receipt,
    async execute(input, exec) {
      const client = await ctx.tmm.session()
      const { chatId, text, actions = [] } = input
      const available = await client.sdk.getChat(chatId).catch(() => null)
      if (!available || !client.current()) throw new Error('TMM 会话不可用，请重新选择')
      const sentAt = Date.now()
      const sent = { account: client.account, chatId, actions, sentAt, messageId: randomUUID(), taskId: randomUUID(),
        expires: actions.length ? Math.floor(sentAt / 1000) + 86400 : 0 }
      await send(client.sdk, sent.messageId, chatId, actions.length ? card(sent, text) : text, !!actions.length, exec.signal)
      return sent
    },
  }))
  ctx.nodes.register(defineNode({
    name: 'tmm.receive', title: 'TMM · 收取消息', builtin: true, effect: 'idempotent', resumeKey: key,
    description: '等待符合条件的新消息或按钮回复。',
    help: '不设置条件时等待任意会话的新消息。关联发送后自动使用原会话，文本消息等待引用回复，卡片等待指定或任意按钮。发送人和包含文字可进一步过滤。可用输出 action 分支。卡片过期后可取消运行。',
    input: z.object({
      replyTo: replyTo.optional().meta({ title: '关联发送', editor: 'tmm-reply' }),
      chatId: z.string().trim().optional().meta({ ...chat, description: '留空接收所有会话' }),
      sender: z.string().trim().optional().meta({ title: '发送人 ID' }),
      filter: z.string().optional().meta({ title: '包含文字', description: '匹配消息正文或按钮文字' }),
    }),
    output: z.object({
      chatId: z.string(), messageId: z.string(), sender: z.string().describe('发送人 ID'),
      text: z.string().describe('消息正文或按钮文字'), type: z.number(),
      action: z.string().describe('按钮 ID'), label: z.string().describe('按钮文字'),
    }),
    async execute(input, exec) {
      const since = Date.now()
      const { account } = await ctx.tmm.session()
      const { replyTo, sender = '', filter = '' } = input
      const sent = replyTo?.message
      if (sent && sent.account !== account) throw new Error('发送消息的 TMM 账号已变更')
      if (replyTo?.action && !sent?.actions.some(a => a.id === replyTo.action)) throw new Error('关联的按钮已不存在')
      exec.signal.throwIfAborted()
      return exec.suspend({ account, since: sent?.sentAt ?? since, chatId: sent?.chatId || input.chatId || '',
        sender, filter, ...(replyTo && { replyTo }) })
    },
  }))
  listen(ctx, key)
}

function listen(ctx: Context, key: symbol) {
  const open = new Map<string, { runId: string; wait: z.infer<typeof waiting> }>()
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let checking = false
  let pending = false

  function wake() {
    if (stopped || !open.size) return
    if (checking) { pending = true; return }
    clearTimeout(timer)
    timer = setTimeout(check, 0).unref()
  }

  function watch(waitId: string, runId: string, payload: unknown) {
    const parsed = waiting.safeParse(payload)
    if (stopped || !parsed.success) return
    open.set(waitId, { runId, wait: parsed.data })
    wake()
  }
  async function check() {
    timer = undefined
    checking = true
    pending = false
    for (const [id, { wait }] of [...open]) {
      if (stopped) return
      try {
        const client = await ctx.tmm.session()
        const result = await firstMatch(client, wait)
        if (result && !stopped && open.has(id) && client.current()) await ctx.workflows.resume(id, result, key)
      } catch {
        // A disconnected account or a transient SDK failure must leave the durable wait open.
      }
    }
    checking = false
    // Reconcile after missed native events, reconnects and SDK history sync.
    if (open.size && !stopped) timer = setTimeout(check, pending ? 0 : 15000).unref()
  }

  ctx.on('tmm/messages', wake)
  ctx.on('flowx/run-event', value => {
    const { runId, event } = value as { runId: string; event: JournalEvent }
    const { node, waitId, payload } = event.data
    if (event.type === 'step/waiting' && node === 'tmm.receive') watch(String(waitId), runId, payload)
    if (event.type === 'wait/resolved') open.delete(String(waitId))
    if (event.type === 'run/cancelled') for (const [id, entry] of open) if (entry.runId === runId) open.delete(id)
  })
  ctx.on('flowx/host-ready', async () => {
    for (const wait of await ctx.workflows.listWaits({ onlyOpen: true })) {
      if (wait.node === 'tmm.receive') watch(wait.waitId, wait.runId, wait.payload)
    }
  })
  ctx.effect(() => () => { stopped = true; clearTimeout(timer); open.clear() })
}
