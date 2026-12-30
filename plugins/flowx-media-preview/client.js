import { t } from './client.modules/locale.js'
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const css = `
.fx-media-grid { display:grid; gap:6px; grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr)) }
.fx-media-grid button.fx-media-thumb {
  display:flex; padding:0; align-items:center; justify-content:center; width:100%; min-width:0; overflow:hidden;
  border:none; border-radius:8px; background:var(--fx-panel-2); color:var(--fx-muted); font-size:13px;
  aspect-ratio:16/10; max-height:min(36vh,280px); outline-offset:-2px;
}
.fx-media-grid button.fx-media-thumb:disabled { cursor:default }
.fx-media-grid .fx-media-thumb img { display:block; width:100%; height:100%; object-fit:contain }
.fx-media-viewer {
  position:fixed; inset:0; width:100%; height:100%; max-width:none; max-height:none; margin:0;
  padding:16px; border:0; background:transparent; color:var(--fx-ink); overflow:hidden;
}
.fx-media-viewer::backdrop { background:rgba(10,11,14,.87) }
.fx-media-viewer[open] { display:grid; grid-template-rows:minmax(0,1fr) auto; gap:14px }
.fx-media-stage { display:flex; overscroll-behavior:contain; min-width:0 }
.fx-media-stage img {
  margin:auto; flex:none; display:block; max-width:100%; max-height:100%;
  user-select:none; -webkit-user-select:none;
}
.fx-media-stage.actual img { max-width:none; max-height:none }
.fx-media-controls {
  justify-self:center; display:flex; align-items:center; gap:2px; max-width:100%; padding:4px;
  border-radius:24px; background:var(--fx-card); color:var(--fx-ink); font-variant-numeric:tabular-nums;
}
.fx-media-controls button {
  display:flex; justify-content:center; align-items:center; gap:5px; padding:0 9px; height:34px; min-width:34px;
  border-radius:18px; border:none; background:transparent; white-space:nowrap; outline-offset:-2px;
}
.fx-media-controls button:hover { background:var(--fx-hover) }
.fx-media-controls span { padding:0 4px; white-space:nowrap }
.fx-media-controls svg { flex:none }
@media (max-width:340px) { .fx-media-controls button { padding:0 6px } .fx-media-controls button svg + span { display:none } }
`

const icons = {
  prev: 'm14 5-7 7 7 7', next: 'm10 5 7 7-7 7', close: 'M6 6l12 12M6 18 18 6',
  actual: 'M10 4H4v6m10-6h6v6M4 14v6h6m10-6v6h-6',
  fit: 'M4 10h6V4m10 6h-6V4M4 14h6v6m10-6h-6v6',
}

function control(name, label, onClick, caption) {
  return h('button', { type: 'button', onClick, 'aria-label': label, 'data-tooltip': '' },
    h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.7, 'aria-hidden': true },
    h('path', { d: icons[name] })), caption && h('span', null, label))
}

