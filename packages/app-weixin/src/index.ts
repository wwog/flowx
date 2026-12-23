import { setTimeout as delay } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import type { Context, Disposer, Fiber } from '@flowx/kernel'
import type { Connector } from '@flowx/apps'
import type {} from '@flowx/agent'
import { openFlowxDatabase } from '@flowx/sqlite'
import { HttpError } from '@flowx/server'
import { client, login, SessionExpired, type Grant, type Message } from './ilink.ts'
import { loadImages, readImages } from './images.ts'

export const inject = ['apps', 'agents']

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

interface WeixinSession {
  chatId: string
  send(content: string | Buffer, signal: AbortSignal): Promise<{ chatId: string; messageId: string; sentAt: number }>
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
  const db = openFlowxDatabase((config as { dataDir: string }).dataDir)
  db.exec(`CREATE TABLE IF NOT EXISTS weixin_receipts (
    chat TEXT NOT NULL, message TEXT NOT NULL, wait_id TEXT NOT NULL, PRIMARY KEY(chat, message)
  )`)
  const receipt = db.prepare('SELECT wait_id FROM weixin_receipts WHERE chat=? AND message=?')
  const reserve = db.prepare('INSERT INTO weixin_receipts(chat,message,wait_id) VALUES (?,?,?)')
  let active: AbortController | undefined
  let disposed = false
  let warning = ''
  let session: Fiber | undefined
  let latestProbe: symbol | undefined
  let ready = false

  function stop() {
    active?.abort()
    session?.dispose()
    session = undefined
    active = undefined
    warning = ''
    latestProbe = undefined
  }

  function connect(grant: Grant) {
    if (disposed) return
    stop()
    const controller = new AbortController()
    const { signal } = controller
    const { fields } = grant
    const api = client(grant)
    let receiver: Receiver | undefined
    const service: WeixinSession = {
      chatId: fields.chat,
      async send(content, run) {
        const combined = AbortSignal.any([signal, run])
        combined.throwIfAborted()
        if (warning || !ctx.apps.isCurrent('weixin', grant)) throw new Error('请在 Apps 检查微信连接')
        const blocked = api.sendBlocked()
        if (blocked) throw new Error(blocked)
        const messageId = randomUUID()
        const sentAt = Date.now()
        try {
          if (typeof content === 'string') await api.send(content, combined, messageId)
          else await api.sendImage(content, combined, messageId)
        } catch (error) {
          combined.throwIfAborted()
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
        sendBlocked: api.sendBlocked, send: api.send,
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

    function status(problem = '') {
      if (signal.aborted) return
      if (problem) {
        session?.dispose()
        session = undefined
      } else if (!session) channel = attach()
      warning = problem
    }

    function save(changes: Record<string, string>) {
      signal.throwIfAborted()
      ctx.apps.updateScanFields(connector, grant, changes)
      Object.assign(fields, changes)
    }
    async function monitor() {
      let timeout = 40000
      let failures = 0
      await api.notify(true, signal)
      while (!signal.aborted) {
        try {
          const result = await api.updates(signal, timeout)
          signal.throwIfAborted()
          status()
          if (Number.isInteger(result.longpolling_timeout_ms)) {
            timeout = Math.max(10000, Math.min(120000, result.longpolling_timeout_ms! + 5000))
          }
          // Advance the encrypted cursor only after processing the batch in order.
          // Agent and workflow receipts keep a redelivery with its original consumer.
          for (const msg of result.msgs ?? []) {
            signal.throwIfAborted()
            const input = incoming(msg, fields)
            if (!input || channel.received(input.id)) continue
            const previous = receipt.get(fields.chat, input.id)?.wait_id as string | undefined
            const accept = () => {
              if (input.context && input.context !== fields.context) save({ context: input.context })
            }
            if (receiver && await receiver({
              messageId: input.id, text: input.text, hasImages: !!input.images.length,
              createdAt: msg.create_time_ms || Date.now(), waitId: previous,
              images: run => readImages(input.images, AbortSignal.any([signal, run])),
              claim(waitId) {
                signal.throwIfAborted()
                if (!previous) reserve.run(fields.chat, input.id, waitId)
                const blocked = api.sendBlocked()
                accept()
                if (blocked && !api.sendBlocked()) channel.refresh()
              },
            })) continue
            if (previous) continue
            await channel.receive({
              id: input.id, text: input.text,
              loadImages: input.images.length ? signal => loadImages(input.images, signal) : undefined,
              onAccept: accept,
            })
          }
          signal.throwIfAborted()
          if (typeof result.get_updates_buf === 'string' && result.get_updates_buf && fields.cursor !== result.get_updates_buf) {
            save({ cursor: result.get_updates_buf })
          }
          failures = 0
          if (!result.msgs?.length || !result.get_updates_buf) await delay(300, undefined, { signal })
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof SessionExpired) {
            status('微信登录已失效，请重新扫码')
            await delay(3600000, undefined, { signal })
          } else {
            if (++failures >= 3) status('暂时无法收取微信消息，正在重试')
            await delay(Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5)), undefined, { signal })
          }
        }
      }
    }
    const start = () => { void monitor().catch(() => status('微信连接已中断，请重新检测')) }
    if (ready) start()
    else ctx.on('flowx/host-ready', start)
  }

