import { safeText } from '@flowx/discovery/privacy'
import type { AgentChannel, Answer, Approval, ChannelMessage, Item } from './provider.ts'
import { answerMessage } from './answers.ts'

export type Request = Omit<Approval, 'session'> & { id: string; sessionHint?: string; async?: boolean }

export interface ChannelPrompt {
  workflow?: string
  dispatch?: string
  turn: string
  request: Request
  reply?(answer: Answer): void | Promise<void>
  autoReview?(): Promise<void>
}

// Never infer consent from prose. A positive answer has to be the entire
// message, and generic replies belong to a live approval only.
function decision(text: string, pending: boolean) {
  if (text.length > 80) return
  const value = text.normalize('NFKC').trim().toLowerCase().replace(/[.!。！]+$/u, '').trim().replace(/[ \t]+/g, ' ')
  if (/^(?:允许|允許|allow)$/.test(value)) return 'once'
  if (/^(?:拒绝|拒絕|deny)$/.test(value)) return 'reject'
  if (/^(?:允许此次对话|允許此次對話|allow for this chat)$/.test(value)) return 'session'
  if (/^(?:帮我审批|幫我審批|auto review)$/.test(value)) return 'auto'
  if (!pending) return
  if (/^(?:同意|批准|approve|approve once|可以|好的?|确认|確認|yes|ok|okay|可以执行|同意执行|go ahead|👍)$/.test(value)) return 'once'
  if (/^(?:不同意|不允许|不允許|reject|decline|不|不行|不要|取消|不要执行|no|nope|cancel|👎)$/.test(value)) return 'reject'
}

const englishTitles: Record<string, string> = {
  '请在 Flowx 中核对文件差异。': 'Check the file diff in Flowx.',
  '请在 Flowx 中核对调用参数。': 'Check the tool arguments in Flowx.',
  '允许 Codex 使用以下权限吗？': 'Allow these permissions for Codex?',
  '允许 Codex 修改文件吗？': 'Allow Codex to edit files?',
  '允许 Codex 运行此命令吗？': 'Allow Codex to run this command?',
  '允许 Codex 访问互联网吗？': 'Allow Codex to access the internet?',
  '允许 Codex 调用 MCP 工具吗？': 'Allow Codex to call this MCP tool?',
  '允许 Codex 向终端发送输入吗？': 'Allow Codex to send terminal input?',
  '新建并调度 Agent 会话': 'Create a chat and delegate work', '调度 Agent 会话': 'Delegate work',
  '创建持续目标': 'Start a goal', '重试持续目标': 'Retry the current step', '确认已完成持续目标': 'Confirm step completion',
  '本对话后续可使用相同权限': 'Use these permissions for this chat',
  '本对话后续可编辑授权范围内的所有文件': 'Edit all files within this scope',
  '本对话后续可连接此地址': 'Connect to this host',
  '本对话后续可在同一目录运行相同命令': 'Run this exact command in the same directory',
}
function translated(value: string) {
  if (Object.hasOwn(englishTitles, value)) return englishTitles[value]
  return value.replace(/^允许 Codex 连接到 (.+) 吗？$/, 'Allow Codex to connect to $1?')
    .replace(/^末步项目内独立只读验收 · /, 'Independent read-only verification in the final project · ')
    .replace(/^通过后由末步会话执行 · /, 'After verification, the final worker will run · ')
    .replace(/^仅在原步骤内修正或重新规划，最多 (\d+) 轮。步骤之间传递简短结果。$/,
      'Correct or replan the original steps only, up to $1 rounds. Steps share short results.')
    .replace(/^(\d+\. )按需新建 · /, '$1New chat · ')
}

export const channelDetailLimit = 1200

