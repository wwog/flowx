export const inject = ['slots', 'shell']

const CSS = `
.fx-apps [hidden] { display: none !important; }
.fx-apps-search {
  display: flex; align-items: center; gap: 10px; padding: 0 13px; margin-top: 24px;
  background: var(--fx-input); border: 1px solid var(--fx-border); border-radius: 12px; color: var(--fx-muted);
}
.fx-apps-search:focus-within { border-color: var(--fx-focus); background: var(--fx-card); }
.fx-apps-search input {
  min-width: 0; flex: 1; height: 41px; background: none; border: 0; outline: none; color: var(--fx-ink);
}
.fx-apps-group { padding: 0 18px; border: 1px solid var(--fx-border); border-radius: 15px; }
.fx-apps-group:first-child { margin-top: 22px; }
.fx-apps-row { display: flex; align-items: center; gap: 14px; padding: 18px 0; }
.fx-apps-row + .fx-apps-row { border-top: 1px solid var(--fx-border); }
.fx-apps-icon { flex: none; width: 42px; height: 42px; color: white; padding: 9px; border-radius: 12px; }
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
.fx-apps-filter .fx-apps-icon { width: 18px; height: 18px; padding: 3px; border-radius: 5px; }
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
.fx-apps dialog input:focus { border-color: var(--fx-focus); }
.fx-apps dialog a { display: inline-block; margin-top: 10px; color: var(--fx-blue); text-underline-offset: 3px; }
.fx-apps dialog a.fx-btn { display: inline-flex; margin: 0; color: var(--fx-inverse); text-decoration: none; }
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
  .fx-apps-icon { width: 36px; height: 36px; padding: 8px; border-radius: 10px; }
}
`

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function button(text, style, action) {
  const node = el('button', 'fx-btn ' + style, text)
  node.type = 'button'
  node.onclick = action
  return node
}

function icon({ path, color }) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const mark = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  if (color) {
    svg.setAttribute('class', 'fx-apps-icon')
    svg.style.backgroundColor = color
    mark.setAttribute('fill', 'currentColor')
  }
  mark.setAttribute('d', path)
  svg.append(mark)
  return svg
}

const results = new Map([
  ['connected', '已连接，授权已保存。'],
  ['cancelled', '授权已取消，原有连接保持不变。'],
  ['failed', '授权未完成，请检查应用权限和回调地址后重试。'],
  ['invalid', '授权请求已失效，请在当前浏览器重新连接。'],
])

