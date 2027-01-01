/// <reference lib="es2024.promise" />
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, resolve } from 'node:path'

export type Payload = Record<string, any>
export interface Event {
  id?: string | number
  method: string
  params: Payload
}

function executable(configured?: string) {
  const name = configured || 'codex'
  if (isAbsolute(name) || name.includes('/')) return resolve(name)
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    const file = resolve(dir, process.platform === 'win32' && !name.endsWith('.exe') ? name + '.exe' : name)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch { /* Try the next PATH entry. */ }
  }
  const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
  if (!configured && process.platform === 'darwin' && existsSync(bundled)) return bundled
  return name
}

function bypassLoopback(value = '') {
  // Codex can still proxy IP literals when the only exclusion is "*".
  const entries = new Set(value.split(',').map(entry => entry.trim().toLowerCase()))
  const missing = ['127.0.0.1', 'localhost', '::1'].filter(host => !entries.has(host))
  return [value, ...missing].filter(Boolean).join(',')
}

export function codexEnvironment(source: NodeJS.ProcessEnv) {
  const env = { ...source }
  for (const key of Object.keys(env)) if (key.startsWith('FLOWX_')) delete env[key]
  delete env.CODEX_THREAD_ID
  // Keep the per-turn MCP connection local even when Codex inherits an HTTP proxy.
  env.NO_PROXY = bypassLoopback(source.NO_PROXY ?? source.no_proxy)
  // curl uses the lowercase value first and recognizes "*" only on its own.
  const lower = source.no_proxy ?? source.NO_PROXY
  env.no_proxy = lower?.trim() === '*' ? '*' : bypassLoopback(lower)
  return env
}

interface PrivateServer {
  memory: boolean
  home: string
  refresh(params: Payload): Promise<Payload>
}

export function connect(binary?: string, isolated?: PrivateServer, onRateLimitsChanged?: () => void) {
  const env = codexEnvironment(process.env)
  const file = executable(binary)
  const args = ['app-server', '--stdio']
  if (isolated) {
    for (const key of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_SQLITE_HOME',
      'CODEX_LOG_DIR', 'CODEX_SESSION_ID', 'CODEX_MCP_PARENT_BINDING', 'CODEX_MCP_PARENT_PID']) delete env[key]
    env.CODEX_HOME = isolated.home
    args.push('-c', 'cli_auth_credentials_store="ephemeral"', '-c', 'sqlite_home=' + JSON.stringify(isolated.home),
      isolated.memory ? '--enable' : '--disable', 'memories', '-c', 'memories.generate_memories=' + isolated.memory,
      '-c', 'memories.use_memories=' + isolated.memory,
      '-c', 'memories.disable_on_external_context=false')
  }
  const child = spawn(file, args, { env, cwd: isolated?.home, stdio: ['pipe', 'pipe', 'ignore'] })
  const pending = new Map<number, { resolve(value: Payload): void; reject(error: Error): void }>()
  let sequence = 0
  let failure: Error | undefined
  const listeners = new Map<string, { receive(event: Event): void; disconnect(error: Error): void }>()
  let retiring: Error | undefined
  const ended = Promise.withResolvers<Error>()
  const idleMs = (isolated ? 5 : 15) * 60_000
  let idle: NodeJS.Timeout | undefined
  let users = 0

  // Count complete turns as well as individual RPCs. A turn can be silent for
  // a long time while a tool runs or waits for a decision in Flowx.
  function hold() {
    clearTimeout(idle)
    users++
    return () => {
      if (--users === 0 && !failure && !retiring) idle = setTimeout(close, idleMs).unref()
    }
  }

  function close(error = new Error('Codex 已断开，请在「应用」重新检测 ChatGPT-Codex')) {
    if (failure) return
    clearTimeout(idle)
    failure = error
    ended.resolve(error)
    for (const listener of listeners.values()) listener.disconnect(error)
    listeners.clear()
    for (const job of pending.values()) job.reject(error)
    pending.clear()
    child.stdin.end()
    if (child.pid && child.exitCode === null) {
      const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
      timer.unref()
      child.once('exit', () => clearTimeout(timer))
    }
  }
  child.once('error', () => close(new Error('无法启动本机 Codex，请检查安装后在「应用」重新连接 ChatGPT-Codex')))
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
      // Auth refresh can arrive before a thread is loaded or between turns.
      if (isolated && data.method === 'account/chatgptAuthTokens/refresh' && data.id != null) {
        const release = hold()
        void isolated.refresh(data.params).then(result => write({ id: data.id, result }))
          .catch(() => close(new Error('无法刷新通讯会话的 Codex 登录，请在「应用」重新检测')))
          .finally(release)
        return
      }
      if (data.method) {
        // Rolling notifications are sparse and account-wide. Re-read the
        // active account instead of attributing them to a particular thread.
        if (data.method === 'account/rateLimits/updated' && data.id == null) {
          const id = data.params?.rateLimits?.limitId
          if (id == null || id === 'codex') onRateLimitsChanged?.()
          return
        }
        const listener = listeners.get(data.params?.threadId)
        if (listener) {
          try { listener.receive(data) } catch {
            if (data.id != null) unsupported(data.id)
            listener.disconnect(new Error('Codex 线程消息格式异常'))
          }
        } else if (data.id != null) unsupported(data.id)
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
  async function call(method: string, params: Payload = {}, timeoutMs = 45000, sampleSignal?: AbortSignal) {
    if (failure) throw failure
    sampleSignal?.throwIfAborted()
    const release = hold()
    const id = ++sequence
    const result = Promise.withResolvers<Payload>()
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return
      const error = new Error('Codex ' + method + ' 超时')
      result.reject(error)
      retire(error)
    }, timeoutMs)
    pending.set(id, result)
    function cancelSample() {
      if (!pending.delete(id)) return
      write({ id: ++sequence, method: 'thread/sample/cancel', params: { requestId: id } })
      result.reject(new Error('已取消提示词建议'))
    }
    sampleSignal?.addEventListener('abort', cancelSample, { once: true })
    try {
      write({ id, method, params })
      return await result.promise
    } finally {
      sampleSignal?.removeEventListener('abort', cancelSample)
      clearTimeout(timer)
      release()
    }
  }
  // A lost reply can leave an unknown loaded thread. Drain other active
  // threads before replacing this process, never interrupt their work.
  function retire(error: Error) {
    retiring ??= error
    if (!listeners.size) close(retiring)
  }
  const ready = call('initialize', {
    clientInfo: { name: 'flowx', version: '0.1.0' }, capabilities: { experimentalApi: true },
  }).then(result => {
    if (isolated && result.codexHome !== isolated.home) {
      throw new Error('Codex 未确认独立的通讯记忆目录，已停止发送')
    }
    write({ method: 'initialized' })
    const version = /\/(\d+\.\d+\.\d+[\w.+-]*)\b/.exec(result.userAgent)?.[1]
    return { version, location: isAbsolute(file) ? file : undefined }
  })
  void ready.catch(close)
  return {
    ready, call, hold, close, retire, write, unsupported, ended: ended.promise,
    get reusable() { return !failure && !retiring },
    get busy() { return listeners.size > 0 },
    listen(threadId: string, receive: (event: Event) => void, disconnect: (error: Error) => void) {
      if (failure || retiring) throw failure ?? retiring
      if (listeners.has(threadId)) throw new Error('Codex 线程已有正在执行的轮次')
      listeners.set(threadId, { receive, disconnect })
      return () => {
        listeners.delete(threadId)
        if (retiring && !listeners.size) close(retiring)
      }
    },
  }
}

export type Connection = ReturnType<typeof connect>
