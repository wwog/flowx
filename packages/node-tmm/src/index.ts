import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import type { JournalEvent } from '@flowx/runtime'
import { defineNode, resolveGraphTemplate, z } from '@flowx/sdk'
import { send, type Outgoing } from '@flowx/app-tmm'
import { card, renderBody } from './card.ts'
import { actions, plainReceipt, firstMatch, receipt, replyTo, waiting } from './messages.ts'

export const inject = ['nodes', 'workflows', 'tmm']
const chat = { title: '会话', literal: true, appOptions: { app: 'tmm', depends: [], selectOnly: true } }
const target = z.string().trim().min(1).meta(chat)
const cardInput = z.strictObject({
  chatId: target,
  title: z.string().trim().min(1).default('Flowx').meta({ title: '卡片标题' }),
  html: z.string().trim().min(1).max(24000).meta({ title: 'HTML 正文', editor: 'multiline',
    description: '例如 <p>请确认 <strong>{{input.name}}</strong></p>' }),
  theme: z.enum(['light', 'dark', 'brand']).default('light').meta({
    title: '主题', enumLabels: { light: '浅色', dark: '深色', brand: '品牌色' }, literal: true,
  }),
  actions: actions.optional().meta({ title: '操作按钮', editor: 'tmm-actions' }),
})

export function apply(ctx: Context) {
  const checkConfig = (config: Readonly<Record<string, unknown>>, dynamic: ReadonlySet<string>) =>
    ctx.apps.checkBinding('tmm', config, dynamic)
  const key = Symbol('tmm.receive')

  async function destination(chatId: string) {
    const client = await ctx.tmm.session()
    const available = await client.sdk.getChat(chatId).catch(() => null)
    if (!available || !client.current()) throw new Error('TMM 会话不可用，请重新选择')
    return { sdk: client.sdk, sent: { account: client.account, chatId, sentAt: Date.now(), messageId: randomUUID() } }
  }

  ctx.nodes.register(defineNode({
    checkConfig,
    name: 'tmm.send', title: 'TMM · 发送消息', builtin: true, effect: 'external',
    fieldRules: {
      text: { selector: 'messageType', cases: { text: 'required', at: 'optional' } },
      path: { selector: 'messageType', cases: { image: 'required' } },
      members: { selector: 'messageType', cases: { at: 'required' }, resetOn: ['chatId'] },
    },
    description: '发送文本、图片或 @ 消息。',
    help: '普通消息不解析 HTML。图片使用执行机器上的 PNG 或 JPEG 绝对路径。@ 消息需选择成员，正文可留空。需要交互按钮时使用「TMM · 发送卡片」。',
    input: z.strictObject({
      chatId: target,
      messageType: z.enum(['text', 'image', 'at']).default('text').meta({
        title: '消息类型', enumLabels: { text: '文本', image: '图片', at: '@ 成员' }, literal: true,
      }),
      members: z.array(z.string().trim().min(1).refine(id => id !== '@_all')).optional()
        .meta({ title: '@ 成员', editor: 'tmm-members' }),
      text: z.string().optional().meta({ title: '消息内容', editor: 'multiline' }),
      path: z.string().optional().meta({ title: '图片路径', description: '本机 PNG 或 JPEG 文件的绝对路径' }),
    }),
    output: plainReceipt,
    async execute({ chatId, messageType, text = '', path, members }, exec) {
      let message: Outgoing
      if (messageType === 'at') {
        if (!members?.length) throw new Error('请选择要 @ 的成员')
        message = { type: 'at', members: [...new Set(members)], body: text }
      } else if (messageType === 'image') {
        if (!path) throw new Error('请填写图片路径')
        message = { type: 'image', path }
      } else {
        if (!text.trim()) throw new Error('请填写消息内容')
        message = { type: 'text', body: text }
      }
      const { sdk, sent } = await destination(chatId)
      await send(sdk, sent.messageId, chatId, message, exec.signal)
      return sent
    },
  }))

  ctx.nodes.register(defineNode({
    checkConfig,
    name: 'tmm.card', title: 'TMM · 发送卡片', builtin: true, effect: 'external', graphContext: true,
    description: '发送 HTML 卡片，可添加操作按钮。',
    help: '使用 TMM 22 型自定义消息。支持段落、标题、强调、列表、表格、HTTPS 链接等，正文变量自动转义。按钮最多四个，有效期 24 小时。发送成功后直接继续，等待点击请添加「TMM · 收取消息」。',
    input: cardInput, output: receipt,
    async execute(input, exec) {
      const scope = exec.graphContext ?? {}
      const { html, ...fields } = input
      const { chatId, title, theme, actions = [] } = cardInput.parse({ ...resolveGraphTemplate(fields, scope) as object, html })
      const body = renderBody(html, scope)
      if (!body.trim()) throw new Error('请填写卡片正文')
      const { sdk, sent } = await destination(chatId)
      const result = { ...sent, actions, taskId: randomUUID(), expires: actions.length ? Math.floor(sent.sentAt / 1000) + 86400 : 0 }
      await send(sdk, result.messageId, chatId, { type: 'card', body: card(result, title, body, theme) }, exec.signal)
      return result
    },
  }))

  ctx.nodes.register(defineNode({
    checkConfig,
    name: 'tmm.receive', title: 'TMM · 收取消息', builtin: true, effect: 'idempotent', resumeKey: key,
    description: '等待符合条件的新消息或按钮回复。',
    help: '不设置条件时等待任意会话的新消息。关联发送后自动使用原会话，普通消息和无按钮卡片等待引用回复，交互卡片等待指定或任意按钮。发送人和包含文字可进一步过滤。可用输出 action 分支。卡片过期后可取消运行。',
    input: z.object({
      replyTo: replyTo.optional().meta({ title: '关联发送', editor: 'tmm-reply' }),
      chatId: z.string().trim().optional().meta({ ...chat, description: '留空接收所有会话' }),
      sender: z.string().trim().optional().meta({ title: '发送人', literal: true,
        appOptions: { app: 'tmm', selectOnly: true, depends: ['chatId'] } }),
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
