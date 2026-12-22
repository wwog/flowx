import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { HttpError } from '@flowx/server'
import { platform, type Login } from './qr.ts'

export interface Message {
  amid: string
  aChatId: string
  sender: string
  status: number
  sequence: number
  id: number
  msgType: number
  content: string
  sendTime: number
  extra?: string
}

type Chat = { aChatId: string; uid: string; name: string; subName?: string; displayTime: number }
type Callback = (error: Error | null, event: { code: number }) => void
type Send<T> = (id: string, chat: string, body: T, quote: null, callback: Callback) => Promise<void>
type AtItem = { type: 't' | 'u'; value: string; value1?: string }
export type Outgoing =
  | { type: 'text' | 'card'; body: string }
  | { type: 'at'; body: string; members: string[] }
  | { type: 'image'; path: string }

export interface SDK {
  setAuthCode(code: string): void
  initUser(): Promise<string>
  tryInitUser(): Promise<string>
  destroy(): Promise<void>
  setEventBridge(name: string, callback: () => void): boolean
  removeEventBridge(name: string): boolean
  getAllChatList(): Promise<Chat[]>
  getChat(id: string): Promise<Chat | null>
  getMessage(id: string): Promise<{ message?: Message }>
  getOlderMessages(chat: string, seq: number, id: number, count: number, include: boolean):
    Promise<{ messages: Message[]; quotedMessages: Record<string, Message> }>
  sendCustomMsg: Send<string>
  sendTextMsg: Send<string>
  sendAtMsg: Send<AtItem[]>
  getImageDimensions(path: string): Promise<{ width: number; height: number } | null>
  sendImageMsg(id: string, chat: string, path: string, width: number, height: number,
    rotate: number, thumbnail: string, original: boolean, callback: Callback): Promise<void>
}

export interface Config { dataDir: string; configDir: string; modulePath?: string }

const require = createRequire(import.meta.url)

export function native(config: Config) {
  try {
    // The package main exports the UI wrapper. Its root index.js loads the platform N-API binary.
    const path = process.env.FLOWX_TMM_MODULE || config.modulePath
    const entry = path ? resolve(config.configDir, path) : join(dirname(require.resolve('im-ffi-node')), '../index.js')
    const { JsImSdk } = require(entry)
    if (typeof JsImSdk?.create !== 'function') throw new Error()
    return JsImSdk as { create(account: string, config: Record<string, unknown>): SDK }
  } catch {
    throw new HttpError(503, 'TMM_MODULE', '无法加载 TMM 原生模块，请检查 im-ffi-node 和 FLOWX_TMM_MODULE 路径')
  }
}

export function dataRoot(config: Config) {
  return resolve(config.dataDir, 'tmm')
}

export async function open(config: Config, fields: Login, code?: string) {
  const { account, ak, env, device } = fields
  const dir = join(dataRoot(config), env, account, device)
  const binding = native(config)
  let sdk: SDK | undefined
  let timer: NodeJS.Timeout | undefined
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    sdk = binding.create(account, {
      cacheDir: dir, downloadDir: dir, deviceId: device, tn: device, ak, locale: 'zh',
      platform, env, debug: false,
      serverUrl: env === 'Dev' ? 'https://dev-socket.tmmgn.com:7521' : 'https://iswsv2.tmmtmm.com.tr',
    })
    if (code) sdk.setAuthCode(code)
    await Promise.race([
      code ? sdk.initUser() : sdk.tryInitUser(),
      new Promise<never>((_, reject) => { timer = setTimeout(reject, 18000) }),
    ])
    return sdk
  } catch {
    await sdk?.destroy().catch(() => {})
    throw new HttpError(503, 'TMM_LOGIN', 'TMM 登录失败，请在 Apps 重新扫码')
  } finally {
    clearTimeout(timer)
  }
}

export async function send(sdk: SDK, id: string, chat: string, message: Outgoing, signal: AbortSignal) {
  let submit: (callback: Callback) => Promise<void>
  if (message.type === 'image') {
    const { path } = message
    if (!isAbsolute(path) || !/\.(png|jpe?g)$/i.test(path)) throw new Error('请填写 PNG 或 JPEG 图片的绝对路径')
    const size = await sdk.getImageDimensions(path).catch(() => null)
    if (!size) throw new Error('无法读取图片')
    submit = callback => sdk.sendImageMsg(id, chat, path, size.width, size.height, 0, '', true, callback)
  } else if (message.type === 'at') {
    const items: AtItem[] = message.members.map(value => ({ type: 'u', value, value1: value }))
    if (message.body.trim()) items.push({ type: 't', value: ' ' + message.body })
    submit = callback => sdk.sendAtMsg(id, chat, items, null, callback)
  } else {
    const method = message.type === 'card' ? 'sendCustomMsg' : 'sendTextMsg'
    submit = callback => sdk[method](id, chat, message.body, null, callback)
  }
  signal.throwIfAborted()
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(40000)])
  const receipt = Promise.withResolvers<void>()
  const fail = () => receipt.reject(Object.assign(new Error('未收到 TMM 发送成功回执，请检查会话'), { kind: 'uncertain' }))
  timeout.addEventListener('abort', fail, { once: true })
  try {
    void submit((error, event) => {
      if (error) fail()
      else if (event.code === 3) receipt.reject(new Error('TMM 消息发送失败'))
      else if (event.code === 2) receipt.resolve()
    }).catch(fail)
    await receipt.promise
  } finally {
    timeout.removeEventListener('abort', fail)
  }
}
