import type { Item } from '@flowx/agent'

// Never treat an arbitrary ::name as a control, or act on Git/thread metadata.
const directives = [
  'browser-complete', 'codex-realtime-inline', 'inbox-item', 'archive-thread', 'created-thread',
  'thread-purpose-changed', 'pr-auto-fix-progress', 'code-comment',
  'git-stage', 'git-commit', 'git-create-branch', 'git-push', 'git-create-pr',
]
const prefixes = directives.map(name => '::' + name + '{')
const reviewFields = ['title=', 'body=', 'file=', 'start=', 'end=', 'priority=', 'confidence=', '}']

function attributes(source: string) {
  const values: Record<string, string> = Object.create(null)
  const field = /([\w-]+)=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'{}]+))(?:[ \t]+|$)/y
  while (field.lastIndex < source.length) {
    const match = field.exec(source)
    if (!match || Object.hasOwn(values, match[1])) return
    values[match[1]] = (match[2] ?? match[3] ?? match[4]).replace(/\\(["'\\])/g, '$1').trim()
  }
  return values
}

// Only a standalone commentary marker can name an existing browser group.
export function browserCompletion(text: string, phase?: Item['phase']) {
  if (phase && phase !== 'commentary') return
  const match = /^ {0,3}::browser-complete\{([^\r\n]*)\}\s*$/.exec(text)
  return match && attributes(match[1].trim())?.title || undefined
}

// undefined preserves the source line, an empty string omits it entirely.
function directive(line: string, browser: boolean, pending: boolean) {
  if (pending && prefixes.some(prefix => prefix.startsWith(line))) return ''
  const name = /^::([\w-]+)\{/.exec(line)?.[1]
  if (!name || !directives.includes(name)) return
  if (name === 'browser-complete' && !browser) return
  // Wait for a line break or item/completed. A quoted value may itself contain }.
  if (pending) return ''
  if (!line.endsWith('}')) return
  const args = attributes(line.slice(name.length + 3, -1).trim())
  if (!args) return
  if (name === 'browser-complete' && !args.title) return
  if (name === 'code-comment') {
    const { title, body, file, start, end, priority } = args
    if (!title || !body || !file) return
    const range = start ? ':' + start + (end && end !== start ? '–' + end : '') : ''
    const label = priority && !/^\[P\d+\]/i.test(title) ? '[P' + priority + '] ' : ''
    return '> **' + label + title + '** · ' + file + range + '\n>\n> ' + body
  }
  return ''
}

const citations = ['<oai-mem-citation>', '[oai-mem-citation]']
const endCitation = '</oai-mem-citation>'

function citationStart(line: string) {
  if (!line.includes('oai-mem-citation')) return -1
  let span = ''
  for (const match of line.matchAll(/`+|<oai-mem-citation>|\[oai-mem-citation\]/g)) {
    const token = match[0]
    if (token.startsWith('`')) {
      if (!span) span = token
      else if (span === token) span = ''
    } else if (!span) return match.index
  }
  return -1
}

function unwrapPlan(text: string, streaming: boolean) {
  const open = '<proposed_plan>'
  if (streaming && open.startsWith(text.trimEnd())) return ''
  if (!/^<proposed_plan>[ \t]*(?:\r?\n|#)/.test(text)) return text
  const close = /\r?\n<\/proposed_plan>\s*$/
  if (!streaming && !close.test(text)) return text
  const body = text.slice(open.length).replace(/^[ \t]*\r?\n/, '').replace(close, '')
  const last = body.lastIndexOf('\n') + 1
  return streaming && '</proposed_plan>'.startsWith(body.slice(last)) ? body.slice(0, last) : body
}

export function messageText(text: string, phase?: Item['phase'], streaming = false) {
  if (text.startsWith('<')) text = unwrapPlan(text, streaming)
  if (streaming) {
    if (!text.trim()) return ''
    // A tag can start at the end of a normal sentence in the current delta.
    const tail = text.slice(-endCitation.length)
    const start = Math.max(tail.lastIndexOf('<'), tail.lastIndexOf('['))
    if (start >= 0 && citations.some(tag => tag.startsWith(tail.slice(start)))) {
      text = text.slice(0, start - tail.length)
    }
  }
  if (!text.includes('::') && !text.includes('oai-mem-citation') && !(streaming && text.endsWith(':'))) return text
  if (/^::\s*SKIP_COMPLETION\s*::$/.test(text.trim())) return ''
  if (streaming && text.trimStart().startsWith('::') && '::SKIP_COMPLETION::'.startsWith(text.replace(/\s/g, ''))) return ''

  // A completion can omit the phase too. Keep the same rule during replay.
  const browser = phase === 'commentary' || !phase
  const lines = text.split('\n')
  const output: string[] = []
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence || marker || /^(?: {4}| *\t)/.test(line)) {
      if (!fence) fence = marker?.[1] ?? ''
      else if (marker?.[1].startsWith(fence) && !line.slice(marker[0].length).trim()) fence = ''
      output.push(line)
      continue
    }
    const trimmed = line.trim()
    if (trimmed.startsWith(':')) {
      let end = i
      let candidate = trimmed
      if (candidate.startsWith('::code-comment{')) {
        while (!candidate.endsWith('}') && end + 1 < lines.length) {
          const next = lines[end + 1].trim()
          const pending = streaming && end + 2 === lines.length
          if (!reviewFields.some(key => next.startsWith(key) || (pending && key.startsWith(next)))) break
          candidate += ' ' + next
          end++
        }
      }
      const value = directive(candidate, browser, streaming && end === lines.length - 1)
      if (value !== undefined) {
        if (value) output.push(value)
        i = end
        continue
      }
    }
    // A citation can span several lines and end immediately before more prose.
    let start = citationStart(line)
    if (start >= 0) {
      while (start >= 0) {
        let last = i
        let end = line.indexOf(endCitation, start)
        let rest = line
        while (end < 0 && last + 1 < lines.length) {
          rest = lines[++last]
          end = rest.indexOf(endCitation)
        }
        if (end < 0 && !streaming) break
        i = last
        line = line.slice(0, start) + (end < 0 ? '' : rest.slice(end + endCitation.length))
        start = citationStart(line)
      }
      if (!line.trim()) continue
    }
    output.push(line)
  }
  if (output.length !== lines.length) {
    while (output.length && !output.at(-1)!.trim()) output.pop()
    const first = output.findIndex(line => line.trim())
    if (first > 0) return output.slice(first).join('\n')
  }
  return output.join('\n')
}
