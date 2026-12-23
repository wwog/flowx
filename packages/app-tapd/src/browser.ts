import { randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { Context } from '@flowx/kernel'
import { createInterface } from 'node:readline'
import { AppRequestError } from '@flowx/apps'
import { HttpError } from '@flowx/server'

export type Command = { op: 'scan' } | { op: 'poll' } | { op: 'request'; path: string; body?: object; write?: boolean }
type Reply = { session: string; id: number; result?: unknown; cookies?: string; error?: 'expired' | 'failed' | 'denied' | 'network' }

export interface Browser {
  readonly closed: boolean
  call<T>(command: Command): Promise<T>
  close(): void
}

export type OpenBrowser = (cookies: string | undefined, save: (cookies: string) => void) => Browser

export function desktopBrowser(ctx: Context): OpenBrowser | undefined {
  const stream = ctx.get<{ tapd?: Duplex }>('desktop')?.tapd
  if (!stream || stream.destroyed) return
  const sessions = new Map<string, { reply(value: Reply): void; close(): void }>()
  const lines = createInterface({ input: stream })
  const stop = () => {
    for (const session of sessions.values()) session.close()
    lines.close()
  }
  lines.on('line', line => {
    try {
      const reply = JSON.parse(line) as Reply
      sessions.get(reply.session)?.reply(reply)
    } catch { stream.destroy() }
  })
  lines.on('error', stop)
  stream.once('close', stop)
  ctx.effect(() => () => {
    stream.off('close', stop)
    stop()
  })
  return (cookies, save) => {
    const session = randomUUID()
    let sequence = 0
    let closed = false
    const pending = new Map<number, (reply: Reply) => void>()
    const close = () => {
      if (closed) return
      closed = true
      sessions.delete(session)
      for (const [id, finish] of pending) finish({ session, id, error: 'network' })
      if (stream.writable) stream.write(JSON.stringify({ session, op: 'close' }) + '\n')
    }
    sessions.set(session, { close, reply(value) { pending.get(value.id)?.(value) } })
    return {
      close,
      get closed() { return closed },
      async call<T>(command: Command) {
        if (closed || !stream.writable) throw new AppRequestError('TAPD 后台会话已关闭，请重试', 'transient')
        const id = ++sequence
        const reply = await new Promise<Reply>(resolve => {
          const timer = setTimeout(close, command.op === 'scan' ? 35000 : 25000)
          pending.set(id, value => {
            clearTimeout(timer)
            pending.delete(id)
            resolve(value)
          })
          stream.write(JSON.stringify({ session, id, ...command, cookies }) + '\n')
          cookies = undefined
        })
        if (command.op === 'scan' && reply.error) throw new HttpError(503, 'TAPD_BROWSER', '无法加载企业微信二维码，请检查网络或改用个人令牌')
        if (reply.error === 'expired') throw new HttpError(409, 'TAPD_EXPIRED', 'TAPD 登录已失效，请重新扫码')
        if (reply.error === 'denied') throw new HttpError(403, 'APP_ACCESS_DENIED', '没有 TAPD 操作权限')
        if (reply.error === 'failed') throw new AppRequestError('TAPD 拒绝了请求，请检查权限和必填字段', 'business')
        if (reply.error) {
          if (command.op === 'request' && command.write) {
            throw new AppRequestError('未收到 TAPD 确认，请核实结果，避免重复写入', 'uncertain')
          }
          throw new AppRequestError('TAPD 网页暂时无法访问', 'transient')
        }
        if (reply.cookies) {
          try { save(reply.cookies) } catch (error) {
            // The server has already confirmed the mutation. Never repeat it to save a renewed session.
            close()
            if (command.op !== 'request' || !command.write) throw error
          }
        }
        return reply.result as T
      },
    }
  }
}
