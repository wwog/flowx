import { t } from './client.modules/locale.js'
import { themePalette } from '@flowx/client-modules/ui'
import { usageButton } from './client.modules/usage.js'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  const snapshots = new WeakMap()
  ctx.provide('apps.view.codex', props => details(props, snapshots, ctx))
  ctx.slots.register('settings-actions', () => usageButton(ctx))
}

const CSS = `
${themePalette({
  'codex-meter': ['#3178df', '#4b94ff'],
})}
.fx-codex { font-variant-numeric: tabular-nums; color: var(--fx-ink); }
.fx-codex-head, .fx-codex-account, .fx-codex-line, .fx-codex-section {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
}
.fx-codex-head .fx-apps-info { flex-basis: 185px; margin-left: 3px; }
.fx-codex-head .fx-apps-state { margin-top: 2px; }
.fx-codex-head .fx-apps-state::before {
  content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: currentColor;
  margin-right: 6px; vertical-align: 2px;
}
.fx-codex-section { margin: 26px 0 10px; justify-content: space-between; }
.fx-codex-section h2 { margin: 0; }
.fx-codex [aria-busy=true] .fx-codex-section small::before {
  content: ''; display: inline-block; vertical-align: -1px; margin-right: 6px; width: 10px; height: 10px;
  border: 1.5px solid currentColor; border-right-color: transparent; border-radius: 50%;
  animation: fx-codex-spin .8s linear infinite;
}
@keyframes fx-codex-spin { to { transform: rotate(1turn) } }
@media (prefers-reduced-motion: reduce) {
  .fx-codex [aria-busy=true] .fx-codex-section small::before { animation: none; }
}
.fx-codex-section small, .fx-codex-caption { color: var(--fx-muted); font-size: 12px; }
.fx-codex-box { background: var(--fx-card); border: 1px solid var(--fx-border); border-radius: 15px; padding: 20px; }
.fx-codex-account { overflow-wrap: anywhere; font-size: 15px; user-select: text; }
.fx-codex-account strong { font-weight: 580; }
.fx-codex-plan { display: inline-block; border-radius: 5px; padding: 3px 7px; border: 1px solid var(--fx-border-strong);
  background: var(--fx-input); text-transform: uppercase; font-size: 11px; font-weight: 650; letter-spacing: .05em; }
.fx-codex-limits, .fx-codex-stats { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 22px; margin-top: 20px; }
.fx-codex-line { justify-content: space-between; font-size: 13px; color: var(--fx-label); font-weight: 500; }
.fx-codex-line strong { color: var(--fx-ink); font-size: 17px; font-weight: 620; }
.fx-codex-meter { margin: 8px 0; height: 7px; border-radius: 6px; overflow: hidden;
  background: color-mix(in srgb, var(--fx-blue) 15%, var(--fx-card)); }
.fx-codex-meter > div { height: 100%; border-radius: inherit; background: var(--fx-codex-meter); }
.fx-codex-meter[data-low] > div { background: var(--fx-accent); }
.fx-codex-line.fx-codex-caption { color: var(--fx-muted); font-size: 12px; font-weight: 400; gap: 4px; }
.fx-codex-stats { border-top: 1px solid var(--fx-border); padding-top: 16px; margin-bottom: 0; gap: 14px; }
.fx-codex-stats dd { margin: 5px 0 0; font-size: 16px; font-weight: 560; overflow-wrap: anywhere; }
.fx-codex-memory .fx-codex-line + .fx-codex-line { margin-top: 12px; }
.fx-codex-memory select { min-width: 130px; padding: 6px 9px; font: inherit; color: inherit; border: 0; border-radius: 8px; background: var(--fx-input); }
.fx-codex-memory p { margin: 14px 0 0; }
.fx-codex-info { margin: 0; padding-block: 0; }
.fx-codex-info > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 12px; padding: 15px 0; }
.fx-codex-info > div + div { border-top: 1px solid var(--fx-border); }
.fx-codex-info dt { color: var(--fx-muted); }
.fx-codex-info dd { margin: 0; overflow-wrap: anywhere; user-select: text; }
.fx-codex-location { font: 13px/1.6 var(--fx-mono); }
.fx-codex .fx-codex-error { margin-top: 18px; color: var(--fx-amber); }
.fx-codex .fx-codex-note { font-size: 13px; margin-top: 14px; }
@container (max-width: 560px) {
  .fx-codex-limits { grid-auto-flow: row; gap: 16px; }
  .fx-codex-box { padding-inline: 15px; }
  .fx-codex-info > div { grid-template-columns: 100px minmax(0, 1fr); }
}
@container (max-width: 390px) {
  .fx-codex-head .fx-apps-info { flex-basis: calc(100% - 65px); }
  .fx-codex-stats { grid-auto-flow: row; grid-template-columns: 1fr 1fr; }
  .fx-codex-stats > div:last-child { grid-column: 1 / -1; }
  .fx-codex-info > div { grid-template-columns: 1fr; gap: 5px; }
}
`

