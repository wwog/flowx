import { isAbsolute, relative } from 'node:path'
import type { FileChange, Item } from '@flowx/agent'
import { hidden, safeText } from '@flowx/discovery/privacy'
import type { Payload } from './rpc.ts'

// Git quotes non-ASCII paths with octal UTF-8 bytes.
function gitPath(header: string) {
  let path = header.split('\t', 1)[0]
  if (path.startsWith('"')) {
    try {
      path = JSON.parse(path.replace(/(?:\\[0-7]{3})+/g, bytes =>
        Buffer.from(bytes.split('\\').slice(1).map(n => parseInt(n, 8))).toString()))
    } catch { /* Keep the literal path if the header isn't C-quoted. */ }
  }
  return path.replace(/^[ab]\//, '')
}

// Preserve line numbers and diff markers. The old and new file can enter
// and leave a multiline key on different rows of the same patch.
function patchRedactor() {
  let oldKey = false, newKey = false
  return (sign: string, source: string) => {
    const inside = (sign !== '+' && oldKey) || (sign !== '-' && newKey)
    if (!inside && !source.includes('-----BEGIN ')) return safeText(source)
    let open = inside, mask = inside
    for (const [, marker] of source.matchAll(/-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/g)) {
      open = marker === 'BEGIN'
      mask ||= open
    }
    if (!mask) return safeText(source)
    if (sign !== '+') oldKey = open
    if (sign !== '-') newKey = open
    return hidden
  }
}

function editDetail(patch: string, kind?: string) {
  if (!patch.includes('-----BEGIN ')) return safeText(patch)
  const redact = patchRedactor()
  return patch.split('\n').map(row => {
    if (kind === 'add' || kind === 'delete') return redact(' ', row)
    if (/^[+ -]/.test(row)) return row[0] + redact(row[0], row.slice(1))
    return safeText(row)
  }).join('\n')
}

// Keep the approval text and the activity in the same order. Raw file
// contents can themselves contain path headers, so record their boundaries.
export function editActivity(changes: Payload[]): Pick<Item, 'text' | 'detail' | 'action'> {
  const names = changes.map(c => c.kind?.move_path ? c.path + ' → ' + c.kind.move_path : c.path)
  const patches = changes.map(c => editDetail(typeof c.diff === 'string' ? c.diff : '', c.kind?.type))
  const detail = patches.map((patch, i) => (changes.length > 1 ? names[i] + '\n' : '') + patch).join('\n')
  const kind = changes[0]?.kind?.type
  const change = ['add', 'delete'].includes(kind) && changes.every(c => c.kind?.type === kind) ? kind : undefined
  const action: NonNullable<Item['action']> = { type: 'edit', path: changes.map(c => c.path).join('\n'), change }
  const notice = '… 仅显示末尾内容 …\n'
  const clipped = detail.length > 32000
  const shift = clipped ? detail.length - 32000 : 0
  const omitted = clipped ? shift + notice.length : 0
  if (clipped || changes.some(c => c.kind?.move_path || (changes.length > 1 && ['add', 'delete'].includes(c.kind?.type)))) {
    let offset = 0
    action.parts = changes.map((c, i) => {
      const path = c.kind?.move_path || c.path
      const start = offset + (changes.length > 1 ? names[i].length + 1 : 0)
      const end = start + patches[i].length
      offset = end + 1
      const part = { path, change: ['add', 'delete'].includes(c.kind?.type) ? c.kind.type : undefined,
        start: Math.max(0, start - shift), end: Math.max(0, end - shift) }
      if (start >= omitted) return part
      const file: FileChange = { path, added: 0, removed: 0, preview: { lines: [] } }
      append(file, patches[i], c.kind?.type)
      // Do not assign the missing prefix's line numbers to the saved suffix.
      return { ...part, start: 0, end: 0, truncated: true, added: file.added, removed: file.removed }
    })
  }
  return { text: names.join('、'), detail: clipped ? notice + detail.slice(omitted) : detail, action }
}

function append(file: FileChange, patch: string, kind?: string) {
  const preview = file.preview
  const lines = preview.lines
  let before = 1, after = 1, next = 1
  let context: [number, string] | undefined
  let inHunk = false
  const raw = kind === 'add' || kind === 'delete'
  const redact = patchRedactor()
  const rows = patch.split(/\r?\n/)
  if (rows.at(-1) === '') rows.pop()
  for (const row of rows) {
    const hunk = !raw && /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      inHunk = true
      context = undefined
      continue
    }
    if (!raw && !inHunk) continue
    const sign = raw ? (kind === 'add' ? '+' : '-') : row[0]
    if (sign === '+') file.added++
    else if (sign === '-') file.removed++
    else if (sign !== ' ') continue
    // Count the complete patch even when the preview is capped.
    if (lines.length >= 400) {
      preview.truncated = true
      continue
    }
    const source = redact(sign, raw ? row : row.slice(1))
    const text = source.length > 2000 ? source.slice(0, 1999) + '…' : source
    const start = context?.[0] ?? after
    const number = sign === '-' ? before : after
    if (sign !== '+') before++
    if (sign !== '-') after++
    // Keep just one unchanged line on either side of an edit.
    if (sign === ' ' && (!lines.length || lines.at(-1)?.[0] === ' ')) {
      context = [number, text]
      continue
    }
    if (start > next) lines.push(['gap', start - next])
    if (context) lines.push([' ', ...context])
    context = undefined
    lines.push([sign, number, text])
    if (lines.length > 400) {
      lines.length = 400
      preview.truncated = true
    }
    next = after
  }
}

