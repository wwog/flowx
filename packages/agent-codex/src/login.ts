import { createHash } from 'node:crypto'
import { connect, type Connection, type Payload } from './rpc.ts'

type Login = { type: 'apiKey'; apiKey: string } |
  { type: 'chatgptAuthTokens'; accessToken: string; chatgptAccountId: string }

export async function activeAccount(local: Connection) {
  const { sessions } = await local.call('accountSession/list', { refreshWorkspaceMetadata: false })
  return sessions.find((s: Payload) => s.isActive) as Payload | undefined
}

// Only the ordinary app-server opens the local credential store. Read the
// selected workspace and credentials again for every channel turn.
export async function localLogin(local: Connection, signal: AbortSignal, refresh: boolean): Promise<Login> {
  signal.throwIfAborted()
  try {
    await local.ready
    const { authMethod, authToken } = await local.call('getAuthStatus', { includeToken: true, refreshToken: refresh })
    if (typeof authToken !== 'string' || !authToken) throw new Error()
    if (authMethod === 'apikey') return { type: 'apiKey', apiKey: authToken }
    if (authMethod !== 'chatgpt' && authMethod !== 'chatgptAuthTokens') throw new Error()
    const selected = (await activeAccount(local))?.selectedWorkspaceAccountId
    const chatgptAccountId = selected ?? (await local.call('account/read')).workspaceRouting?.chatgptAccountId
    if (!chatgptAccountId) throw new Error()
    return { type: 'chatgptAuthTokens', accessToken: authToken, chatgptAccountId }
  } catch {
    throw new Error('无法复用本机 Codex 登录，请在 Codex 中确认账号和工作区后重新检测')
  }
}

function fingerprint(login: Login) {
  return createHash('sha256').update(JSON.stringify(login)).digest('hex')
}

export function privateServer(binary: string | undefined, home: string, memory: boolean, local: () => Connection) {
  const lifetime = new AbortController()
  let account: string | undefined
  let previous: string | undefined
  const rpc = connect(binary, {
    home, memory,
    async refresh({ reason, previousAccountId }) {
      if (!account || reason !== 'unauthorized' || (previousAccountId && previousAccountId !== account)) {
        throw new Error('登录状态已变更')
      }
      const next = await localLogin(local(), lifetime.signal, true)
      if (next.type !== 'chatgptAuthTokens' || next.chatgptAccountId !== account) throw new Error('工作区已变更')
      previous = fingerprint(next)
      return { accessToken: next.accessToken, chatgptAccountId: account, chatgptPlanType: null }
    },
  })
  void rpc.ended.then(() => lifetime.abort())
  async function login() {
    await rpc.ready
    const { config } = await rpc.call('config/read', { excludeOrigins: true })
    if (config.cli_auth_credentials_store !== 'ephemeral' || config.sqlite_home !== home ||
        config.features?.memories !== memory || config.memories?.generate_memories !== memory ||
        config.memories.use_memories !== memory || config.memories.disable_on_external_context !== false) {
      throw new Error('Codex 未确认独立存储、内存登录和记忆设置，已停止发送')
    }
    const next = await localLogin(local(), lifetime.signal, false)
    const tag = fingerprint(next)
    lifetime.signal.throwIfAborted()
    if (tag === previous) return
    if (rpc.busy) throw new Error('Codex 登录已变化，请等待进行中的通讯会话结束后重试')
    previous = undefined
    account = undefined
    try {
      const result = await rpc.call('account/login/start', next)
      if (result.type !== next.type) throw new Error()
      account = next.type === 'chatgptAuthTokens' ? next.chatgptAccountId : undefined
      previous = tag
    } catch {
      // Never surface a server's echo of the login parameters to a chat or log.
      throw new Error('Codex 无法为通讯会话建立内存登录，请检查本机登录状态和 CLI 版本')
    }
  }
  return { rpc, login }
}
