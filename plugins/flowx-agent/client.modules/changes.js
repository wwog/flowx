import { t } from './locale.js'
import { createElement as h, Fragment, memo, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { icon, Reveal, useAction, useAgentRead } from './ui.js'
import { codeTokens } from './markdown.js'
import { absolutePath, ResourceContext } from './resources.js'
import { diffCss } from './style.js'

export function stats({ added, removed }) {
  return h('span', { className: 'ag-change-stats' },
    h('span', null, '+' + added), h('span', null, '-' + removed))
}

// Highlight the changed part of a replacement without losing the syntax spans.
function sourceLine(text, language, other) {
  let start = 0, end = 0, offset = 0
  if (other != null) {
    while (start < text.length && text[start] === other[start]) start++
    let suffix = 0
    while (suffix < Math.min(text.length, other.length) - start && text.at(-1 - suffix) === other.at(-1 - suffix)) suffix++
    end = text.length - suffix
    // Keep surrogate pairs together when two emoji share one code unit.
    if (start > 0 && /[\uD800-\uDBFF]/.test(text[start - 1])) start--
    if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end++
  }
  function spans(nodes) {
    return nodes.map((node, key) => {
      if (node.type !== 'text') return h('span', { key, className: node.properties.className.join(' ') }, spans(node.children))
      const from = Math.max(0, start - offset)
      const to = end - offset
      offset += node.value.length
      if (to <= from || from >= node.value.length) return node.value
      return [node.value.slice(0, from), h('mark', { key }, node.value.slice(from, to)), node.value.slice(to)]
    })
  }
  return spans(codeTokens(text, language))
}

const Diff = memo(function Diff({ preview, path }) {
  const language = path.split('.').at(-1)
  const { lines, truncated } = preview
  if (!lines.length) return h('div', { className: 'ag-diff-note' }, truncated ? t('差异过长，未保留完整内容') : t('没有可预览的文本差异'))
  return h('div', { className: 'ag-diff-body', tabIndex: 0, 'aria-label': t('文件差异') },
    lines.map(([sign, number, text], key) => {
      if (sign === 'gap') return h('div', { key, className: 'ag-diff-gap' }, number + t(' 行未更改'))
      const other = sign === '-' && lines[key + 1]?.[0] === '+' ? lines[key + 1][2]
        : sign === '+' && lines[key - 1]?.[0] === '-' ? lines[key - 1][2] : null
      return h('div', { key, className: 'ag-diff-line', 'data-sign': sign },
        h('span', { className: 'ag-diff-num', 'aria-hidden': true }, number),
        h('code', null, sourceLine(text, language, other)))
    }),
    truncated && h('div', { className: 'ag-diff-note' }, t('仅显示部分差异')))
})

function diffBody(file, preview, error) {
  return preview ? h(Diff, { preview, path: file.path })
    : h('div', { className: 'ag-diff-note' }, error ? t('无法加载文件差异') : t('正在加载…'))
}

export function DiffCard({ file, preview = file.preview, error, ...props }) {
  return h('div', { className: 'ag-diff ag-inline-diff', role: 'region', 'aria-label': file.path, ...props },
    h('div', { className: 'ag-diff-head' }, h('span', null, file.path), stats(file)),
    diffBody(file, preview, error))
}

function usePreview(chat, turn, index) {
  return useAgentRead(chat && '/chats/' + encodeURIComponent(chat) + '/file-preview', { body: { turn, index } })
}

function Review({ file, chat, turn, index, preview, openFile }) {
  const { data, error } = usePreview(preview ? null : chat, turn, index)
  return h('section', { className: 'ag-review', 'aria-label': file.path },
    h('style', null, diffCss),
    h('header', null, t('本轮改动'), stats(file), h('button', { type: 'button', onClick: openFile }, t('打开文件'))),
    diffBody(file, preview || data, error))
}

// Only shorten labels. The original path and index still identify the file
// when opening the working copy or requesting a saved preview.
function changePaths(changes, cwd) {
  const base = cwd && cwd.replace(/\/+$/, '') + '/'
  const paths = changes.map(({ path }) => {
    if (!path.startsWith('/') && !path.startsWith('../')) {
      // Some repository-relative paths repeat the working directory's suffix.
      const name = path.replace(/^\.\//, '')
      if (base) {
        for (let end = name.lastIndexOf('/', base.length); end > 0; end = name.lastIndexOf('/', end - 1)) {
          if (base.endsWith('/' + name.slice(0, end + 1))) return name.slice(end + 1)
        }
      }
      return name
    }
    const absolute = absolutePath(path, cwd)
    if (base && absolute?.startsWith(base)) return absolute.slice(base.length)
    return absolute || path
  })
  // A temporary checkout can be gone already. For external files keep the
  // last shared directory plus the distinct subpaths within that checkout.
  const outside = paths.filter(path => path.startsWith('/') || path.startsWith('../'))
  if (!outside.length) return new Set(paths).size === paths.length ? paths : changes.map(file => file.path)
  const common = outside[0].split('/').slice(0, -1)
  for (const path of outside.slice(1)) {
    const parts = path.split('/')
    let n = 0
    while (n < common.length && n < parts.length - 1 && common[n] === parts[n]) n++
    common.length = n
  }
  const labels = paths.map(path => {
    if (!path.startsWith('/') && !path.startsWith('../')) return path
    return path.split('/').slice(Math.max(0, common.length - 1)).join('/')
  })
  return new Set(labels).size === labels.length ? labels : changes.map(file => file.path)
}

function ReviewFile({ chat, turn, index, file, label, openFile }) {
  const [expanded, expand] = useState(index < 3)
  const { data, error } = usePreview(expanded ? chat : null, turn, index)
  return h('div', { className: 'ag-review-file' },
    h('div', { className: 'ag-review-bar' },
      h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => expand(!expanded) },
        icon('right', 14), h('span', null, label), stats(file)),
      openFile && h('button', { type: 'button', onClick: openFile, 'aria-label': t('打开文件 ') + file.path }, t('打开文件'))),
    expanded && diffBody(file, data, error))
}

