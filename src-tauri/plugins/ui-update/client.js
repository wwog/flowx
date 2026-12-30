const english = {
  '下载完成后将自动重启 Flowx。': 'Flowx will restart automatically after download.',
  '请从 GitHub 下载发行版。': 'Download the release from GitHub.',
  '更新 Flowx': 'Update Flowx',
  '更新': 'Updated',
  '必须更新才能继续使用 Flowx': 'Update required to continue',
  '已忽略此版本': 'Version ignored',
  '发现新版本': 'Update available',
  '请更新至 ': 'Update to ',
  ' 已可下载。': ' available.',
  '下载更新': 'Download update',
  '正在下载': 'Downloading',
  '正在下载 ': 'Downloading ',
  ' 已下载': ' downloaded',
  '重启以更新': 'Restart to update',
  '重启': 'Restart',
  '更新已下载': 'Update downloaded',
  ' 将在重启后生效。': ' takes effect after restart.',
  '正在重启…': 'Restarting…',
  '也可以继续工作，退出时会自动安装。': 'Keep working and the update will install on exit.',
  '立即重启': 'Restart now',
  '正在安装': 'Installing',
  '安装中': 'Installing',
  '正在安装 ': 'Installing ',
  '请勿关闭 Flowx。': 'Keep Flowx open.',
  '下载失败': 'Download failed',
  '重试': 'Retry',
  '下载更新失败': 'Update download failed',
  '请检查网络连接后重试。': 'Check the network and try again.',
  '安装失败': 'Installation failed',
  '安装更新失败': 'Update installation failed',
  '请检查应用安装权限。重试成功后会自动重启。': 'Check installation permissions. Flowx will restart after a successful retry.',
  '正在检查更新…': 'Checking for updates…',
  '当前版本需要更新才能继续使用。': 'Update required to continue.',
  '检查更新失败': 'Update check failed',
  '已是最新版本': 'Up to date',
  '下载进度': 'Download progress',
  '稍后': 'Later',
  '忽略此版本': 'Ignore version',
  '软件更新': 'Software update',
  '检查更新': 'Check for updates',
  '下载发行版': 'Download release',
  '更新日志': 'Release notes',
  '全部版本': 'All releases',
  '项目仓库': 'Repository',
  '此版本未启用应用内安装。请从 GitHub 下载发行版，拖入「应用程序」后从那里打开。': 'In-app installation unavailable. Download from GitHub, drag to Applications and open from there.',
  'Flowx 会在后台检查更新。点击「下载更新」后，重启或正常退出即可安装。': 'Flowx checks in the background. Download the update, then restart or quit normally to install.',
  '当前版本 ': 'Current version ',
  '最新版本 ': 'Latest version ',
  '暂时无法获取': 'Unavailable',
  '检查更新失败。': 'Update check failed.',
  '下方显示上次检查结果。': 'Showing the last result.',
  '需手动安装': 'Manual install required',
  '检查中…': 'Checking…',
  '已忽略': 'Ignored',
  '后台下载': 'Download in background',
  '稍后重启': 'Restart later',
  '关闭': 'Close',
  '无法连接更新服务，请重试。': 'Cannot reach update service. Try again.',
}
const t = key => window.__FLOWX_CLIENT__.get('locale').current === 'en' ? english[key] ?? key : key
t.label = key => ({ zh: key, en: english[key] })

export const inject = ['desktop', 'shell', 'slots']

