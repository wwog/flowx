import type { Item, ProjectTurn } from '@flowx/agent'
import { randomUUID } from 'node:crypto'
import { safeText } from '@flowx/discovery/privacy'
import { browserCompletion } from './message-text.ts'
import { activity } from './events.ts'
import { checkThread, position, writerConflict } from './project.ts'
import type { Connection, Payload } from './rpc.ts'
import { unload, type ProjectWriters } from './writers.ts'

const changed = 'Codex 会话记录已变化，无法安全同步，请检查原对话'
const terminal = new Set(['completed', 'interrupted', 'failed'])

function responses(text: string): Item['responses'] {
  const body = /^<send_user_message_question_reply>\s*([\s\S]+?)\s*<\/send_user_message_question_reply>$/.exec(text.trim())
  if (!body) return
  try {
    const parsed = JSON.parse(body[1])
    const pairs = Array.isArray(parsed) ? parsed : [parsed]
    if (pairs.length && pairs.every(p => typeof p?.questionItemId === 'string' &&
        typeof p.question === 'string' && typeof p.answer === 'string')) {
      return pairs.map(({ question, answer }) => ({ question, answer }))
    }
  } catch { /* Keep ordinary text verbatim. */ }
}

async function userMessage(rpc: Connection, threadId: string, turnId: string, item: Payload, signal: AbortSignal) {
  const content: Payload[] = item.content
  const images: string[] = []
  let remaining = 16 * 1024 * 1024
  const parts: string[] = []
  for (const [index, part] of content.entries()) {
    if (part.type === 'text') parts.push(part.text)
    else if (part.type === 'image') {
      const ref = part.imageRef
      let url = part.url
      if (ref?.turnId === turnId && ref.itemId === item.id && ref.index === index && images.length < 6) {
        signal.throwIfAborted()
        const image = await rpc.call('thread/images/read', {
          threadId, turnId, itemId: item.id, index, sourceKey: ref.sourceKey ?? undefined,
        }).catch(() => undefined)
        url = image?.url
      }
      if (typeof url === 'string' && images.length < 6 && /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/.test(url)) {
        const size = Buffer.byteLength(url.slice(url.indexOf(',') + 1), 'base64')
        if (size <= Math.min(remaining, 8 * 1024 * 1024)) {
          images.push(url)
          remaining -= size
          continue
        }
      }
      parts.push('[图片]')
    } else if (part.type === 'localImage') parts.push('[图片]')
    else if (part.type === 'audio' || part.type === 'localAudio') parts.push('[语音]')
  }
  const text = parts.join('\n')
  const pairs = responses(text)
  return { text: pairs?.map(p => p.question + ' ' + p.answer).join('\n') ?? text, images, responses: pairs }
}

async function projectTurn(rpc: Connection, threadId: string, turn: Payload, signal: AbortSignal): Promise<ProjectTurn> {
  const items: Item[] = []
  let browser: string | undefined
  let input: ProjectTurn['input'] | undefined
  for (const source of turn.items) {
    if (source.type === 'userMessage') {
      browser = undefined
      const message = await userMessage(rpc, threadId, turn.id, source, signal)
      if (!input) input = message
      else {
        if (message.images.length) (input.followupImages ??= Object.create(null))[source.id] = message.images
        items.push({ id: source.id, type: 'user', text: message.text, responses: message.responses,
          sentAt: source.startedAtMs ?? undefined })
      }
      continue
    }
    // Never turn another client's local path into a Flowx file-read capability.
    if (source.type === 'imageView') continue
    // Imported activity has no live tab in this window. Keep only the public titles,
    // never a foreign tab identifier, a script, form data or a screenshot.
    const runtime = source.type === 'mcpToolCall' && source.server === 'flowx_runtime' && source.tool === 'flowx_browser'
    const surface = source.type === 'mcpToolCall' && ['cua_repl', 'node_repl'].includes(source.server)
      && source.result?._meta?.['codex/toolSurface']
    const completion = browser && source.type === 'agentMessage' && !source.questions?.length &&
      browserCompletion(source.text, source.phase)
    if (runtime || completion || (surface?.kind === 'browserUse' && surface.backend === 'iab')) {
      const title = completion || source.arguments?.title
      const finished = completion || (runtime && source.arguments?.action === 'finish')
      browser ??= randomUUID()
      items.push({
        id: source.id, type: 'activity', status: source.status === 'failed' ? 'failed' : 'completed',
        text: typeof title === 'string' && title.trim() ? safeText(title).trim().slice(0, 100) : '浏览器操作',
        tool: { name: 'browser', surface: 'browser', browser: { session: browser, action: finished ? 'finish' : 'history' } },
      })
      if (finished) browser = undefined
      continue
    }
    const item = activity(source)
    if (!item) continue
    if (item.type === 'activity') item.status ??= 'completed'
    if (item.type === 'message') item.sentAt = source.completedAtMs ?? source.startedAtMs ?? undefined
    items.push(item)
  }
  return {
    session: JSON.stringify({ threadId, turnId: turn.id }), status: turn.status,
    input: input ?? { text: '', images: [] }, items,
    startedAt: turn.startedAt == null ? undefined : turn.startedAt * 1000,
    completedAt: turn.completedAt == null ? undefined : turn.completedAt * 1000,
    durationMs: turn.durationMs ?? undefined,
  }
}

