import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, statSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { IPty } from 'node-pty'
import { HttpError } from '@flowx/server'
import { pathOf } from './files.ts'

type Session = {
  shell: IPty
  buffer: string
  offset: number
  exit?: number
  expire: NodeJS.Timeout
  wake?: () => void
}

const invalid = () => new HttpError(400, 'TERMINAL_INPUT', '终端参数无效')
const maxSessions = 24
function size({ cols, rows }: Record<string, unknown>) {
  if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 2 || cols > 1000 ||
      typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > 500) throw invalid()
  return { cols, rows }
}

export function terminals() {
  const sessions = new Map<string, Session>()
  let disposed = false
  function close(id: string) {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id)
    clearTimeout(session.expire)
    session.wake?.()
    if (session.exit === undefined) session.shell.kill()
  }
  async function start(body: Record<string, unknown>, signal: AbortSignal) {
    const dimensions = size(body)
    const cwd = await realpath(pathOf(body.cwd)).catch(() => null)
    if (!cwd || !(await stat(cwd)).isDirectory()) throw new HttpError(404, 'TERMINAL_CWD', '工作目录不存在')
    const pty = await import('node-pty')
    signal.throwIfAborted()
    if (disposed || sessions.size >= maxSessions) throw new HttpError(429, 'TERMINAL_LIMIT', '请先关闭不用的终端')
    const windows = process.platform === 'win32'
    const program = windows ? 'powershell.exe' : process.env.SHELL || '/bin/sh'
    let shell: IPty
    try {
      // The macOS prebuild in node-pty 1.1.0 ships its helper without the executable bit.
      if (process.platform === 'darwin') {
        const helper = fileURLToPath(new URL('../prebuilds/darwin-' + process.arch + '/spawn-helper', import.meta.resolve('node-pty')))
        if (existsSync(helper) && !(statSync(helper).mode & 0o100)) chmodSync(helper, 0o755)
      }
      shell = pty.spawn(program, windows ? [] : ['-il'], { cwd, ...dimensions, name: 'xterm-256color' })
    } catch {
      throw new HttpError(500, 'TERMINAL_START', '无法启动本机 Shell，请检查终端环境')
    }
    const id = randomUUID()
    const session: Session = {
      shell, buffer: '', offset: 0, expire: setTimeout(() => close(id), 120_000).unref(),
    }
    sessions.set(id, session)
    shell.onData(data => {
      session.buffer += data
      if (session.buffer.length >= 256 * 1024) shell.pause()
      session.wake?.()
    })
    shell.onExit(({ exitCode }) => {
      session.exit = exitCode
      session.wake?.()
    })
    return { id, cwd, program }
  }

  // All tabs share one outstanding read, leaving HTTP connections for the rest of the workbench.
  // An offset acknowledges only output already rendered by xterm. Retrying a read cannot lose text.
  async function read(body: Record<string, unknown>, signal: AbortSignal) {
    if (!Array.isArray(body.cursors) || !body.cursors.length || body.cursors.length > maxSessions) throw invalid()
    const items = body.cursors.map(item => {
      if (!item || typeof item.id !== 'string' || !Number.isSafeInteger(item.offset)) throw invalid()
      const id: string = item.id
      const session = sessions.get(id)
      if (session) {
        const count = item.offset - session.offset
        if (count < 0 || count > session.buffer.length) throw invalid()
        session.wake?.()
        session.expire.refresh()
        session.buffer = session.buffer.slice(count)
        session.offset = item.offset
        if (count && session.exit === undefined) session.shell.resume()
      }
      return { id, session }
    })
    if (items.every(({ session }) => session && !session.buffer && session.exit === undefined)) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(wake, 15_000)
        function wake() {
          clearTimeout(timer)
          signal.removeEventListener('abort', wake)
          for (const { session } of items) if (session?.wake === wake) session.wake = undefined
          resolve()
        }
        for (const { session } of items) if (session) session.wake = wake
        signal.addEventListener('abort', wake, { once: true })
        if (signal.aborted) wake()
      })
    }
    return items.map(({ id, session }) => session && sessions.has(id)
      ? { id, data: session.buffer, exit: session.exit } : { id, missing: true })
  }

  function control(body: Record<string, unknown>) {
    if (typeof body.id !== 'string') throw invalid()
    if (body.action === 'close') {
      close(body.id)
      return { ok: true }
    }
    const session = sessions.get(body.id)
    if (!session || session.exit !== undefined) throw new HttpError(410, 'TERMINAL_CLOSED', '终端已关闭')
    if (body.action === 'write' && typeof body.data === 'string' && body.data.length <= 65536) {
      session.shell.write(body.data)
    } else if (body.action === 'resize') {
      const { cols, rows } = size(body)
      session.shell.resize(cols, rows)
    } else throw invalid()
    return { ok: true }
  }
  return { start, read, control, dispose() {
    disposed = true
    for (const id of sessions.keys()) close(id)
  } }
}
