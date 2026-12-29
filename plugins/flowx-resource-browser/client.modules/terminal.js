import { h, focus, request, tool } from './ui.js'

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
            session.finish(missing ? '终端连接已关闭' : 'Shell 已退出 · ' + exit)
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
  tab.title('terminal', '终端')
  const container = h('div', { class: 'rb-terminal' })
  const status = h('div', { class: 'rb-path', role: 'status' }, '正在打开终端…')
  const query = h('input', { type: 'text', placeholder: '查找', 'aria-label': '查找终端输出' })
  const find = h('div', { class: 'rb-find', hidden: true }, query,
    tool('up', '上一个', () => search?.findPrevious(query.value)),
    tool('down', '下一个', () => search?.findNext(query.value)), tool('close', '关闭查找', hideFind))
  const again = h('button', { class: 'rb-text', hidden: true, onClick: () => start() }, '重新打开')
  const bar = h('div', { class: 'rb-tools' }, status, again, find,
    tool('search', '查找终端输出', showFind), tool('clear', '清空终端', () => { term?.clear(); term?.focus() }),
    tool('add', '打开新终端', () => create('terminal', undefined, cwd)))
  const node = h('div', { class: 'rb-pane' }, bar, container)
  let term, fit, search, id, off, disposed, ready, queued = Promise.resolve(), pendingWrite
  function showFind() {
    find.hidden = false
    focus(query)
    query.select()
  }
  function hideFind() {
    find.hidden = true
    term?.clearSelection()
    term?.focus()
  }
  query.oninput = () => search?.findNext(query.value, { incremental: true })
  query.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); hideFind() }
    if (event.key === 'Enter') search?.[event.shiftKey ? 'findPrevious' : 'findNext'](query.value)
  }
  node.onkeydown = event => {
    if ((event.metaKey || event.ctrlKey && event.shiftKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      showFind()
    }
  }
  function finish(message) {
    id = null
    off?.()
    status.textContent = status.title = message
    again.hidden = false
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
    status.textContent = '正在打开终端…'
    try {
      const { Terminal, FitAddon, SearchAddon, css } = await import('./terminal-vendor.js')
      if (disposed) return
      term?.dispose()
      container.replaceChildren(h('style', {}, css))
      term = new Terminal({ fontSize: 13, lineHeight: 1.14, cursorBlink: true,
        scrollback: 8000, allowProposedApi: false, theme: theme(container), disableStdin: true,
        fontFamily: getComputedStyle(node).getPropertyValue('--fx-mono') })
      term.loadAddon(fit = new FitAddon())
      term.loadAddon(search = new SearchAddon())
      term.open(container)
      layout()
      const initial = { rows: term.rows, cols: term.cols }
      const session = await request('start', { cwd, ...initial })
      if (disposed) return end(session.id)
      cwd = session.cwd
      id = session.id
      status.textContent = status.title = cwd
      tab.title('terminal', session.program.split('/').pop(), cwd)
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
      if (ready && !find.contains(document.activeElement)) term.focus()
    } catch (error) {
      if (!disposed) finish(error.message)
    }
  }
  void start()
  return { node, layout, focus: () => term?.focus(), visible(value) { ready = value; if (value) layout() },
    dispose() {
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
