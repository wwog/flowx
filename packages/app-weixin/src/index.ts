import timers from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import type { Context, Disposer, Fiber } from '@flowx/kernel'
import type { Connector } from '@flowx/apps'
import type { ChannelWorkflowMessage } from '@flowx/agent'
import { openFlowxDatabase } from '@flowx/sqlite'
import { HttpError } from '@flowx/server'
import { client, failureReason, login, SessionExpired, type Grant, type Message } from './ilink.ts'
import { loadImages, readImages } from './images.ts'
import { registerNodes } from './nodes.ts'

export const inject = ['apps', 'agents', 'server']

export interface WeixinMessage {
  messageId: string
  text: string
  createdAt: number
  hasImages: boolean
  images(signal: AbortSignal): ReturnType<typeof readImages>
  /** A previous delivery attempt reserved this message for this wait. */
  waitId?: string
  claim(waitId: string): void
}

type Receiver = (message: WeixinMessage) => Promise<boolean>
type Source = Pick<ChannelWorkflowMessage, 'runId' | 'definitionId' | 'workflowTitle'>

interface WeixinSession {
  chatId: string
  recordWorkflowMessage(message: ChannelWorkflowMessage): void
  send(content: string | Buffer, signal: AbortSignal, source?: Source): Promise<{ chatId: string; messageId: string; sentAt: number }>
  receive(handler: Receiver): Disposer
}

declare module '@flowx/kernel' {
  interface Context {
    weixin: WeixinSession
  }
}

function incoming(msg: Message, fields: Grant['fields']) {
  if (msg?.message_type !== 1 || msg.from_user_id !== fields.user || msg.group_id ||
      (msg.to_user_id && msg.to_user_id !== fields.bot) || msg.message_state === 1 || !Array.isArray(msg.item_list)) return
  const id = msg.message_id || msg.client_id || msg.seq
  if (typeof id !== 'string' || !id || id.length > 512) return
  const text = msg.item_list.flatMap(item =>
    item?.type === 1 && typeof item.text_item?.text === 'string' ? [item.text_item.text] : []).join('\n').trim()
  const images = msg.item_list.filter(item => item?.type === 2).map(item => item.image_item ?? {})
  if ((!text && !images.length) || text.length > 200000) return
  return { id, text, images, context: typeof msg.context_token === 'string' ? msg.context_token.trim() : '' }
}

