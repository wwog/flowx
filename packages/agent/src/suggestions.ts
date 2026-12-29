import { hidden, safeText } from '@flowx/discovery/privacy'
import type { AgentProvider } from './provider.ts'
import type { agentStore, Chat } from './store.ts'

interface Prediction {
  turn: string
  agent: AgentProvider
  controller: AbortController
  result: Promise<string | undefined>
}

function preview(value: unknown) {
  const text = typeof value === 'string' && value.trim()
  if (!text || text.length > 240 || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(text) ||
      text.includes(hidden) || safeText(text) !== text) return
  return text
}

export function promptSuggestions(store: ReturnType<typeof agentStore>, enabled: () => boolean,
  provider: (entry: Chat) => AgentProvider | undefined, cwd: (entry: Chat) => string) {
  // Share even a negative sampling decision across windows and reconnects.
  const predictions = new Map<string, Prediction>()
  function forget(chat: string) {
    predictions.get(chat)?.controller.abort()
    predictions.delete(chat)
  }
  function clear(agent?: AgentProvider) {
    for (const [chat, job] of predictions) if (!agent || agent === job.agent) forget(chat)
  }
  async function get(chat: string, turn: string, trigger: 'live' | 'catch_up') {
    try {
      if (!enabled()) return
      const entry = store.chat(chat)
      if (!entry?.project || entry.channel || !entry.session || store.latestTurn(chat) !== turn) return
      const agent = provider(entry)
      if (!agent?.suggestPrompt) return
      let job = predictions.get(chat)
      if (!job || job.turn !== turn || job.agent !== agent) {
        const session = store.suggestionSession(chat, turn)
        if (!session) return
        forget(chat)
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
        const result = agent.suggestPrompt(cwd(entry), session, trigger, signal)
          .then(value => signal.aborted ? undefined : preview(value)).catch(() => undefined)
        job = { turn, agent, controller, result }
        predictions.set(chat, job)
      }
      const text = await job.result
      if (predictions.get(chat) === job && text && enabled() && store.latestTurn(chat) === turn &&
          store.chat(chat)?.session === entry.session) return text
    } catch { /* A prediction must never affect a chat or its delivery. */ }
  }
  return { get, forget, clear }
}
