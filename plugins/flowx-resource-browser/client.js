import { t } from './client.modules/locale.js'
import { h, focus, icon, label, request, tool, urlFor, fileIcon } from './client.modules/ui.js'
import { css } from './client.modules/style.js'
import { files } from './client.modules/files.js'
import { siteIcon, visitRow, webSession } from './client.modules/history.js'
import { remoteBrowser } from './client.modules/remote.js'
import { page } from './client.modules/page.js'
import { launcherTools, shortcuts } from './client.modules/shortcuts.js'
import { terminal, terminalReader } from './client.modules/terminal.js'

export const inject = ['shell']
const minMain = 320
const minPanel = 304

function launcher(tab, directory, open, web, tools) {
  const input = h('input', { type: 'text', placeholder: t('搜索文件或输入 URL'), 'aria-label': t('搜索文件或输入 URL'),
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' })
  const go = tool('enter', t('打开'), submit)
  const field = h('div', { class: 'rb-field' }, icon('search', 18), input, go)
  const shortcuts = launcherTools(tab, tools, open)
  const { tiles } = shortcuts
  const direct = h('div')
  const recent = h('div')
  const files = h('div')
  const results = h('div', { class: 'rb-results rb-scroll fx-scroll', id: tab.id + '-results',
    role: 'listbox', 'aria-label': t('文件和访问记录') }, direct, recent, files)
  const note = text => h('div', { class: 'rb-note', role: 'status' }, text)
  const node = h('div', { class: 'rb-start rb-scroll fx-scroll' }, h('div', { class: 'rb-launch' }, field, tiles, results))
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-controls', results.id)
  let timer, lookup, selected, showing = false, serial = 0
  const rows = () => [...results.querySelectorAll('[role=option]')]
  function select(item) {
    selected?.removeAttribute('aria-selected')
    selected = item
    if (!item) return input.removeAttribute('aria-activedescendant')
    item.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', item.id)
  }
  function append(parent, item) {
    item.id = results.id + '-' + ++serial
    item.onpointermove = event => { if (event.pointerType !== 'touch' && item !== selected) select(item) }
    parent.append(item)
    if (!selected) select(item)
  }
  function row(name, title, action, parent = files) {
    append(parent, h('div', { class: 'rb-row', role: 'option', onClick: action,
      dataset: { tooltip: title } }, icon(name), h('span', {}, title)))
  }
  function refresh() {
    const query = input.value.trim()
    const previous = selected?.dataset.url
    if (recent.contains(selected)) select()
    const scroll = results.scrollTop
    recent.replaceChildren()
    if (showing) {
      for (const item of web.recent(query, direct.firstElementChild ? urlFor(query) : undefined)) {
        const entry = visitRow(item, href => open('page', href), href => web.remove(href).catch(() => {
          recent.append(note(t('无法删除访问记录')))
        }))
        append(recent, entry)
        if (item.url === previous) select(entry)
      }
    }
    if (!selected) select(rows()[0])
    tiles.hidden = !!query || !!recent.childElementCount
    results.hidden = !tiles.hidden
    input.setAttribute('aria-expanded', String(!results.hidden))
    results.scrollTop = scroll
  }
  const unsubscribe = web.subscribe(refresh)
  function showRecent() {
    showing = true
    void web.load()
    refresh()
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
    direct.replaceChildren()
    files.replaceChildren()
    go.hidden = !query
    showing = false
    refresh()
    results.scrollTop = 0
    if (!query) return
    const url = urlFor(query)
    const fileName = !query.includes('/') && /\.(tsx?|jsx?|css|vue|html?|json|mjs|md|py|rs|txt|go|sh|ya?ml|toml|png|jpe?g|webp|svg|pdf|csv|tsv|zip|docx|pptx|xlsx|mp[34]|wav|mov|webm|gif|sql|java|cpp|swift|mdx)$/i.test(query)
    if (url && !fileName) row('globe', url, () => open('page', url), direct)
    if (query.startsWith('/')) {
      row('file', query, () => open('folder', { path: query, name: query, directory: query.endsWith('/') }))
      return
    }
    showRecent()
    if (/^https?:\/\//i.test(query)) {
      if (!url) files.append(note(t('网址无效')))
      return
    }
    const status = note(t('正在搜索…'))
    files.append(status)
    lookup = new AbortController()
    const { signal } = lookup
    timer = setTimeout(async () => {
      try {
        const { entries, truncated } = await request('search', { query, cwd: directory() }, signal)
        if (signal.aborted) return
        status.remove()
        for (const item of entries) row(item.directory ? 'directory' : fileIcon(item.name), item.name, () => open('folder', item))
        if (url && fileName) row('globe', url, () => open('page', url))
        if (!entries.length && !url && !recent.childElementCount) files.append(note(t('没有找到匹配的文件')))
        if (truncated) files.append(note(t('搜索范围有限，试试更具体的目录或文件名')))
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message
      }
    }, 180)
  }
  results.onmousedown = e => e.preventDefault()
  input.onclick = () => { if (!input.value.trim()) showRecent() }
  input.onblur = () => { if (!input.value.trim()) { showing = false; refresh() } }
  input.oninput = update
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Enter') { event.preventDefault(); submit() }
    if (event.key === 'Escape') { event.preventDefault(); input.value = ''; update() }
    if (event.shiftKey && event.key === 'Delete' && selected?.classList.contains('rb-visit')) {
      event.preventDefault()
      selected.querySelector('button').click()
    }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      const first = results.hidden
      if (first) showRecent()
      const choices = rows()
      if (!choices.length) return
      event.preventDefault()
      const offset = event.key === 'ArrowUp' ? -1 : 1
      select(first ? choices[offset === 1 ? 0 : choices.length - 1]
        : choices[(choices.indexOf(selected) + offset + choices.length) % choices.length])
      selected.scrollIntoView?.({ block: 'nearest' })
    }
  }
  tab.title('add', t('新标签页'))
  update()
  function translate() {
    tab.title('add', t('新标签页'))
    input.placeholder = t('搜索文件或输入 URL')
    input.setAttribute('aria-label', input.placeholder)
    go.setAttribute('aria-label', t('打开'))
    shortcuts.render()
    results.setAttribute('aria-label', t('文件和访问记录'))
    refresh()
  }
  return {
    node, translate, present: shortcuts.present, focus: () => focus(input),
    visible(value) { if (!value) shortcuts.close() },
    dispose() { shortcuts.dispose(); unsubscribe(); clearTimeout(timer); lookup?.abort() },
  }
}

