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

const once = '允许此次'
const reject = '拒绝此次'
const session = '允许此次对话'
const auto = '帮我审批'
export const channelDetailLimit = 1200

function describe({ request, autoReview, workflow, dispatch }: ChannelPrompt, index: number) {
  const { questions, title, reason, summary, detail, sessionHint } = request
  if (questions?.length) {
    if (questions.some(q => q.secret)) return (dispatch ? dispatch + '\n' : '') + '此提问含私密输入，请在 Flowx 中回答。请勿在聊天中发送凭据。'
    const q = questions[index]
    const options = q.options?.map((option, i) => (i + 1) + '. ' + option +
      (q.descriptions?.[i] ? ' — ' + q.descriptions[i] : '')) ?? []
    return safeText([dispatch, questions.length > 1 && '问题 ' + (index + 1) + '/' + questions.length, q.text, ...options,
      options.length ? '回复选项编号、选项文字，或直接输入答案。' : '请直接回复你的答案。'].filter(Boolean).join('\n'))
  }
  const actions = [
    request.once !== false && '「' + once + '」',
    '「' + reject + '」',
    sessionHint && '「' + session + '」' + safeText(sessionHint),
    autoReview && '「' + auto + '」' + (workflow ? '仅本次节点调用的后续操作' : '') + '交由当前智能体审核。当前请求仍需单独允许或拒绝',
  ].filter(Boolean)
  // Unstructured tool payloads stay local. Prefer the provider's readable permission summary.
  const command = request.kind === 'command' || request.kind === 'network'
  const info = safeText(request.channelDetail ?? summary ?? (command ? detail : ''))
  // Redaction in a provider-supplied field must never consume the following operation or decisions.
  return [dispatch && dispatch + ' · 待审批', workflow && safeText(workflow), '需要确认 · ' + safeText(title), reason && safeText(reason),
    info && (info.length > channelDetailLimit ? info.slice(0, channelDetailLimit) + '…（完整详情见 Flowx）' : info),
    '请单独回复\n' + actions.join('\n')].filter(Boolean).join('\n')
}

// A private chat has no request IDs in plain-text replies. Expose only the
// front request and bind each answer to the prompt actually sent to this peer.
export function channelDialog(send: AgentChannel['send'], signal: AbortSignal,
  record: (message: string, turn?: string, request?: string) => void,
  followup: (message: ChannelMessage, responses: Item['responses']) => void) {
  // Keep the conversation, each workflow and each delegated task in separate slots.
  // Only the front slot can receive unquoted replies.
  const queue = new Map<string, ChannelPrompt>()
  const front = () => queue.values().next().value
  let answers: string[] = []
  let receipt: { at: number; ids: string[] } | undefined
  let delivery: AbortController | undefined
  let switching = false

  async function hint(text: string) {
    try { await send(text, signal) } catch {}
  }
  async function show(prompt: ChannelPrompt) {
    const controller = delivery = new AbortController()
    const sending = AbortSignal.any([signal, controller.signal])
    receipt = undefined
    try {
      const ids = await send(describe(prompt, answers.length), sending)
      if (!sending.aborted) receipt = { ids: ids || [], at: performance.timeOrigin + performance.now() }
    } catch {
      // A failed delivery stays actionable locally and must not block other turns.
      if (!sending.aborted) {
        const slot = queue.keys().next().value
        if (slot !== undefined) update(undefined, slot)
      }
    }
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
    switching = false
    if (prompt) show(prompt)
  }

  function respond(message: ChannelMessage, { queued, approvalOnly }: { queued?: boolean; approvalOnly?: boolean } = {}) {
    const prompt = queued || message.loadImages ? undefined : front()
    const text = message.text.trim()
    if (!text || signal.aborted) return false
    const command = text === once || text === session || text === auto || text === reject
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
      hint('没有可匹配的请求，请核对最新提示。')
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
      if (command) return acknowledge('当前正在提问，请回复选项或答案。')
      if (questions.some(q => q.secret)) return acknowledge('请在 Flowx 中回答私密问题。')
      const q = questions[answers.length]
      const answer = /^[1-9]\d*$/.test(text) ? q.options?.[Number(text) - 1] ?? text : text
      if (answer.length > 8192) return acknowledge('回答过长，请缩短到 8192 个字符以内。')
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
          hint('未能确认回答已送达，请核对对话后重试。')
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
      void Promise.resolve(reply!(answer)).catch(() => hint('未能确认审批已送达，请核对最新请求。'))
    }
    if (text === reject) {
      decide({ accept: false, answers: {} })
    } else if (text === auto && autoReview) {
      if (switching) return true
      switching = true
      void autoReview().then(() => {
        hint((prompt.workflow ? '本次节点调用已切换到「帮我审批」。' : '已切换到「帮我审批」。') + (front()?.request.id === request.id ? '当前请求仍需单独允许或拒绝。' : ''))
      }, () => hint('未能确认切换，当前请求仍需单独处理。')).finally(() => {
        if (front()?.request.id === request.id) switching = false
      })
    } else if (text === once && request.once !== false || text === session && request.sessionHint) {
      decide({ accept: true, scope: text === once ? 'once' : 'session', answers: {} })
    } else {
      hint('当前请求不支持此操作，请按提示回复。')
    }
    return true
  }
  return { update, respond }
}
