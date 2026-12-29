import { h, tooltips, focus, icon, label, request, tool, urlFor, fileIcon } from './client.modules/ui.js'
import { css } from './client.modules/style.js'
import { files } from './client.modules/files.js'
import { webSession } from './client.modules/address.js'
import { page } from './client.modules/page.js'
import { terminal, terminalReader } from './client.modules/terminal.js'

export const inject = ['shell']
const minMain = 320
const minPanel = 304

function launcher(tab, directory, open) {
  const input = h('input', { type: 'text', placeholder: '搜索文件或输入 URL', 'aria-label': '搜索文件或输入 URL',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' })
  const go = tool('enter', '打开', submit)
  const field = h('div', { class: 'rb-field' }, icon('search', 18), input, go)
  const choices = [['terminal', '终端'], ['page', '页面'], ['folder', '文件']]
  const tiles = h('div', {}, h('h3', {}, '打开'), h('div', { class: 'rb-tiles' }, choices.map(([type, title]) =>
    h('button', { type: 'button', onClick: () => open(type) }, icon(type, 18), title))))
  const results = h('div', { class: 'rb-results rb-scroll fx-scroll' })
  const note = text => h('div', { class: 'rb-note', role: 'status' }, text)
  const node = h('div', { class: 'rb-start rb-scroll fx-scroll' }, h('div', { class: 'rb-launch' }, field, tiles, results))
  let timer, lookup, selected
  function select(item) {
    selected?.removeAttribute('aria-current')
    selected = item
    item?.setAttribute('aria-current', 'true')
  }
  function row(name, title, action) {
    const button = h('button', { type: 'button', class: 'rb-row', onClick: action, dataset: { hint: title } }, icon(name), h('span', {}, title))
    results.append(button)
    if (!selected) select(button)
  }
  function submit() {
    if (selected) selected.click()
    else if (urlFor(input.value)) open('page', urlFor(input.value))
  }
  function update() {
    clearTimeout(timer)
    lookup?.abort()
    select()
    const query = input.value.trim()
    tiles.hidden = !!query
    results.hidden = go.hidden = !query
    results.replaceChildren()
    if (!query) return
    const url = urlFor(query)
    const fileName = !query.includes('/') && /\.(tsx?|jsx?|css|vue|html?|json|mjs|md|py|rs|txt|go|sh|ya?ml|toml|png|jpe?g|webp|svg|pdf|csv|tsv|zip|docx|pptx|xlsx|mp[34]|wav|mov|webm|gif|sql|java|cpp|swift|mdx)$/i.test(query)
    if (url && !fileName) row('page', url, () => open('page', url))
    if (query.startsWith('/')) {
      row('file', query, () => open('folder', { path: query, name: query, directory: query.endsWith('/') }))
      return
    }
    if (/^https?:\/\//i.test(query)) {
      if (!url) results.append(note('网址无效'))
      return
    }
    const status = note('正在搜索…')
    results.append(status)
    lookup = new AbortController()
    const { signal } = lookup
    timer = setTimeout(async () => {
      try {
        const { entries, truncated } = await request('search', { query, cwd: directory() }, signal)
        if (signal.aborted) return
        status.remove()
        for (const item of entries) row(item.directory ? 'directory' : fileIcon(item.name), item.name, () => open('folder', item))
        if (url && fileName) row('page', url, () => open('page', url))
        if (!entries.length && !url) results.append(note('没有找到匹配的文件'))
        if (truncated) results.append(note('搜索范围有限，试试更具体的目录或文件名'))
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message
      }
    }, 180)
  }
  input.oninput = update
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Enter') submit()
    if (event.key === 'Escape') { input.value = ''; update() }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      const rows = [...results.querySelectorAll('button')]
      if (!rows.length) return
      event.preventDefault()
      select(rows[(rows.indexOf(selected) + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length])
      selected.scrollIntoView({ block: 'nearest' })
    }
  }
  tab.title('add', '新标签页')
  update()
  return { node, focus: () => focus(input), dispose() { clearTimeout(timer); lookup?.abort() } }
}

export function apply(ctx) {
  const desktop = ctx.get('desktop')
  const reader = terminalReader()
  const web = webSession(ctx)
  const tabs = []
  const toggle = tool('panel', '打开资源浏览器', show)
  const hide = tool('panel', '收起资源浏览器', collapse)
  hide.setAttribute('aria-expanded', 'true')
  const add = tool('add', '新建标签页', () => create())
  const expand = tool('full', '展开到完整视图', () => { full = !full; layout() })
  const strip = h('div', { class: 'rb-tabs', role: 'tablist', 'aria-label': '资源标签页' })
  const content = h('div', { class: 'rb-content' })
  const resize = h('div', { class: 'rb-resize fx-nav-resizer', role: 'separator', 'aria-label': '资源浏览器宽度',
    'aria-orientation': 'vertical', tabindex: 0, 'aria-valuemin': minPanel, dataset: { hint: '拖动调整宽度，双击恢复默认宽度' } })
  const panel = h('aside', { class: 'rb-panel', 'aria-label': '资源浏览器', hidden: true },
    h('style', {}, css), resize, h('div', { class: 'rb-bar fx-titlebar' }, strip, add, h('div', { class: 'rb-space' }), expand, hide), content)
  const mount = ctx.shell.mountPanel(toggle, panel)
  const directory = () => ctx.shell.activeView() === 'agent' ? ctx.get('agent.projectDirectory')?.() : undefined
  const lifetime = new window.AbortController()
  const { signal } = lifetime
  tooltips(toggle, panel, signal)
  let current, full = false, drag, preferred, serial = 0
  const room = () => Math.floor(window.innerWidth - mount.sidebarWidth() - minMain)
  const width = () => Math.min(room(), preferred ?? Math.max(minPanel, Math.min(600, Math.round(window.innerWidth * .355))))
  function layout() {
    if (panel.hidden) return
    const narrow = room() < minPanel
    const cover = narrow || full
    mount.cover(cover)
    panel.classList.toggle('rb-full', cover)
    panel.style.width = Math.max(minPanel, width()) + 'px'
    resize.setAttribute('aria-valuemax', Math.max(minPanel, room()))
    resize.setAttribute('aria-valuenow', Math.max(minPanel, width()))
    expand.hidden = narrow
    label(expand, full ? 'shrink' : 'full', full ? '退出完整视图' : '展开到完整视图')
    if (current) reveal(current.head)
    current?.view.layout?.()
  }
  function show() {
    ctx.shell.closeSidebar()
    toggle.hidden = true
    panel.hidden = false
    layout()
    if (!current) create()
    else activate(current)
  }
  function collapse() {
    current?.view.visible?.(false)
    mount.cover(false)
    full = false
    toggle.hidden = false
    panel.hidden = true
    focus(toggle)
  }
  function activate(tab, moveFocus = true) {
    if (current !== tab) current?.view.visible?.(false)
    current = tab
    for (const item of tabs) {
      const active = item === tab
      item.select.setAttribute('aria-selected', String(active))
      item.select.tabIndex = active ? 0 : -1
      item.pane.hidden = !active
    }
    reveal(tab.head)
    tab.view.visible?.(!panel.hidden)
    if (moveFocus) tab.view.focus?.()
  }
  function reveal(item) {
    if (item.offsetLeft < strip.scrollLeft) strip.scrollLeft = item.offsetLeft
    if (item.offsetLeft + item.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = item.offsetLeft + item.offsetWidth - strip.clientWidth
    }
  }
  function numberTerminals() {
    const terminals = tabs.filter(t => t.view?.number)
    terminals.forEach((t, index) => t.view.number(index + 1, terminals.length))
  }
  async function close(tab) {
    if (tab.view.canClose && !await tab.view.canClose()) return
    const index = tabs.indexOf(tab)
    if (index < 0) return
    tabs.splice(index, 1)
    if (tab.view.number) numberTerminals()
    tab.view.dispose?.()
    tab.head.remove()
    tab.pane.remove()
    if (current !== tab) return
    current = undefined
    if (!tabs.length) collapse()
    else activate(tabs[Math.min(index, tabs.length - 1)])
  }
  function create(kind = 'add', target, cwd = directory(), after) {
    const select = h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', onClick: () => activate(tab) })
    const remove = tool('close', '关闭标签页', () => close(tab))
    remove.tabIndex = -1
    const head = h('div', { class: 'rb-tab', role: 'presentation' }, select, remove)
    const pane = h('div', { class: 'rb-pane', role: 'tabpanel', hidden: true })
    const tab = { head, select, pane, id: 'resource-' + ++serial, title(iconName, name, hint = name) {
      tab.original = { iconName, name, hint }
      name = tab.customName || name
      select.replaceChildren(icon(iconName), h('span', {}, name))
      select.dataset.hint = hint
      remove.setAttribute('aria-label', '关闭 ' + name)
      pane.setAttribute('aria-label', name)
    } }
    tab.rename = () => {
      if (head.querySelector('input')) return
      const input = h('input', { 'aria-label': '重命名标签页', maxlength: 80, value: select.textContent })
      head.append(input)
      function done(save) {
        if (!input.isConnected) return
        input.onblur = null
        if (save) tab.customName = input.value.trim()
        input.remove()
        const { iconName, name, hint } = tab.original
        tab.title(iconName, name, hint)
      }
      input.onblur = () => done(true)
      input.onkeydown = e => {
        if (e.isComposing || !['Enter', 'Escape'].includes(e.key)) return
        e.preventDefault()
        done(e.key === 'Enter')
        focus(select)
      }
      focus(input)
      input.select()
    }
    tab.close = () => close(tab)
    tab.toRight = (kind, target, cwd) => create(kind, target, cwd, tab)
    select.ondblclick = () => { if (tab.view.context) tab.rename() }
    select.oncontextmenu = event => {
      if (!tab.view.context) return
      event.preventDefault()
      activate(tab, false)
      tab.view.context(event)
    }
    select.onkeydown = async event => {
      const index = tabs.indexOf(tab)
      const next = { ArrowLeft: tabs.at(index - 1), ArrowRight: tabs[(index + 1) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[event.key]
      if (event.key === 'Delete') { await close(tab); focus(current?.select) }
      if (!next) return
      event.preventDefault()
      activate(next, false)
      focus(next.select)
    }
    head.onauxclick = event => { if (event.button === 1) close(tab) }
    function open(type, value, path = directory()) {
      tab.view?.dispose?.()
      const options = { tab, cwd: path, target: value, create, desktop, reader, web, ctx }
      tab.view = type === 'add' ? launcher(tab, directory, open)
        : type === 'folder' ? files(options) : type === 'terminal' ? terminal(options) : page(options)
      pane.replaceChildren(tab.view.node)
      if (tab.view.number) numberTerminals()
      activate(tab)
    }
    const index = after ? tabs.indexOf(after) + 1 : tabs.length
    strip.insertBefore(head, tabs[index]?.head ?? null)
    tabs.splice(index, 0, tab)
    content.append(pane)
    open(kind, target, cwd)
  }
  function setWidth(value) {
    preferred = value == null ? undefined : Math.max(minPanel, Math.min(Math.round(value), room()))
    layout()
  }
  resize.onpointerdown = event => {
    if (event.button || drag) return
    drag = { id: event.pointerId, x: event.clientX, width: width() }
    resize.setPointerCapture(event.pointerId)
    resize.classList.add('rb-drag')
  }
  resize.onpointermove = event => {
    if (drag?.id === event.pointerId) setWidth(drag.width + drag.x - event.clientX)
  }
  resize.onlostpointercapture = () => { drag = null; resize.classList.remove('rb-drag') }
  resize.ondblclick = () => setWidth()
  resize.onkeydown = event => {
    const value = { ArrowLeft: width() + 10, ArrowRight: width() - 10, Home: minPanel, End: room() }[event.key]
    if (value != null) { event.preventDefault(); setWidth(value) }
  }
  const observer = window.ResizeObserver && new ResizeObserver(layout)
  observer?.observe(panel.parentNode.querySelector('.fx-shell-nav'))
  window.addEventListener('resize', layout, { signal })
  window.addEventListener('beforeunload', event => {
    if (tabs.some(tab => tab.view.dirty?.())) { event.preventDefault(); event.returnValue = true }
  }, { signal })
  panel.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return
    if (event.key === 'Escape' && full) { full = false; layout() }
    if (!event.metaKey && (!event.ctrlKey || event.target.closest('.rb-terminal'))) return
    if (event.key === 't') { event.preventDefault(); create() }
    if (event.key === 'w' && current) { event.preventDefault(); close(current) }
  })
  function dispose() {
    lifetime.abort()
    observer?.disconnect()
    for (const tab of tabs.splice(0)) tab.view.dispose?.()
    reader.dispose()
  }
  window.addEventListener('pagehide', e => { if (!e.persisted) dispose() }, { signal })
  ctx.effect(() => dispose)
}
