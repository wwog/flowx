import { t } from './locale.js'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { api, button, icon } from './ui.js'

// Only an already linked Flowx chat can own a view. Never send native ids.
export function useProjectSession(id, visit, offline, reload, refresh) {
  const current = useRef(null)
  const [state, set] = useState({})
  useEffect(() => {
    if (!id || visit.aborted) return
    const path = '/chats/' + encodeURIComponent(id)
    const view = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const controller = new AbortController()
    const signal = controller.signal
    let pending, retry
    function sync() {
      if (signal.aborted) return
      if (pending) return pending
      clearTimeout(retry)
      set(old => ({ ...old.id === id && old, id, busy: true, error: undefined }))
      pending = api(path + '/sync', { view }, signal).then(async result => {
        if (signal.aborted) return
        if (result.added) await Promise.all([reload(), refresh()])
        if (signal.aborted) return
        set({ id, occupied: result.occupied, ready: !result.occupied, inProgress: result.inProgress })
        if (result.inProgress) retry = setTimeout(wake, 4000)
        return result
      }).catch(error => {
        if (!signal.aborted) set(old => ({ ...old, busy: false, inProgress: false, error: error.message }))
      }).finally(() => { pending = null })
      return pending
    }
    function wake() {
      if (!document.hidden) void sync()
    }
    function visible(value) {
      void api(path + '/view', { view, visible: value }).catch(() => {})
    }
    function visibility() {
      if (document.hidden) visible(false)
      else wake()
    }
    current.current = { id, sync }
    const heartbeat = setInterval(() => { if (!document.hidden) visible(true) }, 60_000)
    function stop() {
      if (signal.aborted) return
      current.current = null
      controller.abort()
      clearTimeout(retry)
      clearInterval(heartbeat)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', visibility)
      visit.removeEventListener('abort', stop)
      visible(false)
    }
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', visibility)
    visit.addEventListener('abort', stop)
    wake()
    return stop
  }, [id, visit, offline, reload, refresh])
  return { ...state.id === id && state, sync: () => current.current?.id === id && current.current?.sync() }
}

export function Occupied({ retry, branch, busy, inProgress }) {
  return h('div', { className: 'ag-compose' },
    h('div', { className: 'ag-box ag-occupied', role: 'alert' },
      icon('lock', 18),
      h('div', null, h('strong', null, t('此聊天已在其他应用中打开')),
        h('div', null, inProgress ? t('正在等待其他应用的回复，完成后会自动同步。') : t('请在其他应用中关闭此聊天，然后在这里继续。'))),
      h('div', { className: 'ag-occupied-actions' },
        button(t('重试'), retry, undefined, { disabled: busy }),
        branch && button(t('创建聊天分支'), branch, undefined, { disabled: busy }))))
}
