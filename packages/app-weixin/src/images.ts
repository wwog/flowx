import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { HttpError } from '@flowx/server'

interface Media {
  full_url?: string
  encrypt_query_param?: string
  aes_key?: string
}
export interface ImageItem {
  media?: Media
  aeskey?: string
}

const maxImage = 8 * 1024 * 1024
const maxTotal = 16 * 1024 * 1024
const cdn = 'https://novac2c.cdn.weixin.qq.com/c2c'

function tooLarge(): never {
  throw new HttpError(413, 'IMAGE_SIZE', '一次最多接收 6 张图片，单张不超过 8 MB，合计不超过 16 MB。请压缩或分开发送。')
}

function cdnUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.cdn.weixin.qq.com') ||
      url.username || url.password || url.port) throw new Error('Invalid Weixin image URL')
  return url.href
}

function downloadUrl(media: Media) {
  if (media.full_url) return cdnUrl(media.full_url)
  if (!media.encrypt_query_param) throw new Error('Missing image reference')
  return cdn + '/download?encrypted_query_param=' + encodeURIComponent(media.encrypt_query_param)
}

// iLink supplies the image key as hex or a base64-encoded raw/hex key.
function imageKey(item: ImageItem) {
  let hex = item.aeskey
  if (!hex) {
    if (!item.media?.aes_key) return
    const decoded = Buffer.from(item.media.aes_key, 'base64')
    if (decoded.length === 16) return decoded
    hex = decoded.toString('latin1')
  }
  if (!/^[a-f\d]{32}$/i.test(hex)) throw new Error('Invalid Weixin image key')
  return Buffer.from(hex, 'hex')
}

function format(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  throw new HttpError(400, 'IMAGE_FORMAT', '无法识别图片格式，请用 PNG、JPEG、WebP 或 GIF 图片重发。')
}

async function download(item: ImageItem, remaining: number, signal: AbortSignal) {
  if (!item.media) throw new Error('Missing Weixin media')
  const key = imageKey(item)
  const limit = Math.min(maxImage, remaining) + (key ? 16 : 0)
  // CDN requests never carry bot credentials. Bound the actual stream even without Content-Length.
  const response = await fetch(downloadUrl(item.media), {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Weixin image unavailable')
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    tooLarge()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) tooLarge()
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks, size)
  if (!key) return data
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([decipher.update(data), decipher.final()])
}

export async function readImages(items: ImageItem[], signal: AbortSignal) {
  if (items.length > 6) tooLarge()
  const images = []
  let remaining = maxTotal
  for (const item of items) {
    signal.throwIfAborted()
    const bytes = await download(item, remaining, signal)
    if (bytes.length > maxImage || bytes.length > remaining) tooLarge()
    remaining -= bytes.length
    images.push({ mime: 'image/' + format(bytes), bytes })
  }
  return images
}

export async function loadImages(items: ImageItem[], signal: AbortSignal) {
  return (await readImages(items, signal)).map(({ mime, bytes }) => 'data:' + mime + ';base64,' + bytes.toString('base64'))
}

export interface UploadTarget {
  upload_full_url?: string
  upload_param?: string
}

export async function uploadImage(bytes: Buffer, signal: AbortSignal, target: (info: object) => Promise<UploadTarget>) {
  if (bytes.length > maxImage) tooLarge()
  format(bytes)
  const key = randomBytes(16)
  const filekey = randomBytes(16).toString('hex')
  const cipher = createCipheriv('aes-128-ecb', key, null)
  const body = Buffer.concat([cipher.update(bytes), cipher.final()])
  const { upload_full_url, upload_param } = await target({
    media_type: 1, no_need_thumb: true, filekey, aeskey: key.toString('hex'),
    rawsize: bytes.length, rawfilemd5: createHash('md5').update(bytes).digest('hex'), filesize: body.length,
  })
  if (!upload_full_url && !upload_param) throw new Error('Missing Weixin upload URL')
  const url = upload_full_url ? cdnUrl(upload_full_url)
    : cdn + '/upload?encrypted_query_param=' + encodeURIComponent(upload_param!) + '&filekey=' + filekey
  signal.throwIfAborted()
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body,
    redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  })
  await response.body?.cancel()
  const param = response.headers.get('x-encrypted-param')
  if (response.status !== 200 || !param) throw new Error('Weixin upload failed')
  return { mid_size: body.length, media: {
    encrypt_query_param: param, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1,
  } }
}
