import { apiRequest, h } from '@flowx/client-modules/ui'
import { festivals, themeStyles } from './client.modules/themes.js'
import { mountMotion } from './client.modules/motion.js'
import { mountOrnaments } from './client.modules/ornaments.js'
import { settings } from './client.modules/settings.js'

export const inject = ['shell']

function mountScene(ctx, festival, occurrence) {
  const root = document.documentElement
  root.dataset.festival = festival.id
  const layer = h('div', { class: 'fx-fest-overlay', 'aria-hidden': 'true' })
  document.body.append(layer)
  const removeOrnaments = mountOrnaments(layer, festival.id, { desktop: !!ctx.get('desktop') })
  const motion = mountMotion(layer, festival.id)
  let disposed = false
  let observer

  // An opening screen keeps the root inert until its fade completes.
  async function welcome() {
    if (document.hidden || ctx.root.hasAttribute('inert')) return
    observer?.disconnect()
    document.removeEventListener('visibilitychange', welcome)
    if (!motion.enabled()) return
    try {
      const { play } = await apiRequest('/festivals/intro', { method: 'POST', body: occurrence })
      if (play && !disposed) motion.intro()
    } catch (error) {
      console.warn('[flowx-festivals] 首次动画不可用', error)
    }
  }
  if (occurrence) {
    if (ctx.root.hasAttribute('inert')) {
      observer = new window.MutationObserver(welcome)
      observer.observe(ctx.root, { attributeFilter: ['inert'] })
    }
    document.addEventListener('visibilitychange', welcome)
    welcome()
  }
  return {
    replay: motion.intro,
    dispose() {
      disposed = true
      observer?.disconnect()
      document.removeEventListener('visibilitychange', welcome)
      motion.dispose()
      removeOrnaments()
      layer.remove()
      delete root.dataset.festival
    },
  }
}

export function apply(ctx) {
  const listeners = new Set()
  const state = { calendar: null, enabled: true, selected: 'auto', busy: false, message: '' }
  let scene, activeKey, timer, pendingPreview
  let revision = 0
  let disposed = false

  function update() {
    for (const listener of listeners) listener(state)
  }
  function display(id, occurrence) {
    const key = id && id + '/' + (occurrence?.date ?? 'preview')
    if (key === activeKey) return
    scene?.dispose()
    activeKey = key
    const item = festivals[id]
    state.current = item ? Object.freeze({ id, name: item.name, date: item.date, greeting: item.greeting }) : undefined
    scene = id ? mountScene(ctx, state.current, occurrence) : undefined
    ctx.emit('festivals/change', state.current)
  }
  async function refresh() {
    const request = ++revision
    let delay = 60_000
    try {
      const [calendar, entries] = await Promise.all([
        apiRequest('/festivals', { cache: 'no-store' }), ctx.storage.entries(),
      ])
      if (disposed || request !== revision) return
      const { enabled, preview } = Object.fromEntries(entries)
      state.calendar = calendar
      state.enabled = enabled !== false
      state.selected = calendar.development && typeof preview === 'string' && Object.hasOwn(festivals, preview)
        ? preview : 'auto'
      const auto = state.selected === 'auto'
      const id = auto ? calendar.active?.id : state.selected
      display(state.enabled && Object.hasOwn(festivals, id) ? id : undefined, auto ? calendar.active : null)
      // The storage notification can supersede the read started by save().
      if (pendingPreview && pendingPreview === state.current?.id) scene.replay()
      pendingPreview = undefined
      state.message = ''
      delay = calendar.refreshAfterMs
    } catch (error) {
      if (disposed || request !== revision) return
      console.warn('[flowx-festivals] 读取节日设置失败', error)
      state.message = '无法读取节日设置，将在一分钟后重试。'
      pendingPreview = undefined
    }
    window.clearTimeout(timer)
    timer = window.setTimeout(refresh, delay)
    update()
  }
  async function save(key, value) {
    if (state.busy || (key === 'preview' && !state.calendar?.development)) return
    state.busy = true
    update()
    try {
      await ctx.storage.set(key, value)
      if (disposed) return
      pendingPreview = key === 'preview' && value !== 'auto' ? value : undefined
      await refresh()
    } catch {
      state.message = '保存失败，请检查主机连接后重试。'
    } finally {
      state.busy = false
      update()
    }
  }

  ctx.provide('festivals', { current: () => state.current })
  ctx.shell.registerSettings('festivals', '节日氛围', 'M4 9h16v12H4zM2 6h20v4H2zM12 6v15M12 6C4 6 5 1 8 2q2 0 4 4c8 0 7-5 4-4q-2 0-4 4', () =>
    settings({
      subscribe(listener) {
        listeners.add(listener)
        listener(state)
        return () => listeners.delete(listener)
      },
      save, replay: () => scene?.replay(),
    }))
  ctx.storage.onChange(key => {
    if (!key || key === 'preview' || key === 'enabled') refresh()
  })
  ctx.effect(() => {
    const style = h('style', {}, themeStyles)
    document.head.append(style)
    const resume = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', resume)
    refresh()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      display(undefined)
      style.remove()
    }
  })
}
