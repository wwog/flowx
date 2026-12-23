import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { AppRequestError } from '@flowx/apps'
import { HttpError } from '@flowx/server'

export type Command = { op: 'scan' } | { op: 'poll' } | { op: 'request'; path: string; body?: object; write?: boolean }
type Reply = { id: number; result?: unknown; cookies?: string; error?: 'expired' | 'failed' | 'denied' | 'network' }

export interface Browser {
  readonly closed: boolean
  call<T>(command: Command): Promise<T>
  close(): void
}

export type OpenBrowser = (cookies: string | undefined, save: (cookies: string) => void) => Browser

export function openBrowser(binary: string, cookies: string | undefined, save: (cookies: string) => void): Browser {
  const child = spawn(binary, [], {
    stdio: ['pipe', 'pipe', 'ignore'], env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
  })
  let sequence = 0
  let closed = false
  const pending = new Map<number, (reply: Reply) => void>()
  function close() {
    if (closed) return
    closed = true
    for (const [id, finish] of pending) finish({ id, error: 'network' })
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  child.on('error', close)
  child.on('exit', close)
  child.stdin.on('error', close)
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    try {
      const reply = JSON.parse(line) as Reply
      pending.get(reply.id)?.(reply)
    } catch { close() }
  })

  return {
    close,
    get closed() { return closed },
    async call<T>(command: Command) {
      if (closed) throw new AppRequestError('TAPD 后台会话已关闭，请重试', 'transient')
      const id = ++sequence
      const reply = await new Promise<Reply>(resolve => {
        const timer = setTimeout(close, command.op === 'scan' ? 35000 : 25000)
        pending.set(id, value => {
          clearTimeout(timer)
          pending.delete(id)
          resolve(value)
        })
        child.stdin.write(JSON.stringify({ id, ...command, cookies }) + '\n')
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
