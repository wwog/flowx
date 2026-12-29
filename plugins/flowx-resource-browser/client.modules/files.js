import { apiRequest } from '@flowx/client-modules/ui'
import { confirmModal } from '@flowx/client-modules/modal'
import { basename, fileIcon, h, icon, request, tool } from './ui.js'

function language(cm, path) {
  const ext = path.split('.').pop().toLowerCase()
  if (/^[cm]?[jt]sx?$/.test(ext)) return cm.javascript({ typescript: ext.includes('ts'), jsx: ext.endsWith('x') })
  return ({ css: cm.css, html: cm.html, md: cm.markdown, json: cm.json })[ext]?.() ?? []
}

function editor(cm, path, content, changed) {
  const t = cm.tags
  const syntax = cm.HighlightStyle.define([
    { tag: [t.comment, t.meta], color: 'var(--fx-muted)' },
    { tag: [t.keyword, t.modifier, t.operatorKeyword], color: 'var(--fx-purple)' },
    { tag: [t.string, t.regexp], color: 'var(--fx-green)' },
    { tag: [t.propertyName, t.tagName, t.function(t.variableName)], color: 'var(--fx-blue)' },
    { tag: [t.number, t.bool, t.atom], color: 'var(--fx-amber)' },
    { tag: t.heading, fontWeight: 'bold' },
  ])
  const view = new cm.EditorView({
    doc: content,
    extensions: [cm.basicSetup, cm.syntaxHighlighting(syntax), language(cm, path),
      cm.EditorState.phrases.of({
        Find: '查找', Replace: '替换', next: '下一个', previous: '上一个', all: '全选', close: '关闭查找',
        'match case': '区分大小写', regexp: '正则', 'by word': '全词', replace: '替换', 'replace all': '全部替换',
        'Go to line': '跳转到行', go: '跳转', 'current match': '当前匹配', 'on line': '行号',
      }),
      cm.EditorView.contentAttributes.of({ 'aria-label': '编辑 ' + basename(path), spellcheck: 'false' }),
      cm.EditorView.updateListener.of(update => { if (update.docChanged) changed() })],
  })
  return view
}

