import { t } from './locale.js'
import { createElement as h, useContext, useMemo } from 'react'
import { confirmModal } from '@flowx/client-modules/modal'
import { button, icon, PreviewContext } from './ui.js'

export function ImageAttachments({ images, remove }) {
  const Preview = useContext(PreviewContext)
  const sources = useMemo(() => images.map((src, i) => ({ src, alt: t('附件 ') + (i + 1) })), [images])
  const renderThumbnail = (thumb, i) => remove ? h('div', { className: 'ag-attachment', key: i }, thumb,
    button(t('移除图片 ') + (i + 1), () => remove(i), icon('close', 16), { className: 'ag-remove' })) : thumb
  if (Preview) return h(Preview, { images: sources, renderThumbnail })
  return h('div', { className: 'fx-media-grid' }, sources.map(({ src, alt }, i) =>
    renderThumbnail(button(t('放大查看') + alt, e => {
      const content = new window.Image()
      Object.assign(content, { src, alt, className: 'ag-fallback-image' })
      void confirmModal(e.currentTarget, { title: t('图片预览'), message: alt, content })
    }, h('img', { src, alt, draggable: false }), { key: i, className: 'fx-media-thumb' }), i)))
}

// Retain File handles in memory until send. Only host references enter the JSON request.
export async function uploadFiles(files, signal) {
  const refs = []
  for (const { file, path, name } of files) {
    if (path) {
      refs.push({ path })
      continue
    }
    const response = await fetch('/api/agent/attachments?name=' + encodeURIComponent(name), {
      method: 'POST', headers: { 'x-flowx-agent': '1', 'content-type': 'application/octet-stream' }, body: file, signal,
    })
    const result = await response.json()
    if (!response.ok || !result.upload) throw Error(result.error?.message || t('附件上传失败，请重试'))
    refs.push({ upload: result.upload })
  }
  return refs
}

async function previewVideo(owner, file) {
  const content = document.createElement('video')
  content.controls = true
  content.playsInline = true
  content.className = 'ag-fallback-image'
  const url = window.URL.createObjectURL(file)
  content.src = url
  content.onerror = () => {
    const hint = document.createElement('p')
    hint.textContent = t('此浏览器无法预览该视频，仍可作为文件发送。')
    content.replaceWith(hint)
  }
  try { await confirmModal(owner, { title: t('视频预览'), message: file.name, content }) }
  finally {
    content.pause()
    window.URL.revokeObjectURL(url)
  }
}

function bytes(size) {
  if (size < 1024) return size + ' B'
  const unit = size < 1024 ** 2 ? 1 : size < 1024 ** 3 ? 2 : 3
  return Number((size / 1024 ** unit).toFixed(1)) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit]
}

export function FileCard({ attachment, remove }) {
  const { name, file, size, path } = attachment
  const video = /\.(mp4|mov|m4v|webm|mkv|avi|mpe?g|ogv|wmv|3gp|flv)$/i.test(name) ||
    (file?.type.startsWith('video/') && !/\.ts$/i.test(name))
  const ext = name.match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase()
  const kind = video ? t('视频') : ext || t('文件')
  const detail = size === undefined ? t('主机文件') : bytes(size) + (path && remove ? t(' · 原文件') : '')
  const label = h('span', { className: 'ag-file-label' }, icon(video ? 'video' : 'document', 22),
    h('span', null, h('bdi', { dir: 'auto' }, name), h('small', null, kind + ' · ' + detail)))
  return h('div', { className: 'ag-file-card' + (remove ? ' ag-attachment' : '') },
    video && file ? button(t('预览视频 ') + name, e => previewVideo(e.currentTarget, file), label, {
      className: 'ag-play', 'data-tooltip': path || '',
    }) : label,
    remove && button(t('移除文件 ') + name, remove, icon('close', 15), { className: 'ag-remove' }))
}