function ReviewList({ changes, paths, chat, turn, total, openFile, cwd, close }) {
  return h('div', { className: 'ag-review', role: 'region', 'aria-label': t('本轮改动') },
    h('style', null, diffCss),
    h('header', null, t('本轮改动 · ') + changes.length + t(' 个文件'), stats(total),
      close && h('button', { type: 'button', onClick: close, 'aria-label': t('关闭更改预览') }, icon('close'))),
    h('div', { className: 'ag-review-list' }, changes.map((file, index) => {
      const path = absolutePath(file.path, cwd)
      return h(ReviewFile, { key: index, file, index, chat, turn, label: paths[index],
        openFile: openFile && path && (() => openFile(path)) })
    })))
}

function ReviewDialog({ close, visit, ...props }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    visit?.addEventListener('abort', close, { once: true })
    return () => {
      visit?.removeEventListener('abort', close)
      if (dialog.open) dialog.close()
    }
  }, [])
  return h('dialog', { ref, className: 'ag-table-preview ag-review-dialog', 'aria-label': t('查看更改'),
    onCancel: e => { e.preventDefault(); close() }, onClick: e => { if (e.target === e.currentTarget) close() } },
    h(ReviewList, { ...props, close }))
}

// Tabs can outlive the chat. Keep only the saved review's inputs.
function reviewTab(props) {
  return openFile => {
    const node = document.createElement('div')
    node.style.display = 'contents'
    const root = createRoot(node)
    root.render(h(props.changes ? ReviewList : Review, { ...props, openFile }))
    return { node, dispose: () => root.unmount() }
  }
}

function Preview({ id, file, chat, turn, index, close, snapshot }) {
  const ref = useRef(null)
  const { data: preview, error } = usePreview(chat, turn, index)
  useImperativeHandle(snapshot, () => preview, [preview])
  useLayoutEffect(() => {
    const panel = ref.current
    const row = panel.previousElementSibling
    const list = row.closest('.ag-messages')
    // WebKit 17 supports top-layer popovers but lacks CSS anchor positioning.
    const rect = row.getBoundingClientRect()
    const above = rect.top - 8
    const below = window.innerHeight - rect.bottom - 8
    const up = above >= Math.min(280, below)
    const width = Math.min(640, rect.width * .9)
    Object.assign(panel.style, {
      width: width + 'px', left: rect.left + (rect.width - width) / 2 + 'px',
      maxHeight: Math.min(320, up ? above : below) + 'px',
      [up ? 'bottom' : 'top']: (up ? window.innerHeight - rect.top : rect.bottom) + 'px',
    })
    panel.showPopover?.()
    function dismiss(e) {
      if (e.key === 'Escape' || (e.type === 'pointerdown' && !panel.parentNode.contains(e.target))) {
        if (e.key === 'Escape' && panel.contains(document.activeElement)) row.focus({ preventScroll: true })
        close()
      }
    }
    const controller = new window.AbortController()
    const { signal } = controller
    document.addEventListener('keydown', dismiss, { signal })
    document.addEventListener('pointerdown', dismiss, { capture: true, signal })
    list.addEventListener('scroll', close, { signal })
    window.addEventListener('resize', close, { signal })
    return () => controller.abort()
  }, [])
  return h(DiffCard, { id, ref, popover: 'manual', className: 'ag-diff', file, preview, error })
}

