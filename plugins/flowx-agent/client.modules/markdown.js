import { t } from './locale.js'
import { createElement as h, memo, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Lexer, Tokenizer, common, createLowlight, decodeHTMLStrict as decode } from './markdown-vendor.js'
import { button, Copy, Reveal, icon, useDisclosure } from './ui.js'
import { useReveal } from './reply.js'
import { destination, inlineFile, MarkdownImage, ResourceContext, ResourceLink } from './resources.js'

class MessageTokenizer extends Tokenizer {
  codespan(src) {
    const token = super.codespan(src)
    if (!token || this.lexer.state.inLink) return token
    const file = inlineFile(token.text)
    return file ? { type: 'file', raw: token.raw, text: file.label, target: file.target } : token
  }

  link(src) {
    const token = super.link(src)
    if (token || this.lexer.state.inLink) return token
    // Replies sometimes omit the angle brackets around local paths with spaces.
    // Reuse Marked for the label and keep the original length for its cursor.
    const prefix = /^!?\[[^\n[\]]*\]\([ \t]*(?=(?:file:\/\/|sandbox:)?\/(?!\/)|[^:()/\s<>]+\/)/i.exec(src)?.[0]
    if (!prefix) return
    let depth = 1
    for (let i = prefix.length; i < Math.min(src.length, prefix.length + 4097); i++) {
      if (/[\n\r<>]/.test(src[i])) return
      if (src[i] === '\\') { i++; continue }
      if (src[i] === '(') depth++
      if (src[i] !== ')' || --depth) continue
      const path = src.slice(prefix.length, i).trim()
      const recovered = super.link(prefix + '<' + path + '>)')
      if (recovered) recovered.raw = src.slice(0, i + 1)
      return recovered
    }
  }

  table(src) {
    const block = this.rules.block.table.exec(src)?.[0]
    if (!block) return
    // A line without a pipe resumes the reply. Protect pipes in code spans
    // before GFM splits cells, but consume exactly the original source.
    const raw = block.split(/\n(?=[^|\n]*(?:\n|$))/, 1)[0]
    const escaped = raw.replace(/(?<![\\`])(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g,
      code => code.replace(/(?<!\\)\|/g, '\\|'))
    const token = super.table(escaped)
    if (token) token.raw = raw
    return token
  }

  emStrong(src, masked, prev) {
    // A Chinese label often ends in punctuation with no space before the next word.
    const label = /^\*\*([^\s*][^*\n]*[：:。！？）】》」”’)\]`])\*\*(?=[\p{L}\p{N}])/u.exec(src)
    if (label) return { type: 'strong', raw: label[0], text: label[1], tokens: this.lexer.inlineTokens(label[1]) }
    return super.emStrong(src, masked, prev)
  }

  url(src) {
    // Only trim bare links. Explicit Markdown destinations can contain punctuation.
    const token = super.url(src)
    const end = token?.raw.search(/[。，、！？：；）】》」』”’]/)
    return end > 0 ? super.url(src.slice(0, end)) : token
  }
}

function tableRow(cells, key) {
  return h('tr', { key }, cells.map(({ header, align, tokens }, i) =>
    h(header ? 'th' : 'td', { key: i, scope: header ? 'col' : undefined, style: { textAlign: align || 'left' } }, render(tokens))))
}

function TableBlock({ source, children }) {
  const scroller = useRef(null)
  const trigger = useRef(null)
  const dialog = useRef(null)
  const [wide, setWide] = useState(false)
  const [expanded, expand] = useDisclosure(false)
  const visit = useContext(ResourceContext)?.visit
  useLayoutEffect(() => {
    const el = scroller.current
    const measure = () => setWide(el.scrollWidth > el.clientWidth)
    measure()
    if (!window.ResizeObserver) return
    const observer = new window.ResizeObserver(measure)
    observer.observe(el)
    observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!expanded) return
    const preview = dialog.current
    const dismiss = () => expand(false)
    preview.showModal()
    visit?.addEventListener('abort', dismiss, { once: true })
    return () => {
      visit?.removeEventListener('abort', dismiss)
      if (preview.open) preview.close()
    }
  }, [expanded, visit])
  function close() {
    dialog.current.close()
    trigger.current.focus({ preventScroll: true })
    expand(false)
  }
  function getHtml() {
    // Serialize only the rendered table. Do not export controls, preview URLs or local path hints.
    const table = scroller.current.firstElementChild.cloneNode(true)
    for (const node of table.querySelectorAll('.ag-md-image,button,svg')) node.replaceWith(node.textContent)
    for (const link of table.querySelectorAll('[data-resource-hint]')) link.removeAttribute('data-resource-hint')
    return table.outerHTML
  }
  const copy = h(Copy, { text: source, label: t('复制表格'), getHtml })
  const region = { tabIndex: 0, role: 'region', 'aria-label': t('可滚动表格') }
  return h('div', { className: 'ag-table-block' },
    h('div', { className: 'ag-table-actions' }, copy,
      button(t('放大表格'), () => expand(true), icon('expand'), { ref: trigger, 'aria-haspopup': 'dialog' })),
    h('div', { className: 'ag-table', ref: scroller, ...wide && region }, children),
    expanded && h('dialog', { ref: dialog, className: 'ag-table-preview', 'aria-label': t('表格预览'),
      onCancel: e => { e.preventDefault(); close() }, onClick: e => { if (e.target === e.currentTarget) close() } },
      h('div', { className: 'ag-table-bar' }, copy,
        button(t('关闭表格预览'), close, icon('close', 18))),
      h('div', { className: 'ag-table fx-scroll', ...region }, children)))
}

const syntax = createLowlight(common)

// Generic scoring is unreliable for short snippets. Even "const x = 1" wins as INI.
const signatures = [
  ['bash', /^#!.*\b(?:ba|z|k)?sh\b/],
  ['python', /^#!.*\bpython[\d.]*\b/],
  ['json', /^(?:\[\s*)*\{\s*(?:\}|"(?:[^"\\]|\\.)*"\s*:)/],
  ['php', /^<\?php\b/],
  ['xml', /^<(?:!doctype\s+html|\?xml|[a-z][\w:.-]*(?:\s[^<>]*)?\/?>)/i],
  ['diff', /^(?:diff --git |--- .+\n\+\+\+ )/m],
  ['go', /^package\s+\w+\s+(?:import|func)\b/m],
  ['rust', /^\s*(?:(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(|println!\()/m],
  ['cpp', /#include\s*<(?:iostream|vector|string)>|\bstd::\w+/],
  ['c', /^\s*int\s+main\s*\(/m],
  ['java', /\bpublic\s+static\s+void\s+main\s*\(|^import\s+java\./m],
  ['python', /^\s*(?:(?:async\s+)?def\s+\w+\s*\(|print\(|if __name__\s*==|for .+ in .+:$)/m],
  ['python', /^(?:from\s+[\w.]+\s+import\s|import\s+[\w.]+(?: as \w+)?$)/m],
  ['sql', /^\s*select\s+(?:\d+|\*|[^;]+?\bfrom\b)/im],
  ['sql', /^\s*(?:insert\s+into|update\s+\S+\s+set|delete\s+from|create\s+table)\b/im],
  ['typescript', /\b(?:interface\s+\w+\s*\{|type\s+\w+\s*=|(?:const|let|var)\s+\w+\s*:)/],
  ['typescript', /[(,]\s*\w+\s*:\s*(?:string|number|boolean)\b/],
  ['javascript', /^import\s+.*\bfrom\s*['"]|(?:^|[{;])\s*console\.\w+\(/m],
  ['javascript', /^\s*(?:export\s+)?(?:(?:const|let|var)\s+[\w$]+\s*=|(?:async\s+)?function\s+[\w$]+\s*\()/m],
  ['shell', /^\$ \S/m],
  ['bash', /^\s*(?:echo\s+|export\s+\w+=|(?:curl|git|npm|pnpm)\s+\S)/m],
  ['css', /^[.#]?[\w-]+\s*\{\s*[\w-]+\s*:/],
  ['yaml', /^[\w-]+: .*\n[\w-]+: |^[\w-]+:\n[ \t]+(?:- |[\w-]+: )/m],
]

function detectLanguage(sample) {
  const source = sample.trim()
  if (!source || /^\[?(?:INFO|DEBUG|WARN|ERROR|TRACE)\b/.test(source)) return
  if (source.startsWith('[') && source.endsWith(']')) {
    try {
      JSON.parse(source)
      return 'json'
    } catch { /* The sample may end mid-array. */ }
  }
  for (const [language, pattern] of signatures) if (pattern.test(source)) return language
  // Avoid guessing from keywords in prose or log lines alone.
  if (!/[{}]|=>|::|\w\(.*\)\s*;/.test(source)) return
  try {
    const { data } = syntax.highlightAuto(source, {
      subset: ['javascript', 'typescript', 'python', 'go', 'rust', 'java', 'c', 'cpp', 'csharp', 'ruby', 'php', 'swift', 'kotlin'],
    })
    if (data.relevance >= 3) return data.language
  } catch {
    return undefined
  }
}

// Keep multi-line tokens intact. Empty markers in the gutter never enter the
// selected text, and soft wrapping won't start a new source line.
function numberedCode(nodes) {
  let line = 0
  function marker() {
    line++
    return h('span', { key: line, 'data-line': line, 'aria-hidden': true })
  }
  function spans(children) {
    return children.map((node, key) => {
      if (node.type !== 'text') return h('span', { key, className: node.properties.className.join(' ') }, spans(node.children))
      if (!node.value.includes('\n')) return node.value
      return node.value.split('\n').flatMap((part, i) => i ? ['\n', marker(), part] : [part])
    })
  }
  return [marker(), spans(nodes)]
}

export function codeTokens(text, info) {
  const name = info?.split(/\s+/, 1)[0].toLowerCase()
  // The shell grammar expects terminal prompts. Most shell fences contain scripts.
  const language = name === 'shell' && !/^\s*\$ /m.test(text) ? 'bash' : name
  if (language && syntax.registered(language)) {
    try {
      return syntax.highlight(language, text).children
    } catch { /* Fall back to plain text. */ }
  }
  return [{ type: 'text', value: text }]
}

const previewLines = 12

// Count without allocating a string for every hidden line. A terminating
// newline belongs to the last source line and doesn't need its own marker.
function codePreview(text) {
  const end = text.endsWith('\n') ? text.length - 1 : text.length
  let count = 1
  let cutoff = end
  for (let i = text.indexOf('\n'); i >= 0 && i < end; i = text.indexOf('\n', i + 1)) {
    if (count === previewLines) cutoff = i
    count++
  }
  return { count, cutoff, end }
}

// Appending the rest of a reply should not re-tokenize earlier code blocks.
const CodeBlock = memo(function CodeBlock({ text, lang }) {
  const id = useId()
  const [expanded, setExpanded] = useDisclosure()
  // Once the prefix is complete, streaming more lines only needs one grammar.
  const sample = lang ? '' : text.slice(0, 2048)
  const language = useMemo(() => lang || detectLanguage(sample), [lang, sample])
  const { count, cutoff, end } = codePreview(text)
  const long = count > previewLines
  const action = expanded ? t('收起') : t('展开')
  return h('section', null,
    h('header', null,
      h('span', null, language || t('代码')),
      long && h('span', { className: 'ag-code-count' }, count + t(' 行')),
      long && h('button', { type: 'button', className: 'ag-code-toggle', 'aria-label': action + t('代码'),
        'aria-expanded': expanded, 'aria-controls': id, onClick: () => setExpanded(!expanded) },
        action, icon('down', 14)),
      h(Copy, { text })),
    h(Reveal, { open: expanded, preview: true }, shown =>
      h(CodeContent, { id, text, language, count, cutoff, end, folded: long && !shown })))
})

function CodeContent({ id, text, language, count, cutoff, end, folded }) {
  const visible = text.slice(0, folded ? cutoff : end)
  const content = useMemo(() => numberedCode(codeTokens(visible, language)), [visible, language])
  const digits = Math.max(2, String(folded ? previewLines : count).length)
  return h('pre', { id, className: count > previewLines && !folded ? 'ag-code-expanded' : undefined },
      h('code', { style: { '--ag-digits': digits } }, content, !folded && text.slice(end)))
}

function render(tokens, stream, inLink) {
  return tokens.map((token, key) => renderToken(token, key, stream, inLink))
}

// Render only known elements and properties. Model output never becomes HTML.
function renderToken(token, key, stream, inLink) {
  // Count decoded prose, not Markdown delimiters or link destinations. Keep
  // code, tables and media intact so their controls always use complete data.
  function write(value) {
    if (!stream) return value
    if (stream.limit == null) {
      stream.text += value
      return value
    }
    const visible = value.slice(0, stream.limit)
    stream.limit -= visible.length
    stream.clipped = visible.length < value.length
    return visible
  }
  if (stream?.clipped) return null
  const children = () => render(token.tokens, stream, inLink)
  switch (token.type) {
    case 'space':
    case 'def': return null
    case 'text': return token.tokens ? children() : write(decode(token.text))
    case 'escape': return write(token.text)
    case 'html':
      if (/^<br\s*\/?>$/i.test(token.raw.trim())) return h('br', { key })
      return token.block ? h('div', { key, className: 'ag-literal' }, token.text) : write(token.text)
    case 'paragraph': return h('p', { key }, children())
    case 'heading': return h('h' + token.depth, { key }, children())
    case 'hr':
    case 'br': return h(token.type, { key })
    case 'blockquote':
    case 'strong':
    case 'em':
    case 'del': return h(token.type, { key }, children())
    case 'list':
      return h(token.ordered ? 'ol' : 'ul', { key, start: token.ordered ? token.start : undefined }, render(token.items, stream))
    case 'list_item': return h('li', { key, className: token.task ? 'ag-md-task' : undefined }, children())
    case 'checkbox':
      return h('input', { key, type: 'checkbox', disabled: true, checked: token.checked,
        'aria-label': token.checked ? t('已完成') : t('待处理') })
    case 'codespan': return h('code', { key }, write(token.text))
    case 'file': return h(ResourceLink, { key, target: token.target, label: token.text }, write(token.text))
    case 'code': return h(CodeBlock, { key, text: token.text, lang: token.lang })
    case 'table':
      return h(TableBlock, { key, source: token.raw.trim() }, h('table', null,
        h('thead', null, tableRow(token.header, 0)),
        h('tbody', null, token.rows.map(tableRow))))
    case 'image':
    case 'link': {
      if (inLink && token.type === 'link') return write(decode(token.text))
      const href = decode(token.href)
      const target = destination(href, token.type === 'image')
      if (!target) return token.raw
      // Changing the URL in a streaming reply must not reuse an earlier opt-in.
      if (token.type === 'image') return h(MarkdownImage, { key: key + href, target, alt: decode(token.text), nested: inLink })
      const label = decode(token.text)
      const name = target.path?.split('/').filter(Boolean).at(-1)
      const compact = !label || name && (label === href || label === target.path)
      return h(ResourceLink, { key, target, label: compact ? name : label, title: token.title ? decode(token.title) : undefined },
        compact ? write(name || href) : render(token.tokens, stream, true))
    }
    default: return token.raw
  }
}

// The rail is a read-only excerpt. Keep emphasis and labels without mounting
// code controls, loading images or making truncated links keyboard stops.
function excerpt(tokens) {
  return tokens.map((token, key) => {
    if (token.type === 'table') {
      return [token.header, ...token.rows].map(row => row.map(cell => cell.text).join('  ')).join('\n')
    }
    if (token.type === 'space' || token.type === 'br' || token.type === 'hr') return '\n'
    if (token.type === 'list') return excerpt(token.items)
    if (token.type === 'codespan') return h('code', { key }, token.text)
    const content = token.tokens ? excerpt(token.tokens) : decode(token.text || '')
    if (['em', 'strong', 'del'].includes(token.type)) return h(token.type, { key }, content)
    if (token.type === 'heading') return h('strong', { key }, content, '\n')
    if (token.type === 'list_item') return ['• ', content, '\n']
    return content
  })
}

export const ReplyPreview = memo(function ReplyPreview({ text }) {
  const prefix = text.trim().slice(0, 1024)
  let content
  try { content = excerpt(Lexer.lex(prefix, { gfm: true, breaks: true, tokenizer: new MessageTokenizer() })) }
  catch { content = prefix }
  return h('div', { className: 'ag-rail-reply' }, content)
})

function parse(text, live) {
  try {
    const tokens = Lexer.lex(text, { gfm: true, breaks: true, tokenizer: new MessageTokenizer() })
    const stream = { text: '' }
    const ends = live ? [] : null
    const content = tokens.map((token, key) => {
      const block = renderToken(token, key, stream)
      ends?.push(stream.text.length)
      return block
    })
    // Only a live reply needs the token tree between deliveries.
    return { content, prose: stream.text, tokens: live ? tokens : null, ends }
  } catch {
    // Even a pathological Markdown fragment must not take down the chat.
    return { prose: text }
  }
}

export const RichText = memo(function RichText({ text, onFrame }) {
  const live = !!onFrame
  const { tokens, ends, content, prose } = useMemo(() => parse(text, live), [text, live])
  const limit = useReveal(prose, onFrame)
  if (!content) return h('div', { className: 'ag-literal' }, text.slice(0, limit))
  if (!tokens || limit === prose.length) return h('div', { className: 'ag-md' }, content)

  // Reuse complete blocks, including any open code previews or wide tables.
  // Only the block containing the reveal position changes on animation frames.
  const index = ends.findIndex(end => end > limit)
  const visible = content.slice(0, index)
  visible.push(renderToken(tokens[index], index, { limit: limit - (ends[index - 1] ?? 0) }))
  return h('div', { className: 'ag-md' }, visible)
})