  const connector: Connector = {
    id: 'weixin', name: '微信', category: '即时通讯',
    view: 'weixin',
    description: '扫码绑定微信 ClawBot，在「微信 · OpenClaw」会话与 Flowx Agent 对话。两端提问的最终回复都会发到微信。',
    icon: { color: '#07b85b', path: 'M10 3C5 3 1 6 1 10c0 2.2 1.3 4.2 3.5 5.6L4 19l3.4-1.8 1.6.3a7 7 0 0 1-.6-2.7c0-4 3.7-7.1 8.3-7.1l1.6.1C17.1 5 13.9 3 10 3Zm-3 4a1 1 0 1 1 0 2 1 1 0 1 1 0-2Zm6 0a1 1 0 1 1 0 2 1 1 0 1 1 0-2ZM16.5 9C12.8 9 10 11.6 10 14.8s2.8 5.7 6.5 5.7l2-.2 2.7 1.4-.5-2.6c1.5-1 2.3-2.6 2.3-4.3C23 11.6 20.2 9 16.5 9ZM14 12a1 1 0 1 1 0 2 1 1 0 1 1 0-2Zm5 0a1 1 0 1 1 0 2 1 1 0 1 1 0-2Z' },
    qr: {
      hint: '用本人微信扫码后，请先给 ClawBot 发文字或图片。Codex 只读访问所选目录，微信对话和记忆独立保存在 wechat_claw。审批请在 Flowx 处理。',
      projects: () => ctx.agents.channelProjects(),
      agentChat: grant => session
        ? { project: grant.fields.project, chat: grant.fields.chat } : undefined,
      async profile(grant) {
        return { label: warning || grant.label, unverified: !!warning }
      },
      async start({ project, signal }) {
        const projects = ctx.agents.channelProjects()
        const selected = project === undefined ? projects[0] : projects.find(item => item.id === project)
        if (!selected) throw new HttpError(400, 'NO_PROJECT', '请先在 Agent 中添加并选择项目')
        const create = ctx.agents.prepareChannel({ name: '微信', title: '微信 · OpenClaw',
          provider: 'codex', mode: 'read-only', project: selected.id })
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
            // Without the workflow receiver, a late poll would route its messages to Agent.
            stop()
            warning = '无法验证微信连接，请重新检测'
          }
          throw error
        }
        if (attempt !== latestProbe || (!warning && active)) return
        const latest = ctx.apps.savedScan(connector)
        if (latest?.fields.chat === grant.fields.chat) connect(latest)
      },
    },
    onReset() {
      stop()
      db.exec('DELETE FROM weixin_receipts')
    },
  }
  ctx.apps.register(connector)
  ctx.on('flowx/host-ready', () => { ready = true })
  try {
    const grant = ctx.apps.savedScan(connector)
    if (grant) connect(grant)
  } catch {
    warning = '无法恢复微信会话，请重新绑定'
  }
  ctx.effect(() => () => {
    disposed = true
    stop()
  })
}
