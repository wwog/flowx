import { h, icon } from './ui.js'
import { popup } from './controls.js'
import { t } from './locale.js'

const presets = { quality: ['auto', 'ultra', 'hd', 'sd'], fps: [60, 45, 30, 24, 15] }
const quality = { auto: '智能', ultra: '超清', hd: '高清', sd: '标清' }
const label = (key, value) => key === 'quality' ? t(quality[value]) : value + ' FPS'

// Separate keys keep concurrent edits to the two preferences independent.
export function streamPreferences(storage) {
  const listeners = new Set()
  let value = { quality: 'auto', fps: 60 }
  const revision = { quality: 0, fps: 0 }
  const notify = () => { for (const fn of listeners) fn(value) }
  let pending = Promise.resolve()
  function load(changed) {
    for (const key of Object.keys(presets)) {
      if (changed && changed !== 'video.' + key) continue
      const current = ++revision[key]
      pending.then(() => storage.get('video.' + key)).then(saved => {
        if (current !== revision[key] || !presets[key].includes(saved) || value[key] === saved) return
        value = { ...value, [key]: saved }
        notify()
      }).catch(console.error)
    }
  }
  storage.onChange(load)
  load()
  return {
    get current() { return value },
    subscribe(fn, signal) {
      listeners.add(fn)
      signal.addEventListener('abort', () => listeners.delete(fn), { once: true })
    },
    save(key, next) {
      if (value[key] === next) return
      revision[key]++
      value = { ...value, [key]: next }
      notify()
      pending = pending.then(() => storage.set('video.' + key, next)).catch(console.error)
    },
  }
}

export function streamStatus(tab, preferences, signal) {
  const name = key => key === 'quality' ? t('画质') : t('目标帧率')
  const menu = popup(tab, t('画质'))
  menu.menu.classList.add('rb-stream-menu')
  const route = h('span', { class: 'rb-route' })
  const latency = h('span', { class: 'rb-latency' })
  const bars = h('span', { class: 'rb-signal', 'aria-hidden': true }, h('i'), h('i'), h('i'), h('i'))
  const buttons = {}
  let connection = 'connecting', ms
  function show(key) {
    const current = preferences.current[key]
    menu.menu.setAttribute('aria-label', name(key))
    const rows = presets[key].map(value => h('button', {
      type: 'button', class: 'rb-row', dataset: { value }, 'aria-checked': String(value === current),
      onClick: () => preferences.save(key, value),
    }, h('span', {}, label(key, value)), value === current && icon('check', 15)))
    menu.show(buttons[key], rows)
  }
  function control(key) {
    return buttons[key] = h('button', { type: 'button', dataset: { setting: key },
      'aria-haspopup': 'menu', 'aria-expanded': 'false', onClick: () => show(key) },
    h('span'), icon('up', 12))
  }
  const node = h('div', { class: 'rb-stream-status' }, bars, route, latency,
    h('span', { class: 'rb-space' }), control('quality'), control('fps'))
  function translate() {
    for (const [key, button] of Object.entries(buttons)) {
      const text = label(key, preferences.current[key])
      button.firstChild.textContent = text
      button.dataset.tooltip = name(key)
      button.setAttribute('aria-label', name(key) + ' · ' + text)
    }
    latency.dataset.tooltip = t('网络往返延迟')
    route.textContent = t({ connecting: '连接中', direct: '直连', tunnel: '隧道', relay: '转发', jpeg: '图片' }[connection])
  }
  function update(mode, rtt) {
    if (connection !== mode) { connection = mode; translate() }
    if (ms === rtt && latency.textContent) return
    ms = rtt
    latency.textContent = ms == null ? '—' : (ms < 1 ? '<1' : Math.round(ms)) + ' ms'
    bars.dataset.strength = ms == null ? 0 : ms < 65 ? 4 : ms < 140 ? 3 : ms < 250 ? 2 : 1
  }
  preferences.subscribe(translate, signal)
  const close = () => menu.close(false)
  signal.addEventListener('abort', close, { once: true })
  translate()
  update(connection)
  return { node, update, close, translate }
}
