import { randomBytes, randomUUID } from 'node:crypto'
import type { Connection, Scan } from '@flowx/apps'
import { HttpError } from '@flowx/server'
import qrcode from 'qrcode-generator'
import { uploadImage, type ImageItem, type UploadTarget } from './images.ts'

const origin = 'https://ilinkai.weixin.qq.com'
const version = '3.0.0'
const clientVersion = version.split('.').reduce((n, part) => n * 256 + Number(part), 0)
const baseInfo = { channel_version: version + '/flowx-0.1.0', bot_agent: 'Flowx/0.1.0' }

export type Grant = Extract<Connection, { method: 'qr' }>
interface Result { ret?: number; errcode?: number }
interface Status extends Result {
  status: string
  redirect_host?: string
  ilink_bot_id?: string
  ilink_user_id?: string
  baseurl?: string
  bot_token?: string
}
export interface Message {
  from_user_id?: string
  to_user_id?: string
  group_id?: string
  message_type?: number
  message_state?: number
  message_id?: string
  create_time_ms?: number
  client_id?: string
  seq?: string
  context_token?: string
  item_list?: { type: number; text_item?: { text?: string }; image_item?: ImageItem }[]
}
interface Updates extends Result {
  get_updates_buf?: string
  longpolling_timeout_ms?: number
  msgs?: Message[]
}

export class SessionExpired extends Error {}

// Only these locally constructed reasons may reach diagnostics. In particular,
// JSON parse errors, fetch messages and iLink errmsg may contain private data.
class LinkError extends Error {}
class SendError extends HttpError {
  readonly result: number
  constructor(code: number) {
    const hint = code === -14 ? '请在「应用」重新检测微信连接。'
      : '请从微信给 ClawBot 发一条文字，确认收件情况后再试。'
    super(502, 'WEIXIN_SEND_FAILED', '微信拒绝发送（错误码 ' + code + '）。' + hint)
    this.result = code
  }
}

const networkCodes = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
])

export function failureReason(error: unknown) {
  if (error instanceof SessionExpired) return '微信登录已失效（iLink -14）'
  if (error instanceof SendError) return 'iLink ' + error.result
  if (error instanceof LinkError) return error.message
  if (error instanceof Error && error.name === 'TimeoutError') return '请求超时'
  const cause = error as { code?: string; cause?: { code?: string } } | undefined
  const code = cause?.cause?.code ?? cause?.code
  if (code && networkCodes.has(code)) return code
  if (error instanceof TypeError) return '网络请求失败'
}

function required(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid iLink response')
  return value
}

// Only the QR service may choose a regional iLink endpoint. Never follow HTTP redirects with credentials.
function apiOrigin(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.weixin.qq.com') || url.port || url.username ||
      url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Invalid iLink origin')
  return url.origin
}

async function request<T extends Result>(base: string, endpoint: string, signal: AbortSignal | undefined,
  timeout: number, body?: object, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(clientVersion),
  }
  if (body) {
    headers['Content-Type'] = 'application/json'
    headers.AuthorizationType = 'ilink_bot_token'
    headers['X-WECHAT-UIN'] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64')
  }
  if (token) headers.Authorization = 'Bearer ' + token
  const deadline = AbortSignal.timeout(timeout)
  const response = await fetch(apiOrigin(base) + '/ilink/bot/' + endpoint, {
    method: body ? 'POST' : 'GET', headers, redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    body: body && JSON.stringify(token ? { ...body, base_info: baseInfo } : body),
  })
  if (!response.ok) throw new LinkError('HTTP ' + response.status)
  // Native JSON parsing rounds uint64 identifiers. Use their source digits for deduplication.
  const text = await response.text()
  let data: T
  try {
    data = JSON.parse(text, (key, value, context?: { source?: string }) =>
      (key === 'message_id' || key === 'seq') && typeof value === 'number' ? context?.source : value)
  } catch { throw new LinkError('iLink 响应不是有效 JSON') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new LinkError('iLink 响应格式异常')
  const code = data.ret || data.errcode
  if (endpoint === 'sendmessage' && code && Number.isSafeInteger(code)) throw new SendError(code)
  if (data.ret === -14 || data.errcode === -14) throw new SessionExpired()
  if (code) throw new LinkError(Number.isSafeInteger(code) ? 'iLink ' + code : 'iLink 响应格式异常')
  return data
}

