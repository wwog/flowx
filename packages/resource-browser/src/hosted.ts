import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { Duplex } from 'node:stream'
import type { Context } from '@flowx/kernel'
import { HttpError, HttpResult, objectBody, type FlowxRequest } from '@flowx/server'

type Data = Record<string, unknown>
interface Workspace {
  id: string
  owner: string
  seen: number
  active: number
  dispose(): void
}
const unavailable = () => new HttpError(410, 'BROWSER_CLOSED', '浏览器会话已断开，请重新连接')
const invalid = () => new HttpError(400, 'BROWSER_REQUEST', '无效的浏览器请求')

// Separate the workbench protocol from privileged agent jobs. Only the latter
// can invoke the fixed inspection/input tools and reply to the model.
export function hostedBrowser(ctx: Context) {
  const stream = ctx.get<{ browser?: Duplex }>('desktop')?.browser
  if (!stream || stream.destroyed || ctx.server.host !== '127.0.0.1') return
  const pipe = stream
  const clients = new Map<string, Workspace>()
  const pending = new Map<string, { workspace: Workspace; done(error?: Error, result?: Data): void }>()
  const lines = createInterface({ input: pipe })
  let stopped = false
  function send(message: Data) {
    if (pipe.writable) pipe.write(JSON.stringify(message) + '\n')
  }
  function drop(key: string, workspace: Workspace) {
    clients.delete(key)
    workspace.dispose()
    for (const task of pending.values()) if (task.workspace === workspace) task.done(unavailable())
    send({ workspace: workspace.id, kind: 'dispose' })
  }
  const timer = setInterval(() => {
    for (const [key, client] of clients) {
      if (!client.active && client.seen < Date.now() - 30 * 60_000) drop(key, client)
    }
  }, 60_000).unref()
  function stop() {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    for (const [key, client] of clients) drop(key, client)
    pipe.off('close', stop)
    lines.close()
  }
  lines.on('line', line => {
    try {
      const { id, result, error } = JSON.parse(line)
      pending.get(id)?.done(error ? new HttpError(409, 'BROWSER_ACTION', String(error).slice(0, 500)) : undefined, result)
    } catch { stop() }
  })
  lines.on('error', stop)
  pipe.once('close', stop)
  ctx.effect(() => stop)

  function request(workspace: Workspace, kind: 'user' | 'agent', data: Data, signal?: AbortSignal) {
    if (stopped || signal?.aborted || !pipe.writable) return Promise.reject(unavailable())
    if (pending.size >= 256 || pipe.writableLength > 2 ** 20) {
      return Promise.reject(new HttpError(429, 'BROWSER_BUSY', '浏览器繁忙，请稍后重试'))
    }
    const id = randomUUID()
    workspace.seen = Date.now()
    return new Promise<Data>((resolve, reject) => {
      const timeout = setTimeout(abort, kind === 'agent' ? 185000 : 30000)
      const message = { workspace: workspace.id, id }
      function abort() {
        send({ ...message, kind: 'cancel' })
        done(unavailable())
      }
      function done(error?: Error, result?: Data) {
        pending.delete(id)
        clearTimeout(timeout)
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(result ?? {})
      }
      pending.set(id, { workspace, done })
      signal?.addEventListener('abort', abort, { once: true })
      send({ ...message, kind, data })
    })
  }

  function owner(req: FlowxRequest) {
    const device = req.listener?.device
    if (req.listener) {
      if (!device || device.signal.aborted) throw unavailable()
      return device.id
    }
    const socket = req.response.socket
    if (socket?.remoteAddress !== '127.0.0.1' || socket.localPort !== ctx.server.address()?.port) throw unavailable()
    return 'loopback'
  }
  ctx.provide('hostedBrowser', {
    bind(req: FlowxRequest, key: string) {
      const client = clients.get(key)
      if (!client || client.owner !== owner(req)) throw unavailable()
      return client.id
    },
    connect(id: string, signal: AbortSignal) {
      const client = [...clients.values()].find(item => item.id === id)
      if (!client || signal.aborted) return
      client.active++
      signal.addEventListener('abort', () => { client.active--; client.seen = Date.now() }, { once: true })
      return (job: Data, cancel?: AbortSignal) => {
        if (![...clients.values()].includes(client)) return Promise.reject(unavailable())
        return request(client, 'agent', job, cancel)
      }
    },
  })
  ctx.server.route('POST', '/api/resources/browser', async req => {
    if (req.headers['x-flowx-resource'] !== '1') throw new HttpError(403, 'RESOURCE_HEADER', '请从资源浏览器访问')
    const { client: key, ...data } = objectBody(req.body)
    if (typeof key !== 'string' || !/^hosted-[0-9a-f]{32}$/.test(key)) throw invalid()
    const identity = owner(req)
    let client = clients.get(key)
    if (!client && data.op === 'connect') {
      if (clients.size >= 64) throw new HttpError(429, 'BROWSER_LIMIT', '浏览器连接过多')
      const signal = req.listener?.device?.signal
      const close = () => drop(key, workspace)
      const workspace = { id: randomUUID(), owner: identity, seen: Date.now(), active: 0,
        dispose() { signal?.removeEventListener('abort', close) } }
      signal?.addEventListener('abort', close, { once: true })
      clients.set(key, workspace)
      client = workspace
    }
    if (!client || client.owner !== identity) throw unavailable()
    // Public tunnels only use the paired origin. Never exchange ICE
    // candidates with an Internet client or require a third-party relay.
    const tunnel = !!req.listener?.openEvents
    if (tunnel && data.op === 'video' && data.offer !== undefined) throw invalid()
    const result = await request(client, 'user', data, req.signal)
    if (data.op === 'connect') return { ...result, tunnel }
    if (data.op === 'video' && data.action === 'read') {
      if (typeof result.video !== 'string') throw unavailable()
      return new HttpResult(Buffer.from(result.video, 'base64'), { headers: {
        'cache-control': 'private, no-store, no-transform', 'content-type': 'application/octet-stream',
      } })
    }
    if (data.op === 'frame') {
      const jpeg = typeof result.jpeg === 'string' ? Buffer.from(result.jpeg, 'base64') : undefined
      return new HttpResult(jpeg, { status: jpeg ? 200 : 204, headers: {
        'cache-control': 'private, no-store', 'content-type': 'image/jpeg', 'x-flowx-frame': String(result.frame ?? 0),
      } })
    }
    return result
  }, { maxBodyBytes: 256 * 1024 })
}
