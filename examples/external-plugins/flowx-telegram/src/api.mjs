import { open } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'

const limit = 8 * 1024 * 1024
const tooLarge = '附件不能超过 8 MB'

export class TelegramError extends Error {
  constructor(code, retry) {
    super(({
      400: 'Telegram 拒绝请求，请检查聊天、消息及文件格式。',
      401: '机器人令牌已失效，请重新绑定。',
      403: '机器人无权访问此聊天，请检查群组权限或屏蔽设置。',
      409: '机器人已被其他轮询程序或 Webhook 占用，请使用专用机器人。',
      429: 'Telegram 请求过于频繁，请稍后再试。',
    })[code] || '无法确认 Telegram 请求结果，请检查网络及聊天记录后再试。')
    this.code = code
    this.retry = Number.isSafeInteger(retry) ? retry * 1000 : 0
  }
}

export function bot(token) {
  if (!/^\d+:[\w-]+$/.test(token)) throw new Error('无效的 Bot Token')
  // The credential is in the path. Never propagate URL, body or fetch exceptions.
  async function call(method, body, signal) {
    try {
      const upload = body instanceof FormData
      const res = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: upload ? {} : { 'content-type': 'application/json' },
        body: upload ? body : JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(method === 'getUpdates' ? 40000 : 20000)]),
      })
      const data = await res.json()
      if (!res.ok || data.ok !== true) throw new TelegramError(data.error_code || res.status, data.parameters?.retry_after)
      return data.result
    } catch (error) {
      signal.throwIfAborted()
      throw error instanceof TelegramError ? error : new TelegramError(0)
    }
  }

  async function download(attachment, signal) {
    if (attachment.size > limit) throw new Error(tooLarge)
    const file = await call('getFile', { file_id: attachment.id }, signal)
    if (file.file_size > limit) throw new Error(tooLarge)
    const path = file.file_path
    if (!path || !path.split('/').every(s => /^[\w.-]+$/.test(s) && s !== '..' && s !== '.')) {
      throw new Error('无法读取 Telegram 附件')
    }
    try {
      const res = await fetch('https://api.telegram.org/file/bot' + token + '/' + path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), redirect: 'error', credentials: 'omit',
      })
      if (!res.ok || !res.body) throw new Error()
      const chunks = []
      let size = 0
      for await (const chunk of res.body) {
        if ((size += chunk.byteLength) > limit) throw new Error()
        chunks.push(chunk)
      }
      if (!size) throw new Error()
      return Buffer.concat(chunks)
    } catch {
      signal.throwIfAborted()
      throw new Error('无法下载附件，请检查网络和 8 MB 大小限制。')
    }
  }

  async function sendText(chat_id, text, signal, reply_markup) {
    const chars = Array.from(text)
    if (!text.trim() || (reply_markup && chars.length > 4096)) throw new Error('请检查消息内容和长度')
    const messages = []
    for (let i = 0; i < chars.length; i += 4096) {
      const part = chars.slice(i, i + 4096).join('')
      if (!part.trim()) continue
      messages.push(await call('sendMessage', {
        chat_id, text: part, reply_markup, link_preview_options: { is_disabled: true },
      }, signal))
    }
    return messages
  }
  return { call, download, sendText }
}

export async function verify(token, fields, invalid) {
  if (!/^\d+:[\w-]+$/.test(token)) invalid('请粘贴 BotFather 提供的完整 Bot Token。')
  const api = bot(token)
  const signal = AbortSignal.timeout(20000)
  const user = await api.call('getMe', {}, signal)
  if (!user?.is_bot || !Number.isSafeInteger(user.id) || !/^[a-z0-9_]+$/i.test(user.username ?? '')) {
    throw new Error('无法识别机器人')
  }
  const hook = await api.call('getWebhookInfo', {}, signal)
  if (hook?.url !== '') invalid('机器人已配置 Webhook，请改用专用机器人。Flowx 不会移除已有 Webhook。')
  return { label: '@' + user.username, resourceIds: [String(user.id)] }
}

export function imageType(bytes) {
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  throw new Error('请选择 JPEG 或 PNG 图片')
}

export async function upload(api, blobs, { messageType, text, path, filename }, chatId, signal) {
  let bytes
  const blob = /^[\da-f]{64}$/.test(path)
  if (blob) {
    if (!blobs?.has(path)) throw new Error('找不到附件')
    bytes = Buffer.from(blobs.get(path))
  } else {
    if (!isAbsolute(path)) throw new Error('请填写主机绝对路径或附件 ID')
    const file = await open(path, 'r').catch(() => { throw new Error('无法打开本机文件') })
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > limit) throw new Error(tooLarge)
      bytes = await file.readFile({ signal })
    } finally { await file.close() }
  }
  if (bytes.length > limit || !bytes.length) throw new Error('文件需非空且不超过 8 MB')
  const photo = messageType === 'image'
  const type = photo ? imageType(bytes) : 'application/octet-stream'
  const name = filename || (blob ? (photo ? 'photo.' + type.slice(6) : 'file.bin') : basename(path))
  const data = new FormData()
  data.set('chat_id', chatId)
  data.set(photo ? 'photo' : 'document', new Blob([bytes], { type }), basename(name))
  if (text) data.set('caption', text)
  return api.call(photo ? 'sendPhoto' : 'sendDocument', data, signal)
}
