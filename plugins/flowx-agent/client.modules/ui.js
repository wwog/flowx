import { t } from './locale.js'
import { apiRequest, openEvents } from '@flowx/client-modules/ui'
import { dropdown } from '@flowx/client-modules/dropdown'
import { copyModal } from '@flowx/client-modules/modal'
import { createContext, createElement as h, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useCallback, useRef, useState } from 'react'

export const PreviewContext = createContext(null)

export function Dropdown({ label, options, value, onChange }) {
  const host = useRef(null)
  useLayoutEffect(() => {
    const control = dropdown({ label, className: '' })
    host.current.append(control)
    return () => control.remove()
  }, [label])
  useLayoutEffect(() => {
    const control = host.current.firstChild
    control.setOptions(options, value)
    control.onchange = () => onChange(control.value)
  })
  return h('div', { ref: host })
}

export function defaultPersonalHome(channels) {
  return channels.find(c => c.connected && c.provider === 'codex') ?? channels.find(c => c.connected) ?? channels[0]
}

export function api(path = '', data, signal) {
  return apiRequest('/agent' + path, data === undefined ? { cache: 'no-store', signal } : {
    method: 'POST', signal, headers: { 'x-flowx-agent': '1' }, body: data,
  })
}

// A late recognition result belongs only to the field that started it.
export function useDictation(visit, append, fail, field) {
  const speech = useRef(null)
  const [recording, record] = useState(false)
  useLayoutEffect(() => {
    function stop() {
      if (!speech.current) return
      speech.current.onresult = speech.current.onend = null
      speech.current.onerror = null
      speech.current.abort()
      speech.current = null
      record(false)
    }
    visit.addEventListener('abort', stop, { once: true })
    return () => { visit.removeEventListener('abort', stop); stop() }
  }, [visit, field])
  function dictate() {
    if (speech.current) return speech.current.stop()
    const Dictation = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Dictation) return fail(t('此浏览器不支持语音输入，可使用系统听写。'))
    const session = new Dictation()
    session.lang = t.tag
    session.onresult = event => append(event.results[0][0].transcript)
    session.onend = () => { speech.current = null; record(false) }
    session.onerror = () => fail(t('无法使用听写，请检查浏览器麦克风权限。'))
    session.start()
    speech.current = session
    record(true)
  }
  return { recording, dictate }
}