function describe({ request, autoReview, workflow, dispatch }: ChannelPrompt, index: number, en: boolean) {
  const { questions, title, reason, summary, detail, sessionHint } = request
  const label = (text: string) => safeText(en ? translated(text) : text)
  if (questions?.length) {
    if (questions.some(q => q.secret)) return (dispatch ? dispatch + '\n' : '') + (en
      ? 'Answer this private question in Flowx. Never send credentials here.' : '此提问含私密输入，请在 Flowx 中回答。请勿在聊天中发送凭据。')
    const q = questions[index]
    const options = q.options?.map((option, i) => (i + 1) + '. ' + option +
      (q.descriptions?.[i] ? ' — ' + q.descriptions[i] : '')) ?? []
    return safeText([dispatch, questions.length > 1 && (en ? 'Question ' : '问题 ') + (index + 1) + '/' + questions.length, q.text, ...options,
      options.length ? en ? 'Reply with a number, option or answer.' : '回复选项编号、选项文字，或直接输入答案。'
        : en ? 'Reply with your answer.' : '请直接回复你的答案。'].filter(Boolean).join('\n'))
  }
  const actions = [
    request.once !== false && (en ? 'Allow' : '允许'), en ? 'Deny' : '拒绝',
  ].filter(Boolean).join(' / ')
  const command = request.kind === 'command' || request.kind === 'network'
  const content = request.channelDetail ?? summary ?? (command ? detail : '')
  const info = safeText(en && request.channelDetail ? content.split('\n').map(translated).join('\n') : content)
  return [dispatch && dispatch + (en ? ' · Approval required' : ' · 待审批'), workflow && safeText(workflow),
    (en ? 'Confirm · ' : '需要确认 · ') + label(title), reason && safeText(reason),
    info && (info.length > channelDetailLimit ? info.slice(0, channelDetailLimit) + (en ? '… (see Flowx for details)' : '…（完整详情见 Flowx）') : info),
    (en ? 'Reply with ' : '请单独回复 ') + actions,
    sessionHint && (en ? 'Allow for this chat · ' : '允许此次对话 · ') + label(sessionHint),
    autoReview && (en ? 'Auto review · Future actions only. Decide this request separately.'
      : '帮我审批 · ' + (workflow ? '仅本次节点调用的后续操作' : '后续操作') + '交由当前智能体审核。当前请求仍需单独允许或拒绝'),
  ].filter(Boolean).join('\n')
}