export function apply(ctx: Context, config: unknown) {
  if (ctx.nodes && ctx.workflows) registerNodes(ctx)
  const db = openFlowxDatabase((config as { dataDir: string }).dataDir)
  db.exec(`CREATE TABLE IF NOT EXISTS weixin_receipts (
    chat TEXT NOT NULL, message TEXT NOT NULL, wait_id TEXT NOT NULL, PRIMARY KEY(chat, message)
  )`)
  const receipt = db.prepare('SELECT wait_id FROM weixin_receipts WHERE chat=? AND message=?')
  const reserve = db.prepare('INSERT INTO weixin_receipts(chat,message,wait_id) VALUES (?,?,?)')
  let active: AbortController | undefined
  let disposed = false
  let warning = ''
  let retrying = ''
  let reportOutage: ((reason: string) => void) | undefined
  let lastPollAt: number | null = null
  let backoff: AbortController | undefined
  let session: Fiber | undefined
  let latestProbe: symbol | undefined
  let ready = false

  type Retry = { attempt: number; retryInMs: number }
  type Failure = { at: number; stage: string; reason: string } & Partial<Retry>
  const failures = (ctx.storage.get('failures') ?? []) as Failure[]
  function record(stage: string, error: unknown, retry?: Retry) {
    const reason = failureReason(error) ?? stage + '失败'
    failures.unshift({ at: Date.now(), stage, reason, ...retry })
    if (failures.length > 20) failures.pop()
    try { ctx.storage.set('failures', failures) }
    catch { console.warn('[flowx] 无法保存微信连接记录', stage, reason) }
    return reason
  }
  ctx.server.route('GET', '/api/apps/weixin/diagnostics', () => ({ retrying: !!retrying, lastPollAt, failures }))

  function stop() {
    active?.abort()
    session?.dispose()
    session = undefined
    active = undefined
    warning = ''
    retrying = ''
    reportOutage = undefined
    lastPollAt = null
    backoff = undefined
    latestProbe = undefined
  }

  function connect(grant: Grant) {
    if (disposed) return
    stop()
    const controller = new AbortController()
    const { signal } = controller
    const { fields } = grant
    const api = client(grant)
    let notifying = false
    let missed = ctx.storage.get('missedNotice') === true
    function missedNotice(value: boolean) {
      if (signal.aborted || missed === value) return
      missed = value
      try {
        if (value) ctx.storage.set('missedNotice', true)
        else ctx.storage.delete('missedNotice')
      } catch { console.warn('[flowx] 无法保存微信通知状态') }
    }
    // Never recurse through the Agent sender or resend a possibly delivered
    // answer. Only the verified peer of this binding can receive an alert.
    async function notice(text: string, recovery = false) {
      if (signal.aborted || !session || api.sendBlocked() || notifying || missed !== recovery) return
      notifying = true
      if (recovery) missedNotice(false)
      try { await api.send(text, signal) }
      catch (error) {
        if (signal.aborted) return
        record('发送故障通知', error)
        if (!recovery) missedNotice(true)
      } finally { notifying = false }
    }
    reportOutage = reason => {
      const first = !retrying
      retrying = '正在重连（' + reason + '）'
      if (first) void notice('Flowx 微信连接暂时异常（' + reason + '）。正在自动重连，已保留绑定和进行中的任务，无需重新扫码。')
    }
    async function send(...args: Parameters<typeof api.send>) {
      try { await api.send(...args) }
      catch (error) {
        if (!signal.aborted && !args[1].aborted) {
          record('发送文字', error)
          missedNotice(true)
        }
        throw error
      }
    }
    let receiver: Receiver | undefined
    const service: WeixinSession = {
      chatId: fields.chat,
      recordWorkflowMessage(message) { channel.recordWorkflowMessage(message) },
      async send(content, run, source) {
        const combined = AbortSignal.any([signal, run])
        combined.throwIfAborted()
        if (warning || !ctx.apps.isCurrent('weixin', grant)) throw new Error('请在「应用」检查微信连接')
        const blocked = api.sendBlocked()
        if (blocked) throw new Error(blocked)
        const messageId = randomUUID()
        const sentAt = Date.now()
        try {
          if (typeof content === 'string') {
            await send(content, combined, messageId, (id, text) => {
              if (source) channel.recordWorkflowMessage({ ...source, action: 'sent', id, text })
            })
          } else {
            await api.sendImage(content, combined, messageId)
            if (source) channel.recordWorkflowMessage({ ...source, action: 'sent', id: messageId, images: [content] })
          }
        } catch (error) {
          combined.throwIfAborted()
          if (typeof content !== 'string') {
            record('发送图片', error)
            missedNotice(true)
          }
          throw new Error(error instanceof HttpError ? error.message : '无法确认微信是否收到消息，请核对后再试。')
        }
        combined.throwIfAborted()
        return { chatId: fields.chat, messageId, sentAt }
      },
      receive(handler) {
        if (receiver) throw new Error('微信消息处理器已注册')
        receiver = handler
        return () => { receiver = undefined }
      },
    }
    function attach() {
      // Polling can outlive a usable login. The chat and nodes share only the live session.
      const live = new AbortController()
      const channel = ctx.agents.attachChannel(fields.chat, AbortSignal.any([signal, live.signal]), {
        space: 'wechat_claw', spaceOwner: createHash('sha256').update(fields.user).digest('hex'),
        sendBlocked: api.sendBlocked, send,
      })
      session = ctx.plugin({ name: 'weixin-session', apply(scope) {
        scope.effect(() => () => live.abort())
        scope.provide('weixin', service)
      } })
      return channel
    }
    let channel = attach()
    active = controller
    signal.addEventListener('abort', () => { void api.notify(false) }, { once: true })

    function save(changes: Record<string, string>) {
      signal.throwIfAborted()
      ctx.apps.updateScanFields(connector, grant, changes)
      Object.assign(fields, changes)
    }
    // A turn can wait for the next poll. Keep ordinary messages in the encrypted
    // grant until Agent records them, including any private CDN references.
    type Input = NonNullable<ReturnType<typeof incoming>>
    const queue: Input[] = JSON.parse(fields.pending || '[]')
    let draining = false
    let stalled: Input | undefined
    function accept(input: Input) {
      if (!input.context || input.context === fields.context) return
      const blocked = api.sendBlocked()
      save({ context: input.context })
      if (blocked && !api.sendBlocked()) channel.refresh()
    }
    async function drain() {
      if (draining || !session) return
      draining = true
      try {
        while (queue.length && session && !signal.aborted) {
          const input = queue[0]
          await channel.receive({
            id: input.id, text: input.text, onAccept: () => accept(input),
            loadImages: input.images.length ? signal => loadImages(input.images, signal) : undefined,
          }, { queued: true })
          stalled = undefined
          queue.shift()
          save({ pending: JSON.stringify(queue) })
        }
      } catch (error) {
        // Retry unaccepted messages on the next poll. Accepted IDs are idempotent.
        if (!signal.aborted && session) {
          record('投递给智能体', error)
          warning = '微信消息等待处理，请检查智能体和项目权限。'
          if (stalled !== queue[0]) {
            stalled = queue[0]
            void notice('Flowx 暂时无法把消息交给智能体。消息已排队，请检查智能体和项目权限，无需重复发送。')
          }
        }
      } finally { draining = false }
    }
    async function monitor() {
      let timeout = 40000
      let attempt = 0
      await api.notify(true, signal)
      void drain()
      while (!signal.aborted) {
        let stage = '收取消息'
        try {
          if (attempt === 3) await api.notify(true, signal)
          signal.throwIfAborted()
          const result = await api.updates(signal, timeout)
          const receivedAt = performance.timeOrigin + performance.now()
          signal.throwIfAborted()
          if (!session) channel = attach()
          warning = ''
          stage = '处理消息'
          if (Number.isInteger(result.longpolling_timeout_ms)) {
            timeout = Math.max(10000, Math.min(120000, result.longpolling_timeout_ms! + 5000))
          }
          // Advance the encrypted cursor only after processing the batch in order.
          // Agent and workflow receipts keep a redelivery with its original consumer.
          for (const msg of result.msgs ?? []) {
            signal.throwIfAborted()
            const input = incoming(msg, fields)
            if (!input || channel.received(input.id) || queue.some(item => item.id === input.id)) continue
            const previous = receipt.get(fields.chat, input.id)?.wait_id as string | undefined
            const reply = !input.images.length && { id: input.id, text: input.text,
              receivedAt, createdAt: msg.create_time_ms, onAccept: () => accept(input) }
            // An unfiltered receive node must not consume a live approval command.
            // Existing workflow receipts still belong to the original wait.
            if (!previous && receiver && reply && channel.respond(reply, { approvalOnly: true })) continue
            if (receiver && await receiver({
              messageId: input.id, text: input.text, hasImages: !!input.images.length,
              createdAt: msg.create_time_ms || Date.now(), waitId: previous,
              images: run => readImages(input.images, AbortSignal.any([signal, run])),
              claim(waitId) {
                signal.throwIfAborted()
                if (!previous) reserve.run(fields.chat, input.id, waitId)
                accept(input)
              },
            })) continue
            if (previous) continue
            if (reply && channel.respond(reply)) continue
            queue.push(input)
          }
          signal.throwIfAborted()
          if (typeof result.get_updates_buf === 'string' && result.get_updates_buf && fields.cursor !== result.get_updates_buf) {
            save({ cursor: result.get_updates_buf, pending: JSON.stringify(queue) })
          }
          void drain()
          attempt = 0
          lastPollAt = Date.now()
          retrying = ''
          if (missed) void notice('Flowx 已恢复收信。此前有微信消息或故障提醒未确认送达，请在 Flowx 核对会话和任务结果，避免重复提交。', true)
          if (!result.msgs?.length || !result.get_updates_buf) await timers.setTimeout(300, undefined, { signal })
        } catch (error) {
          if (signal.aborted) return
          // A transport error must never dispose the Agent route, its approvals
          // or the workflow receiver. Retry from the last committed cursor.
          attempt++
          let ms = Math.min(30000, 1000 * 2 ** Math.min(attempt - 1, 5))
          if (error instanceof SessionExpired) {
            session?.dispose()
            session = undefined
            warning = '微信登录已失效，请重新扫码'
            retrying = ''
            ms = 3600000
          }
          const reason = record(stage, error, { attempt, retryInMs: ms })
          if (session) reportOutage?.(reason)
          const wait = backoff = new AbortController()
          await timers.setTimeout(ms, undefined, { signal: AbortSignal.any([signal, wait.signal]) }).catch(() => {})
          if (backoff === wait) backoff = undefined
        }
      }
    }
    const start = () => { if (!signal.aborted) void monitor() }
    if (ready) start()
    else ctx.on('flowx/host-ready', start)
  }

  const connector: Connector = {
    id: 'weixin', name: '微信', category: '即时通讯',
    view: 'weixin',
    description: '扫码绑定微信 ClawBot，在「微信 · OpenClaw」会话与 Flowx 智能体对话。长任务进度和最终回复都会发到微信。',
    icon: new URL('./icon.png', import.meta.url),
    agentChat: grant => session && grant.method === 'qr'
      ? { project: grant.fields.project, chat: grant.fields.chat } : undefined,
    qr: {
      hint: '用本人微信扫码后，请先给 ClawBot 发文字或图片。新会话默认「帮我批准」，Codex 可写入所选工作区。微信使用独立的 wechat_claw 项目和 Codex 进程，记忆按账号和项目分开。可在本人私聊中回复审批和提问。',
      projects: () => ctx.agents.channelProjects(),
      async profile(grant) {
        return { label: warning || retrying || grant.label, unverified: !!warning }
      },
      async start({ project, signal }) {
        const projects = ctx.agents.channelProjects()
        const selected = project === undefined ? projects[0] : projects.find(item => item.id === project)
        if (!selected) throw new HttpError(400, 'NO_PROJECT', '请先在智能体中添加并选择项目')
        const create = ctx.agents.prepareChannel({ name: '微信', title: '微信 · OpenClaw',
          provider: 'codex', project: selected.id })
        return login(signal, grant => {
          Object.assign(grant.fields, { chat: create(), project: selected.id })
          grant.label = 'ClawBot · ' + selected.name
        }, connect)
      },
      async probe(grant) {
        const attempt = latestProbe = Symbol()
        try {
          await client(grant).probe()
        } catch (error) {
          if (attempt === latestProbe) {
            const reason = record('检测连接', error)
            if (!(error instanceof SessionExpired) && active) {
              if (session) reportOutage?.(reason)
              return 'retrying'
            }
            // Without the workflow receiver, a late poll would route its messages to Agent.
            stop()
            warning = error instanceof SessionExpired ? '微信登录已失效，请重新扫码' : '无法验证微信连接，请重新检测'
          }
          throw error
        }
        if (attempt !== latestProbe) return
        if (session) {
          // Wake the existing loop. Reconnecting here would abort the active turn.
          backoff?.abort()
          return
        }
        const latest = ctx.apps.savedScan(connector)
        if (latest?.fields.chat === grant.fields.chat) connect(latest)
      },
    },
    onReset() {
      stop()
      failures.length = 0
      ctx.storage.delete('failures')
      ctx.storage.delete('missedNotice')
      db.exec('DELETE FROM weixin_receipts')
    },
  }
  ctx.apps.register(connector)
  ctx.on('flowx/host-ready', () => { ready = true })
  try {
    const grant = ctx.apps.savedScan(connector)
    if (grant) connect(grant)
  } catch (error) {
    // Plugin storage is read-only during registration.
    ctx.on('flowx/host-ready', () => record('恢复会话', error))
    warning = '无法恢复微信会话，请重新绑定'
  }
  ctx.effect(() => () => {
    disposed = true
    stop()
  })
}