export function apply(ctx) {
  const desktop = ctx.get('desktop')
  const reader = terminalReader()
  const web = webSession(ctx)
  const tools = shortcuts(ctx.storage)
  const tabs = []
  const toggle = tool('panel', t('打开资源浏览器'), show)
  const hide = tool('panel', t('收起资源浏览器'), collapse)
  hide.setAttribute('aria-expanded', 'true')
  const add = tool('add', t('新建标签页'), () => create())
  const chatName = h('span')
  const chatTab = h('button', { type: 'button', class: 'rb-chat-tab', hidden: true, onClick: returnToChat },
    icon('chat'), chatName, icon('right', 14))
  const expand = tool('full', t('展开到完整视图'), toggleFull)
  function toggleFull() {
    if (room() < minPanel) return returnToChat()
    manualFull = !manualFull
    layout()
  }
  chatTab.setAttribute('aria-label', t('返回聊天'))
  const strip = h('div', { class: 'rb-tabs', role: 'tablist', 'aria-label': t('资源标签页') })
  const content = h('div', { class: 'rb-content' })
  const resize = h('div', { class: 'rb-resize fx-nav-resizer', role: 'separator', 'aria-label': t('资源浏览器宽度'),
    'aria-orientation': 'vertical', tabindex: 0, 'aria-valuemin': minPanel, dataset: { tooltip: t('拖动调整宽度，双击恢复默认宽度') } })
  const bar = h('div', { class: 'rb-bar fx-titlebar' }, chatTab, strip, add, h('div', { class: 'rb-space' }), expand, hide)
  const panel = h('aside', { class: 'rb-panel', 'aria-label': t('资源浏览器'), hidden: true },
    h('style', {}, css), resize, bar, content)
  ctx.on('locale/change', () => {
    label(toggle, 'panel', t('打开资源浏览器'))
    label(hide, 'panel', t('收起资源浏览器'))
    label(add, 'add', t('新建标签页'))
    chatTab.setAttribute('aria-label', t('返回聊天'))
    presentation()
    strip.setAttribute('aria-label', t('资源标签页'))
    resize.setAttribute('aria-label', t('资源浏览器宽度'))
    resize.dataset.tooltip = t('拖动调整宽度，双击恢复默认宽度')
    panel.setAttribute('aria-label', t('资源浏览器'))
    for (const tab of tabs) tab.translate()
  })
  const mount = ctx.shell.mountPanel(toggle, panel)
  ctx.on('shell/view-change', () => { if (fullView()) collapse() })
  const directory = () => ctx.shell.activeView() === 'agent' ? ctx.get('agent.projectDirectory')?.() : undefined
  const lifetime = new window.AbortController()
  const { signal } = lifetime
  let current, chat, manualFull = false, drag, preferred, serial = 0
  // Track the actual animated widths. Only the tab strip may scroll, never its ancestors.
  const tabSizes = window.ResizeObserver && new ResizeObserver(entries => {
    let resized = false
    for (const { target } of entries) {
      if (target.tagName === 'SPAN') target.classList.toggle('rb-truncated', target.scrollWidth > target.clientWidth)
      else resized = true
    }
    if (resized && current && !panel.hidden) reveal(current.head)
  })
  tabSizes?.observe(strip)
  strip.addEventListener('scroll', fadeEdges, { passive: true, signal })
  const room = () => Math.floor(window.innerWidth - mount.sidebarWidth() - minMain)
  // Only an explicit expansion survives a return to split-view widths.
  const fullView = () => !panel.hidden && (manualFull || room() < minPanel)
  const width = () => Math.min(room(), preferred ?? Math.max(minPanel, Math.min(600, Math.round(window.innerWidth * .355))))
  function returnToChat() {
    collapse()
    chat?.focus()
  }
  function presentation() {
    const expanded = fullView()
    const floating = !!(expanded && chat && current?.view.present)
    panel.classList.toggle('rb-full', expanded)
    panel.classList.toggle('rb-with-chat', floating)
    const action = expanded ? t('退出完整视图') : t('展开到完整视图')
    if (expand.getAttribute('aria-label') !== action) {
      label(expand, expanded ? 'shrink' : 'full', action)
      if (expanded) expand.append(h('span', {}, action))
    }
    hide.hidden = expanded
    add.hidden = expanded && !!current?.view.present
    chatTab.hidden = !expanded || !chat
    const title = chat?.title || t('聊天')
    if (chatName.textContent !== title) {
      chatName.textContent = title
      chatTab.dataset.tooltip = title
    }
    current?.view.present?.(floating)
    chat?.present(floating)
    mount.cover(expanded ? 'main' : undefined, floating)
  }
  function layout() {
    if (panel.hidden) return
    releaseWidths()
    presentation()
    panel.style.width = fullView() ? '' : width() + 'px'
    resize.setAttribute('aria-valuemax', Math.max(minPanel, room()))
    resize.setAttribute('aria-valuenow', Math.max(minPanel, width()))
    if (current) reveal(current.head)
    current?.view.layout?.()
  }
  function showPanel() {
    ctx.shell.closeSidebar()
    toggle.hidden = true
    panel.hidden = false
    layout()
  }
  function show() {
    showPanel()
    if (!current) create()
    else activate(current)
  }
  function pageHandle(tab) {
    return {
      view: tab.view, close: tab.close,
      show() {
        if (!tabs.includes(tab)) throw Error('Tab closed')
        if (panel.hidden) showPanel()
        activate(tab, false)
      },
    }
  }
  const browser = {
    pages: () => tabs.filter(tab => tab.view?.guestId && tab.view.info().url).map(pageHandle),
    visiblePage: () => !panel.hidden && current?.view?.guestId && current.view.info().url ? pageHandle(current) : undefined,
    // The owning plugin supplies the content and handles its own visibility and teardown.
    openTab({ title, icon, mount }) {
      if (panel.hidden) showPanel()
      return pageHandle(create('view', { title, icon, mount }))
    },
    createPage(url) {
      return pageHandle(create('page', url, directory(), undefined, true))
    },
    attachChat(surface) {
      chat = surface
      presentation()
      return () => {
        if (chat !== surface) return
        chat = undefined
        surface.present(false)
        presentation()
      }
    },
    open(target, cwd) {
      if (panel.hidden) showPanel()
      if (target.url) create('page', target.url)
      else if (target.review && !target.path) create('review', target, cwd)
      else create('folder', target, cwd)
    },
    async image(path, signal) {
      const data = await request('file', { path, imageOnly: true }, signal)
      if (!data.image) throw Error(t('无法预览图片'))
      return data.image
    },
  }
  ctx.provide('resourceBrowser', browser)
  const remote = !desktop && ctx.manifest?.hostedBrowser
    ? remoteBrowser(ctx, browser, data => create('page', data, directory(), undefined, true), signal) : undefined
  function collapse() {
    releaseWidths()
    finishExits()
    current?.view.visible?.(false)
    manualFull = false
    toggle.hidden = false
    panel.hidden = true
    remote?.syncVisible()
    presentation()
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
    presentation()
    reveal(tab.head)
    tab.view.visible?.(!panel.hidden)
    remote?.syncVisible()
    if (moveFocus && !panel.hidden) tab.view.focus?.()
  }
  // Leave room for one 90px tab even in a very narrow desktop title bar.
  function edgeWidth() {
    return Math.min(40, Math.max(0, (strip.clientWidth - 90) / 2))
  }
  function fadeEdges() {
    const end = Math.max(0, strip.scrollWidth - strip.clientWidth)
    const left = Math.max(0, Math.min(end, strip.scrollLeft))
    const edge = edgeWidth()
    strip.style.setProperty('--rb-edge', edge + 'px')
    strip.style.setProperty('--rb-left', Math.min(edge, left) + 'px')
    strip.style.setProperty('--rb-right', Math.min(edge, end - left) + 'px')
  }
  function reveal(item) {
    // A clipped neighbour slides into the vacant slot. Scrolling to it now would move it twice.
    if (strip.querySelector('.rb-exit')) return fadeEdges()
    const edge = edgeWidth()
    const start = item.offsetLeft - edge
    const end = item.offsetLeft + item.offsetWidth + edge - strip.clientWidth
    if (start < strip.scrollLeft) strip.scrollLeft = Math.max(0, start)
    else if (end > strip.scrollLeft) strip.scrollLeft = Math.min(strip.scrollWidth - strip.clientWidth, end)
    fadeEdges()
  }
  function numberTerminals() {
    const terminals = tabs.filter(t => t.view?.number)
    terminals.forEach((t, index) => t.view.number(index + 1, terminals.length))
  }
  // Keep the next close button under the pointer during a sequence of closes.
  let releaseTimer
  function releaseWidths() {
    if (!strip.classList.contains('rb-hold')) return
    clearTimeout(releaseTimer)
    strip.style.removeProperty('--rb-held-width')
    strip.classList.remove('rb-hold')
  }
  bar.onpointerenter = () => clearTimeout(releaseTimer)
  bar.onpointerleave = () => {
    if (strip.classList.contains('rb-hold')) releaseTimer = setTimeout(releaseWidths, 300)
  }
  window.addEventListener('blur', releaseWidths, { signal })
  bar.addEventListener('wheel', releaseWidths, { signal, passive: true })
  function finishExits() {
    for (const head of strip.querySelectorAll('.rb-exit')) head.remove()
  }
  function dismissHead({ head, select }, hold) {
    // Keep only the inert header for the exit. A tab may still be opening or flex-shrunk.
    const width = tabs.length && !panel.hidden && head.getAnimations && head.getBoundingClientRect().width
    if (!width) return head.remove()
    if (hold && bar.matches(':hover') && !strip.querySelector('.rb-enter, .rb-enter-keyframes')) {
      strip.style.setProperty('--rb-held-width', width + 'px')
      strip.classList.add('rb-hold')
    } else releaseWidths()
    head.inert = true
    select.setAttribute('aria-selected', 'false')
    head.style.setProperty('--rb-exit-width', width + 'px')
    head.className = 'rb-tab rb-exit'
    const animations = head.getAnimations()
    if (!animations.length) return head.remove()
    Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (!head.isConnected) return
      head.remove()
      if (current && !panel.hidden) reveal(current.head)
    })
  }
  async function close(tab, pointer = false) {
    if (tab.view.canClose && !await tab.view.canClose()) return
    const index = tabs.indexOf(tab)
    if (index < 0) return
    tabs.splice(index, 1)
    if (tab.view.number) numberTerminals()
    tab.view.dispose?.()
    tabSizes?.unobserve?.(tab.head)
    if (tab.select.lastElementChild) tabSizes?.unobserve?.(tab.select.lastElementChild)
    dismissHead(tab, pointer && index < tabs.length)
    tab.pane.remove()
    if (current !== tab) return fadeEdges()
    current = undefined
    if (!tabs.length && panel.hidden) return
    if (!tabs.length) { if (fullView() && chat) returnToChat(); else collapse() }
    else activate(tabs[Math.min(index, tabs.length - 1)])
  }
  function create(kind = 'add', target, cwd = directory(), after, background = false) {
    releaseWidths()
    finishExits()
    const select = h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', onClick: () => activate(tab) })
    const remove = tool('close', t('关闭标签页'), event => close(tab, event.detail > 0 && event.pointerType !== 'touch'))
    remove.tabIndex = -1
    const head = h('div', { class: 'rb-tab', role: 'presentation' }, select, remove)
    const pane = h('div', { class: 'rb-pane', role: 'tabpanel', hidden: true })
    const tab = { head, select, pane, id: 'resource-' + ++serial, title(iconName, name, hint = name, image) {
      tab.original = { iconName, name, hint, image }
      name = tab.customName || name
      if (select.lastElementChild) tabSizes?.unobserve?.(select.lastElementChild)
      const caption = h('span', {}, name)
      select.replaceChildren(image ? siteIcon(image) : icon(iconName), caption)
      if (head.isConnected) tabSizes?.observe(caption)
      select.dataset.tooltip = hint
      remove.setAttribute('aria-label', t('关闭 ') + name)
      pane.setAttribute('aria-label', name)
    } }
    tab.translate = () => {
      remove.setAttribute('aria-label', t('关闭 ') + select.textContent)
      head.querySelector('input')?.setAttribute('aria-label', t('重命名标签页'))
      tab.view?.translate?.()
    }
    tab.rename = () => {
      if (head.querySelector('input')) return
      const input = h('input', { 'aria-label': t('重命名标签页'), maxlength: 80, value: select.textContent })
      head.append(input)
      function done(save) {
        if (!input.isConnected) return
        input.onblur = null
        if (save) tab.customName = input.value.trim()
        input.remove()
        const { iconName, name, hint, image } = tab.original
        tab.title(iconName, name, hint, image)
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
    head.onauxclick = event => { if (event.button === 1) close(tab, true) }
    function open(type, value, path = directory()) {
      tab.view?.dispose?.()
      const options = { tab, cwd: path, target: value, create, desktop, remote, reader, web, ctx }
      if (type === 'review') tab.title('diff', value.title)
      if (type === 'view') tab.title(value.icon, value.title)
      tab.view = type === 'view' ? value.mount(name => tab.title(value.icon, name))
        : type === 'add' ? launcher(tab, directory, open, web, tools)
        : type === 'review' ? value.review(file => create('folder', { path: file }, path, tab))
        : type === 'folder' ? files(options) : type === 'terminal' ? terminal(options) : page(options)
      pane.replaceChildren(tab.view.node)
      if (tab.view.number) numberTerminals()
      if (background && current) tab.view.visible?.(false)
      else activate(tab, !background)
    }
    const index = after ? tabs.indexOf(after) + 1 : tabs.length
    // Safari 17.0 has CSS animations but lacks @starting-style.
    const entry = 'CSSStartingStyleRule' in window ? 'rb-enter' : 'rb-enter-keyframes'
    const animate = tabs.length && !panel.hidden && head.getAnimations
    if (animate) head.classList.add(entry)
    strip.insertBefore(head, tabs[index]?.head ?? null)
    tabSizes?.observe(head)
    tabs.splice(index, 0, tab)
    content.append(pane)
    open(kind, target, cwd)
    if (animate) {
      // Clear the entry state on cancellation too, so reopening the panel never replays it.
      Promise.allSettled(head.getAnimations().map(animation => animation.finished)).then(() => head.classList.remove(entry))
    }
    return tab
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
    releaseWidths()
    if (event.defaultPrevented || event.isComposing) return
    if (event.key === 'Escape' && fullView()) { event.preventDefault(); toggleFull(); return }
    if (!event.metaKey && (!event.ctrlKey || event.target.closest('.rb-terminal'))) return
    if (event.key === 't') { event.preventDefault(); create() }
    if (event.key === 'w' && current) { event.preventDefault(); close(current) }
  })
  function dispose() {
    chat?.present(false)
    lifetime.abort()
    releaseWidths()
    finishExits()
    observer?.disconnect()
    tabSizes?.disconnect()
    for (const tab of tabs.splice(0)) tab.view.dispose?.()
    reader.dispose()
  }
  window.addEventListener('pagehide', e => { if (!e.persisted) dispose() }, { signal })
  ctx.effect(() => dispose)
}
