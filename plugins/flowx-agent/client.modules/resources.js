import { t } from './locale.js'
import { createContext, createElement as h, useContext, useEffect, useId, useRef, useState } from 'react'
import { icon, PreviewContext, Reveal, useDisclosure } from './ui.js'

export const ResourceContext = createContext(null)

const inlineImage = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[a-z0-9+/]+={0,2}$/i
const imageFile = /\.(?:a?png|jpe?g|gif|webp|avif|bmp|ico|tiff?|svg)$/i
const hashPosition = /#L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C(\d+))?)?$/
const colonPosition = /:(\d+)(?::(\d+))?(?:[-–](\d+)(?::(\d+))?)?$/

// Parse positions before decoding the path. An escaped # or : belongs to
// the filename. The editor takes one-based lines and zero-based columns.
export function destination(href, image) {
  if (!href || /[\x00-\x1f\x7f\\]/.test(href)) return
  if (image && inlineImage.test(href)) return { src: href }
  if (/^www\./i.test(href)) href = 'https://' + href
  if (/^https?:\/\//i.test(href)) {
    if (!URL.canParse(href)) return
    const url = new URL(href)
    if (!url.username && !url.password) return { url: href }
    return
  }

  let path = href.replace(/^file:\/\/(?:localhost)?(?=\/)/i, '').replace(/^(?:file|sandbox):(?=\/)/i, '')
  if (/^[a-z][a-z0-9+-]*:/i.test(path)) return
  const position = hashPosition.exec(path) || (!/[?#]/.test(path) && colonPosition.exec(path))
  if (position) path = path.slice(0, position.index)
  path = path.split(/[?#]/, 1)[0]
  if (!path || path.startsWith('//') || /%2f/i.test(path)) return
  try { path = decodeURIComponent(path) } catch { return }
  if (/[\x00-\x1f\x7f\\]|^[^/]*:/.test(path) || path.startsWith('~/')) return

  const target = { path, directory: path.endsWith('/') }
  if (position && !target.directory) {
    const [line, column, endLine, endColumn] = position.slice(1).map(value => Number.isSafeInteger(+value) ? +value : 0)
    if (line > 0) {
      target.line = line
      if (column > 0) target.column = column - 1
      if (endLine >= line) {
        target.endLine = endLine
        if (endColumn > 0) target.endColumn = endColumn - 1
      }
    }
  }
  return target
}

// A code span can stand for a single file reference. Keep its label literal
// so Markdown inside the example can never load an image or add a second link.
export function inlineFile(text) {
  let href, label
  if (text.startsWith('@')) href = text.slice(1)
  else {
    const parts = /^\[((?:[^\]\\]|\\.)+)\]\(((?:[^)\\]|\\.)+)\)$/.exec(text)
    if (!parts) return
    const unescape = part => part.trim().replace(/\\([!-/:-@[-`{-~])/g, '$1')
    label = unescape(parts[1])
    href = unescape(parts[2])
    if (!label) return
  }
  const target = destination(href)
  if (!target?.path) return
  const { path, directory, line } = target
  const explicit = label && (path.startsWith('/') || directory)
  if (!explicit && !line && !/[^/]\.(?!\d+$)[\p{L}\d_-]+$/u.test(path)) return
  if (!label || label === href || label === path) label = path.split('/').filter(Boolean).at(-1) || path
  return { target, label }
}

export function absolutePath(path, cwd) {
  if (!path.startsWith('/') && !cwd) return
  const parts = path.startsWith('/') ? [] : cwd.split('/').filter(Boolean)
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return '/' + parts.join('/')
}

// One floating hint for the transcript. Keep it outside the scroll area so
// tables and folded work groups cannot clip it or move when it appears.
export function useResourceHints(list, visit) {
  const id = useId()
  useEffect(() => {
    if (visit?.aborted) return
    const root = list.current
    const lifetime = new window.AbortController()
    const { signal } = lifetime
    const tip = document.createElement('div')
    tip.id = id
    tip.className = 'ag-resource-tip'
    tip.setAttribute('role', 'tooltip')
    let owner, timer
    const changes = new window.MutationObserver(() => {
      if (!owner?.isConnected || owner.dataset.resourceHint !== tip.textContent) hide()
    })
    function hide() {
      if (!owner) return
      window.clearTimeout(timer)
      changes.disconnect()
      owner.removeAttribute('aria-describedby')
      owner = null
      tip.remove()
    }
    function show() {
      if (!owner?.isConnected) return hide()
      tip.textContent = owner.dataset.resourceHint
      tip.classList.toggle('ag-read-tip', owner.classList.contains('ag-file'))
      document.body.append(tip)
      const { top, bottom, left, width } = owner.getBoundingClientRect()
      const x = left + (width - tip.offsetWidth) / 2
      const above = top - 2 - tip.offsetHeight
      tip.style.left = Math.max(8, Math.min(x, window.innerWidth - 8 - tip.offsetWidth)) + 'px'
      tip.style.top = Math.max(8, above >= 8 ? above : Math.min(bottom + 4, window.innerHeight - tip.offsetHeight - 8)) + 'px'
      owner.setAttribute('aria-describedby', id)
      changes.observe(root, { childList: true, subtree: true, attributeFilter: ['data-resource-hint'] })
    }
    function enter(event) {
      if (event.pointerType === 'touch' || event.buttons ||
          event.type === 'focusin' && !document.documentElement.hasAttribute('data-fx-keyboard')) return
      const link = event.target.closest('[data-resource-hint]')
      if (!link || owner === link) return
      hide()
      owner = link
      timer = window.setTimeout(show, 240)
    }
    function leave(event) {
      if (!owner?.contains(event.relatedTarget)) hide()
    }
    for (const type of ['pointerover', 'focusin']) root.addEventListener(type, enter, { signal })
    for (const type of ['pointerout', 'focusout']) root.addEventListener(type, leave, { signal })
    for (const type of ['scroll', 'resize', 'pointerdown', 'click', 'keydown', 'blur']) {
      window.addEventListener(type, hide, { signal, capture: true })
    }
    const dispose = () => { lifetime.abort(); hide() }
    visit?.addEventListener('abort', dispose, { once: true })
    return () => { visit?.removeEventListener('abort', dispose); dispose() }
  }, [list, visit, id])
}

export function ResourceLink({ target, title, label, children, activity }) {
  const { browser, cwd } = useContext(ResourceContext) || {}
  if (target.url) {
    return h('a', { href: target.url, 'data-tooltip': browser ? undefined : title, 'data-resource-hint': browser ? target.url : undefined,
      rel: 'noreferrer', target: browser ? undefined : '_blank',
      onClick: browser && (event => { event.preventDefault(); browser.open(target) }) }, children)
  }
  const path = absolutePath(target.path, cwd)
  if (!browser || !path) return h('span', null, children)
  const point = (line, column) => line + (column == null ? '' : ':' + (column + 1))
  const start = target.line ? ':' + point(target.line, target.column) : ''
  const end = target.endLine ? '–' + point(target.endLine, target.endColumn) : ''
  const props = { type: 'button', role: 'link', 'data-resource-hint': path + start + end,
    onClick: () => browser.open({ ...target, path }, cwd) }
  if (activity) return h('button', { ...props, className: 'ag-file' }, children)
  const glyph = target.directory ? 'folder' : imageFile.test(path) ? 'imageFile' : 'document'
  return h('button', { ...props, className: 'ag-md-file' },
    icon(glyph, 15), h('span', null, children, label?.endsWith(start + end) ? '' : start + end))
}

function Picture({ src, alt, nested, target, fail }) {
  const Preview = useContext(PreviewContext)
  const image = h('img', { src, alt, referrerPolicy: 'no-referrer', draggable: false })
  return h('span', { className: 'ag-md-picture', onErrorCapture: fail },
    nested ? image : Preview ? h(Preview, { inline: true, images: [{ src, alt }] })
      : target.src ? image : h(ResourceLink, { target }, image))
}

function LocalImage({ browser, visit, path, alt, nested }) {
  const slot = useRef(null)
  const [src, set] = useState()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (visit?.aborted) return
    const controller = new AbortController()
    const { signal } = controller
    // Long histories can contain many full-resolution files. Start each
    // read only as its reserved space approaches the viewport.
    const observer = window.IntersectionObserver && new window.IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) load()
    }, { rootMargin: '400px' })
    async function load() {
      observer?.disconnect()
      const result = await browser.image(path, signal).catch(() => null)
      if (!signal.aborted) set(result)
    }
    function cancel() {
      observer?.disconnect()
      controller.abort()
      set(undefined)
    }
    visit?.addEventListener('abort', cancel, { once: true })
    if (observer) observer.observe(slot.current)
    else load()
    return () => { visit?.removeEventListener('abort', cancel); cancel() }
  }, [path, browser, visit, attempt])
  return h('span', { className: 'ag-md-image', ref: slot, 'data-resource-hint': nested ? undefined : path },
    src ? h(Picture, { src, alt, nested, target: { path }, fail: () => set(null) })
      : h('span', { className: 'ag-md-picture' }, src === undefined ? t('正在加载图片…') : nested ? alt :
        h('button', { type: 'button', onClick: () => retry(attempt + 1) }, alt + t(' · 加载失败，点击重试'))))
}

function RemoteImage({ target, alt }) {
  const [open, toggle] = useDisclosure()
  const [failed, fail] = useState(false)
  return h('span', { className: 'ag-md-image' },
    h('button', { type: 'button', 'data-resource-hint': target.url, 'aria-expanded': open, onClick: () => toggle(!open) },
      open ? t('收起图片') : t('加载图片'), ' · ', alt || new URL(target.url).hostname),
    h(Reveal, { open, inline: true }, failed ? h(ResourceLink, { target }, t('图片加载失败，打开原链接'))
      : h(Picture, { src: target.url, alt: alt || t('图片'), target, fail: () => fail(true) })))
}

export function MarkdownImage({ target, alt, nested }) {
  const { browser, cwd, visit } = useContext(ResourceContext) || {}
  const [failed, fail] = useState(false)
  if (target.url) return nested ? alt || t('图片') : h(RemoteImage, { target, alt })
  if (target.src) return failed ? alt || t('图片加载失败') :
    h(Picture, { src: target.src, alt: alt || t('图片'), nested, target, fail: () => fail(true) })
  const path = absolutePath(target.path, cwd)
  const label = alt || target.path.split('/').pop() || t('图片')
  if (!path || !browser || !imageFile.test(path)) {
    return nested ? label : h(ResourceLink, { target }, label)
  }
  return h(LocalImage, { key: path, browser, visit, path, alt: label, nested })
}