function page(ctx, { sidebar, closeSidebar, target }) {
  let issue = target?.issue
  const root = el('section', 'fx-apps fx-settings')
  const inner = el('div', 'fx-settings-inner')
  const search = el('label', 'fx-apps-search')
  search.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>'
  const input = el('input')
  input.type = 'search'
  input.placeholder = '搜索应用'
  input.setAttribute('aria-label', input.placeholder)
  search.append(input)
  const message = el('div', 'fx-apps-message')
  message.setAttribute('role', 'status')
  const list = el('div', '', '正在加载应用…')
  const dialog = el('dialog')
  dialog.setAttribute('aria-labelledby', 'fx-apps-dialog-title')
  const title = el('h1', '', '全部应用')
  const intro = el('p', '', '管理保存在本机的应用连接。')
  inner.append(title, intro, search, message, list, dialog)
  let view
  root.append(el('style', '', CSS), inner)
  let apps = []
  input.disabled = true
  let disposed = false
  let busy = false
  let expiryTimer

  function notice(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }

  let stopScan
  function scanForm(app, form, actions) {
    const env = el('select', 'fx-input')
    if (app.projects) {
      env.setAttribute('aria-label', 'Agent 项目')
      for (const project of app.projects) {
        const option = el('option', '', project.name + ' · ' + project.cwd)
        option.value = project.id
        option.selected = project.id === app.agentChat?.project
        env.append(option)
      }
      env.style.width = '100%'
      form.append(el('p', '', app.description))
    } else if (app.scanEnvironment) {
      env.setAttribute('aria-label', '环境')
      for (const name of ['生产环境', '开发环境']) env.append(el('option', '', name))
    }
    const image = el('img')
    image.alt = app.name + ' 登录二维码'
    image.width = 220
    image.style.cssText = 'display:block;margin:16px auto;max-width:100%'
    const status = el('p')
    status.setAttribute('role', 'status')
    const pin = el('input')
    pin.type = 'password'
    pin.inputMode = 'numeric'
    pin.autocomplete = 'one-time-code'
    pin.maxLength = 12
    pin.pattern = '[0-9]+'
    pin.placeholder = '手机上显示的验证码'
    pin.setAttribute('aria-label', pin.placeholder)
    const verify = button('提交验证码', 'fx-btn-primary')
    verify.type = 'submit'
    if (app.scanHint) form.append(el('p', '', app.scanHint))
    if (app.projects || app.scanEnvironment) form.append(env)
    form.append(image, status, pin)
    async function refresh() {
      stopScan?.()
      pin.hidden = verify.hidden = true
      pin.value = ''
      form.onsubmit = e => e.preventDefault()
      const controller = new AbortController()
      let active = true, ticket, timer
      const cancel = () => post(app, 'scan', { ticket, cancel: true }).catch(() => {})
      stopScan = () => {
        active = false
        controller.abort()
        clearTimeout(timer)
        if (ticket) cancel()
        stopScan = undefined
      }
      image.hidden = true
      image.removeAttribute('src')
      if (app.projects && !env.value) {
        status.textContent = '请先在 Agent 中添加项目，再重新打开连接。'
        return
      }
      status.textContent = '正在获取二维码…'
      async function request(data) {
        const { ok, result } = await post(app, 'scan', data, controller.signal)
        if (!ok) throw Error(result.error?.message || '连接失败，请刷新二维码')
        return result
      }
      function failed(error) {
        if (!active) return
        stopScan()
        image.hidden = true
        status.textContent = error.message
      }
      try {
        const qr = await request(app.projects ? { project: env.value } : app.scanEnvironment ? { dev: env.selectedIndex === 1 } : {})
        ticket = qr.ticket
        if (!active) return cancel()
        image.src = qr.image
        image.hidden = false
        status.textContent = '请使用' + (app.scanner || app.name + ' 手机端') + '扫码并确认'
        async function poll(code) {
          try {
            if (Date.now() >= qr.expires) throw Error('二维码已过期，请刷新')
            const result = await request({ ticket, pin: code })
            if (!active) return
            if (result.status === 2) {
              ticket = undefined
              dialog.close()
              notice(app.name + ' 已连接。')
              await load()
              return
            }
            if (result.status === 3) {
              status.textContent = code ? '验证码不正确，请重新输入' : '请在下方输入手机上显示的数字验证码'
              pin.hidden = verify.hidden = false
              pin.focus()
              return
            }
            if (result.status === 1) status.textContent = '已扫码，请在手机上确认'
            timer = setTimeout(poll, 2000)
          } catch (error) { failed(error) }
        }
        form.onsubmit = e => {
          e.preventDefault()
          if (pin.hidden || !pin.value || !active) return
          const value = pin.value
          pin.hidden = verify.hidden = true
          pin.value = ''
          status.textContent = '正在验证…'
          poll(value)
        }
        timer = setTimeout(poll, 2000)
      } catch (error) { failed(error) }
    }
    actions.append(button('刷新二维码', '', refresh), verify)
    env.onchange = refresh
    refresh()
  }

  function authorize(app) {
    if (app.qr) return showDialog(app, 'scan')
    if (app.method === 'local') return change(app, 'connect')
    if (app.oauth && !app.token) return change(app, 'connect')
    if (app.token) showDialog(app, 'bind')
  }

  function showDialog(app, mode) {
    stopScan?.()
    const title = el('h2', '', mode === 'disconnect' ? '断开 ' + app.name + '？' : app.name)
    title.id = 'fx-apps-dialog-title'
    const form = el('form')
    const actions = el('div', 'fx-apps-actions')
    const feedback = el('p', 'fx-apps-feedback')
    feedback.setAttribute('role', 'status')
    const close = () => dialog.close()
    dialog.replaceChildren(title, form)
    if (mode === 'disconnect') {
      form.append(el('p', '', app.method === 'local' ? '断开后 Flowx 将停止发起新调用，本机应用的登录状态保持不变。'
        : '这会删除本机保存的连接。若要撤销授权，请前往应用的账户设置。'))
      actions.append(button('取消', '', close), button('确认断开', 'fx-btn-danger', () => change(app, 'disconnect')))
    } else if (mode === 'manage') {
      form.append(el('p', '', app.method === 'local' ? app.description : app.label || '请重新验证连接。'))
      if (app.qr && app.token && app.method) {
        form.append(el('p', '', '连接方式 · ' + ({ qr: '扫码', token: '访问令牌', oauth: 'OAuth 网页授权' })[app.method]))
      }
      if ((app.qr && app.method === 'qr') || app.method === 'local' || (app.method === 'token' && app.token)) {
        form.append(button('重新检测', 'fx-apps-wide', () => change(app, 'probe')))
      }
      actions.append(button('断开连接', 'fx-btn-danger', () => showDialog(app, 'disconnect')),
        button('关闭', '', close))
      if ((app.qr || app.oauth || app.token) && renderer(app)) {
        actions.append(button(app.token ? '重新绑定' : '重新授权', 'fx-apps-connect fx-btn-primary', () => authorize(app)))
      } else if (!renderer(app)) form.append(el('p', '', missingView(app)))
      else if (app.method !== 'local') form.append(el('p', '', '当前 Apps 插件暂不支持重新授权，请联系发布方。'))
    } else {
      actions.append(button('取消', '', close))
      if (mode === 'scan') {
        scanForm(app, form, actions)
        if (app.token) form.append(button('改用个人令牌', 'fx-apps-wide', () => showDialog(app, 'bind')))
      } else if (app.token) {
        const { fields, hint, help } = app.token
        form.append(el('p', '', hint))
        for (const field of [...fields, { name: 'token', label: '访问令牌', required: true, type: 'password' }]) {
          const label = el('label', '', field.label)
          if (!field.required) label.append(el('span', '', '选填'))
          const input = el('input')
          input.name = field.name
          input.type = field.type || 'text'
          input.autocomplete = 'off'
          input.spellcheck = false
          input.required = !!field.required
          input.placeholder = field.placeholder || '粘贴 Token'
          label.append(input)
          form.append(label)
        }
        if (help?.url.startsWith('https://')) {
          const link = el('a', '', help.label + ' ↗')
          link.href = help.url
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          form.append(link)
        }
        form.append(el('p', '', '验证通过后，凭据将加密保存在本机。'))
        if (app.qr) form.append(button('返回扫码绑定', 'fx-apps-wide', () => showDialog(app, 'scan')))
        const submit = button('验证并绑定', 'fx-apps-connect fx-btn-primary')
        submit.type = 'submit'
        actions.append(submit)
        form.onsubmit = event => {
          event.preventDefault()
          const data = Object.fromEntries([...form.querySelectorAll('input')].map(input => [input.name, input.value]))
          change(app, 'bind', data)
        }
      }
      if (app.oauth) {
        form.append(button('使用 OAuth 网页授权', 'fx-apps-wide', () => {
          stopScan?.()
          change(app, 'connect')
        }))
      }
    }
    form.append(feedback, actions)
    if (!dialog.open) dialog.showModal()
    else form.querySelector('input:not([hidden]), button')?.focus()
  }

  let cancelAuthorization
  dialog.oncancel = event => {
    if (busy) event.preventDefault()
    cancelAuthorization?.()
  }
  dialog.onclose = () => { if (!dialog.open) { stopScan?.(); dialog.replaceChildren() } }

  // Counts describe the whole catalog. Search narrows the current view.
  let filter = issue ? 'workspace:' + JSON.stringify([issue.app, issue.site]) : 'all'
  function select(key) {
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
    return app.name + ' 未注册分类视图 apps.view.' + app.view + '，请检查插件是否已启用。'
  }
  function openChat(app) {
    if (app.agentChat && ctx.shell.pages().includes('agent')) return () => ctx.shell.navigate('agent', app.agentChat)
  }
  const paths = {
    all: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    connected: 'M9 15l6-6m-5 0 4-4a4 4 0 1 1 6 6l-4 4m-2 0-4 4a4 4 0 1 1-6-6l4-4',
    attention: 'M12 8v5m0 3v.1M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
    category: 'M3 8V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  }
  function renderFilters() {
    const categories = new Map()
    const counts = { connected: 0, attention: 0 }
    for (const app of apps) {
      const key = statusFilter(app)
      if (key) counts[key]++
      categories.set(app.category, (categories.get(app.category) || 0) + 1)
    }
    if ((filter === 'attention' && !counts.attention) ||
        (filter.startsWith('category:') && !categories.has(filter.slice(9)))) filter = 'all'
    const spaces = new Map()
    for (const app of apps) {
      if (app.status !== 'connected') continue
      if (app.method === 'local') {
        spaces.set('local:' + app.id, { app })
        continue
      }
      const accounts = app.workspaces?.length ? app.workspaces : [{ site: '', name: app.label }]
      for (const space of accounts) {
        spaces.set('workspace:' + JSON.stringify([app.id, space.site]), { app, space })
      }
    }
    if ((filter.startsWith('workspace:') || filter.startsWith('local:')) && !spaces.has(filter)) filter = 'all'
    function option(key, label, count, path = paths[key]) {
      const row = el('button', 'fx-side-row fx-apps-filter')
      row.onclick = () => select(key)
      row.dataset.filter = key
      const glyph = icon({ path })
      glyph.setAttribute('width', '17')
      glyph.setAttribute('height', '17')
      glyph.setAttribute('fill', 'none')
      glyph.setAttribute('stroke', 'currentColor')
      glyph.setAttribute('stroke-width', '1.7')
      glyph.setAttribute('stroke-linejoin', 'round')
      glyph.setAttribute('stroke-linecap', 'round')
      const entry = spaces.get(key)
      row.append(entry ? icon(entry.app.icon) : glyph, el('span', '', label))
      if (entry) {
        row.classList.add('fx-apps-account')
        row.title = label
      } else row.append(el('span', 'fx-side-count', String(count)))
      if (filter === key) {
        row.setAttribute('aria-current', 'page')
        title.textContent = label
      }
      return row
    }
    const focused = sidebar.contains(document.activeElement)
    sidebar.replaceChildren(option('all', '全部应用', apps.length),
      option('connected', '已连接', counts.connected))
    if (counts.attention) sidebar.append(option('attention', '需要处理', counts.attention))
    if (categories.size) sidebar.append(el('div', 'fx-side-heading', '应用分类'))
    for (const [name, count] of categories) {
      sidebar.append(option('category:' + name, name, count, paths.category))
      for (const [key, { app, space }] of spaces) {
        if (app.category !== name) continue
        const account = [space?.name, space?.account].filter(Boolean).join(' · ')
        const label = account ? app.name + ' - ' + account : app.name
        sidebar.append(option(key, label, undefined, paths.category))
      }
    }
    if (focused) sidebar.querySelector('[aria-current]')?.focus({ preventScroll: true })
    return spaces.get(filter)
  }

  function statusFilter(app) {
    if (app.status === 'disconnected') return
    return app.status === 'connected' ? 'connected' : 'attention'
  }

  function render() {
    const entry = renderFilters()
    view?.dispose()
    view = undefined
    for (const item of [title, intro, search, list]) item.hidden = !!entry
    if (entry) {
      const show = renderer(entry.app)
      const manage = () => showDialog(entry.app, 'manage')
      if (!show) {
        issue = undefined
        title.hidden = list.hidden = false
        list.replaceChildren(el('p', 'fx-apps-state', missingView(entry.app)), button('管理', '', manage))
        return
      }
      view = show({ ...entry, el, button, icon, post, manage, openChat: openChat(entry.app),
        issue, issueTasks: ctx.get('agent.issueTasks'),
        probe: () => change(entry.app, 'probe'),
        authorize: app => change(app, 'connect') })
      issue = undefined
      inner.append(view.node)
    } else {
      if (issue) notice('此事项的应用或站点未连接，请先检查授权。', true)
      issue = undefined
      renderList()
    }
  }

  function renderList() {
    const groups = new Map()
    list.replaceChildren()
    const query = input.value.trim().toLowerCase()
    for (const app of apps) {
      if (filter !== 'all' && filter !== statusFilter(app) && filter !== 'category:' + app.category) continue
      if (![app.name, app.description, app.category, app.label].join(' ').toLowerCase().includes(query)) continue
      if (!groups.has(app.category)) {
        const group = el('div', 'fx-apps-group')
        if (!filter.startsWith('category:')) list.append(el('h2', '', app.category))
        list.append(group)
        groups.set(app.category, group)
      }
      const row = el('div', 'fx-apps-row')
      const info = el('div', 'fx-apps-info')
      info.append(el('strong', '', app.name), el('p', '', app.description))
      const status = {
        connected: app.label ? '已连接 · ' + app.label : '已连接', expired: '授权已过期，请重新授权',
        unavailable: '扫码绑定仅限桌面主机使用。可在管理中更换连接方式。',
        unverified: app.method === 'local' ? '无法访问本机应用，请重新检测'
          : app.projects && app.label ? app.label + ' · 请检查连接' : '上次检测失败，请重新检测或绑定',
        error: '无法读取或刷新凭据，请重新绑定',
      }[app.status]
      if (status) info.append(el('div', 'fx-apps-state ' + app.status, status))
      const fresh = app.status === 'disconnected'
      row.append(icon(app.icon), info)
      const open = openChat(app)
      if (open) row.append(button('打开会话', '', open))
      const available = !!renderer(app)
      if (!available) info.append(el('div', 'fx-apps-state', missingView(app)))
      if (app.method === 'local' && app.status === 'connected' && available) {
        const details = button('详情', '', () => select('local:' + app.id))
        details.setAttribute('aria-label', '查看 ' + app.name + ' 详情')
        details.disabled = busy
        row.append(details)
      }
      if (fresh && (!available || (!app.qr && !app.oauth && !app.token && app.method !== 'local'))) {
        row.append(el('span', 'fx-apps-state', '暂不可用'))
      } else {
        const action = button(fresh ? '＋ 连接' : '管理', fresh ? 'fx-apps-connect fx-btn-primary' : '',
          () => fresh ? authorize(app) : showDialog(app, 'manage'))
        action.disabled = busy
        action.setAttribute('aria-label', action.textContent + ' ' + app.name)
        row.append(action)
      }
      groups.get(app.category).append(row)
    }
    if (!groups.size) {
      const empty = input.value.trim() ? '没有匹配的应用' : filter === 'connected' ? '还没有已连接的应用' : '所有应用都已添加'
      list.append(el('div', 'fx-empty', apps.length ? empty : '暂未安装连接插件'))
    }
  }

  async function load() {
    clearTimeout(expiryTimer)
    try {
      const response = await fetch('/api/apps')
      if (!response.ok) throw new Error()
      apps = await response.json()
      if (disposed) return
      input.disabled = false
      render()
      const next = Math.min(...apps.filter(a => a.status === 'connected' && a.expiresAt).map(a => a.expiresAt))
      if (Number.isFinite(next)) expiryTimer = setTimeout(load, Math.min(2147483647, Math.max(1000, next - Date.now())))
    } catch {
      if (disposed) return
      sidebar.replaceChildren()
      input.disabled = true
      list.replaceChildren(el('p', '', '无法加载应用。'), button('重试', '', load))
    }
  }

  async function post(app, action, data, signal) {
    const response = await fetch('/api/apps/' + app.id + '/' + action, {
      method: 'POST', headers: { 'x-flowx-apps': '1', 'content-type': 'application/json' },
      body: JSON.stringify(data), signal,
    })
    const result = await response.json()
    return { ok: response.ok, result }
  }

  async function waitForAuthorization(app, { ticket, url }) {
    const title = el('h2', '', '连接 ' + app.name)
    title.id = 'fx-apps-dialog-title'
    const hint = el('p', '', '请前往 ' + app.name + ' 登录并确认授权。完成后，连接状态会自动更新。')
    const link = el('a', 'fx-btn fx-btn-primary', '前往授权 ↗')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    const actions = el('div', 'fx-apps-actions')
    let choice
    let wake
    function leave(value) {
      if (choice) return
      choice = value
      actions.replaceChildren()
      hint.textContent = choice === 'redirect' ? '正在打开授权页面…' : '正在取消授权…'
      wake?.()
    }
    cancelAuthorization = () => leave('cancel')
    actions.append(button('取消授权', '', cancelAuthorization), button('在当前页授权', '', () => leave('redirect')), link)
    dialog.replaceChildren(title, hint, actions)
    dialog.showModal()
    try {
      while (!disposed) {
        const { ok, result } = await post(app, 'authorization', { ticket, cancel: !!choice })
        if (!ok) throw new Error()
        if (disposed) return
        if (result.status === 'cancelled' && choice === 'redirect') {
          // A same-page callback must return to Apps instead of closing its tab.
          const redirect = await post(app, 'connect')
          if (!redirect.ok) throw new Error()
          if (!disposed) window.location.assign(redirect.result.url)
          return
        }
        if (result.status !== 'pending') {
          notice(results.get(result.status) || results.get('invalid'), !['connected', 'cancelled'].includes(result.status))
          await load()
          return
        }
        if (!choice) await new Promise(resolve => {
          const timer = setTimeout(resolve, 1000)
          wake = () => { clearTimeout(timer); resolve() }
        })
      }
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
    feedback.textContent = {
      connect: app.method === 'local' ? '正在检测本机应用…' : '正在打开授权页面…', bind: '正在验证…', probe: '正在检测…', disconnect: '正在断开…',
    }[action]
    const oauth = action === 'connect' && app.method !== 'local'
    try {
      const { ok, result } = await post(app, action, oauth ? { popup: true } : data)
      if (disposed) return
      if (!ok) {
        if (action === 'probe' || app.method === 'local') await load()
        if (feedback === message) message.classList.add('error')
        feedback.textContent = result.error?.message || '操作失败，请重试。'
        return
      }
      if (dialog.open) {
        dialog.replaceChildren()
        dialog.close()
      }
      if (oauth) {
        feedback = message
        await waitForAuthorization(app, result)
        return
      }
      notice(app.name + { connect: ' 已连接。', bind: ' 已连接。', probe: ' 连接正常。', disconnect: ' 已断开。' }[action])
      await load()
    } catch {
      if (feedback === message) message.classList.add('error')
      feedback.textContent = '操作失败，请检查网络后重试。'
    } finally {
      busy = false
      controls.forEach(control => { control.disabled = false })
      list.querySelectorAll('.fx-apps-row button').forEach(control => { control.disabled = false })
    }
  }

  const result = window.location.hash.slice('#apps/'.length)
  if (window.location.hash.startsWith('#apps/') && results.has(result)) {
    notice(results.get(result), result === 'invalid' || result === 'failed')
    window.history.replaceState(null, '', window.location.pathname)
  }
  input.oninput = renderList
  function onReturn(event) {
    if (event.persisted) {
      busy = false
      notice('')
      load()
    }
  }
  window.addEventListener('pageshow', onReturn)
  load()
  return { node: root, dispose() {
    disposed = true
    stopScan?.()
    view?.dispose()
    clearTimeout(expiryTimer)
    window.removeEventListener('pageshow', onReturn)
  } }
}

export function apply(ctx) {
  ctx.shell.registerPage({
    id: 'apps', label: 'Apps', order: 5, sidebar: true,
    iconPath: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  }, props => page(ctx, props))
  if (window.location.hash.startsWith('#apps/')) ctx.shell.navigate('apps')
}
