import childProcess from 'node:child_process'
import { createServer } from 'node:http'
import { HttpError, isLoopbackHost, type HttpResult } from '@flowx/server'

/** Only accept host-generated loopback URLs or HTTPS links from registered connectors. */
export async function openBrowser(uri: URL) {
  const loopback = uri.protocol === 'http:' && isLoopbackHost(uri.hostname.replace(/^\[|\]$/g, ''))
  if (uri.username || uri.password || (!loopback && uri.protocol !== 'https:')) {
    throw new HttpError(400, 'INVALID_URL', '无法打开此地址')
  }
  const command = process.platform === 'darwin' ? '/usr/bin/open'
    : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', uri.href] : [uri.href]
  return new Promise<void>((resolve, reject) => {
    childProcess.execFile(command, args, { timeout: 10000, windowsHide: true }, error => {
      if (error) reject(new HttpError(503, 'BROWSER_FAILED', '无法打开系统默认浏览器，请检查浏览器设置后重试'))
      else resolve()
    })
  })
}

/** Only serve this connector's callback, never the main flowx routes. */
export async function listenCallback(
  uri: URL,
  complete: (query: URLSearchParams, cookie?: string) => Promise<HttpResult>,
) {
  const host = uri.hostname === '[::1]' ? '::1' : '127.0.0.1'
  const server = createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (req, res) => {
    const url = URL.parse(req.url ?? '', uri.origin)
    res.setHeader('connection', 'close')
    if (req.method !== 'GET' || req.headers.host !== uri.host || url?.origin !== uri.origin ||
        url.pathname !== uri.pathname || req.headers['transfer-encoding'] || Number(req.headers['content-length'])) {
      res.writeHead(404).end()
      return
    }
    try {
      const result = await complete(url.searchParams, req.headers.cookie)
      res.writeHead(result.status, result.headers).end(result.body)
    } catch {
      res.writeHead(500).end()
    }
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host, port: Number(uri.port || 80), exclusive: true }, resolve)
    })
  } catch {
    throw new HttpError(409, 'CALLBACK_UNAVAILABLE', '无法监听 OAuth 回调端口 ' + uri.port + '，请检查端口占用或修改插件的 callbackPort')
  }
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing callback listener address')
  uri.port = String(address.port)
  server.unref()
  return () => server.close()
}
