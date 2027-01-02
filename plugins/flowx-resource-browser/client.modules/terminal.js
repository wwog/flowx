import { importChunk } from '@flowx/client-modules/ui'
import { t } from './locale.js'
import { command, finder, mac, notice, popup, shortcut } from './controls.js'
import { basename, h, focus, request, tool, urlFor } from './ui.js'

const control = (id, action, fields) => request('control', { id, action, ...fields }, undefined, action === 'close')
const end = id => control(id, 'close').catch(() => {})

export function terminalReader() {
  const sessions = new Map()
  let pending, running = false
  async function loop() {
    if (running) return
    running = true
    let retries = 0
    while (sessions.size) {
      const controller = new AbortController()
      pending = controller
      try {
        const cursors = Array.from(sessions, ([id, s]) => ({ id, offset: s.offset }))
        const events = await request('read', { cursors }, controller.signal)
        retries = 0
        pending = null
        await Promise.all(events.map(async ({ id, data, exit, missing }) => {
          const session = sessions.get(id)
          if (!session) return
          if (data) {
            await session.write(data)
            session.offset += data.length
          }
          if (sessions.has(id) && (missing || exit !== undefined)) {
            sessions.delete(id)
            session.finish(missing ? t('终端连接已关闭') : t('Shell 已退出 · ') + exit)
            end(id)
          }
        }))
      } catch (error) {
        if (!controller.signal.aborted) {
          if (!error.status && retries++ < 3) {
            await new Promise(resolve => setTimeout(resolve, 500 * retries))
            continue
          }
          for (const session of sessions.values()) session.finish(error.message)
          sessions.clear()
        }
      }
    }
    running = false
  }
  return {
    add(id, write, finish) {
      sessions.set(id, { write, finish, offset: 0 })
      pending?.abort()
      void loop()
      return () => {
        if (!sessions.delete(id)) return
        pending?.abort()
        end(id)
      }
    },
    dispose() { sessions.clear(); pending?.abort() },
  }
}

function theme(node) {
  const style = getComputedStyle(node)
  // Resolve light-dark() in a color property before passing the value to xterm.
  const sample = h('span', { hidden: true })
  node.append(sample)
  function color(key) {
    sample.style.color = 'var(--fx-' + key + ')'
    return getComputedStyle(sample).color
  }
  const palette = { background: style.backgroundColor, foreground: style.color, cursor: style.color,
    selectionBackground: color('border-strong'), red: color('red'), blue: color('blue'), green: color('green'),
    yellow: color('amber'), magenta: color('purple'), cyan: color('edge-positive') }
  sample.remove()
  return palette
}

