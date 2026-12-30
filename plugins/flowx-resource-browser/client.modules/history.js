import { t } from './locale.js'
import { h, icon, request, tool, urlFor } from './ui.js'

const key = 'history'
const limit = 100

// Only look up an icon while visiting a site. Opening the list never contacts past sites.
async function fetchIcon(url, hint, readNative) {
  if (readNative) {
    const result = await readNative().catch(() => null)
    if (result?.url === url && result.image?.startsWith('data:image/png;base64,')) return result.image
  }
  const source = new URL('/favicon.ico', url)
  const targets = new Set()
  const candidate = hint?.length <= 8192 && urlFor(hint)
  if (hint?.length <= 256 * 1024 && /^data:image\//i.test(hint)) targets.add(hint)
  else if (candidate && new URL(candidate).origin === source.origin) targets.add(candidate)
  targets.add(source.href)
  for (const target of targets) {
    try {
      const src = /^data:/i.test(target) ? target : (await request('favicon', { url: target })).icon
      if (!src) continue
      // Decode in image mode only. Never insert a site's SVG into the workbench DOM.
      const image = h('img', { src })
      await image.decode()
      const canvas = h('canvas', { width: 32, height: 32 })
      canvas.getContext('2d').drawImage(image, 0, 0, 32, 32)
      return canvas.toDataURL()
    } catch { /* A broken link icon should not suppress the site's default icon. */ }
  }
}

export function webSession(ctx) {
  const visits = new Map()
  const icons = new Map()
  const listeners = new Set()
  let ready
  function notify() {
    for (const render of listeners) render()
  }
  async function read() {
    const items = await ctx.storage.get(key)
    visits.clear()
    if (Array.isArray(items)) {
      for (const item of items.slice(-limit)) {
        if (typeof item?.url !== 'string' || !/^https?:\/\//i.test(item.url) || !urlFor(item.url)) continue
        const title = typeof item.title === 'string' ? item.title : new URL(item.url).host
        const image = typeof item.image === 'string' && item.image.startsWith('data:image/png;base64,') ? item.image : ''
        visits.set(item.url, { url: item.url, title, image })
      }
    }
    notify()
    return true
  }
  function load() {
    return ready ??= read().catch(() => { ready = null; return false })
  }
  ctx.storage.onChange(changed => {
    if (ready && (!changed || changed === key)) {
      ready = null
      void load()
    }
  })
  async function save() {
    notify()
    try {
      await ctx.storage.set(key, [...visits.values()])
    } catch (error) {
      ready = null
      await load()
      throw error
    }
  }
  async function visit(url, title, { hint, readNative, updateOnly }) {
    if (!await load()) throw new Error(t('无法读取访问记录'))
    const old = visits.get(url)
    if (updateOnly && !old) return
    const origin = new URL(url).origin
    const image = old?.image || [...visits.values()].find(item => item.image && new URL(item.url).origin === origin)?.image || ''
    if (!updateOnly) visits.delete(url)
    visits.set(url, { url, title: title.slice(0, 256), image })
    if (visits.size > limit) visits.delete(visits.keys().next().value)
    await save()
    if (image || updateOnly) return
    if (!icons.has(origin)) {
      const lookup = fetchIcon(url, hint, readNative).finally(() => icons.delete(origin))
      icons.set(origin, lookup)
    }
    const result = await icons.get(origin)
    // A late response must not restore a removed or cleared visit.
    if (!result || !await load()) return
    let changed = false
    for (const item of visits.values()) {
      if (item.image || new URL(item.url).origin !== origin) continue
      item.image = result
      changed = true
    }
    if (changed) await save()
  }
  return {
    visits, load, visit,
    subscribe(render) {
      listeners.add(render)
      return () => listeners.delete(render)
    },
    async remove(url) {
      if (!await load()) throw new Error(t('无法读取访问记录'))
      if (url) visits.delete(url)
      else visits.clear()
      await save()
    },
    recent(query, exclude) {
      const term = query.trim().toLowerCase()
      return [...visits.values()].reverse().filter(item =>
        item.url !== exclude && (item.url + ' ' + item.title).toLowerCase().includes(term)).slice(0, 6)
    },
  }
}

export function siteIcon(image) {
  return image ? h('img', { src: image, alt: '', draggable: 'false', class: 'rb-favicon' }) : icon('globe', 16)
}

export function visitRow(item, open, remove) {
  const address = item.url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')
  const close = tool('close', t('移除这条访问记录'), event => {
    event.stopPropagation()
    remove(item.url)
  })
  close.tabIndex = -1
  return h('div', { class: 'rb-row rb-visit', role: 'option', dataset: { url: item.url }, onClick: () => open(item.url) },
    siteIcon(item.image), h('span', {}, item.title), h('small', {}, '— ' + address), close)
}
