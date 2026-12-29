import { lookup } from 'node:dns/promises'
import { get, type IncomingMessage } from 'node:http'
import { get as getHttps } from 'node:https'
import ipaddr from 'ipaddr.js'
import { HttpError } from '@flowx/server'

const invalid = () => new HttpError(400, 'PAGE_URL', '请输入不含登录信息的 HTTP 或 HTTPS 地址')
const blocked = () => new HttpError(403, 'PAGE_ADDRESS', '代理无法访问这个网络地址')
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

function address(value: unknown, base?: URL) {
  if (typeof value !== 'string' || value.length > 8192 || !URL.canParse(value, base)) throw invalid()
  const url = new URL(value, base)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw invalid()
  return url
}

async function request(url: URL, signal: AbortSignal, localPort: number | undefined, favicon: boolean) {
  const secure = url.protocol === 'https:'
  const port = Number(url.port || (secure ? 443 : 80))
  const local = loopback.has(url.hostname)
  if (local && (!localPort || port === localPort || port < 1024)) throw blocked()
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const ip = url.hostname === 'localhost' ? '127.0.0.1' : (await lookup(host)).address
  if (!local && ipaddr.process(ip).range() !== 'unicast') throw blocked()
  // Connect to the checked address, retaining the original name for virtual hosts and TLS.
  return new Promise<IncomingMessage>((resolve, reject) => {
    const run = secure ? getHttps : get
    run({
      hostname: ip, port, path: url.pathname + url.search, agent: false, signal,
      ...(secure && host !== ip && { servername: host }),
      headers: { host: url.host, accept: favicon ? 'image/*' : 'text/html, text/plain, image/*', 'accept-encoding': 'identity' },
    }, resolve).on('error', reject)
  })
}

// Never serve a remote document as HTML on the workbench origin.
export async function page(value: unknown, abort: AbortSignal, localPort?: number, favicon = false) {
  let url = address(value)
  const signal = AbortSignal.any([abort, AbortSignal.timeout(favicon ? 5000 : 15000)])
  try {
    for (let hops = 0; hops <= 5; hops++) {
      const response = await request(url, signal, localPort, favicon)
      try {
        const { statusCode = 0, headers } = response
        if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
          const next = address(headers.location, url)
          if (next.origin !== url.origin) localPort = undefined
          url = next
          continue
        }
        const type = headers['content-type'] ?? ''
        const mime = type.split(';')[0]!.trim().toLowerCase()
        const picture = /^image\/(?:png|jpeg|webp|gif|ico|x-icon|vnd\.microsoft\.icon|svg\+xml|avif|apng|bmp|tiff)$/.test(mime)
        if (favicon) {
          if (statusCode !== 200 || !picture) return { icon: null }
        } else if (!picture && !/^text\/(?:html|plain)(?:;|$)/i.test(type)) {
          throw new HttpError(415, 'PAGE_TYPE', '请在外部浏览器打开此内容')
        }
        const bytes = []
        let size = 0
        for await (const chunk of response) {
          size += chunk.length
          if (favicon && size > 256 * 1024) return { icon: null }
          if (size > 4 * 1024 * 1024) throw new HttpError(413, 'PAGE_SIZE', '页面超过 4 MiB，请在外部浏览器打开')
          bytes.push(chunk)
        }
        if (picture) {
          const src = 'data:' + mime + ';base64,' + Buffer.concat(bytes).toString('base64')
          if (favicon) return { icon: src }
          // Keep SVG and other images in the image decoder, never in the document parser.
          const content = '<style>body{margin:0;display:grid;place-items:center;min-height:100vh}img{max-width:100%}</style>' +
            '<img src="' + src + '" alt="">'
          return { url: url.href, content, plain: false, status: statusCode }
        }
        const encoding = /charset=["']?([\w-]+)/i.exec(type)?.[1]
        const content = new TextDecoder(encoding).decode(Buffer.concat(bytes))
        return { url: url.href, content, plain: /^text\/plain/i.test(type), status: statusCode }
      } finally {
        response.destroy()
      }
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(502, 'PAGE_LOAD', signal.aborted ? '网页加载超时' : '无法连接到此网站')
  }
  throw new HttpError(502, 'PAGE_REDIRECT', '网页重定向次数过多')
}
