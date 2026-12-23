import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@flowx/kernel'
import type { Connector } from '@flowx/apps'
import type {} from '@flowx/agent'
import { HttpError } from '@flowx/server'
import { client, login, SessionExpired, type Grant, type Message } from './ilink.ts'
import { loadImages } from './images.ts'

export const inject = ['apps', 'agents']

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

export function apply(ctx: Context) {
  let active: AbortController | undefined
  let disposed = false
  let warning = ''

  function stop() {
    active?.abort()
    active = undefined
    warning = ''
  }

  function connect(grant: Grant) {
    if (disposed) return
    stop()
    const controller = new AbortController()
    const { signal } = controller
    const { fields } = grant
    const api = client(grant)
    const channel = ctx.agents.attachChannel(fields.chat, signal, api)
    active = controller
    signal.addEventListener('abort', () => { void api.notify(false) }, { once: true })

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
          warning = ''
          if (Number.isInteger(result.longpolling_timeout_ms)) {
            timeout = Math.max(10000, Math.min(120000, result.longpolling_timeout_ms! + 5000))
          }
          // Advance the encrypted cursor only after processing the batch in order.
          // If interrupted, Agent receipts suppress any previously started turns.
          for (const msg of result.msgs ?? []) {
            signal.throwIfAborted()
            const input = incoming(msg, fields)
            if (!input) continue
            await channel.receive({
              id: input.id, text: input.text,
              loadImages: input.images.length ? signal => loadImages(input.images, signal) : undefined,
              onAccept() {
                if (input.context && input.context !== fields.context) save({ context: input.context })
              },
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
            warning = '微信登录已失效，请重新扫码'
            await delay(3600000, undefined, { signal })
          } else {
            if (++failures >= 3) warning = '暂时无法收取微信消息，正在重试'
            await delay(Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5)), undefined, { signal })
          }
        }
      }
    }
    void monitor().catch(() => { if (!signal.aborted) warning = '微信连接已中断，请重新检测' })
  }

  const connector: Connector = {
    id: 'weixin', name: '微信', category: '即时通讯',
    view: 'weixin',
    description: '扫码绑定微信 ClawBot，在「微信 · OpenClaw」会话与 Flowx Agent 对话。两端提问的最终回复都会发到微信。',
    icon: { color: '#07b85b', path: 'M10 3C5 3 1 6 1 10c0 2.2 1.3 4.2 3.5 5.6L4 19l3.4-1.8 1.6.3a7 7 0 0 1-.6-2.7c0-4 3.7-7.1 8.3-7.1l1.6.1C17.1 5 13.9 3 10 3Zm-3 4a1 1 0 1 1 0 2 1 1 0 1 1 0-2Zm6 0a1 1 0 1 1 0 2 1 1 0 1 1 0-2ZM16.5 9C12.8 9 10 11.6 10 14.8s2.8 5.7 6.5 5.7l2-.2 2.7 1.4-.5-2.6c1.5-1 2.3-2.6 2.3-4.3C23 11.6 20.2 9 16.5 9ZM14 12a1 1 0 1 1 0 2 1 1 0 1 1 0-2Zm5 0a1 1 0 1 1 0 2 1 1 0 1 1 0-2Z' },
    qr: {
      hint: '用本人微信扫码后，请先在微信里给 ClawBot 发文字或图片。Codex 只读访问所选项目，审批请在 Flowx 处理。',
      projects: () => ctx.agents.channelProjects(),
      agentChat: grant => grant.method === 'token' && active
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
        if (grant.method !== 'token') throw new Error('Invalid Weixin grant')
        const before = active
        await client(grant).probe()
        if (disposed || before !== active || (!warning && active)) return
        const latest = await ctx.apps.connection('weixin')
        if (!disposed && before === active && latest?.method === 'token' && latest.fields.chat === grant.fields.chat) connect(latest)
      },
    },
    onReset: stop,
  }
  ctx.apps.register(connector)
  ctx.on('flowx/host-ready', async () => {
    try {
      const grant = await ctx.apps.connection('weixin')
      if (grant?.method === 'token' && !disposed && !active && ctx.apps.isCurrent('weixin', grant)) connect(grant)
    } catch {
      if (!disposed) warning = '无法恢复微信会话，请重新绑定'
    }
  })
  ctx.effect(() => () => {
    disposed = true
    stop()
  })
}
