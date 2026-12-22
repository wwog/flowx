export const inject = ['slots', 'shell']

const CSS = `
.fx-apps {
  width: 100%; height: 100%; overflow: auto; padding: clamp(24px, 6vw, 72px) clamp(14px, 5vw, 60px);
  background: radial-gradient(ellipse at 60% 0%, #2228456b, transparent 64%), var(--fx-bg);
}
.fx-apps-inner { max-width: 800px; margin: auto; container-type: inline-size; }
.fx-apps h1 { font-size: 30px; line-height: 1.25; margin: 0; letter-spacing: -.03em; }
.fx-apps p { color: #9da3b4; margin: 6px 0 0; line-height: 1.65; }
.fx-apps-search {
  display: flex; align-items: center; gap: 10px; padding: 0 16px; margin: 28px 0;
  background: #171921; border: 1px solid #303442; border-radius: 24px; color: #9199ac;
}
.fx-apps-search:focus-within { border-color: var(--fx-amber); }
.fx-apps-search input {
  min-width: 0; flex: 1; height: 44px; background: none; border: 0; outline: none; color: var(--fx-ink);
}
.fx-apps-search input::placeholder { color: #9097a8; }
.fx-apps h2 { margin: 26px 0 12px; font-size: 16px; font-weight: 600; }
.fx-apps-group { padding: 0 20px; border: 1px solid #2a2d38; border-radius: 18px; background: #16181f; }
.fx-apps-row { display: flex; align-items: center; gap: 15px; padding: 21px 0; }
.fx-apps-row + .fx-apps-row { border-top: 1px solid #2a2d38; }
.fx-apps-icon { flex: none; width: 44px; height: 44px; color: white; padding: 10px; border-radius: 13px; }
.fx-apps-info { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.fx-apps-info strong { font-size: 16px; font-weight: 600; }
.fx-apps-info p { margin: 2px 0 0; }
.fx-apps-state { color: var(--fx-amber); font-size: 12px; margin-top: 4px; }
.fx-apps-state.connected { color: var(--fx-green); }
.fx-apps .fx-apps-connect { background: #362b1c; color: #ffc569; border-color: #513e24; }
.fx-apps .fx-apps-connect:hover { background: #49361c; border-color: #77582b; }
.fx-apps-message { margin-top: 18px; color: #afc5fc; }
.fx-apps-message:empty { display: none; }
.fx-apps-message.error { color: #ffa5a5; }
.fx-apps dialog {
  width: min(430px, 92vw); padding: 24px; color: inherit; background: var(--fx-panel-2);
  border: 1px solid var(--fx-border-strong); border-radius: 18px;
}
.fx-apps dialog::backdrop { background: #030508a8; }
.fx-apps dialog h2 { margin-top: 0; }
.fx-apps dialog label { display: block; margin-top: 14px; }
.fx-apps dialog label span { color: var(--fx-muted); margin-left: 6px; font-size: 12px; }
.fx-apps dialog input {
  display: block; width: 100%; margin-top: 6px; padding: 10px 12px; border: 1px solid var(--fx-border-strong);
  border-radius: 9px; color: var(--fx-ink); background: #101116; outline: none;
}
.fx-apps dialog input:focus { border-color: var(--fx-amber); }
.fx-apps dialog a { display: inline-block; margin-top: 10px; color: #95b7ff; text-underline-offset: 3px; }
.fx-apps dialog p { overflow-wrap: anywhere; }
.fx-apps dialog .fx-apps-feedback { color: #ffc569; }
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
  svg.setAttribute('class', 'fx-apps-icon')
  svg.style.backgroundColor = color
  mark.setAttribute('fill', 'currentColor')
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

function page() {
  const root = el('section', 'fx-apps')
  const inner = el('div', 'fx-apps-inner')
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
  inner.append(el('h1', '', 'Apps'), el('p', '', '管理本机保存的应用连接。'),
    search, message, list, dialog)
  root.append(el('style', '', CSS), inner)
  let apps = []
  let disposed = false
  let busy = false
  let expiryTimer

  function notice(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }

  function showDialog(app, mode) {
    const title = el('h2', '', mode === 'disconnect' ? '断开 ' + app.name + '？' : app.name)
    title.id = 'fx-apps-dialog-title'
    const form = el('form')
    const actions = el('div', 'fx-apps-actions')
    const feedback = el('p', 'fx-apps-feedback')
    feedback.setAttribute('role', 'status')
    const close = () => dialog.close()
    dialog.replaceChildren(title, form)
    if (mode === 'disconnect') {
      form.append(el('p', '', '这会删除本机保存的连接。若要撤销令牌，请前往应用的账户设置。'))
      actions.append(button('取消', '', close), button('确认断开', 'fx-btn-danger', () => change(app, 'disconnect')))
    } else if (mode === 'manage') {
      form.append(el('p', '', app.label || '请重新验证连接。'))
      if (app.method === 'token') {
        form.append(button('重新检测', 'fx-apps-wide', () => change(app, 'probe')))
      }
      actions.append(button('断开连接', 'fx-btn-danger', () => showDialog(app, 'disconnect')),
        button('关闭', '', close), button('重新绑定', 'fx-apps-connect', () => showDialog(app, 'bind')))
    } else {
      actions.append(button('取消', '', close))
      if (app.token) {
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
        const submit = button('验证并绑定', 'fx-apps-connect')
        submit.type = 'submit'
        actions.append(submit)
        form.onsubmit = event => {
          event.preventDefault()
          const data = Object.fromEntries([...form.querySelectorAll('input')].map(input => [input.name, input.value]))
          change(app, 'bind', data)
        }
      }
      if (app.oauth) {
        form.append(button('使用 OAuth 网页授权', 'fx-apps-wide', () => change(app, 'connect')))
      } else if (!app.token) {
        form.append(el('p', '', '此应用尚未配置连接方式。'))
      }
    }
    form.append(feedback, actions)
    if (!dialog.open) dialog.showModal()
    else form.querySelector('input')?.focus()
  }

  dialog.oncancel = event => { if (busy) event.preventDefault() }
  dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren() }

  function render() {
    const groups = new Map()
    list.replaceChildren()
    for (const app of apps) {
      if (![app.name, app.description, app.category].join(' ').toLowerCase().includes(input.value.trim().toLowerCase())) continue
      if (!groups.has(app.category)) {
        const group = el('div', 'fx-apps-group')
        list.append(el('h2', '', app.category), group)
        groups.set(app.category, group)
      }
      const row = el('div', 'fx-apps-row')
      const info = el('div', 'fx-apps-info')
      info.append(el('strong', '', app.name), el('p', '', app.description))
      const status = {
        connected: '已连接 · ' + app.label, expired: '授权已过期，请重新授权',
        unverified: '上次检测失败，请重新检测或绑定', error: '无法读取或刷新凭据，请重新绑定',
      }[app.status]
      if (status) info.append(el('div', 'fx-apps-state ' + app.status, status))
      const fresh = app.status === 'disconnected'
      const action = button(fresh ? '＋ 连接' : '管理', fresh ? 'fx-apps-connect' : '',
        () => showDialog(app, fresh ? 'bind' : 'manage'))
      action.disabled = busy
      action.setAttribute('aria-label', action.textContent + ' ' + app.name)
      row.append(icon(app.icon), info, action)
      groups.get(app.category).append(row)
    }
    if (!groups.size) list.append(el('div', 'fx-empty', apps.length ? '没有匹配的应用' : '暂未安装连接插件'))
  }

  async function load() {
    clearTimeout(expiryTimer)
    try {
      const response = await fetch('/api/apps')
      if (!response.ok) throw new Error()
      apps = await response.json()
      if (disposed) return
      render()
      const next = Math.min(...apps.filter(a => a.status === 'connected' && a.expiresAt).map(a => a.expiresAt))
      if (Number.isFinite(next)) expiryTimer = setTimeout(load, Math.min(2147483647, Math.max(1000, next - Date.now())))
    } catch {
      list.replaceChildren(el('p', '', '无法加载应用。'), button('重试', '', load))
    }
  }

  async function change(app, action, data) {
    if (busy) return
    busy = true
    const feedback = dialog.querySelector('.fx-apps-feedback')
    const controls = dialog.querySelectorAll('input, button')
    controls.forEach(control => { control.disabled = true })
    feedback.textContent = { connect: '正在前往授权…', bind: '正在验证…', probe: '正在检测…', disconnect: '正在断开…' }[action]
    try {
      const response = await fetch('/api/apps/' + app.id + '/' + action, {
        method: 'POST', headers: { 'x-flowx-apps': '1', 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
      const result = await response.json()
      if (disposed) return
      if (!response.ok) {
        if (action === 'probe') await load()
        feedback.textContent = result.error?.message || '操作失败，请重试。'
        return
      }
      if (action === 'connect') {
        dialog.close()
        window.location.assign(result.url)
        return
      }
      dialog.replaceChildren()
      dialog.close()
      notice(app.name + { bind: ' 已连接。', probe: ' 连接正常。', disconnect: ' 已断开。' }[action])
      await load()
    } catch {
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
  input.oninput = render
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
    clearTimeout(expiryTimer)
    window.removeEventListener('pageshow', onReturn)
  } }
}

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'apps', label: 'Apps', icon: '▦', order: 5 }, page)
  if (window.location.hash.startsWith('#apps/')) ctx.shell.navigate('apps')
}
