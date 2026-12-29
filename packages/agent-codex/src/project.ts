import type { Item, Model } from '@flowx/agent'
import { commandAction } from './events.ts'
import type { Connection, Payload } from './rpc.ts'
import { tierId } from './service-tiers.ts'

// Keep project config out of the shared model catalog and the browser response.
export async function projectModels(rpc: Connection, models: Model[], cwd?: string) {
  if (!cwd && !models.some(m => m.serviceTiers?.length)) return models
  const { config } = await rpc.call('config/read', { cwd: cwd ?? null, includeLayers: false, excludeOrigins: true })
    .catch(() => { throw new Error('无法读取项目的 Codex 模型配置，请检查本机 Codex 设置') })
  const selected = models.find(m => m.id === config.model) ?? models.find(m => m.default) ?? models[0]
  const effort = config.model_reasoning_effort
  return models.map(m => {
    const result = { ...m }
    if (cwd) {
      result.default = m === selected
      if (m === selected && m.efforts.includes(effort)) result.defaultEffort = effort
    }
    if (m.serviceTiers && config.service_tier != null) result.defaultServiceTier = tierId(m.serviceTiers, config.service_tier)
    return result
  })
}

function matches(thread: Payload, cwd: string, allowActive = false) {
  return thread.ephemeral === false && thread.cwd === cwd &&
    !thread.parentThreadId && !thread.attachedToThreadId && !thread.forkedFromId &&
    (allowActive || thread.status?.type === 'idle' || thread.status?.type === 'notLoaded')
}

// A native thread is also visible to other Codex clients. Never pick one by
// directory, title or recency, or append to a thread that has changed owners.
const changed = 'Codex 线程已变化或不可用，请核对账号和项目，或新建聊天'
export function position(session: string) {
  let saved: { threadId: string; turnId: string }
  try { saved = JSON.parse(session) } catch { throw new Error(changed) }
  if (!saved || typeof saved.threadId !== 'string' || !saved.threadId ||
      typeof saved.turnId !== 'string' || !saved.turnId) throw new Error(changed)
  return saved
}

export async function checkThread(rpc: Connection, cwd: string, threadId: string, allowActive = false) {
  const { data } = await rpc.call('thread/list', {
    cwd, includedThreadIds: [threadId], currentAccountOnly: true, archived: false,
    sourceKinds: ['appServer', 'vscode', 'cli', 'unknown'], modelProviders: [], useStateDbOnly: true,
  }).catch(() => { throw new Error(changed) })
  const thread = data.find((t: Payload) => t.id === threadId)
  if (!thread || !matches(thread, cwd, allowActive)) throw new Error(changed)
  return thread
}

export function writerConflict(error: unknown) {
  return error instanceof Error && /already has (?:an active|a live local) writer/i.test(error.message)
}

export async function projectImage(rpc: Connection, cwd: string, session: string, itemId: string, signal: AbortSignal) {
  const { threadId, turnId } = position(session)
  await checkThread(rpc, cwd, threadId, true)
  if (signal.aborted) return
  const image = await rpc.call('thread/images/read', { threadId, turnId, itemId, index: 0 })
  if (typeof image.result === 'string' && !signal.aborted) return image.result
}

// A background command can finish several messages after it started. The
// persisted item order is the order Codex uses when reopening a thread.
export async function projectActivities(rpc: Connection, cwd: string, session: string, signal: AbortSignal) {
  const { threadId, turnId } = position(session)
  await checkThread(rpc, cwd, threadId, true)
  const order: Pick<Item, 'id' | 'action'>[] = []
  let cursor: string | undefined
  do {
    signal.throwIfAborted()
    const page = await rpc.call('thread/items/list', {
      threadId, turnId, cursor, limit: 100, sortDirection: 'asc', deferImages: true,
      deferOutput: { commandExecution: true, mcpToolCall: true },
    })
    for (const entry of page.data) {
      const { item } = entry
      if (entry.turnId !== turnId || !item?.id) continue
      order.push(item.type === 'commandExecution' ? { id: item.id, action: commandAction(item) } : { id: item.id })
    }
    cursor = page.nextCursor
  } while (cursor)
  return order
}

export async function projectThread(rpc: Connection, cwd: string, session?: string, editSession?: string) {
  const saved = session ? position(session) : undefined
  const edit = editSession ? position(editSession) : undefined
  if (edit && (!saved || edit.threadId !== saved.threadId)) throw new Error(changed)
  if (saved) await checkThread(rpc, cwd, saved.threadId)
  return {
    resume: saved?.threadId,
    turnId: saved?.turnId,
    async revert() {
      if (!edit) throw new Error(changed)
      const { thread } = await rpc.call('thread/revert', { threadId: edit.threadId, beforeTurnId: edit.turnId })
        .catch(() => { throw new Error('Codex 未确认消息回退，已停止发送，请检查原对话') })
      if (thread?.id !== edit.threadId || !matches(thread, cwd)) throw new Error(changed)
    },
    verify(result: Payload) {
      const thread = result.thread
      if (!matches(thread, cwd)) throw new Error('Codex 未确认项目的持久线程，已停止发送')
      if (!saved) return
      const last = result.initialTurnsPage?.data?.[0]
      if (thread.id !== saved.threadId || last?.id !== saved.turnId ||
          !['completed', 'interrupted', 'failed'].includes(last.status)) throw new Error(changed)
    },
  }
}
