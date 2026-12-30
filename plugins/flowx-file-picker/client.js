import { t } from './client.modules/locale.js'
import { createElement as h, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'

const css = `
.fx-file-picker {
  width:min(560px,95vw); max-height:92dvh; padding:18px; color:var(--fx-ink); background:var(--fx-card);
  border:1px solid var(--fx-border); border-radius:20px; box-shadow:0 12px 44px var(--fx-shadow-deep)
}
.fx-file-picker::backdrop { background:var(--fx-scrim) }
.fx-file-picker[open] { display:flex; flex-direction:column; gap:12px }
.fx-file-picker :is(header,form,footer,label,button) { display:flex; align-items:center; gap:6px }
.fx-file-picker header { justify-content:space-between; font-size:16px }
.fx-file-picker button { background:transparent; border:0; border-radius:9px; padding:7px 10px; flex:none }
.fx-file-picker button:enabled:hover { background:var(--fx-hover) }
.fx-file-picker button:disabled { cursor:default; opacity:.4 }
.fx-file-picker svg { flex:none }
.fx-file-picker form button { padding:7px }
.fx-file-picker input[type=text] { flex:1; min-width:0; background:var(--fx-input); border:1px solid var(--fx-border-strong);
  padding:8px; border-radius:9px; font:13px var(--fx-mono) }
.fx-picker-list { height:min(340px,48dvh); min-height:60px; border-block:1px solid var(--fx-border); padding:6px 0 }
.fx-picker-list button,.fx-picker-list .fx-picker-file { width:100%; text-align:left; gap:9px }
.fx-picker-list .fx-picker-file { display:flex; align-items:center; padding:7px 10px; color:var(--fx-label) }
.fx-picker-list button[aria-pressed=true] { background:var(--fx-tint) }
.fx-picker-list span { flex:1; overflow-wrap:anywhere; white-space:pre-wrap }
.fx-picker-list svg:first-child { color:var(--fx-blue) }
.fx-picker-list p { color:var(--fx-muted); text-align:center; margin:30px 0 }
.fx-picker-list [role=alert] { color:var(--fx-red) }
.fx-file-picker footer { justify-content:flex-end; flex-wrap:wrap }
.fx-file-picker label { margin-right:auto; color:var(--fx-muted) }
.fx-file-picker .fx-picker-confirm { background:var(--fx-ink); color:var(--fx-inverse); padding-inline:14px }
.fx-file-picker .fx-picker-confirm:enabled:hover { background:var(--fx-primary-hover) }
`

const icons = {
  home: 'M3 10l9-7 9 7v10h-6v-7H9v7H3Z',
  up: 'M12 21V4M5 11l7-7 7 7',
  folder: 'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20',
  file: 'M5 3h9l5 5v13H5ZM14 3v6h5',
  next: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
}
function icon(name) {
  return h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.6, 'aria-hidden': true }, h('path', { d: icons[name] }))
}

