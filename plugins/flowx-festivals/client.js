import { t } from './client.modules/locale.js'
import { apiRequest, h } from '@flowx/client-modules/ui'
import { festivals, themeStyles } from './client.modules/themes.js'
import { mountMotion } from './client.modules/motion.js'
import { mountOrnaments } from './client.modules/ornaments.js'
import { settings } from './client.modules/settings.js'

export const inject = ['shell']

function mountScene(ctx, festival, intro, dismiss) {
  const root = document.documentElement
  root.dataset.festival = festival.id
  const layer = h('div', { class: 'fx-fest-overlay', 'aria-hidden': 'true' })
  document.body.append(layer)
  const removeOrnaments = mountOrnaments(layer, festival.id)
  document.querySelector('.fx-fest-pin')?.append(
    h('button', { type: 'button', class: 'fx-fest-dismiss', 'aria-label': t('关闭本次') + festival.name + t('氛围'), onclick: dismiss },
      h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' },
        h('path', { d: 'M2 2l8 8m0-8-8 8', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round' }))))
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
      const { play } = await apiRequest('/festivals/intro', { method: 'POST', body: intro })
      if (play && !disposed) motion.intro()
    } catch (error) {
      console.warn(t('[flowx-festivals] 节日开场动画不可用'), error)
    }
  }
  if (intro) {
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
  const saving = new Set()
  const state = { calendar: null, enabled: true, selected: 'auto', busy: false, message: '' }
  const desktop = ctx.get('desktop')
  const canDecorate = typeof desktop?.setDecoration === 'function'
  let scene, activeKey, timer, pendingPreview, nativeView
  let revision = 0
  let disposed = false

  function update() {
    for (const listener of listeners) listener(state)
  }
  function dismiss() {
    if (state.current) save('dismissed.' + state.current.id, state.occasion)
  }
  function closeDecoration(event) {
    if (nativeView && nativeView === event.detail && nativeView === state.current?.id) {
      save('hiddenDecoration.' + nativeView, state.occasion)
    }
  }
  function display(id, intro) {
    const item = festivals[id]
    // Window visibility can change without replacing the scene or replaying its intro.
    const view = item?.ornament != null && !state.hiddenDecoration ? id : null
    if (canDecorate && nativeView !== view) {
      nativeView = view
      desktop.setDecoration(view).catch(error => {
        if (nativeView === view) nativeView = undefined
        console.warn(t('[flowx-festivals] 窗饰不可用'), error)
      })
    }
    const key = id && id + '/' + (intro?.date ?? 'preview')
    if (key === activeKey) return
    scene?.dispose()
    activeKey = key
    state.current = item ? Object.freeze({
      id, get name() { return item.name }, get date() { return item.date }, get greeting() { return item.greeting },
    }) : undefined
    scene = id ? mountScene(ctx, state.current, intro, dismiss) : undefined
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
      const prefs = Object.fromEntries(entries)
      const startup = !state.calendar
      state.calendar = calendar
      state.enabled = prefs.enabled !== false
      state.selected = calendar.preview?.id ?? 'auto'
      const auto = state.selected === 'auto'
      const id = auto ? calendar.active?.id : state.selected
      state.occasion = id && calendar.active?.id === id ? calendar.active.date : 'preview'
      state.dismissed = state.enabled && Object.hasOwn(festivals, id) && prefs['dismissed.' + id] === state.occasion
        ? id : undefined
      state.hiddenDecoration = canDecorate && festivals[id]?.ornament != null && prefs['hiddenDecoration.' + id] === state.occasion
        ? id : undefined
      const intro = auto ? calendar.active : startup ? { preview: true } : null
      display(state.enabled && !state.dismissed && Object.hasOwn(festivals, id) ? id : undefined, intro)
      // A cross-window notification can supersede the read started by save().
      if (pendingPreview && pendingPreview === state.current?.id) scene.replay()
      pendingPreview = undefined
      state.message = ''
      delay = calendar.refreshAfterMs
    } catch (error) {
      if (disposed || request !== revision) return
      console.warn(t('[flowx-festivals] 读取节日设置失败'), error)
      state.message = t('无法读取节日设置，将在一分钟后重试。')
      pendingPreview = undefined
    }
    window.clearTimeout(timer)
    timer = window.setTimeout(refresh, delay)
    update()
  }
  async function save(key, value) {
    if (disposed || saving.has(key)) return
    saving.add(key)
    state.busy = true
    update()
    try {
      if (key === 'preview') {
        const id = value === 'auto' ? null : value
        await apiRequest('/festivals/preview', { method: 'POST', body: { id } })
        pendingPreview = id
      } else if (value === undefined) await ctx.storage.delete(key)
      else await ctx.storage.set(key, value)
      if (disposed) return
      await refresh()
      return true
    } catch {
      state.message = t('保存失败，请检查主机连接后重试。')
    } finally {
      saving.delete(key)
      state.busy = saving.size > 0
      update()
    }
  }

  const replay = () => scene?.replay()
  ctx.provide('festivals', { current: () => state.current, replay })
  ctx.shell.registerSettings('festivals', t.label('节日氛围'), 'M4 9h16v12H4zM2 6h20v4H2zM12 6v15M12 6C4 6 5 1 8 2q2 0 4 4c8 0 7-5 4-4q-2 0-4 4', () =>
    settings({
      subscribe(listener) {
        listeners.add(listener)
        listener(state)
        return () => listeners.delete(listener)
      },
      save, canDecorate, replay, restore: () => {
        if (state.dismissed) save('dismissed.' + state.dismissed)
      },
      restoreDecoration: () => {
        if (state.hiddenDecoration) save('hiddenDecoration.' + state.hiddenDecoration)
      },
    }))
  ctx.on('locale/change', update)
  ctx.on('invalidate', key => {
    if (key === 'festivals') refresh()
  })
  ctx.storage.onChange(key => {
    if (!key || key === 'enabled' || key.startsWith('dismissed.') ||
        (canDecorate && key.startsWith('hiddenDecoration.'))) refresh()
  })
  ctx.effect(() => {
    const style = h('style', {}, themeStyles)
    document.head.append(style)
    const resume = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('flowx-decoration-close', closeDecoration)
    refresh()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('flowx-decoration-close', closeDecoration)
      display(undefined)
      style.remove()
    }
  })
}
