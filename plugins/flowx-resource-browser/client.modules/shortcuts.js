import { t } from './locale.js'
import { command, popup } from './controls.js'
import { focus, h, icon, tool } from './ui.js'

const names = { page: '网页', folder: '文件', chat: '聊天', terminal: '终端' }
const defaults = Object.keys(names)
const symbol = type => type === 'page' ? 'file' : type

// Share the order between launchers without sharing their menus or focus.
export function shortcuts(storage) {
  let order = defaults, loading, saving = Promise.resolve()
  const listeners = new Set()
  const notify = () => { for (const render of listeners) render() }
  return {
    get order() { return order },
    subscribe(render) {
      listeners.add(render)
      loading ??= storage.get('shortcuts').then(saved => {
        if (Array.isArray(saved) && order === defaults && saved.length &&
            saved.every(id => defaults.includes(id)) && new Set(saved).size === saved.length) {
          order = saved
          notify()
        }
      }).catch(console.error)
      return () => listeners.delete(render)
    },
    save(next) {
      order = next
      notify()
      saving = saving.then(() => storage.set('shortcuts', next)).catch(console.error)
    },
  }
}

export function launcherTools(tab, state, open, focusChat) {
  const menu = popup(tab, t('快捷入口'))
  const more = tool('more', t('更多工具和快捷入口选项'), options)
  more.setAttribute('aria-haspopup', 'menu')
  const title = h('span', {}, t('打开'))
  const cards = h('div', { class: 'rb-tiles' })
  const tiles = h('div', {}, h('h3', {}, title, more), cards)
  let full, editing = false, unsubscribe, dragging
  const activate = id => id === 'chat' ? focusChat() : open(id)
  function options() {
    if (editing) return edit(false)
    menu.show(more, [
      ...defaults.filter(id => !state.order.includes(id)).map(id => command(symbol(id), t(names[id]), () => activate(id))),
      command('site', t('自定义快捷入口'), () => edit(true)),
      command('reload', t('恢复默认设置'), () => state.save([...defaults])),
    ])
  }
  function edit(value) {
    editing = value
    render()
    focus(more)
  }
  function move(id, index) {
    const next = state.order.filter(key => key !== id)
    next.splice(index, 0, id)
    state.save(next)
    focus(cards.children[index])
  }
  function card(id) {
    const pinned = state.order.includes(id)
    const label = t(names[id])
    const button = h('button', { type: 'button', onClick: () => {
      if (!editing) return activate(id)
      state.save(pinned ? state.order.filter(key => key !== id) : [...state.order, id])
      focus(cards.querySelector('[data-tool="' + id + '"]'))
    }, dataset: { tool: id } }, icon(symbol(id), 17), label)
    if (!editing) return button
    button.setAttribute('aria-pressed', String(pinned))
    button.setAttribute('aria-label', t(pinned ? '取消固定{tool}' : '固定{tool}', { tool: label }))
    button.append(icon(pinned ? 'minus' : 'add', 14))
    if (!pinned) return button
    if (state.order.length === 1) button.disabled = true
    button.draggable = true
    button.ondragstart = e => { dragging = id; e.dataTransfer.setData('text/plain', id) }
    button.ondragend = () => { dragging = undefined }
    button.ondragover = e => { if (dragging) e.preventDefault() }
    button.ondrop = e => {
      if (!dragging) return
      e.preventDefault()
      move(dragging, state.order.indexOf(id))
      dragging = undefined
    }
    button.onkeydown = e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
      e.preventDefault()
      const index = state.order.indexOf(id) + (e.key === 'ArrowRight' ? 1 : -1)
      if (index >= 0 && index < state.order.length) move(id, index)
    }
    return button
  }
  function render() {
    title.textContent = t('打开')
    more.hidden = !full
    more.setAttribute('aria-label', editing ? t('完成') : t('更多工具和快捷入口选项'))
    more.replaceChildren(editing ? t('完成') : icon('more', 16))
    const entries = full ? state.order : ['terminal', 'folder']
    cards.replaceChildren(...entries.map(card))
    if (editing) cards.append(...defaults.filter(key => !entries.includes(key)).map(card))
  }
  function close() {
    menu.close(false)
    if (editing) { editing = false; render() }
  }
  function present(value) {
    if (full === value) return
    full = value
    close()
    unsubscribe?.()
    unsubscribe = full ? state.subscribe(render) : undefined
    render()
  }
  tiles.onkeydown = e => {
    if (editing && e.key === 'Escape') { e.preventDefault(); edit(false) }
  }
  present(false)
  return { tiles, present, render, close, dispose() { close(); unsubscribe?.() } }
}