export function FileChanges({ turn: { id: turn, chat, changes, patchAction } }) {
  const { browser, cwd, visit, applyPatch } = useContext(ResourceContext) || {}
  const { busy, run } = useAction()
  const [review, setReview] = useState(false)
  const paths = useMemo(() => changePaths(changes, cwd), [changes, cwd])
  const single = changes.length === 1
  const snapshot = useRef(null)
  const [expanded, expand] = useState(false)
  const [active, show] = useState(null)
  const id = useId()
  const timer = useRef()
  const cancel = () => clearTimeout(timer.current)
  useEffect(() => cancel, [])
  function open(index, delay = 0) {
    cancel()
    if (delay) timer.current = setTimeout(() => show(index), delay)
    else show(index)
  }
  const total = { added: 0, removed: 0 }
  for (const file of changes) {
    total.added += file.added
    total.removed += file.removed
  }
  const overview = { chat, turn, changes, paths, cwd, total }
  function view() {
    open(null)
    if (!browser) return setReview(true)
    if (single) return openFile(0)
    browser.open({ title: t('本轮改动'), review: reviewTab(overview) }, cwd)
  }
  function openFile(index, event) {
    const file = changes[index]
    const path = absolutePath(file.path, cwd)
    if (!browser || !path) return open(index)
    const target = { path }
    if (!event?.metaKey && !event?.ctrlKey) {
      target.review = reviewTab({ file, chat, turn, index, preview: active === index && snapshot.current })
    }
    open(null)
    browser.open(target, cwd)
  }
  function heading(title) {
    return h(Fragment, null, icon('changes', 22), h('span', { className: 'ag-change-label' },
      h('span', null, title), stats(total),
      h('span', { className: 'ag-change-hint', 'aria-hidden': true }, t('查看更改'), icon('expand', 12))))
  }
  function row(file, index) {
    const path = paths[index]
    const split = path.lastIndexOf('/') + 1
    const selected = active === index
    return h('div', { key: index, className: single ? 'ag-single-change' : undefined,
      onPointerEnter: e => {
        if (e.pointerType === 'touch' || e.buttons) return
        if (selected) return cancel()
        show(null)
        open(index, 1000)
      },
      onPointerLeave: e => { if (e.pointerType !== 'touch') open(null, 120) },
      onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) open(null) },
    },
      h('button', { className: single ? 'ag-change-row ag-change-summary' : 'ag-change-row',
        type: 'button', 'aria-expanded': selected, 'aria-controls': selected ? id : undefined,
        'aria-label': (single ? t('已编辑 ') : '') + file.path + ' +' + file.added + ' -' + file.removed,
        onFocus: e => { if (e.target.matches(':focus-visible')) open(index) },
        onClick: e => openFile(index, e),
      }, single ? heading(t('已编辑 ') + path.slice(split)) : h(Fragment, null,
        h('span', { className: 'ag-change-path' },
          h('span', null, path.slice(0, split)), h('span', null, path.slice(split))), stats(file))),
      selected && h(Preview, { id, file, chat, turn, index, snapshot, close: () => open(null) }))
  }
  const reapply = patchAction === 'reapply'
  return h('div', { className: 'ag-changes' },
    h('div', { className: 'ag-changes-head' },
      single ? row(changes[0], 0) : h('button', { className: 'ag-change-summary', type: 'button',
        'aria-label': t('查看更改，已编辑 ') + changes.length + t(' 个文件'), onClick: view },
        heading(t('已编辑 ') + changes.length + t(' 个文件'))),
      h('div', { className: 'ag-change-actions' },
        h('button', { className: 'ag-change-undo', type: 'button', disabled: busy || !patchAction || !applyPatch,
          'aria-busy': busy, 'data-tooltip': !patchAction ? t('本轮没有可安全撤销的完整补丁') : undefined,
          onClick: () => run(() => applyPatch(turn, patchAction)) },
        reapply ? t('重新应用') : t('撤销'), icon(reapply ? 'redo' : 'undo', 13)),
        h('button', { className: 'ag-change-view', type: 'button', onClick: view }, t('查看更改')))),
    !single && changes.slice(0, 3).map(row),
    changes.length > 3 && h(Reveal, { open: expanded }, () => changes.slice(3).map((file, i) => row(file, i + 3))),
    changes.length > 3 && h('button', { type: 'button', className: 'ag-change-more',
      'aria-expanded': expanded, onClick: () => expand(!expanded) },
      expanded ? t('收起') : t('再显示 ') + (changes.length - 3) + t(' 个文件'), icon('right', 14)),
    review && h(ReviewDialog, { ...overview, visit, close: () => setReview(false) }))
}