// One submission per form. Lock synchronously, including a second submit before React renders.
export function useAction() {
  const pending = useRef(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState()
  async function execute(action) {
    if (pending.current) return
    pending.current = true
    wait(true)
    fail('')
    try { await action() }
    finally {
      pending.current = false
      wait(false)
    }
  }
  // Inline editors display the error themselves and keep the draft open on failure.
  const run = action => execute(action).catch(e => fail(e.message))
  return { busy, error, fail, run, execute }
}

// One refresh event can reach both the main chat and an open detail tab.
// Coalesce only synchronous reads so a later event always gets a fresh snapshot.
let listing
function readList(signal) {
  if (!listing || listing.controller.signal.aborted) {
    const controller = new AbortController()
    listing = { controller, readers: 0, promise: api('', undefined, controller.signal) }
    queueMicrotask(() => { listing = undefined })
  }
  const batch = listing
  batch.readers++
  signal.addEventListener('abort', () => {
    if (!--batch.readers) batch.controller.abort()
  }, { once: true })
  return batch.promise
}

// Read-only endpoints also use POST for structured parameters. Keep the last
// result while refreshing the same resource, never across chats or projects.
export function useAgentRead(path, { body, version, visit, query = '' } = {}) {
  const [result, set] = useState({})
  const active = useRef()
  const pending = useRef()
  const snapshot = useRef()
  const key = JSON.stringify([path, body])
  const retry = useCallback(async ({ background = false, cursor } = {}) => {
    if (active.current !== retry || typeof path !== 'string' || visit?.aborted) return
    // Reconcile the first hello with the HTTP read instead of cancelling it.
    if (cursor) {
      if (pending.current?.key === key) {
        pending.current.cursor = cursor
        return
      }
      if (snapshot.current === cursor) return
    }
    if (background && pending.current?.key === key) return
    pending.current?.controller.abort()
    snapshot.current = undefined
    const controller = new AbortController()
    const request = pending.current = { key, controller, updates: new Map() }
    // An unread resource already reports loading. Avoid a redundant render
    // while the sidebar, chat history and model catalog are starting together.
    set(old => {
      if (old.key === undefined) return old
      if (background && old.key === key) return { ...old, loading: true }
      return { key, version, loading: true, data: old.key === key ? old.data : undefined }
    })
    try {
      let data = await (path === '' && body === undefined ? readList(controller.signal) : api(path + query, body, controller.signal))
      if (controller.signal.aborted) return
      if (request.cursor && request.cursor !== data.cursor) return retry()
      snapshot.current = data?.cursor
      for (const apply of request.updates.values()) data = apply(data, false)
      set({ key, version, data })
    } catch (error) {
      if (!controller.signal.aborted) set(old => ({ ...old, key, version, loading: false, error: error.message, failures: (old.failures ?? 0) + 1 }))
    } finally {
      if (request === pending.current) pending.current = null
    }
  }, [key, version, visit, query])
  useEffect(() => {
    active.current = retry
    void retry()
    const cancel = () => pending.current?.controller.abort()
    visit?.addEventListener('abort', cancel)
    return () => {
      active.current = null
      visit?.removeEventListener('abort', cancel)
      cancel()
    }
  }, [retry])
  // A snapshot may lag the stream. Replay only the last update per record over it.
  function update(id, apply) {
    if (pending.current?.key === key) pending.current.updates.set(id, apply)
    set(old => old.key === key && old.data ? { ...old, data: apply(old.data, true) } : old)
  }
  const current = result.key === key && result.version === version
  return {
    data: result.key === key ? result.data : undefined, error: current && result.error, retry, update,
    loading: typeof path === 'string' && (!current || result.loading), failures: current ? result.failures ?? 0 : 0,
  }
}

// The main conversation and the visible resource tab use one EventSource and
// one offline retry timer. Later subscribers already start their own HTTP read.
let stream
function agentStream() {
  const events = openEvents('/api/agent/events', window.EventSource)
  const listeners = new Set()
  let timer, connected = false
  function poll() {
    timer ??= setInterval(() => {
      for (const listener of listeners) listener.sync()
    }, 2500)
    if (events) for (const listener of listeners) listener.disconnect(true)
  }
  if (events) {
    events.addEventListener('hello', event => {
      const initial = !connected && !timer
      connected = true
      clearInterval(timer)
      timer = undefined
      for (const listener of listeners) {
        listener.disconnect(false)
        listener.sync(event, initial)
      }
    })
    events.addEventListener('refresh', event => {
      for (const listener of listeners) listener.sync(event)
    })
    for (const type of ['turn', 'workflow-message', 'dispatch']) events.addEventListener(type, event => {
      for (const listener of listeners) listener.update(event)
    })
    events.onerror = poll
  } else poll()
  return listener => {
    listeners.add(listener)
    listener.disconnect(!!events && !!timer)
    return () => {
      if (!listeners.delete(listener) || listeners.size) return
      clearInterval(timer)
      if (events) { events.onerror = null; events.close() }
      stream = undefined
    }
  }
}

export function useAgentEvents(refresh, onMessage, visit) {
  const [offline, disconnect] = useState(false)
  const sync = useEffectEvent(refresh)
  const update = useEffectEvent(event => onMessage?.(event))
  useEffect(() => {
    if (visit?.aborted) return
    const unsubscribe = (stream ??= agentStream())({ sync, update, disconnect })
    visit?.addEventListener('abort', unsubscribe, { once: true })
    return () => { visit?.removeEventListener('abort', unsubscribe); unsubscribe() }
  }, [visit])
  return offline
}

export function previewImage(chat, resource, fields, alt, index = 0) {
  return {
    alt,
    async load(signal) {
      const response = await fetch('/api/agent/chats/' + encodeURIComponent(chat) + '/' + resource, {
        method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-flowx-agent': '1' },
        body: JSON.stringify({ ...fields, index }),
      })
      if (!response.ok) throw Error(t('图片读取失败'))
      return response.blob()
    },
  }
}

export function previewImages(chat, resource, fields, label, count) {
  return Array.from({ length: count }, (_, index) =>
    previewImage(chat, resource, fields, label + ' ' + (index + 1), index))
}

const paths = {
  plugin: 'M12 5H9a3 3 0 1 0-6 0v5h3a2.5 2.5 0 0 1 0 5H3v5h6v-2a2.5 2.5 0 0 1 5 0v2h5v-6h1a2.5 2.5 0 0 0 0-5h-1V5h-7',
  extend: 'm4 21-1-1a1.4 1.4 0 0 1 0-2L16 5l3 3L6 21a1.4 1.4 0 0 1-2 0Zm8-12 3 3M6 2v6M3 5h6m9 9v6m-3-3h6M21 1v4m-2-2h4',
  app: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 9h18M9 9v11',
  lock: 'M6.5 10h11a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM8 10V7a4 4 0 0 1 8 0v3m-4 5v1',
  unlock: 'M6.5 10h11a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM8 10V7a4 4 0 0 1 8 0m-4 8v1',
  image: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm-3 12 4-4a2 2 0 0 1 3 0l3 3 2-2a2 2 0 0 1 3 0l3 3M17 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z',
  imageFile: 'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm-3 12 2-2a3 3 0 0 1 4 0l6 6M17 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  document: 'M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM13 2v6h6M8 12h7m-7 4h5',
  video: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM10 8.5v7l5-3.5Z',
  warning: 'M10.3 4.3a2 2 0 0 1 3.4 0l8.1 14a2 2 0 0 1-1.7 3H3.9a2 2 0 0 1-1.7-3ZM12 9v4.5m0 3.5v.1',
  changes: 'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM9 10h6m-3-3v6m-3 4h6',
  undo: 'M9 3 3 9l6 6M3 9h11a6 6 0 0 1 0 12h-4',
  redo: 'm15 3 6 6-6 6m6-6H10a6 6 0 0 0 0 12h4',
  reset: 'M3 4v6h6M3.8 9A9 9 0 1 1 4 16',
  bolt: 'M14.2 2.7a1 1 0 0 0-1.8-.7L4 13a1 1 0 0 0 .8 1.6h5.5l-.6 6.5a1 1 0 0 0 1.8.7L20 11a1 1 0 0 0-.8-1.6h-5.6Z',
  right: 'm9 5 7 7-7 7', left: 'm15 5-7 7 7 7',
  down: 'm5 9 7 7 7-7', bottom: 'M12 4v16m-7-7 7 7 7-7',
  integration: 'M10 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM21 17a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM14 7a3.5 3.5 0 1 1 7 0 3.5 3.5 0 1 1-7 0ZM10 17a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM9.2 14.6l5.6-5.2',
  terminal: 'M7 3.5h10q3.5 0 3.5 3.5v10q0 3.5-3.5 3.5H7q-3.5 0-3.5-3.5V7Q3.5 3.5 7 3.5ZM8 9.5l2.5 2.5L8 14.5m5 0h3.5',
  laptop: 'M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10M4 16h16l2 3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z',
  desktop: 'M6 4h12q3.5 0 3.5 3.5v6Q21.5 17 18 17H6q-3.5 0-3.5-3.5v-6Q2.5 4 6 4ZM12 17v3M8.5 20h7',
  popOut: 'M11 4H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-5M15 4h6v6m-9 3 9-9',
  browser: 'M11 19.5H6q-3 0-3-3v-9q0-3 3-3h12q3 0 3 3V12M3 9h18M13 12.5l2.7 8.3 1.7-3.4 3.5-1.6Z',
  knowledge: 'M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM9 16a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM5 11l2-4m10 0 2 4m-9 8h4',
  agents: 'M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2.5 20a6.5 5.5 0 0 1 13 0M16 5a3.5 3.5 0 0 1 0 7m1 3q4.5.5 4.5 5',
  compact: 'M4 12h16M12 2v6m-3-3 3 3 3-3m-3 17v-6m-3 3 3-3 3 3',
  signal: 'M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8 16a6 6 0 0 1 8 0M12 19h.1',
  tasks: 'M9 5h12M9 12h12M9 19h12M2 5l1.5 1.5L6 3.5M2 12l1.5 1.5L6 10.5M2 19l1.5 1.5L6 17.5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  settings: 'M4 7h3m5 0h8M4 17h8m5 0h3M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  book: 'M6 6H4.5Q3 6 3 7.5v10Q3 19 4.5 19c3 0 5.5.5 7.5 2 2-1.5 4.5-2 7.5-2Q21 19 21 17.5v-10Q21 6 19.5 6C16 6 14 7 12 9v12c-1-2.6-3.3-4.3-6-5V3c2.6.6 5 2.7 6 6',
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-18 0h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z',
  tool: 'M16.5 3.6a6.4 6.4 0 0 0-7.8 8.1l-5 5a2.5 2.5 0 0 0 3.6 3.6l5-5a6.4 6.4 0 0 0 8.1-7.8l-3 3-3-.9-.9-3Z',
  shield: 'M12 2c3 2 5 3 9 4v6c0 4-4 8-9 10-5-2-9-6-9-10V6c4-1 6-2 9-4Zm0 6v5m0 3v.1',
  folder: 'M3 18V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18',
  workflow: 'M3 3h7v6H3zM14 15h7v6h-7zM6.5 9v6a3 3 0 0 0 3 3H14',
  pin: 'M5 3h14M12 21V7m-6 6 6-6 6 6',
  bookmark: 'M4.5 7a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4v11.5a2 2 0 0 1-3 1.75L13 18.2a2 2 0 0 0-2 0l-3.5 2.05a2 2 0 0 1-3-1.75Z',
  unpin: 'M5 21h14M12 3v14m-6-6 6 6 6-6',
  rename: 'm15 5 4 4M4 20l4-1L21 6a2.8 2.8 0 0 0-4-4L4 15l-1 5Z',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  open: 'M3 17V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2v1M3 18l3-7h16l-3 7a3 3 0 0 1-3 2H5a2 2 0 0 1-2-2Z',
  new: 'M11 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-5M9 15l1-4 8-8a2.1 2.1 0 0 1 3 3l-8 8-4 1Z',
  star: 'M12 2.8l2.88 5.84 6.45.94-4.67 4.55 1.1 6.42-5.76-3.03-5.76 3.03 1.1-6.42-4.67-4.55 6.45-.94z',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  minus: 'M5 12h14', plus: 'M12 4v16M4 12h16', close: 'M6 6l12 12M6 18 18 6',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  speaker: 'M3 9q0-2 2-2h2l5-4q1-.5 1 1v16q0 1.5-1 1l-5-4H5q-2 0-2-2ZM16.5 8.5a6 6 0 0 1 0 7M20 6a10 10 0 0 1 0 12',
  branch: 'M6 3v11a5 5 0 0 0 5 5h9m-4-4 4 4-4 4M6 8h8a4 4 0 0 0 4-4V2',
  question: 'M21 11.5a9 9 0 0 1-9 9c-1.6 0-3-.3-4.3-1L3 21l1.5-4.7A9 9 0 1 1 21 11.5ZM9.5 9a2.5 2.5 0 1 1 3.6 2.3Q12 11.9 12 13m0 3v.2',
  tune: 'M3 7h10m5 0h3M3 17h3m5 0h10M18 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  mic: 'M8 6a4 4 0 1 1 8 0v5a4 4 0 1 1-8 0V6ZM4 11a8 8 0 0 0 16 0m-8 8v3',
  chat: 'M21 11a9 8 0 0 1-9 8c-1.2 0-2.4-.2-3.5-.6L3 21l1.7-5.2A8 8 0 0 1 3 11a9 8 0 0 1 18 0ZM8 11h.1m4 0h.1m4 0h.1',
  send: 'M12 20V4m-7 7 7-7 7 7', stop: 'M7 7h10v10H7z',
  menu: 'M4 6h16M4 12h16M4 18h16', check: 'M4 12l5 5L20 6',
  clip: 'M20 12 11 21A6 6 0 0 1 3 13L13 3a4 4 0 0 1 6 6L9 19a2 2 0 0 1-3-3l9-9',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM3 16V5a2 2 0 0 1 2-2h11',
  expand: 'M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7',
}

export function icon(name, size = 17, motion) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: name === 'stop' ? 'currentColor' : 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true, className: motion ? 'ag-motion' : undefined }, h('path', { d: paths[name] }), motion)
}

