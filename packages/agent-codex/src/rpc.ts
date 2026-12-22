/// <reference lib="es2024.promise" />
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export type Payload = Record<string, any>
export interface Event {
  id?: string | number
  method: string
  params: Payload
}

function executable(configured?: string) {
  if (configured) return configured
  const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
  if (process.platform === 'darwin' && existsSync(bundled) &&
      !process.env.PATH?.split(delimiter).some(dir => existsSync(join(dir, 'codex')))) return bundled
  return 'codex'
}

export function connect(dataDir: string, binary?: string) {
  const home = join(realpathSync(dataDir), 'codex')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (realpathSync(home) !== home) throw new Error('Flowx 的 Codex 目录不能指向其他目录')
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('FLOWX_') || key.startsWith('CODEX_')) delete env[key]
  env.CODEX_HOME = home
  env.CODEX_SQLITE_HOME = home
  const args = ['app-server', '--stdio', '-c', 'sqlite_home=' + JSON.stringify(home)]
  const child = spawn(executable(binary), args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
  const pending = new Map<number, { resolve(value: Payload): void; reject(error: Error): void }>()
  let sequence = 0
  let failure: Error | undefined
  let listener: ((event: Event) => void) | undefined
  const ended = Promise.withResolvers<Error>()

  function close(error = new Error('Codex app-server 已断开，请检查 CLI 和登录状态')) {
    if (failure) return
    failure = error
    ended.resolve(error)
    for (const job of pending.values()) job.reject(error)
    pending.clear()
    child.stdin.end()
    if (child.pid && child.exitCode === null) {
      const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
      timer.unref()
      child.once('exit', () => clearTimeout(timer))
    }
  }
  child.once('error', () => close(new Error('无法启动 Codex，请安装 CLI 或配置 flowx-agent-codex.binary')))
  child.once('close', () => close())
  child.stdin.on('error', () => close())
  child.stdout.on('error', () => close())
  function write(data: Payload) {
    if (!failure) child.stdin.write(JSON.stringify(data) + '\n')
  }
  const lines = createInterface({ input: child.stdout })
  lines.on('error', () => close())
  lines.on('line', line => {
    if (failure) return
    try {
      const data = JSON.parse(line)
      if (data.method) {
        if (listener) listener(data)
        else if (data.id != null) unsupported(data.id)
        return
      }
      const job = pending.get(data.id)
      if (!job) return
      pending.delete(data.id)
      if (data.error) job.reject(new Error(String(data.error.message || 'Codex RPC 失败').slice(0, 1200)))
      else job.resolve(data.result)
    } catch {
      close(new Error('无法处理 Codex app-server 消息'))
    }
  })
  function unsupported(id: number | string) {
    write({ id, error: { code: -32601, message: 'Unsupported request' } })
  }
  async function call(method: string, params: Payload = {}) {
    if (failure) throw failure
    const id = ++sequence
    const result = Promise.withResolvers<Payload>()
    const timer = setTimeout(() => close(new Error('Codex ' + method + ' 超时')), 45000)
    pending.set(id, result)
    write({ id, method, params })
    try {
      return await result.promise
    } finally {
      clearTimeout(timer)
    }
  }
  const ready = call('initialize', {
    clientInfo: { name: 'flowx', version: '0.1.0' }, capabilities: { experimentalApi: true },
  }).then(result => {
    if (result.codexHome != null && result.codexHome !== home) throw new Error('Codex 未使用 Flowx 独立目录')
    write({ method: 'initialized' })
  })
  return {
    home, ready, call, close, write, unsupported, ended: ended.promise,
    listen(fn: (event: Event) => void) { listener = fn },
  }
}

export type Connection = ReturnType<typeof connect>
