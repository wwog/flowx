import { t } from './locale.js'
import { confirmModal } from '@flowx/client-modules/modal'
import { basename, fileIcon, focus, h, icon, label, request, tool } from './ui.js'
import { command, popup } from './controls.js'
import { fileTree } from './tree.js'
import { placeholder, viewer } from './viewer.js'

export function files({ tab, cwd, target, create, ctx }) {
  const lifetime = new window.AbortController()
  const { signal } = lifetime
  const pick = ctx.get('pickDirectory')
  let root = target?.directory ? target.path : cwd
  if (target && !target.directory && !target.path.startsWith(root + '/')) {
    root = target.path.slice(0, target.path.lastIndexOf('/')) || '/'
  }
  let loaded, reading, saving = false, mode = 'tree', treeWidth = 216, drag, previewTimer
  const empty = placeholder(t('打开文件'), t('从工作区目录树中选择文件'), 'folder')
  const view = h('div', { class: 'rb-view' }, empty)
  const error = h('div', { class: 'rb-error', role: 'alert' })
  const title = h('button', { class: 'rb-crumb', onClick: choose }, '/')
  const tree = fileTree({ directory: () => root, onRoot(path) { root = path; update() },
    onError(message) { error.textContent = message }, open, create, signal })
  const divider = h('div', { class: 'rb-divider fx-nav-resizer', role: 'separator', tabindex: 0,
    'aria-label': t('目录树宽度'), 'aria-orientation': 'vertical', 'aria-valuemin': 156 })
  tree.panel.prepend(divider)
  const split = h('div', { class: 'rb-split' }, view, tree.panel)
  const search = tool('searchFile', t('在文件中搜索'), () => show('search'))
  const toggle = tool('folder', t('显示文件树'), () => show('tree'))
  const save = tool('save', t('保存文件'), write)
  const find = tool('search', t('在文件中查找'), () => { setMode('source'); loaded.find() })
  const flip = tool('code', t('显示源码'), () => setMode(loaded.mode === 'preview' ? 'source' : 'preview'))
  const menu = h('div', { class: 'rb-menu fx-scroll', hidden: true })
  const more = tool('more', t('文件预览选项'), options)
  const openMenu = popup(tab, t('使用应用打开'))
  const opener = ctx.get('fileOpener')?.({
    h, icon, command, popup: openMenu, storage: ctx.storage, signal,
    onError(message) { error.textContent = message },
    draft() {
      if (!dirty()) return
      const { doc } = loaded.editor.state
      return doc.sliceString(0, doc.length, loaded.newline)
    },
  })
  const bar = h('div', { class: 'rb-filebar' }, title, h('div', { class: 'rb-space' }),
    flip, find, save, more, search, opener?.node, toggle)
  const node = h('div', { class: 'rb-pane rb-files' }, bar, split, error, menu)

  function dirty() { return !!loaded?.editor && !loaded.editor.state.doc.eq(loaded.original) }
  function canClose() {
    if (saving) return false
    return !dirty() || confirmModal(node, { title: t('放弃文件更改？'), message: '“' + basename(loaded.path) + t('”中未保存的修改会丢失。'),
      action: t('放弃更改'), danger: true })
  }
  function update() {
    const changed = dirty()
    const path = loaded?.path
    const source = !!loaded?.editor
    title.textContent = path ? '/' + (path.startsWith(root + '/') ? path.slice(root.length + 1) : basename(path)) : '/'
    title.dataset.tooltip = path || root || t('选择文件树根目录')
    title.setAttribute('aria-label', t('选择文件树根目录'))
    title.disabled = !pick
    save.hidden = !source || !changed
    save.disabled = saving
    flip.hidden = !source || !loaded.format
    if (!flip.hidden) {
      const preview = loaded.mode === 'preview'
      label(flip, preview ? 'code' : 'hidden', preview ? t('显示源码') : t('显示预览'))
    }
    find.hidden = !source || loaded.mode === 'preview'
    more.hidden = !path
    opener?.update(loaded, root)
    tab.title(path ? fileIcon(path) : 'folder', path ? (changed ? '• ' : '') + basename(path) : t('打开文件'), path || t('打开文件'))
  }
  function docChanged() {
    update()
    clearTimeout(previewTimer)
    if (loaded.mode === 'both') previewTimer = setTimeout(() => loaded.setMode('both'), 250)
  }
  function setMode(value) {
    clearTimeout(previewTimer)
    loaded.setMode(value)
    update()
    if (value === 'source') loaded.editor.focus()
  }
  function layout() {
    const width = split.clientWidth
    const max = Math.max(156, width - 124)
    const actual = Math.min(treeWidth, max)
    tree.panel.style.width = actual + 'px'
    divider.setAttribute('aria-valuenow', actual)
    divider.setAttribute('aria-valuemax', max)
    tree.panel.hidden = !mode
    view.hidden = !!mode && width > 0 && width < 290
    divider.hidden = view.hidden
    toggle.setAttribute('aria-pressed', String(mode === 'tree'))
    search.setAttribute('aria-pressed', String(mode === 'search'))
    toggle.setAttribute('aria-label', mode === 'tree' ? t('隐藏文件树') : t('显示文件树'))
    loaded?.editor?.requestMeasure()
  }
  function show(value) {
    mode = mode === value ? null : value
    if (mode) tree.setMode(mode)
    layout()
    if (mode) tree.focus()
    else if (loaded?.mode !== 'preview') loaded?.editor?.focus()
  }
  divider.onpointerdown = e => {
    if (e.button || drag) return
    drag = { x: e.clientX, width: tree.panel.offsetWidth }
    divider.setPointerCapture(e.pointerId)
  }
  function resize(value) {
    treeWidth = Math.max(156, Math.min(value, split.clientWidth - 124))
    layout()
  }
  divider.onpointermove = e => { if (drag) resize(drag.width + drag.x - e.clientX) }
  divider.onlostpointercapture = () => { drag = null }
  divider.ondblclick = () => resize(216)
  divider.onkeydown = e => {
    if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      resize(tree.panel.offsetWidth + (e.key === 'ArrowLeft' ? 10 : -10))
    }
  }
  function closeMenu() {
    menu.hidden = true
    more.setAttribute('aria-expanded', 'false')
  }
  async function copy(value) {
    try {
      await navigator.clipboard.writeText(value)
      more.replaceChildren(icon('check'))
      setTimeout(() => more.replaceChildren(icon('more')), 1000)
    } catch { error.textContent = t('无法复制') }
  }
  function options() {
    if (!menu.hidden) return closeMenu()
    const { path, editor, action, format, wrapped } = loaded
    const item = (symbol, key, run) => h('button', { class: 'rb-row', dataset: { rbText: key },
      onClick() { closeMenu(); run() } }, icon(symbol), t(key))
    menu.replaceChildren(...[
      editor && format && item('split', '并排查看', () => setMode('both')),
      editor && item(wrapped ? 'check' : 'wrap', '自动换行', () => loaded.setWrap(!wrapped)),
      editor && item('copy', '复制文件内容', () => copy(editor.state.doc.toString())),
      item('copy', '复制路径', () => copy(path)),
      path.startsWith(root + '/') && item('copy', '复制相对路径', () => copy(path.slice(root.length + 1))),
      action && item('file', '显示文件', () => open({ path }, true)),
      editor && !action && item('diff', '显示更改', () => open({ path, action: 'patch' })),
      editor && !action && item('code', 'Git 逐行追溯', () => open({ path, action: 'blame' })),
      action !== 'review' && item('reload', '刷新', () => { tree.refresh(); open({ path, action }, true) }),
      item('terminal', '在当前目录打开终端', () => create('terminal', undefined, root)),
    ].filter(Boolean))
    menu.hidden = false
    more.setAttribute('aria-expanded', 'true')
    focus(menu.firstChild)
  }
  document.addEventListener('pointerdown', e => {
    if (!menu.hidden && !menu.contains(e.target) && !more.contains(e.target)) closeMenu()
  }, { signal })
  async function choose() {
    const next = await pick(root, signal)
    if (typeof next === 'string' && next !== root) await changeRoot(next)
  }
  async function changeRoot(path) {
    if (!await canClose() || signal.aborted) return
    reading?.abort()
    clearTimeout(previewTimer)
    root = path
    error.textContent = ''
    loaded?.dispose()
    loaded = null
    view.replaceChildren(empty)
    tree.select(null)
    tree.refresh(true)
    mode = 'tree'
    tree.setMode(mode)
    layout()
    update()
    tree.focus()
  }
  async function write() {
    if (saving || !dirty()) return
    error.textContent = ''
    saving = true
    const { editor, path, version, newline } = loaded
    const doc = editor.state.doc
    update()
    try {
      const result = await request('save', { path, content: doc.sliceString(0, doc.length, newline), version }, signal)
      loaded.version = result.version
      loaded.original = doc
      tree.refreshChanges()
    } catch (e) {
      if (!signal.aborted) error.textContent = e.message
    } finally { saving = false; update() }
  }
  node.onkeydown = e => {
    if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); closeMenu(); focus(more); return }
    if (!(e.metaKey || e.ctrlKey) || e.isComposing) return
    if (e.key.toLowerCase() === 's') { e.preventDefault(); void write() }
    if (e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      if (mode !== 'search') show('search')
      else tree.focus()
    }
  }
  async function open(entry, force = false) {
    if (entry.directory) return changeRoot(entry.path)
    const { path } = entry
    const action = entry.status === 'D' ? 'patch' : entry.action
    const same = loaded?.path === path && loaded.action === action
    reading?.abort()
    const controller = reading = new AbortController()
    const abort = controller.signal
    error.textContent = ''
    try {
      if (!same || force) {
        let data
        try {
          data = await request(action || 'file', { path }, abort)
        } catch (e) {
          if (![413, 415, 404].includes(e.status) || force) throw e
          data = { unavailable: e.message }
        }
        if (abort.aborted) return
        if (data.directory) return changeRoot(path)
        if (action) data.action = action
        const noChanges = action && !data.content && !data.unavailable
        const language = t.language
        let next
        if (noChanges || data.unavailable) {
          const message = noChanges ? t('此文件没有更改') : data.unavailable
          const node = placeholder(basename(path), message)
          if (noChanges) node.querySelector('span').dataset.rbText = '此文件没有更改'
          next = { path, action, node, dispose() {} }
        } else next = await viewer(path, data, docChanged, () => open({ path }, true))
        if (abort.aborted || !await canClose() || abort.aborted || saving) { next.dispose(); return }
        clearTimeout(previewTimer)
        const old = loaded
        loaded = next
        if (language !== t.language) next.translate?.()
        if (same && old.editor && next.editor) {
          next.setWrap(old.wrapped)
          next.setMode(old.mode)
        }
        const previous = same && old.node.querySelector('.cm-scroller')
        const position = previous && [previous.scrollLeft, previous.scrollTop]
        view.replaceChildren(next.node)
        if (position && next.editor) {
          next.editor.scrollDOM.scrollLeft = position[0]
          next.editor.scrollDOM.scrollTop = position[1]
        }
        old?.dispose()
        tree.select(path)
      }
      if (!force && split.clientWidth < 540) mode = null
      layout()
      loaded.goTo?.(entry)
      update()
    } catch (e) {
      if (!abort.aborted) error.textContent = e.message
    }
  }
  const observer = window.ResizeObserver && new ResizeObserver(layout)
  observer?.observe(split)
  // A saved review is independent of the working tree. Mount it once and
  // keep it visible if opening the current file fails (e.g. after deletion).
  if (target?.review) {
    const { path } = target
    loaded = { path, action: 'review', ...target.review(() => open({ path }, true)) }
    view.replaceChildren(loaded.node)
    tree.select(path)
    mode = null
  }
  update()
  layout()
  if (target && !target.directory && !target.review) void open(target)
  return { node, layout, canClose, dirty, focus() { if (mode && !loaded) tree.focus() },
    translate() {
      empty.querySelector('strong').textContent = t('打开文件')
      empty.querySelector('span').textContent = t('从工作区目录树中选择文件')
      divider.setAttribute('aria-label', t('目录树宽度'))
      search.setAttribute('aria-label', t('在文件中搜索'))
      save.setAttribute('aria-label', t('保存文件'))
      find.setAttribute('aria-label', t('在文件中查找'))
      more.setAttribute('aria-label', t('文件预览选项'))
      openMenu.menu.setAttribute('aria-label', t('使用应用打开'))
      for (const label of node.querySelectorAll('[data-rb-text]')) label.lastChild.data = t(label.dataset.rbText)
      opener?.translate?.()
      tree.translate()
      loaded?.translate?.()
      update()
      layout()
    },
    visible(value) {
      if (!value) {
        closeMenu()
        opener?.close()
        view.querySelector('audio, video')?.pause()
      }
    },
    dispose() {
      lifetime.abort()
      reading?.abort()
      clearTimeout(previewTimer)
      observer?.disconnect()
      loaded?.dispose()
    } }
}
