import { t } from './locale.js'
import { createElement as h, useContext, useMemo, useLayoutEffect, useRef, useState } from 'react'
import { useAgentRead, button, Copy, Reveal, icon, PreviewContext, previewImage, previewImages, useDisclosure } from './ui.js'
import { activityRows, activityRuns, describeActivity, groupSummary } from './activity-summary.js'
import { ActivityIcon } from './activity-icon.js'
import { DiffCard, stats } from './changes.js'
import { ResourceLink } from './resources.js'

export function StandaloneActivity({ items: [item], turn, owner, history }) {
  const row = describeActivity(item, turn.status === 'running', false)
  const active = !!owner && (row.active || row.type === 'retry')
  return h('div', { className: history ? 'ag-history-group' : 'ag-activity-group' },
    item.tool || item.detail ? h(Activity, { row, turn, active })
      : h('div', { className: 'ag-activity-row', role: active ? 'status' : undefined },
          icon(row.glyph, 16), h('span', { className: active ? 'ag-shimmer' : undefined }, row.label)))
}

export function ActivityGroup({ items, owner, pending, turn, history, nextImage }) {
  const [expanded, toggle] = useDisclosure(null)
  const running = turn.status === 'running'
  const rows = items.flatMap(item => activityRows(item, running, running && pending?.itemId === item.id))
  const imageSkill = nextImage && rows.length === 1 && rows[0].imageSkill
  const open = expanded ?? !!(!history && imageSkill)
  const heading = items[0].activityLabel
  if ((history && !heading && rows.length === 1) || (imageSkill && turn.status === 'completed')) {
    return h('div', { className: history ? 'ag-history-group' : 'ag-activity-group' }, h(Activity, { row: rows[0], turn }))
  }
  const current = owner && rows.findLast(row => row.item === owner)
  const active = !!current && !pending
  const executing = active && current.active
  const { glyph, text: totals, failed } = groupSummary(rows)
  const description = imageSkill ? rows[0].label + rows[0].target
    : [failed && heading?.summary, totals, failed && failed + t(' 项未成功')].filter(Boolean).join(' · ')
  let text
  if (imageSkill) {
    const stopped = nextImage.status !== 'completed' && !(running && nextImage.status === 'inProgress')
    const goal = stopped ? heading?.summary : heading?.past
    // Keep setup wording on the indented skill row only.
    text = goal && !/技能|imagegen/i.test(goal) ? goal : nextImage.status === 'completed' ? t('已制作图像') : t('制作图像')
  } else if (!current) text = !history && !failed && heading && !rows.some(row => row.edit) ? heading.past : totals
  else if (pending) text = pending.questions ? t('等待你的回答') : t('等待批准')
  else if (failed && !executing) text = totals
  else if (turn.activityTitle || heading) text = turn.activityTitle || heading.summary
  else if (!executing) text = totals
  else text = current.heading || current.label + (current.target || '')
  return h('div', { className: history ? 'ag-history-group' : 'ag-activity-group' },
    button(text, () => toggle(!open), [
      h(ActivityIcon, { glyph: executing || (pending && current) ? current.glyph : glyph,
        between: active && !executing && !failed && !turn.activityTitle,
        executing: executing && !history && !turn.activityTitle && current }),
      h('span', { className: 'ag-group-label' + (active && (!open || !executing) ? ' ag-shimmer' : ''),
        role: owner ? 'status' : undefined }, text),
      icon('down', 13),
    ], { className: 'ag-group-toggle', 'aria-expanded': open, 'data-tooltip': executing || pending ? text : description }),
    h(Reveal, { open }, () => h(ActivityList, { rows, turn, current: executing && current })))
}

function ActivityList({ rows, turn, current }) {
  // Keep an inspected call separate until this list closes, even if the next
  // completion would otherwise merge it and unmount its focused controls.
  const [separate, setSeparate] = useState(() => new Set())
  function inspect(id) {
    setSeparate(previous => new Set(previous).add(id))
  }
  return h('div', { className: 'ag-activity-list' }, activityRuns(rows, separate).map(run =>
    h(Activity, { key: run.rows[0].key ?? run.rows[0].item.id, row: run.rows[0], active: run.rows[0] === current, calls: run.rows, turn, inspect })))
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
    h(Copy, { text, label: t('复制输出') }))
}

