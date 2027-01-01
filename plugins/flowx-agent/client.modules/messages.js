import { t } from './locale.js'
import { Component, createElement as h, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, button, Reveal, icon, PreviewContext, previewImages } from './ui.js'
import { Dispatch } from './dispatches.js'
import { ReplyActions } from './reply-actions.js'
import { openRun, Origin } from './tasks.js'
import { BrowserActivity, browserGroups, useBrowserLive } from './browser-activity.js'
import { ActivityGroup, ImageGroup, StandaloneActivity } from './activity.js'
import { describeActivity } from './activity-summary.js'
import { GeneratedImages } from './generation.js'
import { FileChanges } from './changes.js'
import { RichText } from './markdown.js'
import { ResourceContext, useResourceHints } from './resources.js'
import { UserMessage } from './user-message.js'
import { MessageRail } from './message-rail.js'
import { startsGroup, TimeSeparator, useGroupClock } from './message-time.js'
import { ScrollDate, firstVisibleRow } from './scroll-date.js'

function generation(item) {
  return item?.type === 'activity' && item.action?.type === 'generate'
}

// Browser cards and generated outputs have their own slots. An explicit
// answer also survives trailing work, but never crosses a new user prompt,
// question or plan. Unphased text before a command can still be progress.
function replyFor(turn) {
  if (!turn) return null
  let trailingWork = false
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i]
    if (item.tool?.browser || generation(item)) continue
    if (item.type === 'activity' || (turn.status === 'completed' && item.phase === 'commentary' && !item.questions?.length)) {
      trailingWork = true
      continue
    }
    if (item.type !== 'message' || item.questions?.length || item.phase === 'commentary') return null
    return !trailingWork || item.phase === 'final_answer' ? item : null
  }
  return null
}

function activityGroup(item) {
  if (item?.type !== 'activity' || generation(item)) return null
  if (['agent', 'compact', 'retry'].includes(item.action?.type)) return StandaloneActivity
  return !item.tool && item.action?.type === 'image' && item.status === 'completed' && !item.exitCode
    ? ImageGroup : ActivityGroup
}

// Only a row that can display this status should suppress the fallback.
// Ordinary tool groups keep their heading between calls and during approval.
function statusOwner(item, pending) {
  if (item?.tool?.browser) return null
  const group = activityGroup(item)
  if (group === ActivityGroup) return item
  if (pending) return null
  if (group === ImageGroup) return item
  if (group === StandaloneActivity && (item.status === 'inProgress' || item.action.type === 'retry')) return item
  return null
}

// Sort only matched slots within one user message. Keep Flowx-only items
// and the original IDs, output and approval state in the local transcript.
function recordedWork(items, order) {
  if (!order?.size) return items
  const recorded = items.filter(item => order.has(item.id))
  recorded.sort((a, b) => order.get(a.id).index - order.get(b.id).index)
  let index = 0
  return items.map(local => {
    if (!order.has(local.id)) return local
    const item = recorded[index++]
    const { action } = order.get(item.id)
    return action && item.type === 'activity' ? { ...item, action } : item
  })
}

// A gallery occupies its own slot at the first image, without closing the
// tool group. Both slots keep their first ID as later calls arrive.
function groupActivities(turn, items, render, { owner, pending, history }) {
  const slots = []
  let tools, gallery
  for (const item of items) {
    const Group = activityGroup(item)
    if (Group === ImageGroup) {
      if (!gallery) slots.push(gallery = { Group, items: [] })
      gallery.items.push(item)
    } else if (Group === ActivityGroup) {
      if (!tools) slots.push(tools = { Group, items: [] })
      tools.items.push(item)
    } else {
      if (generation(item)) {
        if (tools) tools.nextImage = item
      } else slots.push({ Group, items: [item] })
      if (item.action?.type !== 'compact' || item.status !== 'inProgress') tools = null
    }
  }
  return slots.map(({ Group, items: group, nextImage }) => {
    if (!Group) return render(group[0])
    const current = group.includes(owner) ? owner : null
    return h(Group, { key: group[0].id, items: group, turn, pending, history, nextImage,
      owner: current && !pending ? group.findLast(entry => entry.status === 'inProgress') ?? current : current })
  })
}

