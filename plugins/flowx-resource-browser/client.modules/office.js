import { t } from './locale.js'
import { h } from './ui.js'

// Read only document text and cached cell values. No macros, formulas, links or embedded objects.
const parts = {
  docx: /^word\/document\.xml$/,
  pptx: /^ppt\/slides\/slide\d+\.xml$/,
  xlsx: /^xl\/(?:sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/,
}
const elements = (node, name) => Array.from(node.getElementsByTagNameNS('*', name))
const text = node => elements(node, 't').map(tag => tag.textContent).join('')
const first = (node, name) => node.getElementsByTagNameNS('*', name)[0]
const notice = message => h('div', { class: 'rb-note' }, message)

function xml(bytes) {
  const source = new TextDecoder().decode(bytes)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Unexpected declaration')
  const doc = new window.DOMParser().parseFromString(source, 'application/xml')
  if (first(doc, 'parsererror')) throw new Error('Invalid XML')
  return doc
}

function sheet(doc, strings) {
  const rows = elements(doc, 'row')
  const table = h('table')
  let characters = 0, columns = 0
  for (const row of rows) {
    const cells = []
    for (const cell of elements(row, 'c')) {
      const letters = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0]
      const index = letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length
      if (index >= 100) return h('div', {}, table, notice(t('工作表过宽，仅显示前面的行')))
      const raw = first(cell, 'v')?.textContent ?? ''
      const kind = cell.getAttribute('t')
      const value = kind === 's' ? strings[Number(raw)] : kind === 'inlineStr' ? text(cell) : raw
      if ((characters += value?.length ?? 0) > 2_000_000) return h('div', {}, table, notice(t('工作表内容已截断')))
      cells[index] = value
    }
    if (!cells.length) continue
    if ((columns += cells.length) > 20000) return h('div', {}, table, notice(t('工作表内容已截断')))
    table.append(h('tr', {}, h('th', {}, row.getAttribute('r')),
      Array.from(cells, value => h('td', {}, value))))
  }
  return table
}

export function office(vendor, bytes, path) {
  const type = path.slice(-4).toLowerCase()
  let budget = 6 * 1024 * 1024, remaining = 200
  try {
    const files = vendor.unzipSync(bytes, { filter(entry) {
      if (!parts[type].test(entry.name)) return false
      budget -= Math.max(entry.size, entry.originalSize)
      if (--remaining < 0 || budget < 0) throw new Error('Too large')
      return true
    } })
    const names = Object.keys(files).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    const node = h('div', { class: 'rb-office' })
    if (type === 'xlsx') {
      const strings = files['xl/sharedStrings.xml'] ? elements(xml(files['xl/sharedStrings.xml']), 'si').map(text) : []
      const titles = elements(xml(files['xl/workbook.xml']), 'sheet')
      const sheets = names.filter(name => name.startsWith('xl/worksheets/'))
      if (!sheets.length) return notice(t('没有工作表'))
      const select = h('select', { 'aria-label': t('工作表') }, sheets.map((_, i) =>
        h('option', { value: i }, titles[i]?.getAttribute('name') || 'Sheet ' + (i + 1))))
      const body = h('div')
      select.onchange = () => {
        try { body.replaceChildren(sheet(xml(files[sheets[select.selectedIndex]]), strings)) }
        catch { body.replaceChildren(notice(t('无法读取工作表'))) }
      }
      select.onchange()
      node.append(select, body)
    } else {
      let lines = 0
      for (const name of names) {
        const section = h('section')
        for (const paragraph of elements(xml(files[name]), 'p')) {
          if (++lines > 10000) throw new Error('Too many paragraphs')
          const value = text(paragraph)
          if (value) section.append(h('p', {}, value))
        }
        node.append(section)
      }
    }
    return node.childNodes.length ? node : notice(t('没有可预览的内容'))
  } catch {
    return notice(t('无法预览此文档，请检查文件格式或大小'))
  }
}
