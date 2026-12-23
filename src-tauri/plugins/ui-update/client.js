export const inject = ['desktop', 'shell', 'slots']

const iconPath = 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4'
const css = `
.fx-update-button {
  --fill: 0%;
  display:flex; align-items:center; gap:8px; width:100%; height:38px;
  border:0; border-radius:9px; padding:0 11px; font-weight:600; color:white;
  background:linear-gradient(90deg, #ffffff30 var(--fill), transparent var(--fill)), #2363d2;
  font-variant-numeric:tabular-nums;
}
.fx-update-button[hidden], .fx-update [hidden] { display:none }
.fx-update-button:hover { filter:brightness(1.1) }
.fx-update-button:focus-visible { outline:2px solid var(--fx-blue); outline-offset:2px }
.fx-update-button[data-failed] { background:#b33434 }
.fx-update-button small { margin-left:auto; font-size:12px; font-weight:500; opacity:.9; overflow:hidden; text-overflow:ellipsis }
.fx-update-button span { white-space:nowrap }
.fx-update-button .compact { display:none }
@media (max-width:760px) {
  .fx-update-button { height:32px; padding:0 9px; font-size:12px; justify-content:center }
  .fx-update-button :is(svg,small,.wide) { display:none }
  .fx-update-button .compact { display:inline }
}
.fx-update progress { display:block; width:100%; accent-color:#2363d2; margin-top:12px }
.fx-update p.fx-update-notes {
  white-space:pre-wrap; overflow-wrap:anywhere; max-height:30vh; overflow:auto;
  font-size:13px; padding:12px; margin-top:16px; border-radius:9px; background:var(--fx-panel-2);
}
.fx-update .fx-update-issue { color:var(--fx-red) }
.fx-update .fx-pref-row > div { min-width:0; overflow-wrap:anywhere }
.fx-update .fx-pref-row + div { border-top:1px solid var(--fx-border); padding:18px 0 }
.fx-update .fx-pref-row + div button { margin-top:16px }
.fx-modal.fx-update[closedby=none]::backdrop { background:#10121b80; backdrop-filter:blur(3px) }
`

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function button(text, action, primary = false) {
  const node = el('button', primary ? 'fx-btn fx-btn-primary' : 'fx-btn', text)
  node.type = 'button'
  node.onclick = action
  return node
}

function size(bytes) {
  return (bytes / 1048576).toFixed(1) + ' MB'
}

function describe({ phase, version, forced, downloaded, total, checking }) {
  const release = 'Flowx ' + version
  const automatic = '下载完成后将自动重启 Flowx。'
  switch (phase) {
    case 'available':
      return { label: '更新 Flowx', compact: '更新', title: forced ? '必须更新才能继续使用 Flowx' : '发现新版本',
        message: forced ? '请更新至 ' + release + '。' + automatic : release + ' 已可下载。', action: '下载更新', command: 'download' }
    case 'downloading': {
      const percent = total ? Math.min(100, Math.floor(downloaded * 100 / total)) : null
      const progress = total ? percent + '%' : size(downloaded)
      return { label: '正在下载', compact: progress, detail: progress, percent, title: '正在下载 ' + release,
        message: size(downloaded) + (total ? ' / ' + size(total) + ' · ' + progress : ' 已下载') + (forced ? '。' + automatic : '') }
    }
    case 'ready':
      return { label: '重启以更新', compact: '重启', title: '更新已下载',
        message: release + ' 将在重启后生效。' + (forced ? '正在重启…' : '也可以继续工作，退出时会自动安装。'),
        ...(!forced && { action: '立即重启', command: 'restart' }) }
    case 'installing':
      return { label: '正在安装', compact: '安装中', title: '正在安装 ' + release, message: '请勿关闭 Flowx。' }
    case 'downloadFailed':
      return { label: '下载失败', compact: '重试', title: '下载更新失败',
        message: '请检查网络连接后重试。' + (forced ? automatic : ''), action: '重试', command: 'download' }
    case 'installFailed':
      return { label: '安装失败', compact: '重试', title: '安装更新失败',
        message: '请检查应用安装权限。重试成功后会自动重启。', action: '重试', command: 'restart' }
    default:
      if (checking || phase === 'idle') return { title: '正在检查更新…', message: forced ? '当前版本需要更新才能继续使用。' : '' }
      if (phase === 'checkFailed') return { title: '检查更新失败', message: '请检查网络连接后重试。', action: '重试', command: 'check' }
      return { title: '已是最新版本' }
  }
}

function details() {
  const title = el('strong')
  const message = el('p')
  const progress = el('progress')
  progress.max = 100
  progress.setAttribute('aria-label', '下载进度')
  const notes = el('p', 'fx-update-notes')
  return {
    title, message, progress, notes,
    update(state, info) {
      title.textContent = info.title
      message.textContent = info.message || ''
      message.hidden = !info.message
      progress.hidden = !['downloading', 'installing'].includes(state.phase)
      if (info.percent == null) progress.removeAttribute('value')
      else progress.value = info.percent
      notes.hidden = !state.notes
      if (notes.textContent !== state.notes) notes.textContent = state.notes || ''
    },
  }
}

