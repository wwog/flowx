import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { button, Copy, icon } from './ui.js'

// Only simplify the shell wrapper for display. Approval always shows the original request.
const shell = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-(?:lc|c)\s+([\s\S]+)$/
function displayCommand(text) {
  const body = shell.exec(text)?.[1]
  if (!body) return text
  if (body.startsWith("'") && body.endsWith("'")) return body.slice(1, -1).replaceAll("'\\''", "'")
  if (body.startsWith('"') && body.endsWith('"')) {
    try { return JSON.parse(body) } catch { return body.slice(1, -1) }
  }
  return body
}

function summary(item, active, plain) {
  // Historical snapshots only have text, status and output.
  const { text, action } = item
  const type = action?.type ?? (shell.test(text) ? 'command' : undefined)
  const path = action?.path
  const target = action?.target
  if (plain && ['read', 'list', 'search', 'command'].includes(type)) return ['terminal', '', displayCommand(text)]
  if (plain && type === 'edit') return ['new', '编辑 ', text, true]
  switch (type) {
    case 'read': return ['book', active ? '正在读取 ' : '已读取 ', target || path, true]
    case 'list': return ['folder', (active ? '正在列出' : '已列出') + (path ? ' ' + path + ' 中的文件' : '文件')]
    case 'search': {
      const where = path && path !== '.' ? '在 ' + path + ' 中' : ''
      const what = target ? '对“' + target + '”进行搜索' : '搜索文件'
      return ['search', (active ? '正在' : '已') + where + what]
    }
    case 'command': return ['terminal', active ? '正在运行 ' : '已运行 ', displayCommand(text)]
    case 'web': return ['web', active ? '正在搜索网页 ' : '已搜索网页 ', text]
    case 'edit': return ['new', active ? '正在编辑 ' : '已编辑 ', text, true]
    case 'image': return ['book', active ? '正在查看图片 ' : '已查看图片 ', text]
    default: return [text.startsWith('搜索 ') ? 'web' : 'tool', text]
  }
}

function Output({ text }) {
  const output = useRef(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (follow.current) output.current.scrollTop = output.current.scrollHeight
  }, [text])
  return h('div', { className: 'ag-output' },
    h('pre', { ref: output, onScroll: e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
    } }, text),
    h(Copy, { text, label: '复制输出' }))
}

function Panel({ item, command, status }) {
  const [full, expand] = useState(false)
  return h('div', { className: 'ag-panel' },
    command && h('header', null, 'Shell'),
    command && h('div', { className: 'ag-command' },
      button(full ? '收起命令' : '展开命令', () => expand(!full),
        h('span', null, h('span', null, '$ '), command), { 'aria-expanded': full }),
      h(Copy, { text: command, label: '复制命令' })),
    item.detail && h(Output, { text: item.detail }),
    h('footer', null, status === '成功' && icon('check', 13), status))
}

export function Activity({ item, running, waiting }) {
  const [open, toggle] = useState(false)
  const active = running && !waiting && item.status === 'inProgress'
  const status = waiting ? '等待批准' : active ? '正在运行' : item.status === 'declined' ? '已拒绝'
    : ['stopped', 'interrupted', 'inProgress'].includes(item.status) ? '已停止'
    : item.exitCode ? '退出代码 ' + item.exitCode : item.status === 'failed' ? '失败' : '成功'
  const showStatus = !active && status !== '成功'
  const [glyph, label, target, file] = summary(item, active, showStatus)
  const command = ['read', 'list', 'search', 'command'].includes(item.action?.type) || glyph === 'terminal'
    ? displayCommand(item.text) : null
  const detail = command || item.detail
  const row = [
    icon(glyph, 16),
    h('span', { className: 'ag-summary' }, label, target && h('span', { className: file ? 'ag-file' : undefined }, target)),
    showStatus && h('span', { className: 'ag-result' }, status),
    detail && h('span', { className: 'ag-chevron' }, icon('down', 14)),
  ]
  const className = 'ag-activity-row' + (active ? ' active' : '')
  return h('div', { className: 'ag-activity' },
    detail ? button(label + (target || '') + (showStatus ? ' · ' + status : ''), () => toggle(!open), row,
      { className, 'aria-expanded': open, title: item.action?.path || command || item.text })
    : h('div', { className, title: item.text }, ...row),
    open && h(Panel, { item, command, status }))
}