function elapsed(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return [t('用时'), hours && hours + t('小时'), minutes && minutes + t('分钟'), seconds % 60 && seconds % 60 + t('秒')]
    .filter(Boolean).join(' ')
}

// Feed the rail, timestamps and work groups the same visible items. Streaming
// replaces one turn at a time, so don't scan old tool calls on every delta.
const transcripts = new WeakMap()
function transcriptTurn(turn, questionId, answeredNext) {
  const cached = transcripts.get(turn)
  if (cached && cached.questionId === questionId && cached.answeredNext === answeredNext) return cached.result
  const { items } = turn
  const visible = []
  // A panel reply covers the latest question set before that user message,
  // even across a turn boundary. Plain text keeps the original question.
  let paired = answeredNext
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.action?.type === 'wait') continue
    if (item.action?.type === 'web' && !item.text?.trim()) continue
    if (item.action?.type === 'retry' && (turn.status !== 'running' || visible.length)) continue
    if ((item.type === 'plan' || item.type === 'message') && !item.questions?.length && !item.text?.trim()) continue
    if (item.type === 'user') paired = item.responses?.length
    else if (item.questions?.length) {
      const handled = paired || item.id === questionId
      paired = false
      if (handled) continue
    }
    visible.push(item)
  }
  const result = visible.length === items.length ? turn : { ...turn, items: visible.reverse() }
  transcripts.set(turn, { questionId, answeredNext, result })
  return result
}