// A second app-server replays an unfinished rollout as interrupted, even
// while its writer is still running. An explicit stop has an end timestamp.
function unfinished(turn: Payload) {
  return turn.status === 'interrupted' && turn.completedAt == null && turn.durationMs == null
}

function pending(turn: Payload, occupied: boolean) {
  return turn.status === 'inProgress' || (occupied && unfinished(turn))
}

// Read backwards only to our recorded position. A missing anchor (rollback,
// replacement, or truncation) cannot be treated as an append.
async function suffix(rpc: Connection, threadId: string, turnId: string, signal: AbortSignal, occupied: boolean, recheck: boolean) {
  const turns: ProjectTurn[] = []
  let inProgress = false
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    signal.throwIfAborted()
    const page = await rpc.call('thread/turns/list', {
      threadId, cursor, sortDirection: 'desc', limit: 10, itemsView: 'full', deferImages: true,
    }).catch(() => { throw new Error('无法读取 Codex 会话记录，请重试') })
    for (const turn of page.data) {
      if (typeof turn.id !== 'string' || !turn.id || seen.has(turn.id)) throw new Error(changed)
      seen.add(turn.id)
      if (seen.size === 1 && pending(turn, occupied)) {
        inProgress = true
        if (turn.id === turnId) return { turns, inProgress }
        continue
      }
      if (!terminal.has(turn.status) || !Array.isArray(turn.items)) throw new Error(changed)
      if (turn.id === turnId) {
        if (recheck && !unfinished(turn)) turns.push(await projectTurn(rpc, threadId, turn, signal))
        return { turns: turns.reverse(), inProgress }
      }
      turns.push(await projectTurn(rpc, threadId, turn, signal))
    }
    cursor = page.nextCursor
    if (cursor && cursors.has(cursor)) throw new Error(changed)
    if (cursor) cursors.add(cursor)
  } while (cursor)
  throw new Error(changed)
}

export async function syncProject(rpc: Connection, writers: ProjectWriters, cwd: string, session: string, signal: AbortSignal, recheck = false) {
  const { threadId, turnId } = position(session)
  await writers.closing(threadId)
  const thread = await checkThread(rpc, cwd, threadId, true)
  signal.throwIfAborted()
  // Our subscription excludes every other local writer. Don't reopen or
  // fetch the entire conversation on each focus event.
  const current = writers.get(threadId)
  if (!recheck && current?.rpc === rpc && current.turnId === turnId) return { turns: [], occupied: false }
  if (current) await writers.release(threadId)
  let loaded: Payload | undefined
  let occupied = thread.status?.type === 'active'
  try {
    if (!occupied) {
      try {
        loaded = await rpc.call('thread/resume', {
          threadId, cwd, excludeTurns: true, initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' },
          permissions: ':read-only', approvalPolicy: 'never',
          config: { thread_unload_delay_secs: 0, mcp_servers: {}, 'features.apps': false, web_search: 'disabled' },
        })
      } catch (error) {
        if (!writerConflict(error)) throw new Error('无法恢复 Codex 线程，请检查本机 Codex 的会话状态')
        occupied = true
      }
    }
    signal.throwIfAborted()
    const [tip, previous] = loaded ? loaded.initialTurnsPage?.data ?? [] : (await rpc.call('thread/turns/list', {
      threadId, limit: 2, sortDirection: 'desc', itemsView: 'notLoaded',
    }).catch(() => { throw new Error('无法读取 Codex 会话记录，请重试') })).data
    if (loaded && (loaded.thread?.id !== threadId || loaded.thread.cwd !== cwd || loaded.cwd !== cwd ||
        loaded.activePermissionProfile?.id !== ':read-only' || loaded.thread.ephemeral !== false ||
        loaded.thread.status?.type !== 'idle' || !tip || !terminal.has(tip.status))) throw new Error(changed)
    // Usually only the live turn follows our position. Avoid reloading full
    // messages and tool output on every poll while waiting for its reply.
    const waiting = tip && pending(tip, occupied)
    const unchanged = tip?.id === turnId ? !recheck || waiting || unfinished(tip)
      : !recheck && waiting && previous?.id === turnId
    const { turns, inProgress } = unchanged
      ? { turns: [], inProgress: waiting }
      : await suffix(rpc, threadId, turnId, signal, occupied, recheck)
    const latest = turns.at(-1)
    const lastId = latest ? position(latest.session).turnId : turnId
    if (loaded && tip.id !== lastId) throw new Error(changed)
    await checkThread(rpc, cwd, threadId, true)
    signal.throwIfAborted()
    if (loaded) {
      writers.retain(rpc, loaded, lastId)
      loaded = undefined
    }
    return { turns, occupied, inProgress }
  } finally {
    if (loaded?.thread?.id) await unload(rpc, loaded.thread.id)
  }
}
