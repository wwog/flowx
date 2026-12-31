import { fileURLToPath } from 'node:url'
import type { Connection, Payload } from './rpc.ts'

const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'"
const script = fileURLToPath(import.meta.resolve('@flowx/agent-codex/command-hook'))
const command = (process.versions.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : '') + quote(process.execPath) + ' ' + quote(script)
const matcher = '^(Bash|mcp__.*)$'
const config = {
  'features.hooks': true,
  'hooks.PreToolUse': [{ matcher, hooks: [{ type: 'command', command, timeout: 10, onFailure: 'block' }] }],
}
const failure = 'Codex 未启用 Flowx 高风险命令拦截，已停止完全访问。请检查本机 Codex 版本和钩子设置'

async function inspect(rpc: Connection, threadId: string) {
  const { data } = await rpc.call('hooks/list', { threadId }).catch(() => { throw new Error(failure) })
  const hook = data?.flatMap((row: Payload) => row.hooks).find((h: Payload) =>
    h.source === 'sessionFlags' && h.eventName === 'preToolUse' && h.handlerType === 'command' &&
    h.enabled === true && h.async === false && h.command === command && h.matcher === matcher)
  if (!hook?.key || !hook.currentHash) throw new Error(failure)
  return hook
}

// Obtain the server's own hash for exactly our session hook, without trusting
// any project or user hook or writing to the user's CODEX_HOME.
async function prepare(rpc: Connection, cwd: string) {
  const { thread, activePermissionProfile } = await rpc.call('thread/start', {
    cwd, ephemeral: true, permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user',
    config: { ...config, 'features.apps': false, 'features.memories': false, mcp_servers: {} },
  })
  if (!thread?.id) {
    rpc.retire(new Error(failure))
    throw new Error(failure)
  }
  try {
    if (!thread.ephemeral || thread.path != null || activePermissionProfile?.id !== ':read-only') throw new Error(failure)
    const { key, currentHash } = await inspect(rpc, thread.id)
    return {
      config: { ...config, 'hooks.state': { [key]: { trusted_hash: currentHash } } },
      async verify(threadId: string) {
        const hook = await inspect(rpc, threadId)
        if (hook.key !== key || hook.currentHash !== currentHash || hook.trustStatus !== 'trusted') throw new Error(failure)
      },
    }
  } finally {
    const result = await rpc.call('thread/unsubscribe', { threadId: thread.id }, 2500).catch(() => undefined)
    if (result?.status !== 'unsubscribed') {
      rpc.retire(new Error(failure))
      throw new Error(failure)
    }
  }
}

const guards = new WeakMap<Connection, ReturnType<typeof prepare>>()

export function commandGuard(rpc: Connection, cwd: string) {
  let guard = guards.get(rpc)
  if (!guard) {
    guard = prepare(rpc, cwd).catch(() => {
      guards.delete(rpc)
      throw new Error(failure)
    })
    guards.set(rpc, guard)
  }
  return guard
}
