import { randomUUID } from 'node:crypto'
import type { eventStream } from '@flowx/server'
import type { agentStore, Chat, Turn, TurnInput } from './store.ts'
import type { AgentChannel, ChannelMessage, Answer, Approval, Item, TurnSink } from './provider.ts'
import { issueKey, type TaskOrigin } from './tasks.ts'

type Request = Omit<Approval, 'session'> & { id: string; sessionHint?: string }
interface Active {
  entry: Chat
  done: Promise<void>
  origin?: TaskOrigin
  launch(): void
  turn: Turn
  controller: AbortController
  pending: Map<string, { request: Request; reply(answer: Answer): void }>
  finish(error?: string): void
}

export interface TurnOptions {
  signal?: AbortSignal
  origin?: TaskOrigin
  message?: ChannelMessage
  direct?: boolean
  notify?: AgentChannel['send']
}

export function requests(job?: Active) {
  return job ? Array.from(job.pending.values(), p => p.request) : []
}

export function turnQueue(store: ReturnType<typeof agentStore>, send: ReturnType<typeof eventStream>) {
  const active = new Map<string, Active>()
  // Providers can start a fresh process per turn. Keep grants local to this live chat.
  const grants = new Map<string, { provider: string; project: string; keys: Set<string> }>()

  function stopTurns(providerId?: string) {
    for (const [id, grant] of grants) if (!providerId || grant.provider === providerId) grants.delete(id)
    for (const job of active.values()) {
      if (providerId && job.entry.provider !== providerId) continue
      job.controller.abort()
      job.finish()
    }
  }

  // Jobs for one project are in FIFO order. A blocked job holds its place.
  function dispatch(project: string, limit = store.tasks.settings().concurrency) {
    let occupied = 0
    const issues = new Set<string>()
    for (const job of active.values()) {
      if (job.entry.project !== project || !job.origin) continue
      const { issue, worktree } = job.origin
      const key = issue && issueKey(issue)
      if (occupied >= limit || (!worktree && occupied) || (key && issues.has(key))) break
      if (job.turn.status === 'queued') job.launch()
      if (!worktree) break
      if (key) issues.add(key)
      occupied++
    }
  }

  function dispatchQueued(limit: number) {
    const projects = new Set<string>()
    for (const job of active.values()) if (job.turn.status === 'queued') projects.add(job.entry.project)
    for (const project of projects) dispatch(project, limit)
  }

  function enqueue(entry: Chat, input: TurnInput, options: TurnOptions,
    execute: (turn: Turn, sink: TurnSink) => Promise<void>) {
    const { origin } = options
    const done = Promise.withResolvers<void>()
    // Provider deltas replace an item by id without disturbing transcript order.
    const items = new Map<string, Item>()
    const turn: Turn = {
      id: randomUUID(), chat: entry.id, status: origin ? 'queued' : 'running',
      get items() { return Array.from(items.values()) },
    }
    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    const running = () => turn.status === 'running' && !signal.aborted
    store.start(entry, turn, input, origin, options.message?.id)
    let timer: NodeJS.Timeout | undefined
    let messageAt: number | undefined
    function flush(refresh = false) {
      clearTimeout(timer)
      timer = undefined
      store.save(turn, messageAt)
      messageAt = undefined
      send('turn', { turn, requests: requests(job) })
      if (refresh) send('refresh')
    }
    const job: Active = {
      turn, controller, pending: new Map(), entry, origin, done: done.promise,
      launch() {
        if (turn.status === 'queued') {
          turn.status = 'running'
          flush(true)
        }
        void Promise.resolve().then(() => execute(turn, sink))
          .then(() => job.finish(), e => job.finish(e?.message || 'Agent 连接异常'))
      },
      finish(error) {
        if (turn.status !== 'running' && turn.status !== 'queued') return
        turn.status = signal.aborted ? 'interrupted' : error ? 'failed' : 'completed'
        if (turn.status === 'failed') turn.error = error
        for (const q of job.pending.values()) q.reply({ accept: false, answers: {} })
        active.delete(entry.id)
        flush(true)
        done.resolve()
        if (origin && active.size) dispatch(entry.project)
      },
    }
    signal.addEventListener('abort', () => {
      if (turn.status === 'queued') job.finish()
    }, { once: true })
    const sink: TurnSink = {
      signal,
      session(id) {
        if (running()) store.session(entry.id, id)
      },
      item(item) {
        if (turn.status !== 'running') return
        // An interrupted provider may still report how an existing tool stopped.
        if (signal.aborted && (item.type !== 'activity' || items.get(item.id)?.status !== 'inProgress')) return
        if (item.type === 'message' && item.text && item.text !== items.get(item.id)?.text) messageAt = Date.now()
        items.set(item.id, item)
        timer ??= setTimeout(flush, 80)
      },
      ask({ session, ...value }, requestSignal) {
        const cancelled = AbortSignal.any([signal, requestSignal])
        return new Promise(resolve => {
          const id = randomUUID()
          const grant = !entry.channel && !value.questions && session?.key && session.hint ? session : undefined
          const decline = () => reply({ accept: false, answers: {} })
          function reply(answer: Answer) {
            cancelled.removeEventListener('abort', decline)
            if (job.pending.delete(id) && turn.status === 'running') {
              if (grant && answer.accept && answer.scope === 'session') {
                const saved = grants.get(entry.id) ?? { provider: entry.provider, project: entry.project, keys: new Set<string>() }
                saved.keys.add(grant.key)
                grants.set(entry.id, saved)
              }
              flush(true)
            }
            resolve(answer)
          }
          if (cancelled.aborted || !running()) return decline()
          if (grant && grants.get(entry.id)?.keys.has(grant.key)) {
            return resolve({ accept: true, scope: 'session', answers: {} })
          }
          cancelled.addEventListener('abort', decline, { once: true })
          job.pending.set(id, { request: { ...value, id, sessionHint: grant?.hint }, reply })
          if (options.message?.id) void options.notify?.('需要你在 Flowx 的 Agent 会话中确认，请回到电脑处理。', signal).catch(() => {})
          flush(true)
        })
      },
    }

    active.set(entry.id, job)
    send('refresh', { started: entry.id })
    if (origin) dispatch(entry.project)
    else job.launch()
    return job
  }

  return { active, enqueue, dispatchQueued, stopTurns, grants }
}
