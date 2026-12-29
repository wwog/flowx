import { z } from '@flowx/sdk'
import { activeAccount, localLogin } from './login.ts'
import { position, projectThread } from './project.ts'
import type { ProjectWriters } from './writers.ts'
import { connect, type Connection } from './rpc.ts'

const rate = z.number().min(0).max(1).default(1)
const predictionConfig = z.object({
  is_enabled: z.boolean(),
  live_sample_rate: rate, catch_up_sample_rate: rate,
  unsupported_models: z.array(z.string()).optional(),
  prompt: z.string().trim().min(1), prompt_with_schema: z.string().trim().nullish(),
  prediction_model: z.string().trim().nullish(), prediction_reasoning_effort: z.string().nullish(),
})
const schema = { type: 'object', properties: { suggestion: { type: ['string', 'null'] } },
  required: ['suggestion'], additionalProperties: false }

async function principal(rpc: Connection) {
  const { account, userId, workspaceRouting } = await rpc.call('account/read')
  if (account?.type !== 'chatgpt') return
  const active = userId && workspaceRouting?.chatgptAccountId ? undefined : await activeAccount(rpc)
  const user = userId ?? active?.userId
  const workspace = workspaceRouting?.chatgptAccountId ?? active?.selectedWorkspaceAccountId
  if (user && workspace) return { key: JSON.stringify([user, workspace]), workspace }
}

// The desktop client gets both the sampling policy and the prediction prompt
// from the signed-in workspace. Never send a transcript or an API key here.
async function config(rpc: Connection, workspace: string, signal: AbortSignal) {
  const login = await localLogin(rpc, signal, false)
  if (signal.aborted || login.type !== 'chatgptAuthTokens' || workspace !== login.chatgptAccountId) return
  const response = await fetch('https://chatgpt.com/backend-api/wham/predictions/config', {
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    headers: { Authorization: 'Bearer ' + login.accessToken, 'ChatGPT-Account-Id': login.chatgptAccountId },
  })
  if (!response.ok) return
  return predictionConfig.parse(await response.json())
}

export function predictions(binary: string | undefined, writers: ProjectWriters) {
  let cached: { key: string; expires: number; data: ReturnType<typeof config> } | undefined
  let lifetime = new AbortController()
  function reset() {
    lifetime.abort()
    lifetime = new AbortController()
    cached = undefined
  }
  async function suggest(local: Connection, cwd: string, session: string, trigger: 'live' | 'catch_up', signal: AbortSignal) {
    signal = AbortSignal.any([signal, lifetime.signal])
    await local.ready
    signal.throwIfAborted()
    const identity = await principal(local)
    if (!identity || signal.aborted) return
    const { key, workspace } = identity
    if (!cached || cached.key !== key || cached.expires < Date.now()) {
      cached = { key, expires: Date.now() + 300_000, data: config(local, workspace, signal).catch(() => undefined) }
      const pending = cached
      void pending.data.then(() => { if (signal.aborted && cached === pending) cached = undefined })
    }
    const policy = await cached.data
    if (!policy?.is_enabled || signal.aborted) return
    const probability = trigger === 'live' ? policy.live_sample_rate : policy.catch_up_sample_rate
    if (probability < 1 && Math.random() >= probability) return

    // A second server cannot resume a thread we hold. Sample that exact
    // position with MCP disabled, and only cancel this one request.
    const held = writers.get(position(session).threadId)
    const rpc = held?.rpc ?? connect(binary)
    const close = () => { if (!held) rpc.close() }
    signal.addEventListener('abort', close, { once: true })
    try {
      await rpc.ready
      if ((await principal(rpc))?.key !== key) return
      const source = await projectThread(rpc, cwd, session)
      const { resume: threadId, turnId } = source
      if (!threadId || !turnId) return
      if (held) {
        if (held.turnId !== turnId || held.plan || held.modelProvider !== 'openai' ||
            policy.unsupported_models?.includes(held.model)) return
        const { data } = await rpc.call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' })
        if (data[0]?.id !== turnId || data[0].status !== 'completed' || writers.get(threadId) !== held) return
      } else {
        const result = await rpc.call('thread/resume', {
          threadId, cwd, excludeTurns: true, initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' },
          permissions: ':read-only', approvalPolicy: 'never', config: { mcp_servers: {}, 'features.apps': false, web_search: 'disabled' },
        })
        source.verify(result)
        if (result.cwd !== cwd || result.activePermissionProfile?.id !== ':read-only' ||
            result.initialTurnsPage.data[0].status !== 'completed' || result.collaborationMode?.mode === 'plan' ||
            result.modelProvider !== 'openai' || policy.unsupported_models?.includes(result.model)) return
      }
      const prompt = policy.prompt_with_schema || policy.prompt + '\n\nReturn only JSON matching this schema: ' + JSON.stringify(schema) + '.'
      const sample = await rpc.call('thread/sample', {
        threadId, expectedTurnId: turnId, prompt, model: policy.prediction_model || undefined,
        effort: policy.prediction_reasoning_effort || null, disableMcp: true, interruptOnCancel: true,
        threadSource: 'composer_predictions', turnTrigger: 'composer_predictions',
        responsesapiClientMetadata: { prediction_source_thread_id: threadId, prediction_source_turn_id: turnId, prediction_trigger: trigger },
      }, 45000, signal)
      if (sample.sourceTurnId !== turnId || !sample.text || signal.aborted) return
      const suggestion = JSON.parse(sample.text)?.suggestion
      if (typeof suggestion === 'string') return suggestion
    } finally {
      signal.removeEventListener('abort', close)
      close()
    }
  }
  return { suggest, reset }
}
