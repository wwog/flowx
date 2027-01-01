import type { Context } from '@flowx/kernel'
import type { Action } from '../actions.ts'
import { readMetadata, safeText } from '../privacy.ts'
import type { BoundChannel, SessionOptions } from '../types.ts'
import { fields, id } from './helpers.ts'

const channelId = 'action:channel.send'
const deviceId = 'action:deviceLink.set'
const sendDescription = 'Send text directly to the owner’s bound WeChat (Weixin), Telegram (TG) or other private channel. Only for requested sends. Normal replies return automatically.'
const deviceDescription = 'Device Link Protocol. Enable or disable desktop remote access (Cloudflare Tunnel) or LAN pairing. Enabling delivers a single-use URL to the current or specified bound channel, otherwise to the desktop.'
const channelField = { type: 'string', description: 'Bound channel name, weixin, tg, or current for this private conversation.' }

export function matchesConnection(resource: string, query: string) {
  if (resource === 'capability:channel.send' || resource === channelId) return /微信|电报|私聊|发送消息|\b(tg|telegram|wechat|weixin)\b/.test(query)
  if (resource === 'capability:deviceLink' || resource === deviceId || resource === 'skill:device-link') return /互联|远程|远端|局域网|配对|扫码|隧道|设备绑定|\b(remote|lan|pairing)\b/.test(query)
  return false
}

function canonical(name: string) {
  const key = name.trim().toLowerCase()
  if (['微信', 'wechat', 'weixin'].includes(key)) return 'weixin'
  if (['telegram', 'tg', '电报'].includes(key)) return 'telegram'
  return key
}

function bound(ctx: Context, options: SessionOptions) {
  return readMetadata(() => ctx.agents?.boundChannels(options.currentChannel).filter(c => !c.signal.aborted) ?? [])
}

function target(ctx: Context, options: SessionOptions, name: string) {
  const key = canonical(name)
  const matches = bound(ctx, options).filter(c => key === 'current' ? c.current : canonical(c.name) === key)
  if (!matches.length) throw new Error('No matching bound private channel. Check the connection in Apps. Do not substitute another channel.')
  const selected = matches.length === 1 ? matches[0] : matches.find(c => c.current)
  if (!selected) throw new Error('Ambiguous channel. Ask the user to request this from the intended private chat.')
  check(selected)
  return selected
}

function check(channel: BoundChannel) {
  if (channel.signal.aborted) throw new Error('Channel disconnected. Request a new approval after reconnecting.')
  const blocked = readMetadata(() => channel.sendBlocked?.())
  if (blocked) throw new Error(safeText(blocked))
}

async function deliver(channel: BoundChannel, text: string, signal: AbortSignal) {
  signal.throwIfAborted()
  check(channel)
  try {
    await channel.send(text, AbortSignal.any([signal, channel.signal]))
  } catch {
    // A connector failure can include transport credentials, IDs or the message itself.
    throw new Error('Delivery could not be confirmed. Do not resend automatically. Ask the user to check the private chat.')
  }
  return { sent: true, channel: channel.name }
}

export function connectionCapabilities(ctx: Context, options: SessionOptions) {
  const manage = options.scope === 'manage'
  const items = []
  if (ctx.agents) items.push({
    id: 'capability:channel.send', owner: 'flowx-agent', description: sendDescription,
    action: manage ? channelId : undefined,
    channelNames: bound(ctx, options).map(c => c.name).join(', '),
    read: () => ({
      channels: bound(ctx, options).map(c => ({ name: c.name, current: c.current, blocked: c.sendBlocked?.() })),
      documentation: 'Use channel.send only for an explicit send request. Normal replies already return to the current chat. Never guess a recipient.',
    }),
  })
  const device = ctx.deviceLink
  if (device) items.push({
    id: 'capability:deviceLink', description: deviceDescription, owner: 'flowx-device-link',
    action: manage ? deviceId : undefined,
    read: () => ({
      status: device.status(), guide: 'skill:device-link',
      documentation: 'Use enabled=true even when already running to deliver the latest URL. Omit channel for the requesting chat. The host sends the URL. Do not request, repeat or invent it.',
    }),
  })
  return items
}