export function files({ tab, cwd, target, create, ctx }) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let hidden = false, selected, loaded, reading, loadingTree, wideTree = true, smallTree = false, cm, saving = false
  let root = target?.directory ? target.path : target ? target.path.slice(0, target.path.lastIndexOf('/')) || '/' : cwd
  const tree = h('div', { class: 'rb-tree rb-scroll fx-scroll', 'aria-label': '文件树' })
  const view = h('div', { class: 'rb-view', hidden: true })
  const error = h('div', { class: 'rb-error', role: 'alert' })
  const split = h('div', { class: 'rb-split' }, tree, view)
  const title = h('button', { class: 'rb-path', onClick: choose })
  const pick = ctx.get('pickDirectory')
  const narrow = () => split.clientWidth < 590
  const toggle = tool('tree', '显示或隐藏文件树', () => {
    if (narrow()) smallTree = !smallTree
    else wideTree = !wideTree
    layout()
  })
  const showHidden = tool('hidden', '显示隐藏文件', () => {
    hidden = !hidden
    showHidden.setAttribute('aria-pressed', String(hidden))
    refresh()
  })
  const find = tool('search', '在文件中查找', () => cm.openSearchPanel(loaded.editor))
  const save = tool('save', '保存文件', write)
  const reload = tool('reload', '刷新', () => {
    if (view.hidden) refresh()
    else read(loaded.path, true)
  })
  const copy = tool('copy', '复制路径', async () => {
    try {
      await navigator.clipboard.writeText(view.hidden ? root : loaded.path)
      copy.replaceChildren(icon('check'))
      setTimeout(() => copy.replaceChildren(icon('copy')), 1100)
    } catch { error.textContent = '无法复制路径' }
  })
  const terminal = tool('terminal', '在当前目录打开终端', () => create('terminal', undefined, root))
  const bar = h('div', { class: 'rb-tools' }, toggle, title, showHidden, terminal, find, copy, reload, save)
  const node = h('div', { class: 'rb-pane' }, bar, error, split)

  function dirty() { return !!loaded?.editor && !loaded.editor.state.doc.eq(loaded.original) }
  function canClose() {
    if (saving) return false
    return !dirty() || confirmModal(node, { title: '放弃文件更改？', message: '“' + basename(loaded.path) + '”中未保存的修改会丢失。',
      action: '放弃更改', danger: true })
  }
  function update() {
    const changed = dirty()
    save.disabled = saving || !changed
    const path = loaded?.path
    tab.title(path ? fileIcon(path) : 'folder', path ? (changed ? '• ' : '') + basename(path) : '文件', path || root || '文件')
  }
  function layout() {
    tree.hidden = !!loaded && (narrow() ? !smallTree : !wideTree)
    view.hidden = !loaded || narrow() && smallTree
    toggle.hidden = !loaded
    toggle.setAttribute('aria-pressed', String(!tree.hidden))
    showHidden.hidden = terminal.hidden = tree.hidden
    save.hidden = find.hidden = view.hidden || !loaded?.editor
    title.textContent = view.hidden ? root || '文件' : basename(loaded.path)
    title.title = (view.hidden ? root : loaded.path) || '选择文件夹'
    title.disabled = !pick
    title.setAttribute('aria-label', '选择文件树根目录 · ' + title.title)
    loaded?.editor?.requestMeasure()
  }
  async function choose() {
    const next = await pick(root, signal)
    if (typeof next !== 'string' || next === root || !await canClose()) return
    reading?.abort()
    root = next
    loaded?.editor?.destroy()
    loaded = selected = null
    view.replaceChildren()
    layout()
    update()
    refresh(true)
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
    } catch (e) {
      if (!signal.aborted) error.textContent = e.message
    } finally { saving = false; update() }
  }
  node.onkeydown = event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void write() }
  }
  async function read(path, force = false) {
    reading?.abort()
    const controller = reading = new AbortController()
    if (!force && loaded?.path === path) { smallTree = false; layout(); return }
    error.textContent = ''
    try {
      const data = await request('file', { path }, controller.signal)
      if (data.directory && !controller.signal.aborted) {
        root = path
        refresh(true)
        return
      }
      if (!data.image) cm ??= await import('./editor-vendor.js')
      if (signal.aborted || controller.signal.aborted || !await canClose() || controller.signal.aborted) return
      const old = loaded?.editor
      const editorView = data.image ? null : editor(cm, path, data.content, update)
      loaded = { path, editor: editorView, version: data.version, original: editorView?.state.doc,
        newline: data.content?.includes('\r\n') ? '\r\n' : '\n' }
      const scrollTop = old?.scrollDOM.scrollTop
      const scrollLeft = old?.scrollDOM.scrollLeft
      view.replaceChildren(editorView?.dom ?? h('img', { src: data.image, alt: basename(path) }))
      if (force && old && editorView) {
        editorView.scrollDOM.scrollTop = scrollTop
        editorView.scrollDOM.scrollLeft = scrollLeft
      }
      old?.destroy()
      selected?.removeAttribute('aria-current')
      selected = [...tree.querySelectorAll('[data-path]')].find(row => row.dataset.path === path)
      selected?.setAttribute('aria-current', 'true')
      smallTree = false
      layout()
      update()
    } catch (e) {
      if (!controller.signal.aborted) error.textContent = e.message
    }
  }
  // Keep each existing branch mounted until all previously visible pages of
  // that directory have arrived. Collapsing it during a refresh wins.
  async function list(path, container, abort, offset = 0, more) {
    if (more) more.disabled = true
    const first = container === tree
    const existing = new Map([...container.querySelectorAll(':scope > [data-path]')].map(row => [row.dataset.path, row]))
    try {
      const entries = []
      let total
      do {
        const data = await apiRequest('/file-picker/list', { method: 'POST', headers: { 'x-flowx-file-picker': '1' },
          signal: abort, body: { path, hidden, offset: offset + entries.length, mode: 'file' } })
        if (abort.aborted) return
        if (first) { root = data.cwd; layout(); update() }
        entries.push(...data.entries)
        total = data.total
        if (!data.entries.length) break
      } while (!more && entries.length < Math.min(total, existing.size))
      const rows = []
      for (const entry of entries) {
        const { directory, name, path } = entry
        const old = existing.get(path)
        const button = old && old.hasAttribute('aria-expanded') === !!directory ? old :
          h('button', { type: 'button', class: 'rb-row' + (directory ? '' : ' rb-leaf'),
            title: path, dataset: { path }, 'aria-expanded': directory ? 'false' : undefined },
            directory && icon('right', 13), icon(directory ? 'directory' : fileIcon(name)), h('span', {}, name))
        rows.push(button)
        if (!directory) {
          if (loaded?.path === path) { selected = button; button.setAttribute('aria-current', 'true') }
          button.onclick = e => e.metaKey || e.ctrlKey ? create('folder', entry) : read(path)
          continue
        }
        const branch = button.nextElementSibling ?? h('div', { class: 'rb-branch', hidden: true })
        rows.push(branch)
        if (branch.hidden) branch.replaceChildren()
        else void list(path, branch, abort)
        button.onclick = () => {
          branch.hidden = !branch.hidden
          button.setAttribute('aria-expanded', String(!branch.hidden))
          if (!branch.hidden && !branch.childNodes.length) {
            branch.append(h('div', { class: 'rb-note' }, '正在加载…'))
            void list(path, branch, loadingTree.signal)
          }
        }
      }
      const next = offset + entries.length
      if (next < total) {
        const button = h('button', { class: 'rb-row', onClick: () => list(path, container, abort, next, button) }, '加载更多')
        rows.push(button)
      }
      if (!total) rows.push(h('div', { class: 'rb-note' }, '此文件夹为空'))
      if (more) more.replaceWith(...rows)
      else {
        const top = container.scrollTop
        let cursor = container.firstChild
        for (const row of rows) {
          if (row === cursor) cursor = cursor.nextSibling
          else container.insertBefore(row, cursor)
        }
        while (cursor) {
          const next = cursor.nextSibling
          cursor.remove()
          cursor = next
        }
        container.scrollTop = top
      }
    } catch (e) {
      if (abort.aborted) return
      if (more) more.disabled = false
      if (first || existing.size) error.textContent = e.message
      else container.replaceChildren(h('div', { class: 'rb-error', role: 'alert' }, e.message))
    }
  }
  function refresh(reset = false) {
    error.textContent = ''
    loadingTree?.abort()
    loadingTree = new AbortController()
    if (reset) tree.replaceChildren()
    void list(root, tree, loadingTree.signal)
  }
  const observer = window.ResizeObserver && new ResizeObserver(layout)
  observer?.observe(split)
  update()
  layout()
  refresh()
  if (target && !target.directory) void read(target.path)
  return { node, layout, canClose, dirty, dispose() {
    lifetime.abort()
    reading?.abort()
    loadingTree?.abort()
    observer?.disconnect()
    loaded?.editor?.destroy()
  } }
}
