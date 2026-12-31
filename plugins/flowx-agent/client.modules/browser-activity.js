import { createElement as h, useContext, useSyncExternalStore } from 'react'
import { ResourceContext } from './resources.js'
import { icon, Reveal, useDisclosure } from './ui.js'
import { t } from './locale.js'

// Keep the card at the first browser action. A progress message or a tab
// switch is not a second browser session. A finish closes that group.
export function browserGroups(items) {
  const groups = new Map()
  let current
  for (const item of items) {
    if (item.type === 'user') current = undefined
    const browser = item.tool?.browser
    if (!browser) continue
    if (!current || current[0].tool.browser.session !== browser.session) {
      current = []
      groups.set(item, current)
    }
    current.push(item)
    if (browser.action === 'finish') current = undefined
  }
  return groups
}

const empty = () => () => {}
export function BrowserActivity({ items, active }) {
  const controller = useContext(ResourceContext)?.browserAgent
  const [expanded, toggle] = useDisclosure()
  const latest = items.at(-1)
  const { session, action } = latest.tool.browser
  const previous = items.findLast(item => item.tool.browser.tab)?.tool.browser.tab
  const display = useSyncExternalStore(controller?.subscribe ?? empty, () => controller?.snapshot(previous, active ? session : undefined))
  const available = !!display
  const current = display?.session === session ? display : undefined
  const failed = latest.status === 'failed'
  const live = current?.paused || active && action !== 'finish' && (latest.status === 'inProgress' || current?.running)
  const paused = live && (current?.paused ?? (action === 'takeover'))
  const preview = current?.preview
  const thumbnail = !live && preview
  const panel = current?.visible
  const preparing = live && !paused && !panel && !preview
  const showPanel = paused && !panel
  const handoff = paused && current?.handoff
  const login = handoff?.reason === 'authentication'
  const captcha = handoff?.reason === 'captcha'
  const prompt = login || captcha || !handoff ? t('需要你操作') : handoff.title || t('请接管浏览器')
  const label = paused ? prompt : live && action === 'takeover' ? t('正在继续浏览') : latest.text || t('正在准备浏览')
  const subtitle = (live && !paused ? t('正在使用应用内浏览器') : t('应用内浏览器')) + (failed ? ' · ' + t('失败') : '')
  const focus = () => controller.focus(display.id)
  const title = available ? t('在侧边栏打开浏览器') : t('此标签页已关闭')
  const takeOver = login ? t('完成登录') : captcha ? t('完成验证') : t('接管')
  const control = handoff?.pending ? takeOver : showPanel ? title : paused ? t('交还控制') : t('接管')
  const mode = preparing ? 'starting' : handoff?.pending ? 'handoff' : live ? 'live' : 'summary'
  return h('div', { className: 'ag-browser ag-activity-group', 'data-mode': mode },
    h('div', { className: 'ag-browser-head' },
      h('button', { type: 'button', className: 'ag-browser-open', disabled: !available, 'aria-label': label + ' · ' + subtitle, 'data-tooltip': title, onClick: focus },
        thumbnail ? h('img', { alt: '', width: 60, height: 40, src: thumbnail }) : icon('browser', 24),
        h('span', { className: 'ag-browser-copy' },
          h('span', { className: live && !paused ? 'ag-shimmer' : undefined, role: live ? 'status' : undefined }, label),
          h('small', null, thumbnail && icon('browser', 13), subtitle))),
      h('button', { type: 'button', className: 'ag-browser-steps', 'aria-expanded': !!expanded,
        'aria-label': t('浏览器操作记录'), 'data-tooltip': t('浏览器操作记录'),
        onClick: () => toggle(!expanded) }, icon('down', 14))),
    h(Reveal, { open: live && !preparing }, () =>
      h('div', { className: 'ag-browser-frame', 'data-paused': !!paused,
        style: { aspectRatio: current?.ratio } },
        h('button', { type: 'button', className: 'ag-browser-viewport', disabled: !available, 'aria-label': title, onClick: focus },
          panel ? h('span', { className: 'ag-browser-placeholder' }, icon('popOut', 24), t('浏览器已在侧边面板中打开')) :
            preview ? [h('img', { key: 'preview', src: preview, alt: '' }),
              current.pointer && h('span', { key: 'pointer', className: 'ag-browser-pointer', style: current.pointer })] : paused
              ? h('span', { className: 'ag-browser-placeholder' }, icon('browser', 24), t('接管期间已暂停预览'))
              : t('正在等待浏览器预览')),
        available && h('div', { className: 'ag-browser-overlay' },
          h('button', { type: 'button', className: 'ag-browser-control', onClick: showPanel ? focus : () => controller.toggle(display.id) },
            control)))),
    h(Reveal, { open: expanded }, () => h('div', null,
      thumbnail && h('img', { className: 'ag-browser-preview', alt: '', src: thumbnail }),
      h('div', { className: 'ag-activity-list' }, items.map(item =>
        h('div', { key: item.id, className: 'ag-activity-row' },
          icon(item.status === 'completed' ? 'check' : 'browser', 15),
          h('span', { className: 'ag-summary' }, item.text, item.status === 'failed' && ' · ' + (item.detail || t('失败')))))))))
}