export async function login(signal: AbortSignal | undefined, bind: (grant: Grant) => void,
  finish: (grant: Grant) => void): Promise<Scan> {
  const result = await request<Result & { qrcode: string; qrcode_img_content: string }>(
    origin, 'get_bot_qrcode?bot_type=3', signal, 15000, { local_token_list: [] })
  const code = required(result.qrcode)
  const qr = qrcode(0, 'M')
  qr.addData(required(result.qrcode_img_content))
  qr.make()
  let base = origin
  let verify = false
  return {
    image: qr.createDataURL(5), expires: Date.now() + 5 * 60_000,
    async poll(signal, pin) {
      const params = new URLSearchParams({ qrcode: code })
      if (verify && !pin) return 3
      if (verify && pin) params.set('verify_code', pin)
      const data = await request<Status>(base, 'get_qrcode_status?' + params, signal, 35000)
        .catch(error => {
          if (error?.name === 'TimeoutError') return { status: 'wait' } as Status
          throw error
        })
      if (data.status.includes('need_verifycode')) {
        verify = true
        return 3
      }
      if (data.status === 'wait') return 0
      verify = false
      if (data.status === 'scaned_but_redirect') {
        base = apiOrigin('https://' + required(data.redirect_host))
        return 1
      }
      if (data.status === 'scaned') return 1
      if (data.status === 'binded_redirect') {
        throw new HttpError(409, 'ALREADY_BOUND', '此 ClawBot 已绑定，请检查已有连接')
      }
      if (data.status !== 'confirmed') throw new HttpError(409, 'SCAN_EXPIRED', '微信授权未完成，请刷新二维码')
      const fields = { token: required(data.bot_token), user: required(data.ilink_user_id), bot: required(data.ilink_bot_id),
        base: apiOrigin(data.baseurl || base) }
      const grant: Grant = {
        method: 'qr', sessionId: randomUUID(), fields, label: 'ClawBot', resourceIds: [],
      }
      return { grant, bind: () => bind(grant), finish: connected => { if (connected) finish(grant) } }
    },
  }
}

export function client(grant: Grant) {
  const { fields } = grant
  const post = <T extends Result>(endpoint: string, body: object, signal?: AbortSignal, timeout = 15000) =>
    request<T>(fields.base, endpoint, signal, timeout, body, fields.token)
  async function check(signal?: AbortSignal) {
    const data = await post('getconfig', { ilink_user_id: fields.user, context_token: fields.context }, signal)
    if (data.ret !== 0) throw new LinkError('iLink 配置响应异常')
  }
  async function sendItem(item: object, signal: AbortSignal, id: string) {
    signal.throwIfAborted()
    await post('sendmessage', { msg: {
      from_user_id: '', to_user_id: fields.user, client_id: id,
      message_type: 2, message_state: 2, context_token: fields.context, item_list: [item],
    } }, signal)
  }
  return {
    notify: (start: boolean, signal?: AbortSignal) =>
      post('msg/notify' + (start ? 'start' : 'stop'), {}, signal, 3000).catch(() => {}),
    async probe() {
      try { await check() }
      catch (error) {
        if (!(error instanceof SessionExpired)) throw error
        await check()
      }
    },
    async updates(signal: AbortSignal, timeout: number) {
      try {
        return await post<Updates>('getupdates', { get_updates_buf: fields.cursor || '' }, signal, timeout)
      } catch (error) {
        if (!(error instanceof SessionExpired)) throw error
        // Only a second explicit -14 confirms expiry. A successful check or
        // an inconclusive network error keeps the existing route alive.
        signal.throwIfAborted()
        await check(signal)
        throw new LinkError('收信异常（iLink -14，登录验证正常）')
      }
    },
    sendBlocked: () => fields.context ? undefined : '请先在微信里给 ClawBot 发文字或图片，开启消息同步。',
    async send(text: string, signal: AbortSignal, id: string = randomUUID(), onSent?: (id: string, text: string) => void) {
      const chars = Array.from(text)
      for (let i = 0; i < chars.length; i += 2000) {
        const part = chars.slice(i, i + 2000).join('')
        const messageId = i ? randomUUID() : id
        await sendItem({ type: 1, text_item: { text: part } }, signal, messageId)
        onSent?.(messageId, part)
      }
    },
    async sendImage(bytes: Buffer, signal: AbortSignal, id: string) {
      const image_item = await uploadImage(bytes, signal, info =>
        post<Result & UploadTarget>('getuploadurl', { ...info, to_user_id: fields.user }, signal))
      await sendItem({ type: 2, image_item }, signal, id)
    },
  }
}
