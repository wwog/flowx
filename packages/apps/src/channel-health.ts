import type { PluginStorage } from '@flowx/kernel'

type Retry = { attempt: number; retryInMs: number }
type Failure = { at: number; stage: string; reason: string } & Partial<Retry>
type Sender = (text: string) => Promise<unknown> | undefined

/** One per connector, backed by its private storage. The connector owns
 * authentication, the poll loop, and the allowlist of display-safe reasons. */
export function channelHealth(storage: PluginStorage, name: string, reasonOf: (error: unknown) => string | undefined) {
  const failures = (storage.get('failures') ?? []) as Failure[]
  let lastPollAt: number | null = null
  let warning = ''
  let sender: Sender | undefined
  let sending = false
  let missed = storage.get('missedNotice') === true
  let lossCount = 0
  let nextNotice = 0

  function record(stage: string, error: unknown, retry?: Retry) {
    const reason = reasonOf(error) ?? stage + '失败'
    failures.unshift({ at: Date.now(), stage, reason, ...retry })
    if (failures.length > 20) failures.pop()
    try { storage.set('failures', failures) }
    catch { console.warn('[flowx] 无法保存连接记录', name, stage, reason) }
    return reason
  }

  // Only persist a reminder, never the original answer or its destination.
  function pending(value: boolean) {
    if (missed === value) return
    missed = value
    try {
      if (value) storage.set('missedNotice', true)
      else storage.delete('missedNotice')
    } catch { console.warn('[flowx] 无法保存通知状态', name) }
  }

  async function notice(text: string, recovery = false) {
    const send = sender
    if (!send || recovery !== missed) return
    if (sending || Date.now() < nextNotice) {
      if (!recovery) pending(true)
      return
    }
    const through = lossCount
    sending = true
    try {
      const delivery = send(text)
      if (!delivery) return // No verified private destination yet.
      await delivery
      // Delivery of this reminder cannot acknowledge a later send failure.
      if (send === sender && recovery && through === lossCount) pending(false)
    } catch (error) {
      if (send !== sender) return
      record('发送故障通知', error)
      pending(true)
      if (recovery) nextNotice = Math.max(nextNotice, Date.now() + 30000)
    } finally {
      if (send === sender) sending = false
    }
  }

  function stop() {
    sender = undefined
    sending = false
    warning = ''
    lastPollAt = null
    nextNotice = 0
  }

  return {
    record, notice,
    get warning() { return warning },
    diagnostics: () => ({ retrying: !!warning, lastPollAt, failures: failures.slice() }),
    start(signal: AbortSignal, send: Sender) {
      signal.throwIfAborted()
      sender = send
      signal.addEventListener('abort', () => { if (sender === send) stop() }, { once: true })
    },
    reset() {
      stop()
      missed = false
      failures.length = 0
      storage.delete('missedNotice')
      storage.delete('failures')
    },
    undelivered(stage: string, error: unknown) {
      record(stage, error)
      lossCount++
      pending(true)
    },
    deferNotices(until: number) {
      nextNotice = Math.max(nextNotice, until)
    },
    retryDelay(attempt: number, minimum = 0) {
      return Math.max(minimum, Math.min(30000, 1000 * 2 ** Math.min(attempt - 1, 5)))
    },
    outage(reason: string) {
      const first = !warning
      warning = '正在重连（' + reason + '）'
      if (first) void notice('Flowx ' + name + '连接暂时异常（' + reason + '）。正在自动重连，已保留绑定和进行中的任务。')
    },
    polled() {
      lastPollAt = Date.now()
      warning = ''
      if (missed) void notice('Flowx 已恢复收信。此前有' + name + '消息或故障提醒未确认送达，请在 Flowx 核对会话和任务结果，避免重复提交。', true)
    },
  }
}
