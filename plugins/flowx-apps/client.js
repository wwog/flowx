import { catalogText } from '@flowx/client-modules/catalog'
import { t } from './client.modules/locale.js'
import { apiRequest, el, groupBy, h, workflowImpact } from '@flowx/client-modules/ui'
import { deviceCodeModal, pollAuthorization, remindToEnableWorkflows } from '@flowx/client-modules/modal'
export const inject = ['slots', 'shell']

const CSS = `
.fx-apps [hidden] { display: none !important; }
.fx-apps-search {
  display: flex; align-items: center; gap: 10px; padding: 0 13px; margin-top: 24px;
  background: var(--fx-input); border: 1px solid var(--fx-border); border-radius: 12px; color: var(--fx-muted);
}
.fx-apps-search:focus-within { background: var(--fx-card); }
.fx-apps-search input {
  min-width: 0; flex: 1; height: 41px; background: none; border: 0; outline: none; color: var(--fx-ink);
}
.fx-apps-group { padding: 0 18px; border: 1px solid var(--fx-border); border-radius: 15px; }
.fx-apps-group:first-child { margin-top: 22px; }
.fx-apps-row { display: flex; align-items: center; gap: 14px; padding: 18px 0; }
.fx-apps-row + .fx-apps-row { border-top: 1px solid var(--fx-border); }
.fx-apps-icon { flex: none; width: 42px; height: 42px; object-fit: contain; }
.fx-apps-icon[src^="/api/apps/github/icon?"] { background: radial-gradient(circle closest-side, #fff 99%, transparent); }
.fx-apps-info { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.fx-apps-info strong { font-size: 15px; font-weight: 600; }
.fx-apps-info p { margin: 2px 0 0; font-size: 13px; }
.fx-apps-state { color: var(--fx-amber); font-size: 12px; margin-top: 4px; }
.fx-apps-state.connected { color: var(--fx-green); }
.fx-apps-message { margin-top: 18px; color: var(--fx-green); }
.fx-apps-message:empty { display: none; }
.fx-apps-message.error { color: var(--fx-red); }
.fx-apps-filter span:first-of-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-apps-filter[data-filter="attention"] svg { color: var(--fx-amber); }
.fx-apps-filter.fx-apps-account { padding-left: 24px; }
.fx-apps-filter .fx-apps-icon { width: 26px; height: 20px; margin-inline: -4px; }
.fx-apps dialog {
  width: min(430px, 92vw); padding: 24px; color: inherit; background: var(--fx-card);
  border: 1px solid var(--fx-border); border-radius: 18px; box-shadow: 0 12px 44px var(--fx-shadow-deep);
}
.fx-apps dialog::backdrop { background: var(--fx-scrim); }
.fx-apps dialog h2 { margin-top: 0; }
.fx-apps dialog label { display: block; margin-top: 14px; }
.fx-apps dialog label span { color: var(--fx-muted); margin-left: 6px; font-size: 12px; }
.fx-apps dialog input {
  display: block; width: 100%; margin-top: 6px; padding: 10px 12px; border: 1px solid var(--fx-border-strong);
  border-radius: 9px; color: var(--fx-ink); background: var(--fx-input); outline: none;
}
.fx-apps dialog a { display: inline-block; margin-top: 10px; color: var(--fx-blue); text-underline-offset: 3px; }
.fx-apps dialog a.fx-btn { display: inline-flex; margin: 0; color: var(--fx-inverse); }
.fx-apps dialog p { overflow-wrap: anywhere; }
.fx-apps dialog .fx-apps-feedback { color: var(--fx-amber); }
.fx-apps dialog .fx-apps-feedback:empty { display: none; }
.fx-apps dialog .fx-btn-danger { margin-right: auto; }
.fx-apps dialog .fx-btn { justify-content: center; }
.fx-apps dialog .fx-apps-wide { width: 100%; margin-top: 14px; }
.fx-apps-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: end; margin-top: 20px; }
@container (max-width: 440px) {
  .fx-apps-group { padding: 0 12px; }
  .fx-apps-row { gap: 10px; flex-wrap: wrap; padding: 15px 0; }
  .fx-apps-info { flex-basis: 130px; }
  .fx-apps-row button { margin-left: auto; }
  .fx-apps-icon { width: 36px; height: 36px; }
}
`