function FilePicker({ mode, initial, onClose, caption, note, onDownload, browse }) {
  const language = useSyncExternalStore(t.subscribe, t.snapshot)
  const dialog = useRef(null)
  const address = useRef(null)
  const [query, request] = useState({ path: initial, hidden: false, offset: 0 })
  const [path, edit] = useState(initial || '')
  const [list, setList] = useState(null)
  const [selected, select] = useState(null)
  const [error, fail] = useState('')
  const [loading, wait] = useState(true)
  const folder = mode === 'directory'
  const title = caption?.[language] || caption || (folder ? t('选择文件夹') : t('选择文件'))
  const cancel = () => onClose(null)
  const result = list?.cwd === path && !loading && !error && (folder ? path : selected)
  function navigate(path, hidden = query.hidden) {
    edit(path || '')
    setList(null)
    select(null)
    request({ path, hidden, offset: 0 })
  }
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    if (list) address.current.scrollLeft = address.current.scrollWidth
  }, [list])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      wait(true)
      fail('')
      try {
        const res = await fetch('/api/file-picker/list', {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-flowx-file-picker': '1' },
          body: JSON.stringify({ ...query, mode }), signal,
        })
        const data = await res.json()
        if (signal.aborted) return
        if (!res.ok) throw new Error(data.error?.message || t('无法打开这个文件夹'))
        edit(data.cwd)
        setList(previous => query.offset ? { ...data, entries: previous.entries.concat(data.entries) } : data)
      } catch (e) {
        if (!signal.aborted) fail(e.message)
      } finally {
        if (!signal.aborted) wait(false)
      }
    }
    load()
    return () => controller.abort()
  }, [query, mode])
  return createPortal(h('dialog', { ref: dialog, className: 'fx-file-picker', 'aria-label': title,
    onCancel: e => { e.stopPropagation(); cancel() } },
    h('style', null, css),
    h('header', null, h('strong', null, title),
      h('button', { 'aria-label': t('关闭选择器'), 'data-tooltip': '', onClick: cancel }, icon('close'))),
    note && h('div', { className: 'fx-scroll', style: { color: 'var(--fx-muted)', overflowWrap: 'anywhere', maxHeight: '16vh' } },
      typeof note === 'function' ? note() : note),
    h('form', { onSubmit: e => { e.preventDefault(); e.stopPropagation(); navigate(path) } },
      h('button', { type: 'button', 'data-tooltip': '', 'aria-label': t('主目录'), onClick: () => navigate() }, icon('home')),
      h('button', { type: 'button', 'data-tooltip': '', 'aria-label': t('上一级'), disabled: !list?.parent,
        onClick: () => navigate(list.parent) }, icon('up')),
      h('input', { ref: address, type: 'text', value: path, 'aria-label': t('主机目录'), required: true, disabled: loading,
        onChange: e => edit(e.target.value) }),
      h('button', { disabled: loading || !path }, t('前往'))),
    h('div', { className: 'fx-picker-list fx-scroll', 'aria-busy': loading, key: list?.cwd },
      list?.entries.map(entry => browse && !entry.directory
        ? h('div', { key: entry.path, className: 'fx-picker-file' }, icon('file'), h('span', null, entry.name))
        : h('button', { key: entry.path, 'data-tooltip': entry.path,
        'aria-pressed': entry.directory ? undefined : selected === entry.path,
        onClick: () => entry.directory ? navigate(entry.path) : select(entry.path),
        onDoubleClick: entry.directory ? undefined : () => onClose(entry.path) },
        icon(entry.directory ? 'folder' : 'file'), h('span', null, entry.name), entry.directory && icon('next'))),
      error ? h('p', { role: 'alert' }, error) : loading ? h('p', { role: 'status' }, t('正在读取目录…'))
        : list?.total === 0 && h('p', null, folder ? t('没有子文件夹') : t('文件夹为空')),
      !loading && list && list.entries.length < list.total && h('button', {
        onClick: () => request({ ...query, path: list.cwd, offset: list.entries.length }),
      }, t('加载更多（') + list.entries.length + ' / ' + list.total + '）')),
    h('footer', null,
      h('label', null, h('input', { type: 'checkbox', checked: query.hidden,
        onChange: e => navigate(list?.cwd ?? query.path, e.target.checked) }), t('显示隐藏项')),
      onDownload && h('button', { onClick: onDownload }, t('浏览器下载')),
      h('button', { onClick: cancel }, browse ? t('关闭') : t('取消')),
      !browse && h('button', { className: 'fx-picker-confirm', disabled: !result, onClick: () => onClose(result) },
        onDownload ? t('保存到当前文件夹') : folder ? t('选择当前文件夹') : t('选择文件')))), document.body)
}

export function apply(ctx) {
  ctx.provide('filePicker', FilePicker)
  let close
  ctx.effect(() => () => close?.(null))
  function openPicker({ allowDownload, ...props }, signal) {
    return new Promise(resolve => {
      close?.(null)
      const root = createRoot(document.createElement('div'))
      const cancel = () => finish(null)
      const finish = result => {
        if (close !== finish) return
        signal?.removeEventListener('abort', cancel)
        close = null
        root.unmount()
        resolve(result)
      }
      close = finish
      signal?.addEventListener('abort', cancel, { once: true })
      root.render(h(FilePicker, { ...props, onClose: finish,
        onDownload: allowDownload ? () => finish({ download: true }) : undefined }))
    })
  }
  ctx.provide('pickDirectory', (initial, signal) =>
    openPicker({ mode: 'directory', initial, caption: t.label('选择文件树根目录') }, signal))
  ctx.provide('pickExportDirectory', async ({ caption, note }) => {
    const result = await openPicker({ mode: 'directory', caption, note, allowDownload: true })
    return typeof result === 'string' ? { directory: result } : result
  })
  ctx.provide('browseDirectory', (initial, signal) =>
    openPicker({ mode: 'file', initial, caption: t.label('浏览主机目录'), browse: true }, signal))
}