// Only a complete text edit can be reversed. Never rebuild it from the
// redacted, line-limited preview, or forward provider-supplied file headers.
function textPatch(source: string, kind: string, raw = false): FileChange['patch'] {
  if (!source || source.length > 512 * 1024 || source.includes(hidden) || safeText(source) !== source) return
  if (kind !== 'add' && kind !== 'delete' && kind !== 'update') return
  if (!raw || kind === 'update') {
    const start = source.search(/^@@ /m)
    if (start < 0) return
    const header = source.slice(0, start)
    if (/^(?:old mode |new mode |rename |copy )|^(?:index [^ ]+|(?:new|deleted) file mode) (?:120000|160000)$/m.test(header)) return
    const hunks = source.slice(start)
    return { kind, hunks: hunks.endsWith('\n') ? hunks : hunks + '\n', executable: /file mode 100755/m.test(header) }
  }
  const lines = source.split('\n')
  const newline = lines.at(-1) === ''
  if (newline) lines.pop()
  const add = kind === 'add'
  const range = add ? '-0,0 +1,' + lines.length : '-1,' + lines.length + ' +0,0'
  const body = lines.map(line => (add ? '+' : '-') + line + '\n').join('')
  return { kind, hunks: '@@ ' + range + ' @@\n' + body + (newline ? '' : '\\ No newline at end of file\n') }
}

export function fileChanges(cwd: string, diff: string | undefined, edits: Iterable<Payload[]>): FileChange[] {
  const files = new Map<string, FileChange>()
  let complete = true
  function file(path: string, patch?: FileChange['patch']) {
    const name = isAbsolute(path) ? relative(cwd, path) : path.replace(/^\.\//, '')
    let entry = files.get(name)
    if (!entry) {
      entry = { path: name, added: 0, removed: 0, preview: { lines: [] }, patch }
      files.set(name, entry)
    } else complete = false // Multiple edits without a combined patch are preview-only.
    if (!patch) complete = false
    return entry
  }
  function result() {
    if (!complete) for (const entry of files.values()) delete entry.patch
    return [...files.values()]
  }
  // The latest turn diff already accounts for repeated edits and reversions.
  // An explicitly empty diff means the turn left no changes.
  if (diff !== undefined) {
    if (!diff.trim()) return []
    const sections = /^diff --git /m.test(diff) ? diff.split(/(?=^diff --git )/m) : diff.split(/(?=^--- .+\n\+\+\+ )/m)
    for (const section of sections) {
      const header = section.split(/^@@ /m, 1)[0]
      const names = /^--- (.+)\r?\n\+\+\+ (.+)/m.exec(header)
      const path = names ? (names[2] === '/dev/null' ? names[1] : names[2])
        : /^diff --git .+ ("?b\/.+)$/m.exec(header)?.[1]
      if (!path) { complete = false; continue }
      let patch: FileChange['patch']
      if (names && complete) {
        const kind = names[1] === '/dev/null' ? 'add' : names[2] === '/dev/null' ? 'delete' : 'update'
        if (kind !== 'update' || gitPath(names[1]) === gitPath(names[2])) patch = textPatch(section, kind)
      }
      append(file(gitPath(path), patch), section)
    }
    if (files.size) return result()
  }
  // Some sessions report only fileChange items. Adds/deletes contain raw text.
  for (const changes of edits) {
    for (const { path, kind, diff } of changes) {
      if (typeof path !== 'string' || typeof diff !== 'string') { complete = false; continue }
      const moved = kind?.move_path
      const patch = complete && !moved ? textPatch(diff, kind?.type, true) : undefined
      append(file(typeof moved === 'string' && moved || path, patch), diff, kind?.type)
    }
  }
  return result()
}
