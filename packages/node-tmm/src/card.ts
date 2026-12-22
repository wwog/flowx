import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { resolveGraphTemplate } from '@flowx/sdk'
import type { Receipt } from './messages.ts'

const tags = new Set(('a div section header footer p h2 h3 strong b em i small code pre ul ol li blockquote ' +
  'span mark s u br hr table thead tbody tr th td dl dt dd').split(' '))
const classes = new Set(('sw-center sw-icon sw-muted sw-success sw-warning sw-danger sw-info sw-badge sw-code ' +
  'sw-quote sw-grid sw-row sw-kv sw-divider sw-issue sw-description').split(' '))

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

// Parse the author's markup first. Interpolated workflow values only become escaped text.
export function renderBody(html: string, context: Readonly<Record<string, unknown>>) {
  function render(node: DefaultTreeAdapterMap['childNode'], depth = 0): string {
    if (depth > 32) throw new Error('卡片 HTML 嵌套过深')
    if ('value' in node) {
      const value = resolveGraphTemplate(node.value, context)
      return escape(typeof value === 'string' ? value : JSON.stringify(value))
    }
    if (!('tagName' in node)) throw new Error('卡片不支持 HTML 注释')
    const tag = node.tagName
    if (!tags.has(tag)) throw new Error('卡片不支持标签 ' + tag)
    let attrs = ''
    for (const { name, value } of node.attrs) {
      if (name === 'class' && value.trim().split(/\s+/).every(item => classes.has(item))) {
        attrs += ' class="' + escape(value.trim()) + '"'
      } else if (tag === 'a' && name === 'href') {
        const url = URL.parse(value)
        if (!url || url.protocol !== 'https:' || url.username || url.password) throw new Error('卡片链接仅支持 HTTPS')
        attrs += ' href="' + escape(url.href) + '"'
      } else throw new Error('卡片不支持属性 ' + name + ' 或其取值')
    }
    if (tag === 'a' && !attrs.includes(' href=')) throw new Error('请填写卡片链接地址')
    const start = '<' + tag + attrs + '>'
    if (tag === 'br' || tag === 'hr') return start
    return start + node.childNodes.map(child => render(child, depth + 1)).join('') + '</' + tag + '>'
  }
  return parseFragment(html).childNodes.map(child => render(child)).join('')
}

export function card(sent: Receipt, title: string, body: string, theme: string) {
  const buttons = sent.actions.map(({ id, label }, i) =>
    '<button type="button" class="sw-btn-' + (i ? 'neutral' : 'primary') + '" data-sw-action="' + id + '">' +
    escape(label) + '</button>').join('')
  const interactive = buttons ? ' data-sw-interactive="true" data-sw-amid="' + sent.messageId +
    '" data-sw-chat="' + escape(sent.chatId) + '" data-sw-expires="' + sent.expires + '" data-sw-allowed=""' : ''
  const raw = '<article class="sw-card sw-theme-' + theme + '" data-sw-vendor="superworkflow" data-sw-card="1"' +
    interactive + '><h2 class="sw-title">' + escape(title) + '</h2><div class="sw-body">' + body + '</div>' +
    (buttons ? '<div class="sw-actions">' + buttons + '</div>' : '') + '</article>'
  const payload = JSON.stringify({ kind: 'workflow-card', taskId: sent.taskId, raw })
  if (Buffer.byteLength(payload) > 24000) throw new Error('TMM 卡片内容过长')
  return payload
}