const repo = 'https://github.com/wwog/flowx'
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
.fx-compact {
  .fx-update-button { height:32px; padding:0 9px; font-size:12px; justify-content:center }
  .fx-update-button :is(svg,small,.wide) { display:none }
  .fx-update-button .compact { display:inline }
}
.fx-update progress { display:block; width:100%; accent-color:#2363d2; margin-top:12px }
.fx-update p.fx-update-notes {
  white-space:pre-wrap; overflow-wrap:anywhere; max-height:30vh;
  font-size:13px; padding:12px; margin-top:16px; border-radius:9px; background:var(--fx-panel-2);
}
.fx-update .fx-update-issue { color:var(--fx-red) }
.fx-update .fx-pref-row > div { min-width:0; overflow-wrap:anywhere }
.fx-update .fx-pref-row { gap:12px }
.fx-update .fx-pref-row > div { flex:1 1 180px }
.fx-update .fx-pref-row > .fx-update-actions:not([hidden]) { display:flex; gap:8px; flex:0 0 auto; flex-wrap:wrap; max-width:100% }
.fx-update .fx-ignore { min-width:106px; justify-content:center }
.fx-update footer { flex-wrap:wrap }
.fx-update .fx-pref-row a { font-size:13px; color:var(--fx-blue); text-decoration:none }
.fx-update .fx-pref-row a:hover { text-decoration:underline }
.fx-update .fx-update-log { border-top:1px solid var(--fx-border); padding:0 0 18px; overflow-wrap:anywhere; font-size:13px; line-height:1.7 }
.fx-update .fx-update-log h3 { margin:16px 0 5px; font-size:14px }
.fx-update .fx-update-log ul { margin:4px 0; padding-left:20px }
.fx-update .fx-update-log li + li { margin-top:6px }
.fx-update .fx-update-log code { background:var(--fx-panel-2); padding:1px 4px; border-radius:4px }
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

function link(text, path) {
  const node = el('a', '', text + ' ↗')
  node.href = repo + path
  node.target = '_blank'
  node.rel = 'noopener noreferrer'
  return node
}

// Release text is remote. Only format the headings, lists and inline spans
// used by Flowx release notes. Never create links or HTML from the feed.
function renderLog(container, notes) {
  container.replaceChildren()
  let list
  for (const line of notes.split(/\r?\n/)) {
    if (!line.trim() || /^## Flowx /.test(line)) continue
    const bullet = line.startsWith('- ')
    if (!bullet) list = null
    if (bullet && !list) {
      list = el('ul')
      container.append(list)
    }
    const node = el(bullet ? 'li' : line.startsWith('### ') ? 'h3' : 'p')
    for (const part of line.replace(/^(### |- )/, '').split(/(`[^`]+`|\*\*[^*]+\*\*)/g)) {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) node.append(el('code', '', part.slice(1, -1)))
      else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) node.append(el('strong', '', part.slice(2, -2)))
      else node.append(part)
    }
    ;(list || container).append(node)
  }
  container.hidden = !container.childElementCount
}

function size(bytes) {
  return (bytes / 1048576).toFixed(1) + ' MB'
}

function ignored(state) {
  return !state.forced && state.phase === 'available' && state.version === state.ignoredVersion
}

function canIgnore(state) {
  return !state.forced && !!state.version && ['available', 'ready', 'downloadFailed', 'installFailed'].includes(state.phase)
}

function describe(state) {
  const { phase, version, forced, downloaded, total, checking } = state
  const release = 'Flowx ' + version
  const automatic = t('下载完成后将自动重启 Flowx。')
  switch (phase) {
    case 'manual':
      return { title: t('请从 GitHub 下载发行版。') }
    case 'available':
      return { label: t('更新 Flowx'), compact: t('更新'), title: forced ? t('必须更新才能继续使用 Flowx') : ignored(state) ? t('已忽略此版本') : t('发现新版本'),
        message: forced ? t('请更新至 ') + release + '。' + automatic : release + t(' 已可下载。'), action: t('下载更新'), command: 'download' }
    case 'downloading': {
      const percent = total ? Math.min(100, Math.floor(downloaded * 100 / total)) : null
      const progress = total ? percent + '%' : size(downloaded)
      return { label: t('正在下载'), compact: progress, detail: progress, percent, title: t('正在下载 ') + release,
        message: size(downloaded) + (total ? ' / ' + size(total) + ' · ' + progress : t(' 已下载')) + (forced ? '。' + automatic : '') }
    }
    case 'ready':
      return { label: t('重启以更新'), compact: t('重启'), title: t('更新已下载'),
        message: release + t(' 将在重启后生效。') + (forced ? t('正在重启…') : t('也可以继续工作，退出时会自动安装。')),
        ...(!forced && { action: t('立即重启'), command: 'restart' }) }
    case 'installing':
      return { label: t('正在安装'), compact: t('安装中'), title: t('正在安装 ') + release, message: t('请勿关闭 Flowx。') }
    case 'downloadFailed':
      return { label: t('下载失败'), compact: t('重试'), title: t('下载更新失败'),
        message: t('请检查网络连接后重试。') + (forced ? automatic : ''), action: t('重试'), command: 'download' }
    case 'installFailed':
      return { label: t('安装失败'), compact: t('重试'), title: t('安装更新失败'),
        message: t('请检查应用安装权限。重试成功后会自动重启。'), action: t('重试'), command: 'restart' }
    default:
      if (checking || phase === 'idle') return { title: t('正在检查更新…'), message: forced ? t('当前版本需要更新才能继续使用。') : '' }
      if (phase === 'checkFailed') return { title: t('检查更新失败'), message: t('请检查网络连接后重试。'), action: t('重试'), command: 'check' }
      return { title: t('已是最新版本') }
  }
}

function details() {
  const title = el('strong')
  const message = el('p')
  const progress = el('progress')
  progress.max = 100
  progress.setAttribute('aria-label', t('下载进度'))
  const notes = el('p', 'fx-update-notes fx-scroll')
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
  badge.dataset.tooltip = ''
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
  const dismiss = button(t('稍后'), close)
  const skip = button(t('忽略此版本'), () => send('ignore'))
  const primary = button('', () => send(describe(state).command), true)
  skip.classList.add('fx-ignore')
  footer.append(dismiss, skip, primary)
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

  ctx.shell.registerSettings('updates', t.label('软件更新'), iconPath, () => {
    const node = el('div', 'fx-settings fx-update')
    const inner = el('div', 'fx-settings-inner')
    const introduction = el('p')
    const group = el('div', 'fx-pref-group')
    const row = el('div', 'fx-pref-row')
    const about = el('div')
    const version = el('strong')
    const status = el('p')
    status.setAttribute('role', 'status')
    const check = button(t('检查更新'), () => send('check'))
    about.append(version, status)
    row.append(about, check)
    const latestRow = el('div', 'fx-pref-row')
    const latest = el('strong')
    const offer = el('div')
    const info = details()
    const actions = el('div', 'fx-update-actions')
    const ignore = button(t('忽略此版本'), () => send('ignore'))
    ignore.classList.add('fx-ignore')
    const action = button('', () => send(describe(state).command), true)
    const download = link(t('下载发行版'), '/releases/latest')
    offer.append(latest, info.message, info.progress)
    actions.append(ignore, action, download)
    latestRow.append(offer, actions)
    group.append(row, latestRow)
    const history = el('div', 'fx-pref-group')
    const logRow = el('div', 'fx-pref-row')
    const logTitle = el('strong', '', t('更新日志'))
    logRow.append(logTitle, link(t('全部版本'), '/releases'))
    const log = el('div', 'fx-update-log')
    log.hidden = true
    history.append(logRow, log)
    const project = el('div', 'fx-pref-group')
    const repoRow = el('div', 'fx-pref-row')
    repoRow.append(el('strong', '', t('项目仓库')), link('wwog/flowx', ''))
    project.append(repoRow)
    inner.append(el('h1', '', t('软件更新')), introduction, group, history, project)
    node.append(inner)
    let shownNotes
    settings = data => {
      introduction.textContent = state.manual
        ? t('此版本未启用应用内安装。请从 GitHub 下载发行版，拖入「应用程序」后从那里打开。')
        : t('Flowx 会在后台检查更新。点击「下载更新」后，重启或正常退出即可安装。')
      version.textContent = t('当前版本 ') + (state.current || '—')
      const failed = state.checkFailed || state.phase === 'checkFailed'
      const published = state.latest?.version
      latest.textContent = t('最新版本 ') + (published || (failed ? t('暂时无法获取') : '—'))
      status.textContent = issue || (state.checking ? t('正在检查更新…') : failed
        ? t('检查更新失败。') + (published ? t('下方显示上次检查结果。') : t('请检查网络连接后重试。'))
        : state.manual ? t('需手动安装') : data.title)
      status.classList.toggle('fx-update-issue', !!issue || (failed && !state.checking))
      check.textContent = state.checking ? t('检查中…') : failed || issue ? t('重试') : t('检查更新')
      check.disabled = busy || state.checking || ['downloading', 'installing'].includes(state.phase)
      info.update(state, data)
      if (!state.version) info.message.hidden = true
      action.hidden = !state.version || !data.action
      action.textContent = data.action || ''
      action.disabled = busy
      ignore.hidden = !canIgnore(state)
      ignore.disabled = busy || ignored(state)
      ignore.textContent = ignored(state) ? t('已忽略') : t('忽略此版本')
      download.hidden = !state.manual && !failed && !issue
      actions.hidden = action.hidden && ignore.hidden && download.hidden
      logTitle.textContent = t('更新日志') + (published ? ' · ' + published : '')
      const notes = state.latest?.notes || ''
      if (shownNotes !== notes) {
        shownNotes = notes
        renderLog(log, notes)
      }
    }
    settings(describe(state))
    checkManualBuild()
    return { node, dispose() { settings = null } }
  })

  function checkManualBuild() {
    if (settings && state.manual && state.phase === 'idle' && !state.checking) send('check')
  }

  function render() {
    const data = describe(state)
    badge.hidden = !data.label || ignored(state)
    if (data.label) {
      wide.textContent = data.label
      compact.textContent = data.compact
      detail.textContent = data.detail || 'v' + state.version
      badge.setAttribute('aria-label', data.label + ' · ' + detail.textContent)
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
    skip.hidden = !canIgnore(state) || ignored(state)
    skip.disabled = busy
    dismiss.textContent = state.phase === 'downloading' ? t('后台下载') : state.phase === 'ready' ? t('稍后重启') : t('关闭')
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
      if (action === 'start') checkManualBuild()
      if (locked() || (changed && ['ready', 'downloadFailed', 'installFailed'].includes(state.phase))) show()
      else if (!state.version || ignored(state)) close()
    } catch {
      if (disposed) return
      issue = t('无法连接更新服务，请重试。')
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
  const checkFromMenu = () => {
    if (locked()) return show()
    ctx.shell.navigate('settings', { section: 'updates' })
    if (!busy && !state.checking) send('check')
  }
  window.addEventListener('flowx-check-update', checkFromMenu)
  window.addEventListener('flowx-update', sync)
  send('start')
  ctx.effect(() => () => {
    disposed = true
    window.removeEventListener('flowx-update', sync)
    window.removeEventListener('flowx-check-update', checkFromMenu)
    if (dialog.open) dialog.close?.()
    dialog.remove()
    style.remove()
  })
}
