import { toUSVString } from 'node:util'
import type { Item, TurnSink } from '@flowx/agent'
import { hidden, safeText } from '@flowx/discovery/privacy'
import type { Event } from './rpc.ts'

export type GenerateLabel = (text: string, signal: AbortSignal) => Promise<unknown>
type Label = NonNullable<Item['activityLabel']>

function emptySearch(item: Item) {
  return item.action?.type === 'web' && !item.text.trim()
}

function heading(value: unknown) {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (!text || text.length > 50 || /[\r\n<>*`]|https?:\/\//i.test(text)) return
  if (/^(?:正在思考|thinking)[.…。]*$/i.test(text) || text.includes(hidden) || safeText(text) !== text) return
  return text
}

function parseLabel(value: unknown): Label | undefined {
  if (!value || typeof value !== 'object' || !('summary' in value) || !('past' in value)) return
  const summary = heading(value.summary)
  const past = heading(value.past)
  if (summary && past) return { summary, past }
}

// Only the public summary can supply a heading. Like Codex, treat the first
// part of a multi-part summary as a title. Never read content or textDelta.
export function publicHeadings(sink: TurnSink) {
  let part = ''
  let firstLine = ''
  function extract(line: string, complete: boolean) {
    return heading(/^\*\*(.+)\*\*$/.exec(line)?.[1] ?? (complete && /^#{1,6}\s+(.+)$/.exec(line)?.[1]))
  }
  return ({ method, params: p }: Event) => {
    if (!sink.activityTitle) return
    if (method === 'item/reasoning/summaryTextDelta' && typeof p.delta === 'string') {
      const key = p.itemId + ':' + p.summaryIndex
      if (key !== part) {
        part = key
        firstLine = ''
      }
      if (firstLine.length > 64 || firstLine.includes('\n')) return
      firstLine = (firstLine + p.delta).slice(0, 65)
      const title = extract(firstLine.split('\n', 1)[0].trim(), firstLine.includes('\n'))
      if (title) sink.activityTitle(title)
    } else if (method === 'item/completed' && p.item?.type === 'reasoning' && Array.isArray(p.item.summary)) {
      const { summary } = p.item
      for (let i = summary.length - 1; i >= 0; i--) {
        const entry = summary[i]
        if (typeof entry !== 'string') continue
        const title = extract(entry.trimStart().split('\n', 1)[0].trim(), true)
          ?? (i === 0 && summary.length > 1 && heading(entry))
        if (title) return sink.activityTitle(title)
      }
    }
  }
}

// A tool group is keyed by its first item, just as it is in the client.
// Allow one request in flight and coalesce bursts of tools into one label.
export function activityLabels(generate: GenerateLabel, parent: AbortSignal, apply: (id: string, label: Label) => void) {
  const lifetime = new AbortController()
  const signal = AbortSignal.any([parent, lifetime.signal])
  let context = ''
  let group: { id: string; tools: Set<string>; requested: boolean } | undefined
  let timer: NodeJS.Timeout | undefined
  let busy = false
  let remaining = 16

  function schedule() {
    if (signal.aborted || !group || group.requested || busy || timer || !remaining) return
    timer = setTimeout(request, 200)
  }

  async function request() {
    clearTimeout(timer)
    timer = undefined
    if (signal.aborted || !group) return
    const { id, tools } = group
    group.requested = true
    remaining--
    busy = true
    try {
      const input = JSON.stringify({ context, tools: [...tools], locale: 'zh-CN' })
      const label = parseLabel(await generate(input, signal))
      if (!signal.aborted && label) apply(id, label)
    } catch { /* Tool progress remains usable without a generated heading. */ }
    finally {
      busy = false
      schedule()
    }
  }

  function reset() {
    clearTimeout(timer)
    timer = undefined
    group = undefined
    context = ''
  }
  return {
    observe(item: Item, previous?: Item) {
      if (item.action?.type === 'retry' || emptySearch(item)) return
      if ((item.type === 'plan' || item.type === 'message') && !item.questions?.length && !item.text.trim()) return
      if (item.action?.type === 'image' || item.action?.type === 'wait' ||
          (item.action?.type === 'compact' && item.status === 'inProgress')) return
      // Flush a fast skill read before the image starts a separate block.
      if (item.action?.type === 'generate' && timer && group?.tools.has('imageGeneration')) void request()
      if (item.type !== 'activity' || ['agent', 'compact', 'generate'].includes(item.action?.type ?? '')) {
        reset()
        if (item.phase === 'commentary' && item.status === 'completed' && !item.questions?.length) {
          context = toUSVString(safeText(item.text).trim().slice(-320))
        }
        return
      }
      if (!context || (previous && !emptySearch(previous))) return
      // Use only the action category. No command lines, file paths, tool arguments or output.
      group ??= { id: item.id, tools: new Set(), requested: false }
      if (group.tools.size >= 3 || (!item.action && item.tool?.name !== item.text)) return
      const imageSkill = item.action?.type === 'read' && /(?:^|\/)imagegen\/SKILL\.md$/i.test(item.action.path ?? '')
      group.tools.add(imageSkill ? 'imageGeneration' : item.action?.type ?? 'tool')
      schedule()
    },
    reset,
    stop() {
      reset()
      lifetime.abort()
    },
  }
}