function Viewer({ images, position, select, trigger, close }) {
  const dialog = useRef(null)
  const stage = useRef(null)
  const point = useRef(null)
  // A slower previous thumbnail may become ready while the viewer is open.
  const index = images.findIndex(image => image.position === position)
  const [actual, zoom] = useState(false)
  const image = images[index]
  const multiple = images.length > 1
  const change = step => {
    select(images[(index + step + images.length) % images.length].position)
    zoom(false)
  }
  useLayoutEffect(() => {
    const node = dialog.current
    if (node.showModal) node.showModal()
    else node.open = true
    return () => {
      node.close?.()
      if (trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])
  useLayoutEffect(() => {
    const area = stage.current
    // Center the clicked part of a large screenshot when switching to natural size.
    const { x, y } = point.current || { x: .5, y: .5 }
    area.scrollLeft = actual ? x * area.scrollWidth - area.clientWidth / 2 : 0
    area.scrollTop = actual ? y * area.scrollHeight - area.clientHeight / 2 : 0
    point.current = null
  }, [actual, position])
  function key(event) {
    if (event.key === 'Escape') close()
    else if (multiple && event.key === 'ArrowRight') change(1)
    else if (multiple && event.key === 'ArrowLeft') change(-1)
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  return createPortal(h('dialog', {
    className: 'fx-media-viewer', ref: dialog, 'aria-label': t('图片预览'), onKeyDown: key,
    onCancel: e => { e.preventDefault(); close() },
    onClick: e => { if (e.target === dialog.current || e.target === stage.current) close() },
  },
  h('div', { ref: stage, className: 'fx-media-stage fx-scroll' + (actual ? ' actual' : '') },
    h('img', { src: image.src, alt: image.alt, referrerPolicy: 'no-referrer', draggable: false, onClick: event => {
      const rect = event.currentTarget.getBoundingClientRect()
      point.current = { x: (event.clientX - rect.x) / rect.width, y: (event.clientY - rect.y) / rect.height }
      zoom(!actual)
    } })),
  h('div', { className: 'fx-media-controls' },
    multiple && control('prev', t('上一张'), () => change(-1)),
    multiple && h('span', { 'aria-live': 'polite' }, (index + 1) + ' / ' + images.length),
    multiple && control('next', t('下一张'), () => change(1)),
    control(actual ? 'fit' : 'actual', actual ? t('适应窗口') : t('原始尺寸'), () => zoom(!actual), true),
    control('close', t('关闭预览'), close))), document.body)
}

// Each slot owns its request and URL. Appending to a live gallery must not
// reopen earlier files, which may already have disappeared from disk.
function ImageLoader({ image, index, update }) {
  const source = image.key ?? image
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let src
    function set(state) {
      update(previous => {
        if (!state && !previous[index]) return previous
        const next = previous.slice()
        next[index] = state && { source, ...state }
        return next
      })
    }
    function release() {
      if (src) URL.revokeObjectURL(src)
      src = null
    }
    function failed() {
      if (signal.aborted) return
      release()
      set({ retry: load })
    }
    async function load() {
      set(null)
      try {
        const blob = await image.load(signal)
        if (signal.aborted) return
        src = URL.createObjectURL(blob)
        set({ src, failed })
      } catch { failed() }
    }
    load()
    return () => {
      controller.abort()
      release()
      set(null)
    }
  }, [source, index, update])
  return null
}

// Each entry supplies either an existing src or a load(signal) returning a Blob.
// The thumbnails and the dialog share the same temporary URLs.
function MediaPreview({ images, renderThumbnail, onUnavailable, inline }) {
  const [loaded, update] = useState([])
  const [active, show] = useState(null)
  const sources = images.map((image, i) => ({
    position: i, alt: image.alt || t('图片 ') + (i + 1),
    ...(image.src ? { src: image.src } : loaded[i]?.source === (image.key ?? image) && loaded[i]),
  }))
  const unavailable = sources.length > 0 && sources.every(image => image.retry)
  useEffect(() => { if (unavailable) onUnavailable?.() }, [unavailable, onUnavailable])
  const ready = sources.filter(image => image.src)
  const thumbnails = sources.map(({ src, alt, retry, failed }, index) => h('button', {
      type: 'button', key: index, className: 'fx-media-thumb' + (retry ? ' failed' : ''),
      disabled: !src && !retry, 'aria-label': (retry ? t('重试加载') : t('放大查看')) + alt,
      onClick: retry || (e => show({ index, trigger: e.currentTarget })),
    }, src ? h('img', { src, alt, referrerPolicy: 'no-referrer', draggable: false, onError: () => {
      if (active?.index === index) show(null)
      failed?.()
    } }) : retry ? t('图片加载失败，点击重试') : t('正在加载图片…')))
  return h(inline ? 'span' : 'div', { className: 'fx-media-grid' },
    images.map((image, index) => image.load && h(ImageLoader, { key: index, image, index, update })),
    renderThumbnail ? thumbnails.map(renderThumbnail) : thumbnails,
    active && sources[active.index]?.src && h(Viewer, { images: ready, position: active.index,
      select: index => show({ ...active, index }), trigger: active.trigger, close: () => show(null) }))
}

export function apply(ctx) {
  ctx.provide('mediaPreview', MediaPreview)
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  })
}
