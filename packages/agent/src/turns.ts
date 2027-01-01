import { randomUUID } from 'node:crypto'
import { blockedCommand, blockedToolCommand } from '@flowx/sdk/commands'
import { safeText } from '@flowx/discovery/privacy'
import type { BlobStore } from '@flowx/blobs'
import { HttpError, type eventStream } from '@flowx/server'
import type { agentStore, Chat, Turn, TurnInput } from './store.ts'
import { normalizeAgentUsage } from './provider.ts'
import type { AgentPolicy, FileChange, ChannelMessage, Answer, Item, TurnSink } from './provider.ts'
import type { channelDialog, ChannelPrompt, Request } from './channel-dialog.ts'
import type { channelProgress } from './channel-progress.ts'
import { storeDetails, type StoredDetails } from './tool-images.ts'
import { filePrompt, type Attachment } from './attachments.ts'
import { issueKey, type TaskOrigin } from './tasks.ts'
import type { Delegation } from './dispatches.ts'
import { answerMessage } from './answers.ts'
import { routineCheck } from './pa-approval.ts'

const quietLimit = 10 * 60_000
export interface Active {
  readonly delegation?: Delegation
  readonly stalled: boolean
  follow(value?: Delegation): void
  checkProgress(now: number): void
  replacing?: string
  entry: Chat
  done: Promise<void>
  origin?: TaskOrigin
  launch(): void
  approvalChat?: string
  syncDialog(): void
  revokeChannelPermissions(): void
  turn: Turn
  controller: AbortController
  steer?(message: TurnInput): Promise<void>
  question?: Request & { async: true }
  pending: Map<string, { request: Request; reply(answer: Answer): void }>
  pendingDetails: Map<string, StoredDetails>
  finish(error?: string, providerStopped?: boolean): void
}

export interface TurnOptions {
  delegatedCwd?: string
  browserClient?: string
  browserContext?: unknown
  responses?: Item['responses']
  manualMode?: string
  edit?: { turn: string; session?: string }
  recordPosition?: boolean
  files?: Attachment[]
  signal?: AbortSignal
  origin?: TaskOrigin
  delegation?: Delegation
  route?: string
  message?: ChannelMessage
  direct?: boolean
  approvalChat?: string
  dialog?: ReturnType<typeof channelDialog>
  progress?: ReturnType<typeof channelProgress>
}

export function requests(job?: Active) {
  const list = job ? Array.from(job.pending.values(), p => p.request) : []
  if (job?.question) list.push(job.question)
  return list
}

// Follow the first panel in requests() without sending the request contents to lists.
export function waitingFor(job?: Active) {
  const request = job?.pending.values().next().value?.request
  if (request) return request.questions?.length ? 'input' : 'approval'
  return job?.question ? 'asyncInput' : null
}