export function button(title, onClick, content, props = {}) {
  const children = Array.isArray(content) ? content : [content ?? title]
  // Keep the words on the button available to voice control, including
  // selected project/model names wrapped in spans. Icons use the action alone.
  const visible = children.map(child => typeof child === 'string' ? child
    : child?.props?.['aria-hidden'] ? null : child?.props?.children)
    .filter(text => typeof text === 'string').join(' ')
  const label = visible && !title.includes(visible) ? visible + '，' + title : title
  return h('button', {
    type: 'button', 'aria-label': label, 'data-tooltip': content == null ? undefined : title, onClick, ...props,
  }, ...children)
}

export function ActionMenu({ target, label, dismiss, children }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const node = ref.current
    const { x, y, above, trigger } = target
    const left = Math.max(8, x + node.offsetWidth + 8 <= window.innerWidth ? x : x - node.offsetWidth)
    const top = Math.max(8, y + node.offsetHeight + 8 <= window.innerHeight ? y : (above ?? y) - node.offsetHeight)
    node.style.left = left + 'px'
    node.style.top = top + 'px'
    node.style.transformOrigin = (x - left) + 'px ' + (y - top) + 'px'
    const first = node.querySelector('button:enabled') ?? node
    first.focus({ preventScroll: true })
    const outside = e => {
      if (above != null && trigger.contains(e.target)) e.preventDefault()
      else if (!node.contains(e.target)) dismiss(null)
    }
    const close = () => dismiss(null)
    const controller = new window.AbortController()
    const { signal } = controller
    document.addEventListener('pointerdown', outside, { capture: true, signal })
    const feed = trigger.closest('.ag-messages')
    feed?.addEventListener('scroll', close, { signal })
    window.addEventListener('blur', close, { signal })
    window.addEventListener('resize', close, { signal })
    return () => controller.abort()
  }, [target, dismiss])
  return h('div', { className: 'ag-popup ag-chat-menu', role: 'menu', tabIndex: -1, 'aria-label': label, ref,
    onBlur(e) { if (!e.currentTarget.contains(e.relatedTarget)) dismiss(null) },
    onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        dismiss(null)
        target.trigger.focus({ preventScroll: true })
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        const items = [...e.currentTarget.querySelectorAll('button:enabled')]
        if (!items.length) return
        const next = items.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
        const index = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (next + items.length) % items.length
        items[index].focus({ preventScroll: true })
      }
    },
  },
  children)
}