function pretty(text) {
  if (text?.startsWith('{') || text?.startsWith('[')) {
    try { return JSON.stringify(JSON.parse(text), null, 2) } catch { /* Plain text. */ }
  }
  return text
}

function ToolBlock({ label, text, children }) {
  if (text == null && !children) return null
  return h('section', { className: 'ag-tool-block' },
    h('header', null, label, text != null && h(Copy, { text, label: t('复制') + label })),
    children,
    text != null && h('pre', { tabIndex: 0, 'aria-label': label }, text || t('（空字符串）')))
}

function ToolPayload({ chat, turn, item, version, error }) {
  const Preview = useContext(PreviewContext)
  const { data, error: failed, retry, loading } = useAgentRead(
    '/chats/' + encodeURIComponent(chat) + '/tool-details', { body: { turn, item }, version })
  const loaded = useMemo(() => data && {
    args: pretty(data.arguments), result: pretty(data.result), omitted: data.omittedImages,
    images: previewImages(chat, 'tool-image', { turn, item }, t('工具截图'), data.imageCount),
  }, [data, chat, turn, item, t.language])

  // Keep the argument block (including its scroll position) while the result arrives.
  return h('div', { className: 'ag-tool-payload' },
    h(ToolBlock, { label: t('调用参数'), text: loaded?.args }),
    h(ToolBlock, { label: t('返回结果'), text: loaded?.result ?? (loading ? undefined : error) },
      !!(loaded?.images.length || loaded?.omitted) && h('div', { className: 'ag-tool-images' },
        !!loaded.images.length && (Preview ? h(Preview, { images: loaded.images }) : t('启用「媒体预览」插件可查看图片')),
        !!loaded.omitted && h('div', null, loaded.omitted + t(' 张图片未保存')))),
    failed ? h('div', { role: 'alert' }, t('无法加载工具详情'), button(t('重试'), retry))
      : loading && h('div', { role: 'status' }, t('正在加载工具详情…')))
}

function ToolDetails({ item }) {
  const { tool, text } = item
  const name = tool?.name ?? text
  const fields = [
    [t('工具'), name],
    [t('操作'), text !== name && text],
    [t('目标'), tool?.input],
    [t('结果'), !tool?.detailsVersion && tool?.result],
    [t('调用 ID'), item.id],
  ]
  return h('dl', { className: 'ag-tool-details' }, fields.flatMap(([key, value]) =>
    value ? [h('dt', { key }, key), h('dd', { key: key + '-value' }, value)] : []))
}

export function ImageGroup({ items, turn, owner, history }) {
  const Preview = useContext(PreviewContext)
  const [expanded, expand] = useDisclosure(!history)
  const [missing, markMissing] = useState(null)
  const follow = useRef(true)
  const last = items.at(-1).id
  const unavailable = missing === last
  const open = expanded && !unavailable
  const label = t('已查看 ') + items.length + t(' 张图像')
  const paths = items.map(item => item.text).join('\n')
  function toggle() {
    follow.current = true
    markMissing(null)
    expand(!open)
  }
  function loaded(event) {
    const strip = event.currentTarget
    if (owner && follow.current && strip.contains(event.target)) {
      strip.scrollLeft = strip.scrollWidth
    }
  }
  function track(event) {
    const strip = event.currentTarget
    follow.current = strip.scrollWidth - strip.clientWidth - strip.scrollLeft <= 1
  }
  // Keep only the empty track while folding. Unmount the entire preview,
  // including any in-flight reads and the dialog, at the start of the fold.
  return h('div', { className: (history ? 'ag-history-group' : 'ag-activity-group') + ' ag-viewed' },
    button(label, toggle, [
      icon('image', 16),
      h('span', { className: 'ag-group-label' + (owner ? ' ag-shimmer' : ''), role: owner ? 'status' : undefined }, label),
      !unavailable && icon('down', 13),
    ], { className: 'ag-group-toggle', 'aria-expanded': open, 'data-tooltip': unavailable ? t('无法预览，点击重试\n') + paths : paths }),
    h('div', { className: 'ag-reveal' + (open ? ' expanded' : ''), inert: !open },
      h('div', null, Preview ? h('div', { className: 'ag-viewed-strip', onLoad: loaded, onScroll: track,
        onFocus: () => { follow.current = false }, onBlur: track,
      }, open && h(Preview, {
        images: items.map(({ id, text }, index) => ({
          ...previewImage(turn.chat, 'viewed-image', { turn: turn.id, item: id }, t('已查看的图像 ') + (index + 1)),
          key: JSON.stringify([turn.chat, turn.id, id, text]),
        })),
        onUnavailable: () => markMissing(last),
      })) : h('small', null, t('启用「媒体预览」插件可查看图片')))))
}