export function connectionActions(ctx: Context, options: SessionOptions) {
  const items: Action[] = []
  if (ctx.agents) items.push({
    id: channelId, group: 'extension', write: true, description: sendDescription,
    inputSchema: { type: 'object', additionalProperties: false, required: ['channel', 'text'],
      properties: { channel: channelField, text: { type: 'string', minLength: 1, maxLength: 200000 } } },
    async execute(args, approve, signal) {
      fields(args, 'channel', 'text')
      const { text } = args
      if (typeof text !== 'string' || !text.trim() || text.length > 200000) throw new Error('Invalid message text.')
      const channel = target(ctx, options, id(args.channel, 'channel'))
      const summary = '将向本人绑定的' + safeText(channel.name) + '私聊发送 ' + text.length + ' 个字符。'
      await approve('发送私聊消息', summary + '\n' + safeText(text), summary + '请在 Flowx 核对正文。')
      return deliver(channel, text, signal)
    },
  })
  const device = ctx.deviceLink
  if (device) items.push({
    id: deviceId, group: 'extension', write: true, description: deviceDescription,
    inputSchema: { type: 'object', additionalProperties: false, required: ['mode', 'enabled'],
      properties: { mode: { type: 'string', enum: ['remote', 'lan'] }, enabled: { type: 'boolean' }, channel: channelField } },
    async execute(args, approve, signal) {
      fields(args, 'mode', 'enabled', 'channel')
      const { mode, enabled } = args
      if ((mode !== 'remote' && mode !== 'lan') || typeof enabled !== 'boolean' || (!enabled && args.channel !== undefined)) {
        throw new Error('Specify mode (remote or lan), enabled (boolean) and optionally channel when enabling.')
      }
      const requested = args.channel === undefined ? options.currentChannel && 'current' : id(args.channel, 'channel')
      const channel = enabled && requested ? target(ctx, options, requested) : undefined
      if (enabled && mode === 'remote') {
        const state = device.status().remote
        if (state === 'missing') throw new Error('cloudflared is missing. Ask the owner to install it on the desktop.')
        if (state === 'unavailable') throw new Error('Enable the built-in Cloudflare Tunnel plugin on the desktop.')
      }
      const label = mode === 'remote' ? '远程访问' : '局域网访问'
      const detail = enabled
        ? (mode === 'remote' ? '通过 Cloudflare Tunnel 临时开放公网配对。' : '在当前局域网开放配对。HTTP 传输未加密，浏览器会保存配对 Cookie，同一 IP 的其他端口也可能收到它。') +
          (channel ? '将一次性链接发到本人绑定的' + safeText(channel.name) + '私聊。' : '在桌面端显示一次性链接。') +
          '拿到链接的人可以配对并读写文件、执行命令。'
        : '关闭后会断开所有通过该方式连接的设备并保留配对。访问地址变化后需要重新配对。'
      await approve((enabled ? '开启' : '关闭') + label, detail, detail)
      if (device !== ctx.deviceLink) throw new Error('Device linking is no longer available.')
      if (channel) check(channel)
      const active = channel ? AbortSignal.any([signal, channel.signal]) : signal
      const url = await device.set(mode, enabled, active).catch(() => {
        throw new Error('Could not change device access. Check the desktop Device Link tab.')
      })
      active.throwIfAborted()
      if (!enabled) return { mode, enabled }
      if (!url) throw new Error('No pairing URL. Check the desktop Device Link tab before retrying.')
      if (channel) return { mode, enabled, ...await deliver(channel, 'Flowx ' + label + '一次性配对链接，请勿转发。\n' + url, active) }
      options.present?.({ kind: 'deviceLink', id: mode, title: label + '配对链接', data: { mode } })
      return { mode, enabled, desktop: 'Use the desktop Device Link tab to copy the current pairing URL.' }
    },
  })
  return items
}