export function terminal({ tab, cwd, reader, create }) {
  const container = h('div', { class: 'rb-terminal' })
  const status = h('span', { role: 'status' })
  const again = h('button', { class: 'rb-text', onClick: () => start() }, t('重新打开'))
  const footer = h('div', { class: 'rb-terminal-status' }, status, again)
  const menu = popup(tab, t('终端选项'))
  const toast = notice()
  const more = tool('more', t('终端选项'), () => options())
  more.setAttribute('aria-haspopup', 'menu')
  const find = finder(t('查找终端输出'), (value, direction) => {
    if (!value) return search?.clearDecorations()
    search?.[direction === -1 ? 'findPrevious' : 'findNext'](value, {
      incremental: !direction, decorations: { matchBorder: '#c28a2a', activeMatchBorder: '#f08a24',
        matchOverviewRuler: '#c28a2a', activeMatchColorOverviewRuler: '#f08a24' } })
  }, () => term?.focus())
  const node = h('div', { class: 'rb-pane rb-shell' }, container, footer, more, find.node, toast.node)
  let term, fit, search, id, off, disposed, ready, queued = Promise.resolve(), pendingWrite
  let index, total
  function number(position, count) {
    index = position
    total = count
    const name = cwd ? basename(cwd) : t('终端')
    tab.title('terminal', count > 1 ? name + ' ' + position : name, cwd || name)
  }
  function follow(event, href) {
    const url = urlFor(href)
    if (url && /^https?:\/\//i.test(href)) {
      event.preventDefault()
      create('page', url)
    }
  }
  const newTerminal = () => tab.toRight('terminal', undefined, cwd)
  const clear = () => { term?.clear(); term?.focus() }
  const copy = () => { if (term?.hasSelection()) toast.copy(term.getSelection()) }
  async function paste() {
    const session = id
    try {
      const text = await navigator.clipboard.readText()
      if (session && id === session && !disposed && ready) { term.paste(text); term.focus() }
    } catch { toast.show(t('无法读取剪贴板，请使用粘贴快捷键')) }
  }
  function options(event, fromTab = false) {
    event?.preventDefault()
    menu.show(fromTab ? tab.select : more, [
      command('add', t('打开新终端'), newTerminal, shortcut('T')),
      command('rename', t('重命名标签页'), tab.rename),
      h('hr'),
      command('copy', t('复制'), copy, shortcut('C'), !term?.hasSelection()),
      command('paste', t('粘贴'), paste, shortcut('V'), !id),
      command('terminal', t('全选'), () => { term?.focus(); term?.selectAll() }, mac() ? '⌘A' : ''),
      command('search', t('查找终端输出'), find.show, mac() ? '⌘F' : 'Ctrl+Shift+F'),
      command('clear', t('清空终端'), clear, mac() ? '⌘K' : ''),
      cwd && command('folder', t('复制工作目录路径'), () => toast.copy(cwd)),
      h('hr'), command('close', t('关闭标签页'), tab.close, shortcut('W')),
    ], event)
  }
  container.oncontextmenu = e => options(e)
  function keys(e) {
    if (e.defaultPrevented) return false
    if (e.type !== 'keydown' || e.isComposing || e.altKey) return true
    const key = e.key.toLowerCase()
    if (e.metaKey && !e.ctrlKey && !e.shiftKey) {
      const edit = { ArrowLeft: '\x01', ArrowUp: '\x01', ArrowRight: '\x05', ArrowDown: '\x05',
        Backspace: '\x15', Delete: '\x0b' }[e.key]
      const action = { t: newTerminal, f: find.show, k: clear, a: () => term.selectAll(), w: tab.close }[key]
      if (!edit && !action) return true
      e.preventDefault()
      e.stopPropagation()
      if (edit) send('write', { data: edit })
      else action()
      return false
    }
    if (e.ctrlKey && (key === 'c' && (term.hasSelection() || e.shiftKey) || key === 'insert' && !e.shiftKey)) {
      e.preventDefault()
      copy()
      return false
    }
    if (e.ctrlKey && e.shiftKey && key === 'v' || !e.ctrlKey && e.shiftKey && key === 'insert') {
      e.preventDefault()
      void paste()
      return false
    }
    return !(e.ctrlKey && e.shiftKey && key === 'f')
  }
  node.onkeydown = e => {
    if ((e.metaKey || e.ctrlKey && e.shiftKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      find.show()
    }
  }
  function finish(message) {
    id = null
    off?.()
    status.textContent = message
    again.hidden = footer.hidden = false
    if (term) term.options.disableStdin = true
  }
  function send(action, fields) {
    const session = id
    if (!session) return
    queued = queued.then(async () => {
      if (session === id) await control(session, action, fields)
    }).catch(error => { if (session === id) finish(error.message) })
  }
  function colorsChanged() {
    if (!term) return
    const style = getComputedStyle(node)
    term.options.fontFamily = style.getPropertyValue('--fx-mono')
    term.options.theme = theme(container)
    layout()
  }
  function layout() {
    if (!term || !container.clientWidth || !container.clientHeight) return
    fit.fit()
  }
  const observer = new ResizeObserver(layout)
  observer.observe(container)
  const colors = new MutationObserver(colorsChanged)
  colors.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fx-theme', 'style'] })
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', colorsChanged)
  async function start() {
    again.hidden = true
    footer.hidden = false
    status.textContent = t('正在打开终端…')
    try {
      const { Terminal, FitAddon, SearchAddon, WebLinksAddon, css } = await importChunk(() => import('./terminal-vendor.js'))
      if (disposed) return
      term?.dispose()
      container.replaceChildren(h('style', {}, css))
      term = new Terminal({ fontSize: 13, lineHeight: 1.2, letterSpacing: 0, cursorStyle: 'bar', cursorBlink: true,
        scrollback: 8000, allowProposedApi: true, linkHandler: { activate: follow }, theme: theme(container), disableStdin: true,
        fontFamily: getComputedStyle(node).getPropertyValue('--fx-mono') })
      term.loadAddon(fit = new FitAddon())
      term.loadAddon(search = new SearchAddon())
      term.loadAddon(new WebLinksAddon(follow))
      search.onDidChangeResults(({ resultIndex, resultCount }) =>
        find.result(resultCount ? (resultIndex < 0 ? resultCount + '+' : (resultIndex + 1) + ' / ' + resultCount) : t('0 个结果')))
      term.attachCustomKeyEventHandler(keys)
      term.open(container)
      layout()
      const initial = { rows: term.rows, cols: term.cols }
      const session = await request('start', { cwd, ...initial })
      if (disposed) return end(session.id)
      cwd = session.cwd
      id = session.id
      footer.hidden = true
      number(index, total)
      term.options.disableStdin = false
      term.onData(data => {
        for (let at = 0; at < data.length;) {
          let end = Math.min(at + 32768, data.length)
          if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end++
          send('write', { data: data.slice(at, end) })
          at = end
        }
      })
      term.onResize(size => send('resize', size))
      if (term.cols !== initial.cols || term.rows !== initial.rows) send('resize', { cols: term.cols, rows: term.rows })
      off = reader.add(id, data => new Promise(resolve => {
        pendingWrite = resolve
        term.write(data, resolve)
      }), finish)
      if (ready && find.node.hidden && !menu.menu.isConnected) term.focus()
    } catch (error) {
      if (!disposed) finish(error.message)
    }
  }
  void start()
  return { node, layout, number, context: e => options(e, true),
    translate() {
      number(index, total)
      again.textContent = t('重新打开')
      more.setAttribute('aria-label', t('终端选项'))
      menu.menu.setAttribute('aria-label', t('终端选项'))
      find.translate(t('查找终端输出'))
    },
    focus() { if (find.node.hidden) term?.focus(); else focus(find.input) },
    visible(value) { ready = value; if (value) layout(); else menu.close(false) },
    dispose() {
      menu.close(false)
      toast.dispose()
      disposed = true
      id = null
      off?.()
      pendingWrite?.()
      observer.disconnect()
      colors.disconnect()
      media.removeEventListener('change', colorsChanged)
      term?.dispose()
    } }
}