function button(text, style, onClick) {
  return h('button', { type: 'button', class: 'fx-btn ' + style, text, onClick })
}

function externalLink(href, label, style = '') {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: style, text: label + ' ↗' })
}

function icon(src) {
  // The desktop webview can cache the previous branch symbol for an hour.
  if (src === '/api/apps/github/icon') src += '?v=6a9577cd'
  return h('img', { class: 'fx-apps-icon', src, alt: '' })
}

const results = () => new Map([
  ['connected', t('已连接，授权已保存。')],
  ['cancelled', t('授权已取消，原有连接保持不变。')],
  ['failed', t('授权未完成，请检查应用权限和回调地址后重试。')],
  ['invalid', t('授权请求已失效，请重新连接。')],
])

// The category string is also the filter ID. Translate its visible label only.
function appDisplay(app) {
  const builtin = ['flowx-app-jira', 'flowx-app-github', 'flowx-app-tapd', 'flowx-app-weixin', 'flowx-agent-codex'].includes(app.plugin)
  const text = value => catalogText(app.plugin, value, builtin)
  const token = app.token
  return { ...app, name: text(app.name), description: text(app.description), categoryLabel: text(app.category),
    scanner: text(app.scanner), scanHint: text(app.scanHint), nativeHint: text(app.nativeHint),
    token: token && { ...token, hint: text(token.hint),
      fields: (token.fields || []).map(field => ({ ...field, label: text(field.label), placeholder: text(field.placeholder) })),
      help: token.help && { ...token.help, label: text(token.help.label) } } }
}

