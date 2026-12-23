export const inject = []

export function apply(ctx) {
  ctx.provide('apps.view.codex', details)
}

const CSS = `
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
.fx-codex-meter > div { height: 100%; border-radius: inherit; background: light-dark(#3178df, #4b94ff); }
.fx-codex-meter[data-low] > div { background: var(--fx-accent); }
.fx-codex-line.fx-codex-caption { color: var(--fx-muted); font-size: 12px; font-weight: 400; gap: 4px; }
.fx-codex-stats { border-top: 1px solid var(--fx-border); padding-top: 16px; margin-bottom: 0; gap: 14px; }
.fx-codex-stats dd { margin: 5px 0 0; font-size: 16px; font-weight: 560; overflow-wrap: anywhere; }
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
  if (!minutes) return index ? '次要额度' : '主要额度'
  if (minutes === 10080) return '每周额度'
  if (minutes === 1440) return '每日额度'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天额度'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时额度'
  return minutes + ' 分钟额度'
}

function details({ app, el, button, icon, post, manage }) {
  const node = el('div', 'fx-codex')
  const head = el('header', 'fx-codex-head')
  const name = el('div', 'fx-apps-info')
  name.append(el('h1', '', app.name), el('div', 'fx-apps-state connected', '已连接'))
  const refresh = button('刷新', '', load)
  head.append(icon(app.icon), name, refresh, button('管理', '', manage))
  const body = el('div')
  body.setAttribute('aria-live', 'polite')
  node.append(el('style', '', CSS), head, body)
  let disposed = false

  function quota({ minutes, used, resetAt }, index) {
    const block = el('div')
    const label = period(minutes, index)
    const left = Number((100 - used).toFixed(2))
    const top = el('div', 'fx-codex-line')
    top.append(el('span', '', label), el('strong', '', '剩余 ' + left + '%'))
    const meter = el('div', 'fx-codex-meter')
    meter.setAttribute('role', 'meter')
    meter.setAttribute('aria-label', label + '剩余')
    meter.setAttribute('aria-valuemin', '0')
    meter.setAttribute('aria-valuemax', '100')
    meter.setAttribute('aria-valuenow', String(left))
    if (left <= 10) meter.dataset.low = ''
    const fill = el('div')
    fill.style.width = left + '%'
    meter.append(fill)
    const bottom = el('div', 'fx-codex-line fx-codex-caption')
    bottom.append(el('span', '', '已用 ' + used + '%'))
    if (resetAt) {
      const date = new Date(resetAt)
      const reset = el('time', '', (date.getMonth() + 1) + '/' + date.getDate() + ' ' + time(date) + ' 重置')
      reset.dateTime = date.toISOString()
      reset.title = date.toLocaleString()
      bottom.append(reset)
    }
    block.append(top, meter, bottom)
    return block
  }

  function row(label, content, style = '') {
    const line = el('div')
    line.append(el('dt', 'fx-codex-caption', label), el('dd', style, String(content ?? '未提供')))
    return line
  }

  function render(data) {
    const section = el('div', 'fx-codex-section')
    section.append(el('h2', '', '订阅与用量'), el('small', '', '更新于 ' + time(new Date())))
    const box = el('div', 'fx-codex-box')
    const account = el('div', 'fx-codex-account')
    if (data.plan) account.append(el('span', 'fx-codex-plan', data.plan.replaceAll('_', ' ')))
    account.append(el('strong', '', data.email || data.login))
    if (data.workspace) account.append(el('span', 'fx-codex-caption', data.workspace))
    box.append(account)
    if (data.windows.length) {
      const limits = el('div', 'fx-codex-limits')
      limits.append(...data.windows.map(quota))
      box.append(limits)
    } else {
      box.append(el('p', 'fx-codex-note', data.login === 'ChatGPT'
        ? '暂时无法获取额度，可稍后刷新。' : '当前登录方式不提供 ChatGPT 订阅额度。'))
    }
    if (data.login === 'ChatGPT') {
      const stats = el('dl', 'fx-codex-stats')
      const day = data.daily
      stats.append(row('可用重置次数', data.resets), row('积分余额', data.balance),
        row(day ? day.date.slice(5).replace('-', '/') + ' Token 用量' : '每日 Token 用量', day?.tokens.toLocaleString('zh-CN')))
      box.append(stats)
    }
    const info = el('dl', 'fx-codex-box fx-codex-info')
    info.append(row('登录方式', data.login), row('Codex CLI 版本', data.version),
      row('应用位置', data.location, 'fx-codex-location'))
    body.replaceChildren(section, box, el('h2', '', '基本信息'), info)
  }

  async function load() {
    if (disposed || refresh.disabled) return
    refresh.disabled = true
    refresh.textContent = '刷新中…'
    if (!body.childElementCount) body.append(el('p', 'fx-codex-note', '正在读取订阅与用量…'))
    try {
      const { ok, result } = await post(app, 'details')
      if (disposed) return
      if (ok) render(result)
      else body.replaceChildren(el('p', 'fx-codex-error', result.error?.message || '无法读取应用详情，请重试。'))
    } catch {
      if (!disposed) body.replaceChildren(el('p', 'fx-codex-error', '无法读取应用详情，请检查连接后刷新。'))
    } finally {
      refresh.textContent = '刷新'
      refresh.disabled = false
    }
  }
  load()
  return { node, dispose() { disposed = true; node.remove() } }
}