const two = value => String(value).padStart(2, '0')
function time(date) {
  return two(date.getHours()) + ':' + two(date.getMinutes())
}

function period(minutes, index) {
  if (!minutes) return index ? t('次要额度') : t('主要额度')
  if (minutes === 10080) return t('每周额度')
  if (minutes === 1440) return t('每日额度')
  if (minutes % 1440 === 0) return minutes / 1440 + t(' 天额度')
  if (minutes % 60 === 0) return minutes / 60 + t(' 小时额度')
  return minutes + t(' 分钟额度')
}

function details({ app, el, button, icon, post, manage }, snapshots, ctx) {
  const node = el('div', 'fx-codex')
  const head = el('header', 'fx-codex-head')
  const name = el('div', 'fx-apps-info')
  name.append(el('h1', '', app.name), el('div', 'fx-apps-state connected', t('已连接')))
  const refresh = button(t('刷新'), '', load)
  head.append(icon(app.icon), name, refresh, button(t('管理'), '', manage))
  const body = el('div')
  body.setAttribute('aria-live', 'polite')
  node.append(el('style', '', CSS), head, body)
  let disposed = false
  const memory = el('section', 'fx-codex-memory')
  const selectors = new Map()
  const memoryError = el('small', 'fx-codex-error')
  let request = 0
  function showSettings(values) {
    app.agentMemory = values
    for (const [scope, control] of selectors) control.value = String(values[scope])
  }
  async function syncMemory(change) {
    const current = ++request
    if (change) for (const control of selectors.values()) control.disabled = true
    try {
      const { ok, result } = await post(app, 'agent-memory', change)
      if (disposed || current !== request) return
      if (!ok) throw new Error(result.error?.message)
      showSettings(result)
      memoryError.textContent = ''
    } catch (error) {
      if (disposed || current !== request) return
      showSettings(app.agentMemory)
      memoryError.textContent = error.message || t('无法保存记忆设置')
    } finally {
      if (current === request) for (const control of selectors.values()) control.disabled = false
    }
  }
  function memoryPanel() {
    if (!app.agentMemory) return
    const heading = el('div', 'fx-codex-section')
    heading.append(el('h2', '', t('Codex 原生记忆')))
    const box = el('div', 'fx-codex-box')
    for (const [scope, name] of [['personal', 'Personal Agent'], ['ordinary', t('普通 Agent')]]) {
      const row = el('label', 'fx-codex-line')
      const control = el('select')
      control.setAttribute('aria-label', name + ' · ' + t('Codex 原生记忆'))
      const modes = [[true, t('开启')], [false, t('关闭')]]
      if (scope === 'ordinary') modes.unshift([null, t('跟随 Codex')])
      for (const [enabled, label] of modes) {
        const option = el('option', '', label)
        option.value = String(enabled)
        control.append(option)
      }
      control.onchange = () => syncMemory({ scope, enabled: JSON.parse(control.value) })
      selectors.set(scope, control)
      row.append(el('span', '', name), control)
      box.append(row)
    }
    showSettings(app.agentMemory)
    box.append(el('p', 'fx-codex-caption', t('下一轮生效。Personal Agent 的运行时 Wiki 始终启用，可在设置中查看。')), memoryError)
    memory.replaceChildren(heading, box)
  }
  memoryPanel()
  node.append(memory)


  function quota({ minutes, used, resetAt }, index, allowed) {
    const block = el('div')
    const label = period(minutes, index)
    const left = Math.max(allowed ? 1 : 0, Number((100 - used).toFixed(2)))
    const top = el('div', 'fx-codex-line')
    top.append(el('span', '', label), el('strong', '', t('剩余 ') + left + '%'))
    const meter = el('div', 'fx-codex-meter')
    meter.setAttribute('role', 'meter')
    meter.setAttribute('aria-label', label + t('剩余'))
    meter.setAttribute('aria-valuemin', '0')
    meter.setAttribute('aria-valuemax', '100')
    meter.setAttribute('aria-valuenow', String(left))
    if (left <= 10) meter.dataset.low = ''
    const fill = el('div')
    fill.style.width = left + '%'
    meter.append(fill)
    const bottom = el('div', 'fx-codex-line fx-codex-caption')
    bottom.append(el('span', '', t('已用 ') + used + '%'))
    if (resetAt) {
      const date = new Date(resetAt)
      const reset = el('time', '', (date.getMonth() + 1) + '/' + date.getDate() + ' ' + time(date) + t(' 重置'))
      reset.dateTime = date.toISOString()
      bottom.append(reset)
    }
    block.append(top, meter, bottom)
    return block
  }

  function row(label, content, style = '') {
    const line = el('div')
    line.append(el('dt', 'fx-codex-caption', label), el('dd', style, String(content ?? t('未提供'))))
    return line
  }

  function render({ data, updatedAt, stale }) {
    const section = el('div', 'fx-codex-section')
    section.append(el('h2', '', t('订阅与用量')), el('small', '', (stale ? t('刷新失败 · 上次更新 ') : t('更新于 ')) + time(new Date(updatedAt))))
    const box = el('div', 'fx-codex-box')
    const account = el('div', 'fx-codex-account')
    if (data.plan) account.append(el('span', 'fx-codex-plan', data.plan.replaceAll('_', ' ')))
    account.append(el('strong', '', data.email || data.login))
    if (data.workspace) account.append(el('span', 'fx-codex-caption', data.workspace))
    box.append(account)
    if (data.windows.length) {
      const limits = el('div', 'fx-codex-limits')
      limits.append(...data.windows.map((period, index) => quota(period, index, data.allowed)))
      box.append(limits)
    } else {
      box.append(el('p', 'fx-codex-note', data.login === 'ChatGPT'
        ? t('暂时无法获取额度，可稍后刷新。') : t('当前登录方式不提供 ChatGPT 订阅额度。')))
    }
    if (data.login === 'ChatGPT') {
      const stats = el('dl', 'fx-codex-stats')
      const day = data.daily
      stats.append(row(t('可用重置次数'), data.resets), row(t('积分余额'), data.balance),
        row(day ? day.date.slice(5).replace('-', '/') + t(' Token 用量') : t('每日 Token 用量'), day?.tokens.toLocaleString(t.tag)))
      box.append(stats)
    }
    const info = el('dl', 'fx-codex-box fx-codex-info')
    info.append(row(t('登录方式'), data.login), row(t('Codex CLI 版本'), data.version),
      row(t('应用位置'), data.location, 'fx-codex-location'))
    body.replaceChildren(section, box, el('h2', '', t('基本信息')), info)
  }

  let timer, active = true
  function schedule() {
    clearTimeout(timer)
    if (disposed || !active || document.visibilityState === 'hidden') return
    const delay = snapshots.get(app)?.nextRead - Date.now()
    timer = setTimeout(load, delay > 0 ? delay : 30_000)
  }
  async function load() {
    if (disposed || !active || refresh.disabled || document.visibilityState === 'hidden') return
    const cached = snapshots.get(app)
    if (cached && !body.childElementCount) render(cached)
    if (cached?.nextRead > Date.now()) return schedule()
    clearTimeout(timer)
    refresh.disabled = true
    const loading = setTimeout(() => {
      body.setAttribute('aria-busy', 'true')
      if (!body.childElementCount) body.append(el('p', 'fx-codex-note', t('正在读取订阅与用量…')))
    }, 150)
    try {
      for (const wait of [false, true]) {
        const { ok, result, headers } = await post(app, 'details', wait ? { wait: true } : undefined)
        if (disposed) return
        if (!ok) {
          if (result.error?.code === 'DETAILS_UNAVAILABLE' && snapshots.has(app)) {
            render({ ...snapshots.get(app), stale: true })
            return
          }
          snapshots.delete(app)
          body.replaceChildren(el('p', 'fx-codex-error', result.error?.message || t('无法读取应用详情，请重试。')))
          return
        }
        const refreshing = headers.get('x-flowx-refreshing') === '1'
        const snapshot = {
          data: result, updatedAt: Number(headers.get('x-flowx-updated-at')) || Date.now(),
          nextRead: refreshing ? 0 : Number(headers.get('x-flowx-next-read')),
          stale: headers.get('x-flowx-stale') === '1',
        }
        snapshots.set(app, snapshot)
        if (!refreshing || !body.querySelector('.fx-codex-section')) render(snapshot)
        if (!refreshing || !active || document.visibilityState === 'hidden') break
      }
    } catch {
      if (disposed) return
      const previous = snapshots.get(app)
      if (previous) render({ ...previous, stale: true })
      else body.replaceChildren(el('p', 'fx-codex-error', t('无法读取应用详情，请检查连接后刷新。')))
    } finally {
      clearTimeout(loading)
      body.removeAttribute('aria-busy')
      refresh.disabled = false
      schedule()
    }
  }
  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') clearTimeout(timer)
    else load()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  const off = ctx.on('invalidate', key => {
    if (key === 'app-memory:codex' && app.agentMemory) return syncMemory()
    if (key !== 'app-quota:codex') return
    const cached = snapshots.get(app)
    if (cached) cached.nextRead = 0
    load()
  })
  load()
  return {
    node,
    translate() {
      memoryPanel()
      name.lastChild.textContent = t('已连接')
      refresh.textContent = t('刷新')
      head.lastChild.textContent = t('管理')
      const cached = snapshots.get(app)
      if (cached) render(cached)
    },
    activate() { active = true; load() },
    deactivate() { active = false; clearTimeout(timer) },
    dispose() {
      disposed = true
      off()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      node.remove()
    },
  }
}