export function turnQueue(store: ReturnType<typeof agentStore>, send: ReturnType<typeof eventStream>,
  blobs: () => BlobStore | undefined, activityChanged: () => void,
  routeApproval: (chat: string, turn: string, prompt?: ChannelPrompt) => void) {
  const active = new Map<string, Active>()
  // Private chats reserve their chat ID but never compete for a workflow slot.
  const projects = new Map<string, Set<Active>>()
  // Budget only PA workers. Direct conversations and watched sessions remain independent.
  const workers = new Set<Active>()
  function workerCapacity(reserved = 0) {
    return workers.size + reserved < store.tasks.settings().concurrency
  }
  // One job per chat. Queued jobs and direct deliveries don't run an Agent.
  const runningChats = new Set<string>()
  // Providers can start a fresh process per turn. Keep grants local to this live chat.
  const grants = new Map<string, { provider: string; project: string; keys: Set<string> }>()

  function stopTurns(providerId?: string) {
    for (const [id, grant] of grants) if (!providerId || grant.provider === providerId) grants.delete(id)
    // Detach the whole batch before finish() can promote another job in it.
    const stopped = [...active.values()].filter(job => !providerId || job.entry.provider === providerId)
    for (const job of stopped) detach(job)
    for (const job of stopped) {
      job.controller.abort()
      job.finish(undefined, true)
    }
  }

  function detach(job: Active) {
    const { id, project } = job.entry
    active.delete(id)
    workers.delete(job)
    const queue = projects.get(project)
    if (queue?.delete(job) && !queue.size) projects.delete(project)
  }

  // Jobs for one project are in FIFO order. A blocked job holds its place.
  function dispatch(queue: Set<Active>, limit = store.tasks.settings().concurrency) {
    let occupied = 0
    const issues = new Set<string>()
    for (const job of queue) {
      const { issue, worktree } = job.origin!
      const key = issue && issueKey(issue)
      if (occupied >= limit || (!worktree && occupied) || (key && issues.has(key))) break
      if (job.turn.status === 'queued') job.launch()
      if (!worktree) break
      if (key) issues.add(key)
      occupied++
    }
  }

  function dispatchQueued(limit: number) {
    for (const queue of projects.values()) dispatch(queue, limit)
    dispatchWorkers(limit)
  }

  function dispatchWorkers(limit = store.tasks.settings().concurrency) {
    for (const job of workers) {
      if (limit-- <= 0) break
      if (job.turn.status === 'queued') job.launch()
    }
  }

  function enqueue(entry: Chat, input: TurnInput, options: TurnOptions & { policy: AgentPolicy; autoMode?: string; clearSession?: boolean },
    execute: (turn: Turn, sink: TurnSink) => Promise<void>) {
    const { origin, approvalChat, dialog, progress } = options
    const worker = !!options.delegatedCwd
    if (worker && workers.size >= 32) throw new HttpError(409, 'BUSY', '委托队列已满，请稍后再试')
    const queue = origin && (projects.get(entry.project) ?? new Set<Active>())
    const done = Promise.withResolvers<void>()
    // Provider deltas replace an item by id without disturbing transcript order.
    const items = new Map<string, Item>()
    // Reconnection is a transient status, not an operation. Keep it outside
    // the ordered map so retries never change a steering message's position.
    let reconnecting: Item | undefined
    let changes: FileChange[] | undefined
    const pendingDetails = new Map<string, StoredDetails>()
    const turn: Turn = {
      id: randomUUID(), chat: entry.id, status: origin || worker && !workerCapacity() ? 'queued' : 'running',
      get items() {
        const result = Array.from(items.values())
        if (reconnecting && turn.status === 'running') result.push(reconnecting)
        return result
      },
    }
    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    const running = () => turn.status === 'running' && !signal.aborted
    // Keep local history until the provider accepts the replacement, even after a native revert.
    const edit = options.edit
    store.start(options.manualMode ? { ...entry, mode: options.manualMode } : entry, turn, input, origin, options.message?.id,
      options.recordPosition ? undefined : edit?.turn, options.delegation?.source)
    let timer: NodeJS.Timeout | undefined
    let started: number
    let sending = false
    let messageAt: number | undefined
    let autoReview: (() => Promise<void>) | undefined
    // Session grants from an unattended job cannot authorize another run or a personal chat.
    let keys: Set<string> | undefined = worker ? undefined : (origin ? undefined : grants.get(entry.id)?.keys) ?? new Set()
    function syncDialog() {
      if (!dialog && !approvalChat) return
      const first = running() ? job.pending.values().next().value : undefined
      if (approvalChat && origin) {
        // Workflow traffic exposes only the current approval, never questions or the conversation.
        if (!first || first.request.questions) return routeApproval(approvalChat, turn.id)
        const workflow = safeText(origin.workflowTitle || origin.definitionId || '工作流').replace(/[\r\n]/g, ' ').slice(0, 100)
        const node = safeText(origin.nodeId || '步骤 ' + origin.callIndex).replace(/[\r\n]/g, ' ')
        return routeApproval(approvalChat, turn.id, { turn: turn.id, ...first, autoReview,
          workflow: '工作流 · ' + workflow + ' · ' + node + ' · ' + origin.runId.slice(0, 8) })
      }
      progress?.waiting(!!first || !!job.question)
      if (first) return dialog?.update({ turn: turn.id, ...first, autoReview: first.request.questions ? undefined : autoReview })
      const { question, steer } = job
      if (question && ((steer && running()) || turn.status === 'completed')) {
        return dialog?.update({ turn: turn.id, request: question,
          reply: steer && (async answer => steer(answerMessage(question.questions, answer.answers))) })
      }
      dialog?.update()
    }
    let reported: string | undefined
    let lastProgress = Date.now()
    let stalled = false
    function report() {
      if (!options.delegation) return
      const first = requests(job)[0]
      const request = first?.async && running() && !job.steer ? undefined : first
      const waiting = waitingFor(job)
      if (waiting || turn.status !== 'running') stalled = false
      const status = waiting ?? (stalled ? 'stalled' : turn.status)
      // The next approval can have the same status. A live question can also
      // become a continuation without changing its request ID.
      const key = [turn.status, status, request?.id].join('/')
      if (reported === key) return
      reported = key
      const row = store.dispatches.get(turn.id)
      options.delegation.change(running() || turn.status === 'queued' ? { ...row, status, request } : { ...row, request })
    }
    function flush(refresh = false, reloadInput = false, disrupted = false) {
      clearTimeout(timer)
      timer = undefined
      store.save(turn, messageAt, pendingDetails, changes, disrupted ? { ...options, disrupted } : options)
      pendingDetails.clear()
      messageAt = undefined
      send('turn', { turn, requests: requests(job) })
      if (refresh) {
        if (options.delegation) lastProgress = Date.now()
        syncDialog()
        report()
        send('refresh', reloadInput ? { started: entry.id } : undefined)
      }
    }
    const job: Active = {
      replacing: options.recordPosition ? edit?.turn : undefined,
      turn, controller, approvalChat, syncDialog, pending: new Map(), pendingDetails, entry, origin, done: done.promise,
      get delegation() { return options.delegation },
      get stalled() { return stalled },
      follow(value) {
        if (value) store.dispatches.start(value.source, turn.id, Date.now())
        options.delegation = value
        reported = undefined
        lastProgress = Date.now()
        stalled = false
        report()
      },
      checkProgress(now) {
        if (!options.delegation || stalled || !running() || waitingFor(job) || now - lastProgress < quietLimit) return
        stalled = true
        report()
        send('refresh')
      },
      revokeChannelPermissions() {
        // A switch back to the same mode must not revive an old approval.
        keys = undefined
        autoReview = undefined
        for (const { request } of job.pending.values()) delete request.sessionHint
        flush(true)
      },
      launch() {
        started = performance.now()
        if (turn.status === 'queued') {
          turn.status = 'running'
          flush(true)
        }
        if (!options.direct) {
          runningChats.add(entry.id)
          activityChanged()
        }
        progress?.start(turn)
        void Promise.resolve().then(() => execute(turn, sink))
          .then(() => job.finish(), e => job.finish(e?.message || '智能体连接异常'))
      },
      finish(error, providerStopped) {
        if (turn.status !== 'running' && turn.status !== 'queued') return
        progress?.stop()
        if (changes?.length) turn.changes = changes.map(({ path, added, removed }) => ({ path, added, removed }))
        turn.status = signal.aborted ? 'interrupted' : error ? 'failed' : 'completed'
        const transcript = turn.items
        if (turn.status === 'completed' && transcript.some(item => item.type === 'activity')) {
          turn.durationMs = Math.round(performance.now() - started)
        }
        if (turn.activityTitle) turn.activityTitle = null
        if (turn.status === 'failed') turn.error = error
        job.steer = undefined
        const last = transcript.findLast(i => i.type === 'user' || i.type === 'message')
        if ((!dialog && !options.delegation) || turn.status !== 'completed' || last?.id !== job.question?.itemId) job.question = undefined
        turn.steerable = false
        turn.steerImages = false
        for (const q of job.pending.values()) q.reply({ accept: false, answers: {} })
        detach(job)
        if (runningChats.delete(entry.id)) activityChanged()
        flush(true, !!job.replacing, providerStopped && !origin && !entry.channel)
        done.resolve()
        if (worker && workers.size) dispatchWorkers()
        if (queue?.size) dispatch(queue)
      },
    }
    signal.addEventListener('abort', () => {
      progress?.stop()
      syncDialog()
      if (turn.status === 'queued') job.finish()
    }, { once: true })
    const sink: TurnSink = {
      signal,
      usage(snapshot) {
        if (!running()) return
        const usage = normalizeAgentUsage(snapshot)
        if (!usage) return
        turn.usage = usage
        timer ??= setTimeout(flush, 80)
      },
      setAutoReview(enable) {
        const { autoMode } = options
        if ((!dialog && !approvalChat) || !running() || !keys || !autoMode ||
            options.policy === 'auto' || options.policy === 'full-access') return
        autoReview = async () => {
          if (!keys || !running()) throw new Error('权限已变化')
          await enable()
          if (!running() || !keys) throw new Error('轮次或权限已变化')
          // The reviewer changed live. Keep this turn's original sandbox and discovery scope.
          if (!origin) {
            store.channelMode(entry.id, autoMode)
            grants.delete(entry.id)
          }
          job.revokeChannelPermissions()
        }
      },
      setSteer(send, supportsImages) {
        if (!running() || origin || options.direct) return
        turn.steerable = !!send
        turn.steerImages = !!send && !!supportsImages
        job.steer = send && (async ({ text, images, files, responses }) => {
          if (!running() || sending) throw new HttpError(409, 'BUSY', '请等待当前消息发送完成')
          const question = job.question
          const position = items.size
          const sentAt = Date.now()
          sending = true
          try {
            await send(filePrompt(text, files), images)
            if (!running()) throw new Error('Turn ended')
          } catch {
            throw new HttpError(409, 'STEER_FAILED', '未能确认补充消息已送达，请核对当前对话后重试')
          } finally { sending = false }
          if (job.question === question) job.question = undefined
          // A provider may deliver its answer in the same read as the steer
          // acknowledgement. Commit the message at its submission position.
          const later = items.size === position ? [] : [...items].slice(position)
          const itemId = randomUUID()
          if (images.length) store.attachImages(turn.id, images, itemId)
          sink.item({ type: 'user', id: itemId, text, responses, files, sentAt })
          for (const [id, item] of later) {
            items.delete(id)
            items.set(id, item)
          }
          flush(true, images.length > 0)
        })
        if (send) flush(!entry.channel)
      },
      changes(files) {
        if (turn.status === 'running') changes = files
      },
      session(id) {
        if (!running()) return
        store.session(entry.id, id, options.recordPosition ? turn.id : undefined, job.replacing)
        job.replacing = undefined
      },
      reverted() {
        if (turn.status !== 'running' || !job.replacing) throw new Error('编辑已失效')
        store.reverted(entry.id)
      },
      activityTitle(title) {
        if (!running() || (!reconnecting && turn.activityTitle === title)) return
        reconnecting = undefined
        turn.activityTitle = title
        timer ??= setTimeout(flush, 80)
      },
      item(item, details) {
        if (turn.status !== 'running') return
        const previous = items.get(item.id)
        // An interrupted provider may still report how an existing tool stopped.
        if (signal.aborted && (item.type !== 'activity' || previous?.status !== 'inProgress')) return
        if (item.action?.type === 'retry') {
          reconnecting = item
          timer ??= setTimeout(flush, 80)
          return
        }
        // A heading generated asynchronously for an earlier tool isn't provider progress.
        if (!previous || !item.activityLabel || previous.activityLabel) reconnecting = undefined
        // SSE clients merge turn fields. Clear the live heading explicitly at a message boundary.
        if (turn.activityTitle && item.type !== 'activity') turn.activityTitle = null
        if (item.type === 'message' && item.text || item.type === 'user') {
          const changed = item.text !== previous?.text
          if (changed) messageAt = Date.now()
          // Completion can repeat the final delta. Keep the time of the last text change.
          if (item.type === 'message') item = { ...item, sentAt: changed ? messageAt : previous?.sentAt }
        }
        if (details && (item.tool || item.action?.type === 'generate' && item.status === 'completed')) {
          pendingDetails.set(item.id, { ...pendingDetails.get(item.id), ...storeDetails(details, blobs()) })
        }
        if (item.tool) {
          const version = previous?.tool?.detailsVersion
          const detailsVersion = details ? (version ?? 0) + 1 : version
          item = { ...item, tool: { ...item.tool, detailsVersion } }
        }
        items.set(item.id, item)
        if (options.delegation && (!previous || previous.text !== item.text || previous.status !== item.status || details)) {
          lastProgress = Date.now()
          if (stalled) {
            stalled = false
            report()
            send('refresh')
          }
        }
        if (item.type === 'message' && item.phase === 'commentary' && item.status === 'completed' &&
            previous?.status !== 'completed' && !item.questions?.length) progress?.commentary(item.text)
        // A provider may replay the same question at completion, even after a reply.
        if ((job.steer || dialog) && item.type === 'message' && item.questions?.length && !previous?.questions) {
          job.question = { id: randomUUID(), async: true, itemId: item.id, questions: item.questions,
            title: '需要你的回答', detail: '' }
          return flush(true)
        }
        // Show the first text immediately. Keep batching the rest so a fast
        // model doesn't serialize the entire turn and write SQLite per token.
        if (!sending && item.type === 'message' && item.text && !previous?.text) return flush()
        timer ??= setTimeout(flush, 80)
      },
      async ask({ session, command, commandCwd, toolInput, manual, ...value }, requestSignal) {
        const cancelled = AbortSignal.any([signal, requestSignal])
        if (cancelled.aborted || !running()) return { accept: false, answers: {} }
        if (reconnecting) {
          reconnecting = undefined
          timer ??= setTimeout(flush, 80)
        }
        // Answer only the single operation. Never synthesize input, a reusable
        // grant or an approval that the provider does not support.
        if (options.delegatedCwd && !manual && !value.questions && !toolInput && value.once !== false &&
            value.kind === 'command' && command && commandCwd) {
          const allow = await routineCheck(options.delegatedCwd, commandCwd, command, cancelled)
          if (cancelled.aborted || !running()) return { accept: false, answers: {} }
          if (allow) {
            store.dispatches.approved(turn.id)
            return { accept: true, scope: 'once', answers: {} }
          }
        }
        if (!worker && options.policy === 'full-access' && !manual && !value.questions) {
          const accept = value.once !== false &&
            (value.kind !== 'command' || !!command) && (command === undefined || !blockedCommand(command)) &&
            !blockedToolCommand(toolInput)
          return { accept, answers: {} }
        }
        const grant = keys && !value.questions && session?.key && session.hint ? session : undefined
        if (grant && keys?.has(grant.key)) return { accept: true, scope: 'session', answers: {} }
        return new Promise<Answer>(resolve => {
          const id = randomUUID()
          const decline = () => reply({ accept: false, answers: {} })
          function reply(answer: Answer) {
            cancelled.removeEventListener('abort', decline)
            if (job.pending.delete(id) && turn.status === 'running') {
              if (grant && keys && answer.accept && answer.scope === 'session') {
                keys.add(grant.key)
                if (!origin) grants.set(entry.id, { provider: entry.provider, project: entry.project, keys })
              }
              flush(true)
            }
            resolve(answer)
          }
          cancelled.addEventListener('abort', decline, { once: true })
          job.pending.set(id, { request: { ...value, id, sessionHint: origin && grant ? '仅本次节点调用，' + grant.hint : grant?.hint }, reply })
          flush(true)
        })
      },
    }

    active.set(entry.id, job)
    if (worker) workers.add(job)
    report()
    dialog?.update()
    send('refresh', { started: entry.id })
    if (queue) {
      projects.set(entry.project, queue.add(job))
      dispatch(queue)
    } else if (turn.status !== 'queued') job.launch()
    return job
  }

  return { active, enqueue, dispatchQueued, stopTurns, grants, runningChats, workerCapacity }
}