function page(ctx, { sidebar, closeSidebar, page: owner }, cache) {
  let issue
  const root = el('section', 'fx-apps fx-settings')
  const inner = el('div', 'fx-settings-inner')
  const search = el('label', 'fx-apps-search')
  search.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>'
  const input = h('input', { type: 'search', placeholder: t('搜索应用'), 'aria-label': t('搜索应用'), disabled: true })
  search.append(input)
  const message = h('div', { class: 'fx-apps-message', role: 'status' })
  const list = el('div', '', t('正在加载应用…'))
  const details = el('div')
  const dialog = h('dialog', { 'aria-labelledby': 'fx-apps-dialog-title' })
  const title = el('h1', '', t('全部应用'))
  const intro = el('p', '', t('管理保存在本机的应用连接。'))
  inner.append(title, intro, search, message, list, details, dialog)
  let view, activeRenderer
  root.append(el('style', '', CSS), inner)
  let catalog
  let disposed = false
  let busy = false
  let expiryTimer, loading

  function notice(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }

  function remindAfterConnect(app, result) {
    remindToEnableWorkflows(root, ctx.shell, result, '「' + app.name + t('」已连接。'))
  }

  let stopScan
  function scanForm(app, form, actions) {
    const env = h('select', { class: 'fx-input', 'aria-label': app.projects ? t('智能体项目') : t('环境') })
    if (app.projects) {
      env.append(...app.projects.map(project => h('option', {
        value: project.id, selected: project.id === app.agentChat?.project, text: project.name + ' · ' + project.cwd,
      })))
      env.style.width = '100%'
      form.append(el('p', '', app.description))
    } else if (app.scanEnvironment) {
      for (const name of [t('生产环境'), t('开发环境')]) env.append(el('option', '', name))
    }
    const image = h('img', { alt: app.name + t(' 登录二维码'), width: 220,
      style: { display: 'block', margin: '16px auto', maxWidth: '100%' } })
    const status = h('p', { role: 'status' })
    const pin = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'one-time-code',
      maxlength: 12, pattern: '[0-9]+', placeholder: t('手机上显示的验证码'), 'aria-label': t('手机上显示的验证码') })
    const verify = button(t('提交验证码'), 'fx-btn-primary')
    verify.type = 'submit'
    if (app.scanHint) form.append(el('p', '', app.scanHint))
    if (app.projects || app.scanEnvironment) form.append(env)
    form.append(image, status, pin)
    // One controller owns the QR request, polling timer and ticket. Switching
    // methods cannot leave an old poll able to submit the next form.
    async function refresh() {
      stopScan?.()
      pin.hidden = verify.hidden = image.hidden = true
      pin.value = ''
      image.removeAttribute('src')
      form.onsubmit = event => event.preventDefault()
      if (app.projects && !env.value) {
        status.textContent = t('请先在智能体中添加项目，再重新打开连接。')
        return
      }
      const controller = new AbortController()
      const { signal } = controller
      let qr, timer
      const cancel = () => post(app, 'scan', { ticket: qr.ticket, cancel: true }).catch(() => {})
      stopScan = () => {
        controller.abort()
        clearTimeout(timer)
        if (qr) cancel()
        stopScan = undefined
      }
      status.textContent = t('正在获取二维码…')
      try {
        const options = app.projects ? { project: env.value } : app.scanEnvironment ? { dev: env.selectedIndex === 1 } : {}
        qr = await request(options)
        if (signal.aborted) return cancel()
        image.src = qr.image
        image.hidden = false
        status.textContent = t('请使用') + (app.scanner || app.name + t(' 手机端')) + t('扫码并确认')
        timer = setTimeout(poll, 2000)
      } catch (error) { failed(error) }

      async function request(data) {
        const { ok, result } = await post(app, 'scan', data, signal)
        if (!ok) throw Error(result.error?.message || t('连接失败，请刷新二维码'))
        return result
      }
      function failed(error) {
        if (signal.aborted) return
        stopScan()
        image.hidden = true
        status.textContent = error.message
      }
      async function poll(code) {
        if (signal.aborted) return
        try {
          if (Date.now() >= qr.expires) throw Error(t('二维码已过期，请刷新'))
          const result = await request({ ticket: qr.ticket, pin: code })
          if (signal.aborted) return
          if (result.status === 2) {
            qr = undefined
            dialog.close()
            notice(app.name + t(' 已连接。'))
            remindAfterConnect(app, result)
            return load({ connected: app.id })
          }
          if (result.status === 3) {
            status.textContent = code ? t('验证码不正确，请重新输入') : t('请在下方输入手机上显示的数字验证码')
            pin.hidden = verify.hidden = false
            pin.focus()
            form.onsubmit = event => {
              event.preventDefault()
              if (pin.hidden || !pin.value || signal.aborted) return
              pin.hidden = verify.hidden = true
              status.textContent = t('正在验证…')
              poll(pin.value)
              pin.value = ''
            }
            return
          }
          if (result.status === 1) status.textContent = t('已扫码，请在手机上确认')
          timer = setTimeout(poll, 2000)
        } catch (error) { failed(error) }
      }
    }
    actions.append(button(t('刷新二维码'), '', refresh), verify)
    env.onchange = refresh
    refresh()
  }

  function authorize(app) {
    if (app.qr) return showDialog(app, 'scan')
    if (app.method === 'local') return change(app, 'connect')
    if (app.oauth && !app.token) return change(app, 'connect')
    if (app.token) showDialog(app, 'bind')
  }

  async function previewDisconnect(app, actions, feedback, changed) {
    const confirm = button(t('确认断开'), 'fx-btn-danger')
    confirm.disabled = true
    actions.append(confirm)
    feedback.textContent = t('正在检查…')
    try {
      const { ok, result } = await post(app, 'disconnect-preview')
      if (disposed || !dialog.open || !dialog.contains(confirm)) return
      if (!ok || !Array.isArray(result.workflows) || !result.fingerprint) throw new Error()
      const { workflows, fingerprint } = result
      const impact = workflowImpact(workflows, t('自动触发工作流'), t('重新连接后需手动开启。'))
      if (impact) feedback.before(impact)
      feedback.textContent = changed ? t('连接或工作流列表已更新，请重新确认。') : ''
      confirm.onclick = () => change(app, 'disconnect', { confirmation: fingerprint })
      confirm.disabled = false
    } catch {
      if (disposed || !dialog.open || !dialog.contains(confirm)) return
      feedback.textContent = t('无法检查断开连接的影响，请重试。')
      confirm.replaceWith(button(t('重试'), '', () => showDialog(app, 'disconnect', changed)))
    }
  }

  function showDialog(app, mode, changed = false) {
    stopScan?.()
    const title = h('h2', { id: 'fx-apps-dialog-title', text: mode === 'disconnect' ? t('断开 ') + app.name + '？' : app.name })
    const form = el('form')
    const actions = el('div', 'fx-apps-actions')
    const feedback = h('p', { class: 'fx-apps-feedback', role: 'status' })
    const close = () => dialog.close()
    dialog.replaceChildren(title, form)
    if (mode === 'disconnect') {
      form.append(el('p', '', app.method === 'local' ? t('断开后 Flowx 将停止发起新调用，本机应用的登录状态保持不变。')
        : t('这会删除本机保存的连接。若要撤销授权，请前往应用的账户设置。')))
      actions.append(button(t('取消'), '', close))
      previewDisconnect(app, actions, feedback, changed)
    } else if (mode === 'manage') {
      form.append(el('p', '', app.method === 'local' ? app.description : app.label || t('请重新验证连接。')))
      if (app.qr && app.token && app.method) {
        form.append(el('p', '', t('连接方式 · ') + ({ qr: t('扫码'), token: t('访问令牌'), oauth: t('OAuth 网页授权') })[app.method]))
      }
      if (app.device || (app.qr && app.method === 'qr') || app.method === 'local' || (app.method === 'token' && app.token)) {
        form.append(button(t('重新检测'), 'fx-apps-wide', () => change(app, 'probe')))
      }
      actions.append(button(t('断开连接'), 'fx-btn-danger', () => showDialog(app, 'disconnect')),
        button(t('关闭'), '', close))
      if ((app.qr || app.oauth || app.token) && renderer(app)) {
        actions.append(button(app.token ? t('重新绑定') : t('重新授权'), 'fx-apps-connect fx-btn-primary', () => authorize(app)))
      } else if (!renderer(app)) form.append(el('p', '', missingView(app)))
      else if (app.method !== 'local') form.append(el('p', '', t('当前应用插件暂不支持重新授权，请联系发布方。')))
    } else {
      actions.append(button(t('取消'), '', close))
      if (mode === 'scan') {
        scanForm(app, form, actions)
        if (app.token) form.append(button(t('改用个人令牌'), 'fx-apps-wide', () => showDialog(app, 'bind')))
      } else if (app.token) {
        const { fields, hint, help } = app.token
        form.append(el('p', '', hint))
        for (const field of [...fields, { name: 'token', label: t('访问令牌'), required: true, type: 'password' }]) {
          form.append(h('label', {}, field.label, !field.required && el('span', '', t('选填')),
            h('input', { name: field.name, type: field.type || 'text', autocomplete: 'off', spellcheck: 'false',
              required: field.required, placeholder: field.placeholder || t('粘贴 Token') })))
        }
        if (help?.url.startsWith('https://')) {
          const link = externalLink(help.url, help.label)
          if (ctx.get('desktop')) link.onclick = async event => {
            event.preventDefault()
            try {
              const { ok, result } = await post(app, 'token-help')
              feedback.textContent = ok ? '' : result.error?.message || t('无法打开系统默认浏览器')
            } catch {
              feedback.textContent = t('无法打开系统默认浏览器，请重试。')
            }
          }
          form.append(link)
        }
        form.append(el('p', '', t('验证通过后，凭据将加密保存在本机。')))
        if (app.qr) form.append(button(t('返回扫码绑定'), 'fx-apps-wide', () => showDialog(app, 'scan')))
        const submit = button(t('验证并绑定'), 'fx-apps-connect fx-btn-primary')
        submit.type = 'submit'
        actions.append(submit)
        form.onsubmit = event => {
          event.preventDefault()
          const data = Object.fromEntries([...form.querySelectorAll('input')].map(input => [input.name, input.value]))
          change(app, 'bind', data)
        }
      }
      if (app.oauth) {
        form.append(button(t('使用 OAuth 网页授权'), 'fx-apps-wide', () => {
          stopScan?.()
          change(app, 'connect')
        }))
      }
    }
    form.append(feedback, actions)
    if (!dialog.open) dialog.showModal()
    else form.querySelector('input:not([hidden]), button')?.focus()
  }

  const lifetime = new AbortController()
  let cancelAuthorization
  dialog.oncancel = event => {
    if (busy) event.preventDefault()
    cancelAuthorization?.()
  }
  dialog.onclose = () => { if (!dialog.open) { stopScan?.(); dialog.replaceChildren() } }

  // Counts describe the whole catalog. Search narrows the current view.
  let filter = 'all'
  function select(key) {
    if (filter === key) return closeSidebar()
    filter = key
    if (!busy) notice('')
    input.value = ''
    render()
    closeSidebar()
    root.scrollTop = 0
  }
  function renderer(app) {
    const render = ctx.get('apps.view.' + app.view)
    if (typeof render === 'function') return render
  }
  function missingView(app) {
    return app.name + t(' 未注册分类视图 apps.view.') + app.view + t('，请检查插件是否已启用。')
  }
  function openChat(app) {
    if (app.agentChat && ctx.shell.pages().includes('personal')) return () => ctx.shell.navigate('personal', app.agentChat)
  }
  const paths = {
    all: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    connected: 'M9 15l6-6m-5 0 4-4a4 4 0 1 1 6 6l-4 4m-2 0-4 4a4 4 0 1 1-6-6l4-4',
    attention: 'M12 8v5m0 3v.1M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
    category: 'M3 8V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  }
  function buildCatalog(apps) {
    const filters = new Map()
    const connected = apps.filter(app => app.status === 'connected')
    const attention = apps.filter(app => !['connected', 'disconnected'].includes(app.status))
    filters.set('all', { label: t('全部应用'), items: apps })
    filters.set('connected', { label: t('已连接'), items: connected })
    if (attention.length) filters.set('attention', { label: t('需要处理'), items: attention })
    for (const [label, items] of groupBy(apps, app => app.category)) {
      filters.set('category:' + label, { label: items[0].categoryLabel || label, items })
      for (const app of items) {
        if (app.status !== 'connected') continue
        if (app.method === 'local') {
          filters.set('local:' + app.id, { label: app.name, app })
          continue
        }
        const spaces = app.workspaces?.length ? app.workspaces : [{ site: '', name: app.label }]
        for (const space of spaces) {
          const account = [space.name, space.account].filter(Boolean).join(' · ')
          const label = account ? app.name + ' - ' + account : app.name
          filters.set('workspace:' + JSON.stringify([app.id, space.site]), { label, app, space })
        }
      }
    }
    return filters
  }

  function renderFilters() {
    if (!catalog.has(filter)) filter = 'all'
    const focused = sidebar.contains(document.activeElement)
    const rows = []
    let heading = false
    for (const [key, { label, items, app }] of catalog) {
      if (!heading && key.startsWith('category:')) {
        rows.push(el('div', 'fx-side-heading', t('应用分类')))
        heading = true
      }
      const glyph = app ? icon(app.icon) : h('svg', { width: 17, height: 17, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linejoin': 'round',
        'stroke-linecap': 'round', 'aria-hidden': 'true' }, h('path', { d: paths[key] || paths.category }))
      rows.push(h('button', {
        class: 'fx-side-row fx-apps-filter' + (app ? ' fx-apps-account' : ''), 'data-filter': key,
        'data-tooltip': app && label, 'aria-current': filter === key && 'page', onclick: () => select(key),
      }, glyph, el('span', '', label), items && el('span', 'fx-side-count', items.length)))
    }
    sidebar.replaceChildren(...rows)
    if (focused) sidebar.querySelector('[aria-current]')?.focus({ preventScroll: true })
    title.textContent = catalog.get(filter).label
  }

  function disposeView() {
    const previous = view
    view = activeRenderer = undefined
    // Plugins release their resources. Apps owns the mounted content.
    try { previous?.dispose() } finally { details.replaceChildren() }
  }

  function render() {
    renderFilters()
    const entry = catalog.get(filter)
    disposeView()
    for (const item of [title, intro, search, list]) item.hidden = !!entry.app
    if (entry.app) {
      const show = renderer(entry.app)
      const manage = () => showDialog(entry.app, 'manage')
      if (!show) {
        issue = undefined
        title.hidden = list.hidden = false
        list.replaceChildren(el('p', 'fx-apps-state', missingView(entry.app)), button(t('管理'), '', manage))
        return
      }
      activeRenderer = show
      view = show({ ...entry, el, button, icon, post, manage, openChat: openChat(entry.app),
        setAgentChat: chat => { entry.app.agentChat = chat },
        issue, issueTasks: ctx.get('agent.issueTasks'),
        probe: () => change(entry.app, 'probe'),
        authorize: app => change(app, 'connect') })
      issue = undefined
      details.append(view.node)
      if (!owner.active) view.deactivate?.()
    } else {
      if (issue) notice(t('此事项的应用或站点未连接，请先检查授权。'), true)
      issue = undefined
      renderList()
    }
  }

  function renderList() {
    if (!catalog) return
    const groups = new Map()
    list.replaceChildren()
    const query = input.value.trim().toLowerCase()
    const items = catalog.get(filter)?.items ?? []
    for (const app of items) {
      if (![app.name, app.description, app.categoryLabel, app.category, app.label].join(' ').toLowerCase().includes(query)) continue
      if (!groups.has(app.category)) {
        const group = el('div', 'fx-apps-group')
        if (!filter.startsWith('category:')) list.append(el('h2', '', app.categoryLabel))
        list.append(group)
        groups.set(app.category, group)
      }
      const row = el('div', 'fx-apps-row')
      const info = el('div', 'fx-apps-info')
      info.append(el('strong', '', app.name), el('p', '', app.description))
      const status = {
        connected: app.label ? t('已连接 · ') + app.label : t('已连接'), expired: t('授权已过期，请重新授权'),
        unavailable: t('扫码绑定仅限桌面主机使用。可在管理中更换连接方式。'),
        unverified: app.method === 'local' ? t('无法访问本机应用，请重新检测')
          : app.projects && app.label ? app.label + t(' · 请检查连接') : t('上次检测失败，请重新检测或绑定'),
        error: t('无法读取或刷新凭据，请重新绑定'),
      }[app.status]
      if (status) info.append(el('div', 'fx-apps-state ' + app.status, status))
      const fresh = app.status === 'disconnected'
      row.append(icon(app.icon), info)
      const open = openChat(app)
      if (open) row.append(button(t('打开会话'), '', open))
      const available = !!renderer(app)
      if (!available) info.append(el('div', 'fx-apps-state', missingView(app)))
      if (app.method === 'local' && app.status === 'connected' && available) {
        const details = button(t('详情'), '', () => select('local:' + app.id))
        details.setAttribute('aria-label', t('查看 ') + app.name + t(' 详情'))
        details.disabled = busy
        row.append(details)
      }
      if (fresh && (!available || (!app.qr && !app.oauth && !app.token && app.method !== 'local'))) {
        row.append(el('span', 'fx-apps-state', t('暂不可用')))
      } else {
        const action = button(fresh ? t('＋ 连接') : t('管理'), fresh ? 'fx-apps-connect fx-btn-primary' : '',
          () => fresh ? authorize(app) : showDialog(app, 'manage'))
        action.disabled = busy
        action.setAttribute('aria-label', action.textContent + ' ' + app.name)
        row.append(action)
      }
      groups.get(app.category).append(row)
    }
    if (!groups.size) {
      const empty = input.value.trim() ? t('没有匹配的应用') : filter === 'connected' ? t('还没有已连接的应用') : t('所有应用都已添加')
      list.append(el('div', 'fx-empty', catalog.get('all').items.length ? empty : t('暂未安装连接插件')))
    }
  }

  let originalApps
  function display(records, background = false, connected) {
    originalApps = records
    const apps = records.map(appDisplay)
    const previous = catalog?.get(filter)
    const sameRenderer = !previous?.app || renderer(previous.app) === activeRenderer
    if (background && !issue && sameRenderer && catalog && JSON.stringify(catalog.get('all').items) === JSON.stringify(apps)) return
    catalog = buildCatalog(apps)
    input.disabled = false
    if (issue) {
      filter = 'workspace:' + JSON.stringify([issue.app, issue.site])
      input.value = ''
      root.scrollTop = 0
    } else if (connected) {
      const current = catalog.get(filter)?.app?.id === connected
      const destination = [...catalog].find(([, item]) => item.app?.id === connected)
      if (destination && !current) {
        filter = destination[0]
        input.value = ''
        if (owner.active) closeSidebar()
        root.scrollTop = 0
      }
    }
    // A late list update must not restart an account view the user just opened.
    if (background && !issue && sameRenderer && view && JSON.stringify(previous.app) === JSON.stringify(catalog.get(filter)?.app)) {
      renderFilters()
    } else render()
  }

  async function load({ opening = false, connected } = {}) {
    if (disposed) return
    clearTimeout(expiryTimer)
    loading?.abort()
    const request = loading = new AbortController()
    try {
      // Issue links need the current workspace before consuming the target.
      if (!opening) {
        // A binding may have changed. Don't reuse the old list on a quick return.
        cache.prefetch.abort()
        cache.apps = undefined
      } else if (!issue && !connected && !catalog) {
        if (cache.apps) display(cache.apps)
        else cache.ready.then(() => {
          if (!request.signal.aborted && !catalog && cache.apps) display(cache.apps)
        })
      }
      const apps = await apiRequest('/apps', { signal: request.signal })
      if (request.signal.aborted) return
      cache.prefetch.abort()
      display(apps, opening, connected)
      cache.apps = apps
      const next = Math.min(...apps.filter(a => a.status === 'connected' && a.expiresAt).map(a => a.expiresAt))
      if (owner.active && Number.isFinite(next)) expiryTimer = setTimeout(load, Math.min(2147483647, Math.max(1000, next - Date.now())))
    } catch (error) {
      if (request.signal.aborted) return
      request.abort()
      if (opening && catalog && error.status !== 401 && error.status !== 403) {
        notice(t('刷新失败，当前显示上次读取的应用。'), true)
        message.append(button(t('重试'), '', () => { notice(''); load({ opening: true }) }))
        return
      }
      cache.prefetch.abort()
      cache.apps = catalog = undefined
      disposeView()
      list.hidden = false
      sidebar.replaceChildren()
      input.disabled = true
      list.replaceChildren(el('p', '', t('无法加载应用。')), button(t('重试'), '', load))
    } finally {
      if (loading === request) loading = undefined
    }
  }

  async function post(app, action, data, signal) {
    const response = await fetch('/api/apps/' + app.id + '/' + action, {
      method: 'POST', headers: { 'x-flowx-apps': '1', 'content-type': 'application/json' },
      body: JSON.stringify(data), signal,
    })
    const result = await response.json()
    return { ok: response.ok, result, headers: response.headers }
  }

  async function waitForAuthorization(app, { ticket, url }) {
    const title = h('h2', { id: 'fx-apps-dialog-title', text: t('连接 ') + app.name })
    const hint = el('p', '', (url ? t('请登录 ') : t('请在系统默认浏览器中登录 ')) + app.name
      + t(' 并确认授权。完成后，连接状态会自动更新。'))
    const actions = el('div', 'fx-apps-actions')
    const polling = new AbortController()
    cancelAuthorization = () => {
      polling.abort()
      actions.replaceChildren()
      hint.textContent = t('正在取消授权…')
    }
    actions.append(button(t('取消授权'), '', cancelAuthorization))
    if (url) actions.append(externalLink(url, t('前往授权'), 'fx-btn fx-btn-primary'))
    notice('')
    dialog.replaceChildren(title, hint, actions)
    if (owner.active) dialog.showModal()
    try {
      const result = await pollAuthorization(app, ticket, polling.signal)
      if (disposed) return
      notice(results().get(result.status) || results().get('invalid'), !['connected', 'cancelled'].includes(result.status))
      await load({ connected: result.status === 'connected' ? app.id : undefined })
      return result
    } finally {
      cancelAuthorization = null
      dialog.close()
      dialog.replaceChildren()
    }
  }

  async function change(app, action, data) {
    if (busy) return
    busy = true
    let feedback = dialog.open ? dialog.querySelector('.fx-apps-feedback') : message
    if (!dialog.open) notice('')
    list.querySelectorAll('.fx-apps-row button').forEach(control => { control.disabled = true })
    const controls = dialog.querySelectorAll('input, button')
    controls.forEach(control => { control.disabled = true })
    const oauth = action === 'connect' && app.method !== 'local'
    try {
      if (oauth && app.device) {
        if (dialog.open) dialog.close()
        const result = await deviceCodeModal(app, ctx.get('desktop'), lifetime.signal)
        if (disposed || result.status === 'cancelled') return
        if (result.status !== 'connected') return notice(result.message || results().get(result.status) || results().get('invalid'), true)
        notice(results().get('connected'))
        await load({ connected: app.id })
        remindAfterConnect(app, result)
        return
      }
      feedback.textContent = {
        connect: app.method === 'local' ? t('正在检测本机应用…') : t('正在打开授权页面…'), bind: t('正在验证…'), probe: t('正在检测…'), disconnect: t('正在断开…'),
      }[action]
      const { ok, result } = await post(app, action, oauth && ctx.get('desktop') ? { openBrowser: true } : data)
      if (disposed) {
        if (oauth && result.ticket) post(app, 'authorization', { ticket: result.ticket, cancel: true }).catch(() => {})
        return
      }
      if (!ok) {
        if (action === 'disconnect' && result.error?.code === 'APP_WORKFLOWS_CHANGED') {
          showDialog(app, 'disconnect', true)
          return
        }
        if (action === 'probe' || app.method === 'local') await load()
        if (feedback === message) message.classList.add('error')
        feedback.textContent = result.error?.message || t('操作失败，请重试。')
        return
      }
      if (dialog.open) {
        dialog.replaceChildren()
        dialog.close()
      }
      if (oauth) {
        feedback = message
        const receipt = await waitForAuthorization(app, result)
        if (receipt?.status === 'connected') remindAfterConnect(app, receipt)
        return
      }
      const success = app.name + { connect: t(' 已连接。'), bind: t(' 已连接。'), probe: t(' 连接正常。'), disconnect: t(' 已断开。') }[action]
      const localStatus = app.method === 'local' && (action === 'connect' || action === 'probe')
      // Wait for the local detail view before announcing success to avoid duplicate status messages.
      notice(localStatus ? '' : success)
      const connected = action === 'connect' || action === 'bind'
      if (connected) remindAfterConnect(app, result)
      await load({ connected: connected ? app.id : undefined })
      if (localStatus && !disposed && !message.textContent &&
        !(view?.showsConnectionStatus && catalog?.get(filter)?.app?.id === app.id)) notice(success)
    } catch (error) {
      if (disposed) return
      if (oauth && app.device) return notice(error.message, true)
      if (feedback === message) message.classList.add('error')
      feedback.textContent = t('操作失败，请检查网络后重试。')
    } finally {
      busy = false
      controls.forEach(control => { control.disabled = false })
      list.querySelectorAll('.fx-apps-row button').forEach(control => { control.disabled = false })
    }
  }

  input.oninput = renderList
  function onReturn(event) {
    if (event.persisted) {
      busy = false
      notice('')
      load()
    }
  }
  const offLocale = ctx.on('locale/change', () => {
    input.placeholder = t('搜索应用')
    input.setAttribute('aria-label', input.placeholder)
    intro.textContent = t('管理保存在本机的应用连接。')
    if (!originalApps) return
    const top = root.scrollTop
    const side = sidebar.scrollTop
    catalog = buildCatalog(originalApps.map(appDisplay))
    renderFilters()
    if (view) view.translate?.(catalog.get(filter)?.app)
    else if (!catalog.get(filter)?.app) renderList()
    else render()
    root.scrollTop = top
    sidebar.scrollTop = side
  })
  window.addEventListener('pageshow', onReturn)
  cache.refresh = () => { if (!busy && !dialog.open) load({ opening: true }) }
  function activate({ initial, target }) {
    if (target?.localApp && !busy && !dialog.open) {
      const key = 'local:' + target.localApp
      if (!(catalog ?? buildCatalog(cache.apps ?? [])).has(key)) {
        return load({ opening: true, connected: target.localApp })
      }
      if (!catalog) filter = key
      else if (filter !== key) {
        select(key)
        return load({ opening: true })
      }
    }
    if (target?.issue) issue = target.issue
    if (!initial && !issue) view?.activate?.()
    if (cancelAuthorization && !dialog.open) dialog.showModal()
    if (issue || (!loading && !busy && !dialog.open)) load({ opening: true })
  }
  function deactivate() {
    clearTimeout(expiryTimer)
    view?.deactivate?.()
  }
  return { node: root, activate, deactivate, dispose() {
    disposed = true
    lifetime.abort()
    cache.refresh = undefined
    loading?.abort()
    cancelAuthorization?.()
    stopScan?.()
    disposeView()
    clearTimeout(expiryTimer)
    offLocale()
    window.removeEventListener('pageshow', onReturn)
  } }
}

export function apply(ctx) {
  const cache = { prefetch: new AbortController() }
  ctx.effect(() => {
    const { signal } = cache.prefetch
    cache.ready = apiRequest('/apps?local=1', { signal }).then(apps => {
      if (!signal.aborted && Array.isArray(apps)) cache.apps = apps
    }, () => {})
    return () => cache.prefetch.abort()
  })
  ctx.on('modules-changed', () => {
    cache.prefetch.abort()
    cache.apps = undefined
    cache.refresh?.()
  })
  ctx.shell.registerPage({
    id: 'apps', label: t.label('应用'), order: 5, sidebar: true, cache: 'pinned',
  }, props => page(ctx, props, cache))
}