const Message = memo(function Message({ turn, latest, sentAt, lastMessageAt, edit, editor, pending, task, shell,
  connected, restoreText, cardView, followTail, actions }) {
  const [expanded, toggle] = useState(false)
  const running = turn.status === 'running'
  const [startedLive] = useState(running || turn.status === 'queued')
  // Only the first step of each browser card occupies a transcript slot.
  // Later steps update that card without splitting the surrounding work.
  const browser = turn.items.some(item => item.tool?.browser) && browserGroups(turn.items)
  const items = browser ? turn.items.filter(item => !item.tool?.browser || browser.groups.has(item)) : turn.items
  const last = turn.items.at(-1)
  const images = items.filter(generation)
  const reply = replyFor(turn)
  const final = turn.status === 'completed' && reply?.text
  const changes = !running && turn.changes?.length ? h(FileChanges, { turn }) : null
  const tools = items.filter(item => item.type === 'activity' && !generation(item) && !item.tool?.browser)
  const count = tools.length
  // Keep the standalone skill read and commentary visible on image replies.
  const grouped = final && count > 0 && !(images.length && count === 1 && describeActivity(tools[0]).imageSkill)
  const [order, setOrder] = useState(null)
  const loadOrder = grouped && !order && tools.some(item => ['command', 'read', 'list', 'search'].includes(item.action?.type))
  const visit = actions?.visit
  const workspace = task?.workspace
  const resources = workspace && !workspace.cleaned ? { ...actions, cwd: workspace.path } : actions
  useEffect(() => {
    if (!expanded || !loadOrder || visit?.aborted) return
    const controller = new AbortController()
    const cancel = () => controller.abort()
    visit?.addEventListener('abort', cancel)
    // Resolve the order before mounting any disclosures. A slow or absent
    // provider must never reorder an already open list under the pointer.
    // Allow for starting the local Codex process on the first visit.
    const timer = setTimeout(() => { cancel(); setOrder(new Map()) }, 4000)
    api('/chats/' + encodeURIComponent(turn.chat) + '/activity-order', { turn: turn.id }, controller.signal)
      .catch(() => []).then(entries => {
        clearTimeout(timer)
        if (!controller.signal.aborted) setOrder(new Map(entries.map((entry, index) => [entry.id, { ...entry, index }])))
      })
    return () => {
      clearTimeout(timer)
      visit?.removeEventListener('abort', cancel)
      cancel()
    }
  }, [expanded, loadOrder, turn.chat, turn.id, visit])
  const total = t('已执行 ') + count + t(' 项操作')
  const reportBrowser = running && !pending && !!last?.tool?.browser
  const browserLive = useBrowserLive(resources?.browserAgent, reportBrowser && browser.current)
  const owner = running && statusOwner(pending && tools.find(item => item.id === pending.itemId) || last, pending)
  const status = turn.input.to ? t('正在发送') : pending ? (pending.questions ? t('等待你的回答') : t('等待批准'))
    : reply === last && reply?.phase === 'final_answer' ? t('正在回复') : turn.activityTitle || t('正在思考')
  function message(item, outputs) {
    const live = running && turn.live && item === last && !pending && !item?.questions?.length
    return h('div', { key: outputs ? 'image-reply' : item.id, className: 'ag-message',
      'data-sent-at': item === reply ? item?.sentAt ?? lastMessageAt : undefined },
      item?.text && h(RichText, { text: item.text, onFrame: live ? followTail : undefined }),
      outputs,
      final && item === reply && changes,
      (final || (outputs && turn.status === 'completed' && images.some(image => image.status === 'completed'))) &&
        item === reply && h(ReplyActions, { turn: turn.id, latest, text: item?.text, time: item?.sentAt ?? lastMessageAt, actions }))
  }
  function render(item) {
    if (item.type === 'user') return h(UserMessage, { key: item.id, message: item, images: turn.input.followupImages?.[item.id] })
    if (item.type === 'card') {
      const View = cardView(item.card.kind)
      return View ? h(View, { key: item.id, card: item.card, readOnly: connected === false })
        : h('small', { className: 'ag-card', key: item.id }, item.text + t(' · 服务不可用'))
    }
    if (!item.text) return null
    if (item.type === 'plan') return h('div', { key: item.id, className: 'ag-plan' }, item.text)
    return message(item)
  }
  // Keep the same grid around live work until it finishes closing. User
  // messages, generated images, cards and the reply stay outside those grids.
  const rows = []
  let start = 0
  for (let i = 0; i <= items.length; i++) {
    const item = items[i]
    if (item && !item.tool?.browser && item.type !== 'card' && item.type !== 'user' && item !== reply) continue
    if (start < i) {
      const first = start, end = i
      // A click during the automatic close must start a fresh track at zero.
      // Replacing a shrinking summary with hundreds of rows would multiply
      // its current height by the size of the new content in one frame.
      const id = items[first].id
      if (grouped) rows.push(h(Reveal, { key: 'history-' + id, open: expanded && !loadOrder }, () =>
        h('div', { className: 'ag-process' }, groupActivities(turn, recordedWork(items.slice(first, end), order), render, { history: true }))))
      if (!grouped || startedLive) rows.push(h(Reveal, { key: 'work-' + id, live: !grouped, open: !grouped }, () =>
        h('div', { className: 'ag-live-work' }, groupActivities(turn, items.slice(first, end), render,
          { owner, pending }))))
    }
    if (item?.tool?.browser) {
      const group = browser.groups.get(item)
      const active = running && browser.current === group
      rows.push(h(BrowserActivity, { key: item.id, group, active, report: active && reportBrowser }))
    } else if (item && !(images.length && item === reply)) rows.push(render(item))
    start = i + 1
  }
  // Image events can precede more commentary and the answer. Keep their
  // keyed previews mounted in the answer slot as its text streams in.
  if (images.length) rows.push(message(reply, h(GeneratedImages, { items: images, turn, followTail })))
  return h('article', { className: images.length ? 'ag-image-turn' : undefined, 'data-sent-at': sentAt },
    task && h(Origin, { shell, task }),
    turn.input.source && h('small', { className: 'ag-origin' }, t('来自') + turn.input.source),
    turn.input.localOnly && h('small', { className: 'ag-origin' }, t('本轮回复仅在 Flowx 显示')),
    turn.input.to && h('small', { className: 'ag-origin' }, t('直发') + turn.input.to),
    turn.status === 'queued' && h('small', { className: 'ag-origin' }, t('正在排队，等待项目空闲')),
    h(UserMessage, { message: turn.input, images: turn.input.images,
      sentAt, edit: edit && (() => edit(turn.id)), editor }),
    grouped && button(t('查看工作过程'), () => toggle(!expanded),
      [h('span', { className: expanded && loadOrder ? 'ag-shimmer' : undefined }, Number.isFinite(turn.durationMs) ? elapsed(turn.durationMs) : total), icon('down', 13)],
      { className: startedLive ? 'ag-steps ag-settle' : 'ag-steps', 'data-tooltip': total, 'aria-expanded': expanded, 'aria-busy': expanded && loadOrder }),
    h(ResourceContext.Provider, { value: resources }, rows, !final && changes),
    running && !owner && !browserLive && (pending || !images.some(item => item.status === 'inProgress')) &&
    h('div', { className: 'ag-working', role: 'status' },
      h('span', { className: pending ? undefined : 'ag-shimmer' }, status)),
    turn.status === 'interrupted' && (!turn.input.imported || turn.input.stoppedAt != null || turn.durationMs != null) &&
      h('small', { className: 'ag-stopped' }, t('已停止')),
    turn.error && h('div', { className: 'ag-error' }, turn.error,
      turn.input.to && connected && button(t('填回输入框'), () => restoreText(turn.input.text), undefined, {
        disabled: !restoreText, 'data-tooltip': restoreText ? undefined : t('请先清空草稿和附件'),
      })))
})