export function Menu({ title, trigger, triggerRef, children, className = '', closeOnSelect = true, disabled }) {
  const [open, toggle] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = e => {
      if (e.key === 'Escape' || (e.type === 'pointerdown' && !ref.current?.contains(e.target))) toggle(false)
      if (e.key === 'Escape' && ref.current?.contains(document.activeElement)) ref.current.firstChild.focus()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return h('div', { className: 'ag-menu ' + className, ref },
    button(title, () => toggle(!open), trigger, { ref: triggerRef, 'aria-expanded': open, disabled }),
    open && h('div', { className: 'ag-popup', onClick: e => { if (closeOnSelect && e.target.closest('button')) toggle(false) } }, children))
}

const clock = { hour: '2-digit', minute: '2-digit' }
const today = t.formatter(Intl.DateTimeFormat, clock)
const week = t.formatter(Intl.DateTimeFormat, { ...clock, weekday: 'long' })
const date = t.formatter(Intl.DateTimeFormat, { ...clock, month: 'short', day: 'numeric' })

export function sentTime(sentAt) {
  if (!Number.isFinite(sentAt)) return null
  const sent = new Date(sentAt)
  const now = new Date()
  const recent = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
  const format = sent.toDateString() === now.toDateString() ? today : sent < now && sent >= recent ? week : date
  return h('time', { dateTime: sent.toISOString() }, format.format(sent))
}

export function Copy({ text, label = t('复制'), getHtml }) {
  const [ok, set] = useState(false)
  return button(ok ? t('已复制') : label, async event => {
    const owner = event.currentTarget
    const clipboard = window.navigator.clipboard
    if (getHtml && clipboard?.write && window.ClipboardItem) {
      try {
        await clipboard.write([new window.ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([getHtml()], { type: 'text/html' }),
        })])
        return set(true)
      } catch { /* Some WebViews allow only plain text. */ }
    }
    try { await clipboard.writeText(text); set(true) }
    catch { await copyModal(owner, text) }
  }, icon(ok ? 'check' : 'copy', 15), { onBlur: () => set(false) })
}