export function apply(ctx) {
  const style = el('style', '', css)
  document.head.append(style)
  let state = { phase: 'idle', revision: -1 }
  let settings, disposed, busy, issue
  const badge = button('', () => {
    if (state.phase === 'available') send('download')
    else show()
  })
  badge.className = 'fx-update-button'
  badge.hidden = true
  const wide = el('span', 'wide')
  const compact = el('span', 'compact')
  const detail = el('small')
  badge.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + iconPath + '"/></svg>'
  badge.append(wide, compact, detail)
  ctx.slots.register('desktop-actions', () => badge)

  const dialog = el('dialog', 'fx-modal fx-update')
  const heading = el('h2')
  heading.id = 'fx-update-heading'
  heading.setAttribute('aria-live', 'polite')
  const body = details()
  const error = el('p', 'fx-update-issue')
  error.setAttribute('role', 'alert')
  const footer = el('footer')
  const dismiss = button('稍后', close)
  const primary = button('', () => send(describe(state).command), true)
  footer.append(dismiss, primary)
  dialog.setAttribute('aria-labelledby', heading.id)
  dialog.setAttribute('aria-modal', 'true')
  dialog.append(heading, body.message, body.progress, body.notes, error, footer)

  function locked() {
    return state.forced || state.phase === 'installing'
  }
  function show() {
    if (disposed || dialog.open) return
    document.body.append(dialog)
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
  }
  function close() {
    if (locked() || !dialog.open) return
    if (dialog.close) dialog.close()
    else dialog.open = false
    dialog.remove()
  }
  dialog.oncancel = event => {
    event.preventDefault()
    close()
  }
  dialog.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }
  dialog.onclose = () => { if (locked()) show() }

  ctx.shell.registerSettings('updates', '更新', iconPath, () => {
    const node = el('div', 'fx-settings fx-update')
    const inner = el('div', 'fx-settings-inner')
    const group = el('div', 'fx-pref-group')
    const row = el('div', 'fx-pref-row')
    const about = el('div')
    const version = el('strong')
    const status = el('p')
    status.setAttribute('role', 'status')
    const check = button('检查更新', () => send('check'))
    about.append(version, status)
    row.append(about, check)
    const offer = el('div')
    const info = details()
    const action = button('', () => send(describe(state).command), true)
    offer.append(info.title, info.message, info.progress, info.notes, action)
    group.append(row, offer)
    inner.append(el('h1', '', '更新'), el('p', '', 'Flowx 会在后台自动检查新版本。'), group)
    node.append(inner)
    settings = data => {
      version.textContent = '当前版本' + (state.current ? ' ' + state.current : '')
      const failed = state.checkFailed || state.phase === 'checkFailed'
      status.textContent = issue || (state.checking ? '正在检查更新…' : failed ? '检查更新失败，请检查网络连接后重试。' :
        state.version ? '可用版本 ' + state.version : state.phase === 'current' ? data.title : '')
      status.classList.toggle('fx-update-issue', !!issue || (failed && !state.checking))
      check.textContent = state.checking ? '检查中…' : failed || issue ? '重试' : '检查更新'
      check.disabled = busy || state.checking || ['downloading', 'installing'].includes(state.phase)
      offer.hidden = !state.version
      info.update(state, data)
      action.hidden = !data.action
      action.textContent = data.action || ''
      action.disabled = busy
    }
    settings(describe(state))
    return { node, dispose() { settings = null } }
  })

  function render() {
    const data = describe(state)
    badge.hidden = !data.label
    if (data.label) {
      wide.textContent = data.label
      compact.textContent = data.compact
      detail.textContent = data.detail || 'v' + state.version
      badge.title = data.label + ' · ' + detail.textContent
      badge.setAttribute('aria-label', badge.title)
      badge.toggleAttribute('data-failed', state.phase.endsWith('Failed'))
      badge.style.setProperty('--fill', (data.percent || 0) + '%')
    }
    settings?.(data)
    if (heading.textContent !== data.title) heading.textContent = data.title
    body.update(state, data)
    error.textContent = issue || ''
    error.hidden = !issue
    dialog.setAttribute('closedby', locked() ? 'none' : 'closerequest')
    dismiss.hidden = locked()
    dismiss.textContent = state.phase === 'downloading' ? '后台下载' : state.phase === 'ready' ? '稍后重启' : '关闭'
    primary.hidden = !data.action
    primary.textContent = data.action || ''
    primary.disabled = busy
    footer.hidden = dismiss.hidden && primary.hidden
  }

  async function send(action) {
    const interactive = !['start', 'status'].includes(action)
    if (interactive && busy) return
    if (interactive) {
      busy = true
      render()
    }
    try {
      const next = await window.__TAURI_INTERNALS__.invoke('update_action', { action, version: state.version ?? null })
      if (disposed || next.revision < state.revision) return
      const changed = state.phase !== next.phase || state.version !== next.version
      state = next
      issue = null
      render()
      if (locked() || (changed && ['ready', 'downloadFailed', 'installFailed'].includes(state.phase))) show()
      else if (!state.version) close()
    } catch {
      if (disposed) return
      issue = '无法连接更新服务，请重试。'
      render()
      if (interactive && action !== 'check') show()
    } finally {
      if (interactive && !disposed) {
        busy = false
        render()
      }
    }
  }
  const sync = () => send('status')
  window.addEventListener('flowx-update', sync)
  send('start')
  ctx.effect(() => () => {
    disposed = true
    window.removeEventListener('flowx-update', sync)
    if (dialog.open) dialog.close?.()
    dialog.remove()
    style.remove()
  })
}