function Panel({ row: { item, type, command, original, status }, turn }) {
  const [full, expand] = useDisclosure()
  const ms = item.tool?.durationMs ?? item.action?.durationMs
  const shell = original || command
  return h('div', { className: 'ag-panel' },
    (item.tool || type === 'tool') && h(ToolDetails, { item }),
    !command && !item.tool && item.action && !item.detail && h('header', null, item.text),
    command && h('header', null, 'Shell'),
    command && h('div', { className: 'ag-command' },
      button(full ? t('收起命令') : t('展开命令'), () => expand(!full),
        h(Reveal, { open: full, inline: true, preview: true }, shown =>
          h('span', { className: shown ? undefined : 'ag-clamped' }, h('span', { className: 'ag-prompt' }, '$ '), shell)),
        { 'aria-expanded': full }),
      h(Copy, { text: shell, label: t('复制命令') })),
    item.tool?.detailsVersion
      ? h(ToolPayload, { chat: turn.chat, turn: turn.id, item: item.id, version: item.tool.detailsVersion, error: item.detail })
      : item.detail && h(Output, { text: item.detail }),
    h('footer', null, ms != null && (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s'),
      status === t('成功') && icon('check', 13), status))
}

function Activity({ row, calls, turn, inspect, index, active }) {
  const [open, toggle] = useDisclosure()
  const { item, glyph, file, edit, status, failed, waiting, inlineStatus, source, command } = row
  const className = 'ag-activity-row' + (active ? ' active' : '')
  const summary = 'ag-summary' + (active ? ' ag-shimmer' : '')
  // Each read in a compound command has its own path. It is a literal
  // filesystem name, so characters such as # and % must stay intact.
  if (row.category === 'read' && !failed && row.target && row.paths.length === 1) {
    return h('div', { className: 'ag-activity' },
      h('div', { className }, icon(glyph, 16),
        h('span', { className: summary + ' ag-read' }, row.label,
          h(ResourceLink, { activity: true, target: { path: row.paths[0] } }, row.target))))
  }
  const repeated = calls?.length > 1
  const unit = command ? t(' 次运行') : t(' 次调用')
  const suffix = repeated ? ' · ' + calls.length + unit : ''
  const label = index == null ? row.label : t('第 ') + (index + 1) + unit
  const target = index == null ? row.target : ' · ' + (command || item.tool?.input || item.text)
  const showStatus = failed || waiting
  const name = label + (target || '') + suffix + (showStatus ? ' · ' + status : '')
  const hint = source && !repeated ? [item.text, item.tool.input].filter(Boolean).join(' · ') : row.paths[0] || item.action?.path || command || name
  const content = [
    icon(glyph, 16),
    h('span', { className: summary }, label,
      target && h('span', { className: file ? 'ag-file' : undefined }, target)),
    edit && !open && stats(edit),
    repeated && h('span', { className: 'ag-count' }, suffix),
    showStatus && !inlineStatus && h('span', { className: 'ag-result' }, status),
    h('span', { className: 'ag-chevron' }, icon('down', 14)),
  ]
  function click() {
    if (inspect && (source || command) && !open && !repeated && turn.status === 'running') inspect(item.id)
    toggle(!open)
  }
  return h('div', { className: 'ag-activity' },
    button(name, click, content, { className, 'aria-expanded': open, 'data-tooltip': hint }),
    h(Reveal, { open }, () => edit ? h(DiffCard, { file: edit }) : repeated
      ? h('div', { className: 'ag-activity-list' }, calls.map((entry, index) =>
          h(Activity, { key: entry.item.id, row: entry, turn, index })))
      : h(Panel, { row, turn })))
}