const timestamp = t.formatter(Intl.DateTimeFormat, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const WorkflowMessage = memo(function WorkflowMessage({ language, message, shell }) {
  const { id, chat, created, runs, text, filename, imageCount, status, attachmentError } = message
  const received = message.direction === 'received'
  const Preview = useContext(PreviewContext)
  const images = useMemo(() => previewImages(chat, 'workflow-image', { message: id }, t('工作流图片'), imageCount),
    [chat, id, imageCount, language])
  return h('article', { className: 'ag-workflow-message' + (received ? ' received' : ''), 'data-sent-at': created },
    h('div', { className: 'ag-origin' },
      message.channel && h('span', null, message.channel),
      runs.map(run => {
        const name = run.workflowTitle || run.definitionId
        return button(t('查看「') + name + t('」的运行记录'), () => openRun(shell, run), [
          icon('workflow', 14), h('span', null, (received ? t('工作流收到 · ') : t('工作流发送 · ')) + name), icon('right', 12),
        ], { key: run.runId })
      }),
      h('time', { dateTime: new Date(created).toISOString() }, timestamp.format(created))),
    h('div', { className: received ? 'ag-user' : 'ag-literal' },
      images.length > 0 && (Preview ? h(Preview, { images }) : h('small', null, t('[图片]'))),
      filename && h('div', { className: 'ag-workflow-file' }, icon('clip', 15), filename),
      text, status && h('small', null, status === 'deleted' ? t('消息已删除') : t('已编辑')),
      attachmentError && h('small', null, attachmentError)))
})

// A project chat starts with its first prompt and ends with its last message.
// Never reuse those times for intermediate turns or channel traffic.
function useChatTimes(first, latest, connected) {
  const [times, setTimes] = useState(() => new Map())
  const chat = first?.chat
  const opening = first && first.input.sentAt == null && !first.task && !times.has('input-' + first.id) ? first.id : null
  const reply = replyFor(latest)
  const closing = latest?.status === 'completed' && reply?.type === 'message' && !reply.questions?.length && reply.sentAt == null &&
    !times.has('reply-' + latest.id) ? latest.id : null
  useEffect(() => {
    if (!chat || connected != null || (!opening && !closing)) return
    let active = true
    api('/chats/' + encodeURIComponent(chat) + '/summary').then(({ startedAt, lastMessageAt }) => {
      // The current reply can become a historical one while the chat stays open.
      if (active) setTimes(previous => {
        const next = new Map(previous)
        if (opening) next.set('input-' + opening, startedAt)
        if (closing) next.set('reply-' + closing, lastMessageAt)
        return next
      })
    }).catch(() => {}) // Timing metadata must not block the transcript.
    return () => { active = false }
  }, [chat, connected, opening, closing])
  return times
}

// The list can receive the final status before the transcript. A cached or
// background view must not acknowledge a result the user hasn't seen.
function useReadReceipt(list, turns, unreadTurn, setReadTurn, visit) {
  const result = unreadTurn && turns.findLast(t => t.id === unreadTurn && ['completed', 'failed', 'interrupted'].includes(t.status))
  const chat = result?.chat
  useLayoutEffect(() => {
    if (!chat || visit.aborted) return
    const el = list.current
    let pending = false
    function check() {
      if (pending || visit.aborted || !el.isConnected || document.hidden || !document.hasFocus()) return
      if (el.scrollHeight - el.clientHeight - el.scrollTop > 24) return
      pending = true
      setReadTurn(unreadTurn)
      api('/chats/' + encodeURIComponent(chat) + '/read', { turn: unreadTurn }).then(stop, () => {
        // Restore the dot and retry on the next visit to the latest message.
        pending = false
        setReadTurn(current => current === unreadTurn ? null : current)
      })
    }
    function stop() {
      el.removeEventListener('scroll', check)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      visit.removeEventListener('abort', stop)
    }
    el.addEventListener('scroll', check)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    visit.addEventListener('abort', stop)
    check()
    return stop
  }, [chat, unreadTurn, setReadTurn, visit])
}

// A disclosure can grow over many frames, then grow again when its data arrives.
// Keep the last measured position so a resize can't be mistaken for a scroll.
function useMessageScroll(list, editing) {
  const position = useRef({ top: 0, gap: 0, following: true })
  const [showLatest, setShowLatest] = useState(false)
  const follow = useCallback(value => { position.current.following = value }, [])
  const followTail = useCallback(() => {
    const el = list.current
    if (!el?.isConnected) return
    if (el.closest('[hidden]')) return
    const last = position.current
    const { scrollTop: top, scrollHeight: height, clientHeight } = el
    const gap = height - clientHeight - top
    if (gap <= 0) last.following = true
    else if (top !== last.top) {
      // A user scroll can precede its scroll event, even mid-transition.
      last.following = gap < 1 || (top > last.top && gap <= 24)
    } else if (last.following && !editing && gap > last.gap) {
      el.scrollTop = height
    }
    last.top = el.scrollTop
    last.gap = Math.max(0, height - clientHeight - last.top)
    setShowLatest(last.gap > 112)
  }, [list, editing])
  useLayoutEffect(() => {
    if (!window.ResizeObserver) return
    const observer = new window.ResizeObserver(followTail)
    observer.observe(list.current)
    observer.observe(list.current.firstElementChild)
    return () => observer.disconnect()
  }, [list, followTail])
  return { follow, followTail, showLatest }
}

// WebKit can clamp scrollTop as the composer shrinks or disappears, before
// the request or lock panel is inserted. Restore it before checking receipts.
class MessageViewport extends Component {
  getSnapshotBeforeUpdate(previous) {
    const regroup = previous.groups !== this.props.groups
    // Several layout changes can occur before ResizeObserver runs. Capture
    // whether the user was following the tail before the first resize.
    if (!regroup && previous.locked === this.props.locked && previous.request === this.props.request &&
      previous.attachmentCount === this.props.attachmentCount && previous.layout === this.props.layout) return null
    const el = this.props.list.current
    const { scrollTop, scrollHeight, clientHeight } = el
    if (!clientHeight) return null
    const bottom = scrollHeight - clientHeight - scrollTop <= 1
    // A late chat summary can insert the first divider above the reader.
    const first = regroup && !bottom && firstVisibleRow(el)
    const anchor = first && first.classList.contains('ag-earlier') ? first.nextElementSibling : first
    return { top: scrollTop, bottom, anchor, offset: anchor && anchor.offsetTop }
  }
  componentDidUpdate(previous, state, snapshot) {
    if (!snapshot) return
    const el = this.props.list.current
    const { bottom, top, anchor, offset } = snapshot
    el.scrollTop = bottom ? el.scrollHeight : top + (anchor?.isConnected ? anchor.offsetTop - offset : 0)
  }
  render() {
    const { list, onScroll, children } = this.props
    return h('div', { className: 'ag-messages fx-scroll', ref: list, onScroll }, h('div', null, children))
  }
}

export const Messages = memo(function Messages({ language, turns: history, earlier, editMessage, workflowMessages, dispatches, chats, pending, questionId, shell, conversations, tasks, target,
  connected, restoreText, cardView, attachmentCount, actions, storage, unreadTurn, setReadTurn, locked, scrollDate = true,
  floating, minimized, hasText, welcome }) {
  const list = useRef(null)
  useResourceHints(list, actions?.visit)
  const visited = useRef(null)
  const turns = useMemo(() => history.map((turn, i) => transcriptTurn(turn,
    i === history.length - 1 ? questionId : undefined, !!history[i + 1]?.input.responses?.length)), [history, questionId])
  const latest = turns.at(-1)
  const times = useChatTimes(turns[0], latest, connected)
  const first = turns[0]
  const reports = useMemo(() => {
    const grouped = new Map()
    for (const row of dispatches ?? []) {
      if (row.goal && row.finished && !row.request) continue
      const anchor = row.request || row.status === 'stalled' || row.finished === 0
        ? latest?.id ?? null : row.afterTurn
      if (!grouped.has(anchor)) grouped.set(anchor, [])
      grouped.get(anchor).push(row)
    }
    for (const rows of grouped.values()) rows.sort((a, b) => a.updated - b.updated)
    return grouped
  }, [dispatches, latest?.id])
  const visible = useMemo(() => dispatches?.length && new Map(chats?.map(c => [c.id, c])), [chats, dispatches?.length])
  const now = useGroupClock(workflowMessages?.[0]?.afterTurn === null ? workflowMessages[0].created :
    first?.input.sentAt ?? first?.task?.created ?? times.get('input-' + first?.id))
  const running = ['running', 'queued'].includes(latest?.status)
  const [editing, setEditing] = useState(null)
  const beginEdit = useCallback(id => setEditing({ id, after: latest?.id }), [latest?.id])
  const editingIndex = editing ? turns.findIndex(turn => turn.id === editing.id) : -1
  const lastTask = turns.findLastIndex(turn => turn.task || turn.runId)
  const { follow, followTail, showLatest } = useMessageScroll(list, editingIndex >= 0)
  const layout = !floating ? 'main' : minimized ? 'minimized' : hasText || attachmentCount ? 'expanded' : 'compact'
  useLayoutEffect(() => {
    if (target && target !== visited.current && turns.length) {
      const index = turns.findIndex(t => t.id === target.turn)
      if (index >= 0) visited.current = target
      if (index >= 0 && (target.detail || index < turns.length - 1)) {
        follow(false)
        list.current.querySelectorAll(':scope > div > article:not(.ag-workflow-message)')[index]?.scrollIntoView?.({ block: 'start' })
        return
      }
    }
    followTail()
  }, [target, turns, workflowMessages, reports, follow, pending, attachmentCount, layout, locked, followTail])
  useReadReceipt(list, turns, minimized ? undefined : unreadTurn, setReadTurn, actions?.visit)
  const rows = [], groups = []
  let previous
  function separate(id, sentAt, outgoing) {
    if (startsGroup(sentAt, previous, !rows.length, now, outgoing)) {
      groups.push(id)
      rows.push(h(TimeSeparator, { key: 'time-' + id, language, sentAt, now }))
    }
  }
  let next = 0
  function appendMessages(afterTurn) {
    while (workflowMessages?.[next]?.afterTurn === afterTurn) {
      const message = workflowMessages[next++]
      separate('workflow-' + message.id, message.created, message.direction === 'sent')
      previous = message.created
      rows.push(h(WorkflowMessage, { key: 'workflow-' + message.id, language, message, shell }))
    }
    for (const report of reports.get(afterTurn) ?? []) {
      groups.push('dispatch-' + report.turn + '-' + report.updated + '-' + report.delivery + '-' + report.request?.id)
      rows.push(h(Dispatch, { key: report.turn, language, compact: true, report, shell, conversations, visit: actions?.visit, fail: actions?.fail, visible: visible?.get(report.target) }))
      previous = report.updated
    }
  }
  appendMessages(null)
  for (const [index, turn] of turns.entries()) {
    const editable = !running && index > lastTask && editMessage
    const editor = editingIndex === index ? {
      cancel: () => setEditing(null),
      newer: editing.after !== latest.id,
      send: editable && (async text => {
        await editMessage({ turn: turn.id, after: latest.id, text })
        setEditing(current => current === editing ? null : current)
      }),
    } : null
    const task = tasks?.find(task => task.turn === turn.id) || turn.task
    const sentAt = turn.input.sentAt ?? task?.created ?? times.get('input-' + turn.id)
    const lastMessageAt = times.get('reply-' + turn.id)
    separate(turn.id, sentAt)
    const tail = turn.items.findLast(item => item.type === 'message' || item.type === 'user')
    previous = tail ? tail.sentAt ?? lastMessageAt : sentAt
    rows.push(h(Message, { key: turn.id, language, turn, latest: turn === latest,
      pending: turn === latest && !pending?.async ? pending : null,
      shell, connected, restoreText, cardView, actions,
      sentAt, lastMessageAt,
      edit: editable && editingIndex < 0 ? beginEdit : undefined, editor,
      followTail: turn.status === 'running' || turn.items.some(generation) ? followTail : undefined,
      task }))
    appendMessages(turn.id)
  }
  if (earlier) rows.unshift(button(t('查看更早消息'), earlier.load, undefined,
    { key: 'earlier', disabled: earlier.loading, className: 'ag-earlier' }))
  const groupKeys = (first?.id ?? '') + '\0' + groups.join('\0')
  return h('div', { className: 'ag-thread', inert: minimized },
    h(MessageViewport, { list, onScroll: followTail, groups: groupKeys, attachmentCount, layout, locked: !!locked, request: pending?.id ?? pending?.itemId }, rows.length ? rows : welcome),
    scrollDate && h(ScrollDate, { list, visit: actions?.visit, groups: groupKeys }),
    h(MessageRail, { list, turns, follow, storage, visit: actions?.visit }),
    button(t('回到最新消息'), () => {
      list.current.scrollTop = list.current.scrollHeight
      followTail()
    }, running
      ? h('svg', { width: 20, height: 12, fill: 'currentColor', 'aria-hidden': true },
        [2, 10, 18].map(cx => h('circle', { key: cx, cx, cy: 6, r: 2 })))
      : icon('bottom', 19), { className: 'ag-latest', inert: !showLatest }))
})