// A connector may never settle its promise, even when the caller aborts.
// Bound both the connector request and the time spent holding a delivery slot.
export async function sendWithDeadline(send: AgentChannel['send'], text: string, owner: AbortSignal) {
  owner.throwIfAborted()
  const signal = AbortSignal.any([owner, AbortSignal.timeout(30_000)])
  const timeout = Promise.withResolvers<never>()
  const stop = () => timeout.reject(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  try { return await Promise.race([send(text, signal), timeout.promise]) }
  finally { signal.removeEventListener('abort', stop) }
}

// A private chat has no request IDs in plain-text replies. Expose only the
// front request and bind each answer to the prompt actually sent to this peer.
export function channelDialog(send: AgentChannel['send'], signal: AbortSignal,
  record: (message: string, turn?: string, request?: string) => void,
  followup: (message: ChannelMessage, responses: Item['responses']) => void, english = () => false) {
  // Keep the conversation, each workflow and each delegated task in separate slots.
  // Only the front slot can receive unquoted replies.
  const queue = new Map<string, ChannelPrompt>()
  const front = () => queue.values().next().value
  let answers: string[] = []
  let receipt: { at: number; ids: string[] } | undefined
  let delivery: AbortController | undefined
  let switching = false
  let retryAt = 0
  let failures = 0

  async function hint(text: string) {
    try { await sendWithDeadline(send, text, signal) } catch {}
  }
  async function show(prompt: ChannelPrompt) {
    // Arm the sweep before sending so even a hung connector can be replaced.
    // Late receipts for the previous prompt must never authorize its successor.
    delivery?.abort()
    delivery = new AbortController()
    const sending = AbortSignal.any([signal, delivery.signal])
    receipt = undefined
    retryAt = Date.now() + Math.min(15, 2 ** Math.min(failures++, 4)) * 60_000
    try {
      const ids = await send(describe(prompt, answers.length, english()), sending)
      if (sending.aborted) return
      failures = retryAt = 0
      receipt = { ids: ids || [], at: performance.timeOrigin + performance.now() }
    } catch { /* keep the current prompt pending for the sweep */ }
  }
  function update(next?: ChannelPrompt, slot = 'private') {
    if (signal.aborted) return
    const current = front()
    if (next) queue.set(slot, next)
    else queue.delete(slot)
    const prompt = front()
    if (current?.turn === prompt?.turn && current?.request.id === prompt?.request.id) return
    delivery?.abort()
    receipt = undefined
    answers = []
    failures = retryAt = 0
    switching = false
    if (prompt) show(prompt)
  }

  function respond(message: ChannelMessage, { queued, approvalOnly }: { queued?: boolean; approvalOnly?: boolean } = {}) {
    const prompt = queued || message.loadImages ? undefined : front()
    const text = message.text.trim()
    if (!text || signal.aborted) return false
    const command = decision(text, !!prompt && !prompt.request.questions?.length)
    if (approvalOnly && (!command || !prompt || prompt.request.questions?.length)) return false
    if (!command && !prompt?.request.questions?.length) return false
    // Only an explicit quote binds a second-precision Telegram timestamp
    // to this exact prompt. A delayed, unquoted reply must not grant it.
    const shownAt = receipt?.at ?? 0
    const wrongQuote = message.replyTo !== undefined && !receipt?.ids.includes(message.replyTo)
    const coarseTime = message.createdAt !== undefined && message.createdAt % 1000 === 0
    const earliest = coarseTime && (!command || message.replyTo !== undefined)
      ? Math.floor(shownAt / 1000) * 1000 : Math.floor(shownAt)
    if (!prompt || !shownAt || wrongQuote || (message.receivedAt !== undefined && message.receivedAt < shownAt) ||
        (message.createdAt !== undefined && message.createdAt < earliest)) {
      if (!command && !wrongQuote && !prompt?.request.questions?.some(q => q.secret)) return false
      message.onAccept?.()
      record(message.id)
      hint(english() ? 'No matching request. Check the latest prompt.' : '没有可匹配的请求，请核对最新提示。')
      return true
    }
    const { request, turn, reply, autoReview } = prompt
    const { questions } = request
    message.onAccept?.()
    function acknowledge(note?: string) {
      record(message.id, turn, request.id)
      if (note) hint(note)
      return true
    }
    if (questions?.length) {
      if (command && !questions[answers.length].options?.includes(text)) return acknowledge(english() ? 'A question is pending. Reply with an option or answer.' : '当前正在提问，请回复选项或答案。')
      if (questions.some(q => q.secret)) return acknowledge(english() ? 'Answer this private question in Flowx.' : '请在 Flowx 中回答私密问题。')
      const q = questions[answers.length]
      const answer = /^[1-9]\d*$/.test(text) ? q.options?.[Number(text) - 1] ?? text : text
      if (answer.length > 8192) return acknowledge(english() ? 'Keep your answer within 8192 characters.' : '回答过长，请缩短到 8192 个字符以内。')
      if (answers.length + 1 < questions.length) {
        acknowledge()
        answers.push(answer)
        show(prompt)
        return true
      }
      const values = Object.fromEntries(questions.map((q, i) => [q.id, answers[i] ?? answer]))
      if (!reply) {
        const result = answerMessage(questions, values)
        followup({ id: message.id, text: result.text }, result.responses)
      } else {
        acknowledge()
        receipt = undefined
        void Promise.resolve(reply({ accept: true, answers: values })).catch(() => {
          hint(english() ? 'Answer not confirmed. Check the chat before retrying.' : '未能确认回答已送达，请核对对话后重试。')
          const current = front()
          if (current?.turn === turn && current.request.id === request.id) {
            answers = []
            show(current)
          }
        })
      }
      return true
    }
    acknowledge()
    function decide(answer: Answer) {
      receipt = undefined
      void Promise.resolve(reply!(answer)).catch(() => {
        hint(english() ? 'Decision not confirmed. Check the latest request.' : '未能确认审批已送达，请核对最新请求。')
        const current = front()
        if (current?.turn === turn && current.request.id === request.id) void show(current)
      })
    }
    if (command === 'reject') {
      decide({ accept: false, answers: {} })
    } else if (command === 'auto' && autoReview) {
      if (switching) return true
      switching = true
      void autoReview().then(() => {
        hint(english() ? 'Auto review enabled for subsequent actions.' : (prompt.workflow ? '本次节点调用已切换到「帮我审批」。' : '已切换到「帮我审批」。') + (front()?.request.id === request.id ? '当前请求仍需单独允许或拒绝。' : ''))
      }, () => hint(english() ? 'Could not confirm the change. Decide this request separately.' : '未能确认切换，当前请求仍需单独处理。')).finally(() => {
        if (front()?.request.id === request.id) switching = false
      })
    } else if (command === 'once' && request.once !== false || command === 'session' && request.sessionHint) {
      decide({ accept: true, scope: command === 'once' ? 'once' : 'session', answers: {} })
    } else {
      hint(english() ? 'This option is unavailable. Follow the latest prompt.' : '当前请求不支持此操作，请按提示回复。')
    }
    return true
  }
  return { update, respond, retry(now: number) {
    if (!retryAt || retryAt > now || signal.aborted) return
    // Let a receipt already queued on this turn settle before retrying.
    const previous = delivery
    queueMicrotask(() => {
      const prompt = front()
      if (prompt && previous === delivery && retryAt && retryAt <= now && !signal.aborted) void show(prompt)
    })
  } }
}
