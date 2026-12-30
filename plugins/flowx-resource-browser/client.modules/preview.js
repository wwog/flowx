import { t } from './locale.js'
import { office } from './office.js'
import { basename, fileNote, h, icon, tool } from './ui.js'

export function formatOf(path, data) {
  if (data.action) return
  if (data.image) return 'image'
  if (data.mime?.startsWith('application/vnd.openxmlformats-')) return 'office'
  if (data.mime) return data.mime === 'application/pdf' ? 'pdf' : data.mime === 'application/zip' ? 'zip' : data.mime.split('/')[0]
  if (/\.(mdx?|markdown)$/i.test(path)) return 'markdown'
  if (/\.html?$/i.test(path)) return 'html'
  if (/\.(csv|tsv|svg)$/i.test(path)) return path.slice(-3).toLowerCase()
}

function documentFrame(content, markdown) {
  const frame = h('iframe', { sandbox: '', title: markdown ? t('Markdown 预览') : t('HTML 预览'), referrerpolicy: 'no-referrer' })
  const style = markdown ? `<style>
    html { color-scheme:light dark } body { max-width:800px; margin:auto; padding:16px clamp(14px,5vw,38px);
      font:14px/1.7 -apple-system,system-ui,sans-serif; overflow-wrap:anywhere }
    :is(h1,h2,h3) { line-height:1.3; margin:1.2em 0 .5em } body>:first-child { margin-top:.25em }
    h1 { font-size:1.75em } h2 { font-size:1.35em } h3 { font-size:1.15em }
    pre,code { background:#80808017; border-radius:5px; font:13px/1.65 ui-monospace,monospace; padding:2px 4px }
    pre { padding:12px 14px; overflow:auto } pre code { background:none; padding:0 }
    blockquote { padding-left:14px; margin-left:0; border-left:3px solid #8885 } img { max-width:100% }
    table { border-collapse:collapse } th,td { padding:5px 9px; border:1px solid #8885 }
    a { color:LinkText }
  </style>` : '<style>html { background:white }</style>'
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">` +
    style + content
  return frame
}

function picture(src, path) {
  const image = h('img', { src, alt: basename(path), draggable: 'false' })
  const area = h('div', { class: 'rb-picture rb-scroll fx-scroll' }, image)
  const fit = h('button', { class: 'rb-scale', 'aria-label': t('适应窗口'), onClick: () => zoom() }, t('适应'))
  let scale
  function zoom(step) {
    const start = scale || image.width / (image.naturalWidth || 1)
    scale = step && Math.max(.1, Math.min(8, start * step))
    image.style.width = scale ? Math.round(scale * image.naturalWidth) + 'px' : ''
    image.style.maxWidth = image.style.maxHeight = scale ? 'none' : ''
    fit.textContent = scale ? Math.round(scale * 100) + '%' : t('适应')
  }
  image.ondblclick = () => zoom(scale ? undefined : image.naturalWidth / image.width)
  image.onerror = () => area.replaceChildren(fileNote('此图像格式无法预览'))
  return h('div', { class: 'rb-image' }, area, h('div', { class: 'rb-zoom' },
    tool('minus', t('缩小'), () => zoom(.8)), fit, tool('add', t('放大'), () => zoom(1.25))))
}


function table(vendor, text, delimiter) {
  const { data } = vendor.csv.parse(text, { delimiter, preview: 1002, skipEmptyLines: true })
  if (!data.length) return fileNote('此文件为空')
  const columns = Math.min(100, Math.max(...data.map(row => row.length)))
  const count = Math.min(data.length, 1001, Math.floor(20000 / columns))
  const rows = data.slice(0, count).map((row, index) =>
    h('tr', {}, h('th', {}, index || ''), Array.from({ length: columns }, (_, col) =>
      h(index ? 'td' : 'th', {}, row[col] ?? ''))))
  return h('div', {}, h('table', {}, h('thead', {}, rows[0]), h('tbody', {}, rows.slice(1))),
    (count < data.length || data.some(row => row.length > columns)) && fileNote('表格已截断，切换到源码查看全部内容'))
}

function archive(vendor, bytes) {
  const entries = []
  try {
    // Inspect the central directory only. Never decompress or write archive entries.
    vendor.unzipSync(bytes, { filter(item) {
      if (entries.length <= 1000) entries.push(item)
      return false
    } })
  } catch { return fileNote('无法读取 ZIP 目录') }
  if (!entries.length) return fileNote('压缩包为空')
  return h('div', { class: 'rb-archive' }, entries.slice(0, 1000).map(item =>
    h('div', { class: 'rb-row' }, icon(item.name.endsWith('/') ? 'directory' : 'file'),
      h('span', {}, item.name), h('small', { dataset: { size: item.originalSize } }, item.originalSize.toLocaleString(t.tag) + ' B'))),
    entries.length > 1000 && fileNote('仅显示前 1,000 项'))
}

// Never reload an iframe, reset image zoom or discard the selected worksheet.
export function translatePreview(preview, format) {
  const frame = preview.querySelector('iframe')
  if (frame) frame.title = format === 'markdown' ? t('Markdown 预览') : format === 'pdf' ? t('PDF 预览') : t('HTML 预览')
  const fit = preview.querySelector('.rb-scale')
  if (fit) {
    fit.setAttribute('aria-label', t('适应窗口'))
    if (!fit.textContent.endsWith('%')) fit.textContent = t('适应')
    fit.previousElementSibling.setAttribute('aria-label', t('缩小'))
    fit.nextElementSibling.setAttribute('aria-label', t('放大'))
  }
  preview.querySelector('.rb-office select')?.setAttribute('aria-label', t('工作表'))
  for (const size of preview.querySelectorAll('.rb-archive [data-size]')) {
    size.textContent = Number(size.dataset.size).toLocaleString(t.tag) + ' B'
  }
}

export function render(format, path, data, content, vendor) {
  switch (format) {
    case 'image': return picture(data.image, path)
    case 'svg': return picture('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(content), path)
    case 'markdown': return documentFrame(vendor.marked.parse(content, { silent: true }), true)
    case 'html': return documentFrame(content, false)
    case 'csv': case 'tsv': return table(vendor, content, format === 'csv' ? ',' : '\t')
    case 'office': return office(vendor, data.bytes, path)
    case 'zip': return archive(vendor, data.bytes)
    case 'pdf': return h('iframe', { title: t('PDF 预览'), src: data.url })
    case 'audio': case 'video': {
      const media = h(format, { controls: true, src: data.url, preload: 'metadata', 'aria-label': basename(path) })
      media.onerror = () => media.replaceWith(fileNote('当前系统无法播放此媒体格式'))
      return media
    }
  }
}