const ParentOpen = createContext(true)

// A closing Reveal retains its children for the animation. Reset their toggles
// now so reversing the fold also opens just one level.
export function useDisclosure(initial = false) {
  const parentOpen = useContext(ParentOpen)
  const [open, setOpen] = useState(initial)
  if (!parentOpen && open) setOpen(false)
  return [open, setOpen]
}

// Mount expensive tool output only on demand. Keep it through the closing
// transition so a second click can reverse the same grid track in place.
export function Reveal({ open, inline, preview, live, children }) {
  const [mounted, retain] = useState(!!live)
  const host = useRef(null)
  useLayoutEffect(() => {
    const el = host.current
    if (!el || live) return
    if (open) {
      // A preview keeps its first lines visible at the collapsed endpoint.
      const height = el.getBoundingClientRect().height
      if (preview && !mounted) {
        el.style.setProperty('--ag-preview', height + 'px')
        el.classList.add('measured')
      }
      el.classList.add('expanded')
      retain(true)
      return
    }
    if (!mounted) return
    el.classList.remove('expanded')
    const motion = el.getAnimations?.().find(a => a.transitionProperty === 'grid-template-rows')
    let active = true
    function finish() {
      if (!active) return
      if (preview) {
        el.style.removeProperty('--ag-preview')
        el.classList.remove('measured')
      }
      retain(false)
    }
    if (!motion) return finish()
    motion.finished.then(finish, finish)
    return () => { active = false }
  }, [open, live])
  const tag = inline ? 'span' : 'div'
  const present = !!(open || mounted || preview)
  const full = preview && mounted
  // Retaining an opening panel must not build all its rows a second time.
  const content = useMemo(() => present && (typeof children === 'function' ? children(full) : children),
    [present, full, children])
  if (!present) return null
  return h(tag, {
    ref: host, className: 'ag-reveal' + (preview ? ' preview' : live ? ' expanded' : ''), inert: !preview && !open,
  }, h(tag, null, h(ParentOpen.Provider, { value: open }, content)))
}
