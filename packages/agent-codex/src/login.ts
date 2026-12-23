import { createHash } from 'node:crypto'
import { connect, type Payload } from './rpc.ts'

type Login = { type: 'apiKey'; apiKey: string } |
  { type: 'chatgptAuthTokens'; accessToken: string; chatgptAccountId: string }

// Only the local CLI opens its credential store. A fresh reader also observes
// logouts and workspace switches made outside Flowx between messages.
async function localLogin(binary: string | undefined, signal: AbortSignal, refresh: boolean): Promise<Login> {
  signal.throwIfAborted()
  const local = connect(binary)
  const stop = () => local.close()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await local.ready
    const { authMethod, authToken } = await local.call('getAuthStatus', { includeToken: true, refreshToken: refresh })
    if (typeof authToken !== 'string' || !authToken) throw new Error()
    if (authMethod === 'apikey') return { type: 'apiKey', apiKey: authToken }
    if (authMethod !== 'chatgpt' && authMethod !== 'chatgptAuthTokens') throw new Error()
    const { sessions } = await local.call('accountSession/list', { refreshWorkspaceMetadata: false })
    const selected = sessions.find((s: Payload) => s.isActive)?.selectedWorkspaceAccountId
    const chatgptAccountId = selected ?? (await local.call('account/read')).workspaceRouting?.chatgptAccountId
    if (!chatgptAccountId) throw new Error()
    return { type: 'chatgptAuthTokens', accessToken: authToken, chatgptAccountId }
  } catch {
    throw new Error('无法复用本机 Codex 登录，请在 Codex 中确认账号和工作区后重新检测')
  } finally {
    signal.removeEventListener('abort', stop)
    local.close()
  }
}

function fingerprint(login: Login) {
  return createHash('sha256').update(JSON.stringify(login)).digest('hex')
}

export function privateServer(binary: string | undefined, home: string) {
  const lifetime = new AbortController()
  let account: string | undefined
  let previous: string | undefined
  const rpc = connect(binary, {
    home,
    async refresh({ reason, previousAccountId }) {
      if (!account || reason !== 'unauthorized' || (previousAccountId && previousAccountId !== account)) {
        throw new Error('登录状态已变更')
      }
      const next = await localLogin(binary, lifetime.signal, true)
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
        config.features?.memories !== true || config.memories?.generate_memories !== true ||
        config.memories.use_memories !== true || config.memories.disable_on_external_context !== false) {
      throw new Error('Codex 未确认独立存储、内存登录和记忆设置，已停止发送')
    }
    const next = await localLogin(binary, lifetime.signal, false)
    const tag = fingerprint(next)
    if (tag === previous) return
    account = next.type === 'chatgptAuthTokens' ? next.chatgptAccountId : undefined
    try {
      const result = await rpc.call('account/login/start', next)
      if (result.type !== next.type) throw new Error()
      previous = tag
    } catch {
      // Never surface a server's echo of the login parameters to a chat or log.
      throw new Error('Codex 无法为通讯会话建立内存登录，请检查本机登录状态和 CLI 版本')
    }
  }
  return { rpc, login }
}
