import { t } from './locale.js'
import { apiRequest } from '@flowx/client-modules/ui'
import { fileIcon, fileNote, focus, h, icon, request, tool } from './ui.js'

export function fileTree({ directory, onRoot, onError, open, create, signal }) {
  let loadingTree, pending, filterTimer, current, mode = 'tree'
  const title = (name, expanded, target) => {
    const button = h('button', { class: 'rb-row', 'aria-expanded': String(expanded), onClick() {
      target.hidden = !target.hidden
      button.setAttribute('aria-expanded', String(!target.hidden))
      if (target === changes && !target.hidden) refreshChanges()
    } }, icon('right', 13), name)
    target.hidden = !expanded
    return button
  }
  const changes = h('div', { class: 'rb-branch' })
  const all = h('div', { class: 'rb-branch' })
  const changedTitle = title(t('已更改的文件'), false, changes)
  const allTitle = title(t('所有文件'), true, all)
  const reload = tool('reload', t('刷新'), () => refresh())
  const tree = h('div', { class: 'rb-tree rb-scroll fx-scroll', 'aria-label': t('文件树') },
    changedTitle, changes, h('div', { class: 'rb-group' }, allTitle, reload), all)
  const results = h('div', { class: 'rb-tree rb-results-list rb-scroll fx-scroll', hidden: true })
  const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', onInput: search })
  const clear = tool('close', t('清除筛选'), () => { input.value = ''; search(); focus(input) })
  const mask = h('input', { type: 'text', placeholder: t('文件类型，如 *.ts'), 'aria-label': t('文件类型'), onInput: search })
  const panel = h('div', { class: 'rb-browser' },
    h('div', { class: 'rb-field' }, icon('search', 16), input, clear), mask, tree, results)
  function select(path) {
    current = path
    for (const row of panel.querySelectorAll('[data-path]')) {
      if (row.dataset.path === path) row.setAttribute('aria-current', 'true')
      else row.removeAttribute('aria-current')
    }
  }
  function bind(button, entry) {
    if (current === entry.path) button.setAttribute('aria-current', 'true')
    button.onclick = e => e.metaKey || e.ctrlKey ? create('folder', entry, directory()) : open(entry)
  }
  function row(entry) {
    const { name, path, status, directory, line, excerpt } = entry
    const button = h('button', { type: 'button', class: 'rb-row' + (line ? ' rb-match' : ''),
      dataset: { path, tooltip: path + (line ? ' · ' + line : '') } },
      icon(directory ? 'directory' : fileIcon(name), 14),
      h('span', {}, name + (line ? ':' + line : ''), line && h('small', {}, excerpt)),
      status && h('small', { dataset: { status } }, status))
    bind(button, entry)
    return button
  }
  let gitRequest
  async function refreshChanges() {
    gitRequest?.abort()
    const { signal } = gitRequest = new AbortController()
    if (!changes.childNodes.length) changes.append(fileNote('正在加载…'))
    try {
      const data = await request('changes', { cwd: directory() }, signal)
      if (signal.aborted) return
      const nodes = data.entries.map(row)
      if (!nodes.length) nodes.push(fileNote(data.repository === false ? '未检测到 Git 仓库' : '没有更改'))
      if (data.truncated) nodes.push(fileNote('仅显示前 1,000 个文件'))
      changes.replaceChildren(...nodes)
    } catch (error) {
      if (!signal.aborted) changes.replaceChildren(h('div', { class: 'rb-note', role: 'status' }, error.message))
    }
  }
  function search() {
    clearTimeout(filterTimer)
    pending?.abort()
    const query = input.value
    const contents = mode === 'search'
    tree.hidden = contents || !!query.trim()
    results.hidden = !tree.hidden
    clear.hidden = !query
    if (!query.trim()) {
      results.replaceChildren(fileNote('键入以搜索文件'))
      return
    }
    const { signal } = pending = new AbortController()
    results.replaceChildren(fileNote('正在搜索…'))
    filterTimer = setTimeout(async () => {
      try {
        const data = await request('search', { cwd: directory(), query, contents, hidden: true,
          mask: contents ? mask.value.trim() : undefined }, signal)
        if (signal.aborted) return
        const nodes = data.entries.map(row)
        if (!nodes.length) nodes.push(fileNote('没有匹配项'))
        if (data.truncated) nodes.push(fileNote('已达搜索上限，请缩小范围'))
        results.replaceChildren(...nodes)
      } catch (error) {
        if (!signal.aborted) results.replaceChildren(h('div', { class: 'rb-note', role: 'status' }, error.message))
      }
    }, 180)
  }
  const queries = { tree: '', search: '' }
  function translate() {
    changedTitle.lastChild.data = t('已更改的文件')
    allTitle.lastChild.data = t('所有文件')
    tree.setAttribute('aria-label', t('文件树'))
    reload.setAttribute('aria-label', t('刷新'))
    clear.setAttribute('aria-label', t('清除筛选'))
    mask.placeholder = t('文件类型，如 *.ts')
    mask.setAttribute('aria-label', t('文件类型'))
    input.placeholder = mode === 'tree' ? t('筛选文件…') : t('在文件中搜索…')
    input.setAttribute('aria-label', input.placeholder.slice(0, -1))
  }
  function setMode(value) {
    queries[mode] = input.value
    mode = value
    input.value = queries[mode]
    translate()
    mask.hidden = mode !== 'search'
    search()
  }
  panel.onkeydown = e => {
    if (e.isComposing) return
    if (e.key === 'Escape' && input.value) { e.preventDefault(); clear.click(); return }
    if (e.key === 'Enter' && e.target === input) results.querySelector('button')?.click()
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    const rows = [...(tree.hidden ? results : tree).querySelectorAll('.rb-row')].filter(row => !row.closest('[hidden]'))
    const index = rows.indexOf(e.target)
    const next = rows[index + (e.key === 'ArrowDown' ? 1 : -1)]
    e.preventDefault()
    focus(next || input)
    next?.scrollIntoView({ block: 'nearest' })
  }
  // Keep each existing branch mounted until all previously visible pages of
  // that directory have arrived. Collapsing it during a refresh wins.
  async function list(path, container, abort, offset = 0, more) {
    if (more) more.disabled = true
    const first = container === all
    const existing = new Map([...container.querySelectorAll(':scope > [data-path]')].map(row => [row.dataset.path, row]))
    try {
      const entries = []
      let total
      do {
        const data = await apiRequest('/file-picker/list', { method: 'POST', headers: { 'x-flowx-file-picker': '1' },
          signal: abort, body: { path, hidden: true, offset: offset + entries.length, mode: 'file' } })
        if (abort.aborted) return
        if (first) onRoot(data.cwd)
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
            dataset: { path, tooltip: path }, 'aria-expanded': directory ? 'false' : undefined },
            directory ? icon('right', 13) : icon(fileIcon(name), 14), h('span', {}, name))
        rows.push(button)
        if (!directory) {
          bind(button, entry)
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
            branch.append(fileNote('正在加载…'))
            void list(path, branch, loadingTree.signal)
          }
        }
      }
      const next = offset + entries.length
      if (next < total) {
        const button = h('button', { class: 'rb-row', dataset: { rbText: '加载更多' },
          onClick: () => list(path, container, abort, next, button) }, t('加载更多'))
        rows.push(button)
      }
      if (!total) rows.push(fileNote('此文件夹为空'))
      if (more) more.replaceWith(...rows)
      else {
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
      }
    } catch (e) {
      if (abort.aborted) return
      if (more) more.disabled = false
      if (existing.size) onError(e.message)
      else container.replaceChildren(h('div', { class: 'rb-error', role: 'alert' }, e.message))
    }
  }

  function refresh(reset = false) {
    loadingTree?.abort()
    loadingTree = new AbortController()
    if (reset) {
      gitRequest?.abort()
      changes.replaceChildren()
      all.replaceChildren()
      tree.scrollTop = 0
      input.value = queries.tree = queries.search = mask.value = ''
      search()
    }
    if (!changes.hidden) void refreshChanges()
    void list(directory(), all, loadingTree.signal)
  }
  signal.addEventListener('abort', () => {
    loadingTree?.abort()
    gitRequest?.abort()
    pending?.abort()
    clearTimeout(filterTimer)
  })
  setMode('tree')
  refresh()
  return { panel, select, setMode, translate, refresh, refreshChanges() { if (!changes.hidden) void refreshChanges() },
    focus: () => focus(input) }
}
