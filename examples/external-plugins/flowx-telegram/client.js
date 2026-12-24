export const inject = ['shell']

export function apply(ctx) {
  ctx.provide('apps.view.telegram', view => details(ctx, view))
}

const css = `
.fx-tg { max-width: 820px; margin: 0 auto 36px; overflow-wrap: anywhere; container-type: inline-size }
.fx-tg h1 { margin: 0; font-size: 24px }
.fx-tg h2 { margin: 25px 0 10px; font-size: 15px; font-weight: 600 }
.fx-tg .fx-apps-row { padding: 17px 0; gap: 12px }
.fx-tg header.fx-apps-row { padding: 22px 0 8px }
.fx-tg .fx-apps-info p, .fx-tg small { color: var(--fx-muted); line-height: 1.6 }
.fx-tg .fx-apps-info strong { font-size: 14px }
.fx-tg .fx-apps-group { background: var(--fx-card) }
.fx-tg .tg-line { display:flex; align-items:center; gap: 8px; flex-wrap: wrap; min-width: 0 }
.fx-tg .tg-line > select { flex: 1; min-width: 110px; max-width: 100%; height: 34px }
.fx-tg .tg-line > input { flex: 1; min-width: 110px; font: 12px monospace; height: 34px }
.fx-tg .tg-line > small { flex-basis: 100% }
.fx-tg .tg-line > a { display:inline-flex; text-decoration:none; align-items:center; justify-content:center }
.fx-tg .tg-status { overflow-anchor:none; height: 36px; font-size: 12px; line-height: 18px; color: var(--fx-muted); overflow:auto }
.fx-tg .tg-status.error { color: var(--fx-red) }
.fx-tg .tg-groups { max-height: 225px; overflow: auto; scrollbar-gutter: stable; overscroll-behavior: contain }
.fx-tg .tg-groups:not(:empty) { border-top: 1px solid var(--fx-border) }
.fx-tg .tg-name { display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden }
.fx-tg .tg-foot { margin-top: 20px; display:block }
.fx-tg .tg-block { padding-bottom: 16px }
.fx-tg .fx-btn { white-space: nowrap }
@container (max-width: 460px) {
  .fx-tg .fx-apps-row { flex-wrap: wrap }
  .fx-tg .fx-apps-info { flex: 1 1 120px }
  .fx-tg .fx-apps-group { padding: 0 12px }
}
`

function details(ctx, { app, el, button, icon, manage, post, setAgentChat }) {
  const node = el('section', 'fx-tg')
  const lifetime = new AbortController()
  let data, pending, timer
  const status = el('div', 'tg-status')
  status.setAttribute('role', 'status')
  const head = el('header', 'fx-apps-row')
  const heading = el('div', 'fx-apps-info')
  heading.append(el('h1', '', 'Telegram'), el('div', 'fx-apps-state connected', app.label))
  head.append(icon(app.icon), heading, button('管理', '', manage))
  node.append(el('style', '', css), head, status)
  function section(title) {
    const group = el('div', 'fx-apps-group')
    node.append(el('h2', '', title), group)
    return group
  }
  function row(parent, title, hint, ...actions) {
    const item = el('div', 'fx-apps-row')
    const info = el('div', 'fx-apps-info')
    const label = el('strong', 'tg-name', title)
    const sub = el('p', '', hint)
    info.append(label, sub)
    item.append(info, ...actions)
    parent.append(item)
    return { label, sub }
  }

  const account = section('本人私聊')
  const pair = button('生成绑定链接', '', () => request('pair', { project: projects.value }))
  const profile = row(account, '等待绑定', '请用本人的 Telegram 账号打开链接并点击 Start。', pair)
  const linkRow = el('div', 'tg-line tg-block')
  const link = el('a', 'fx-btn fx-btn-primary', '打开 Telegram ↗')
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  const command = el('input', 'fx-input')
  command.setAttribute('aria-label', '私聊绑定指令')
  command.readOnly = true
  command.onclick = () => command.select()
  linkRow.append(link, command, el('small', '', '也可以复制指令私发给机器人。5 分钟内有效，请勿转发。'))
  account.append(linkRow)
  linkRow.hidden = true

  const agent = section('Codex 专属会话')
  const open = button('打开会话', '', () => ctx.shell.navigate('agent', { project: data.project, chat: data.chat }))
  const chat = row(agent, '未启用', '绑定私聊后，Codex 只读访问所选项目。私聊文字和图片交给 Codex，最终回复发回本人。审批留在 Flowx。', open)
  const controls = el('div', 'tg-line tg-block')
  const projects = el('select', 'fx-input')
  projects.setAttribute('aria-label', 'Agent 项目')
  const save = button('保存设置', 'fx-btn-primary', () => request('agent', { project: projects.value }))
  projects.onchange = () => {
    if (data.owner) save.disabled = projects.value === (data.project || '') && (!data.chat || data.connected)
    else {
      linkRow.hidden = true
      projects.disabled = pair.disabled = true
      request('pair', { project: projects.value })
    }
  }
  controls.append(projects, save)
  agent.append(controls)

  const groups = section('授权群组')
  row(groups, '仅处理本人发言', '把机器人加入群组，用本人账号发送 /flowx' + app.label +
    '，再在这里授权。群消息只用于工作流，其他成员无法发起操作或确认。', button('刷新', '', () => request('status')))
  const list = el('div', 'tg-groups')
  groups.append(list)
  const workflows = section('工作流')
  row(workflows, '收发与管理消息', '在画布搜索 Telegram。聊天 ID 留空发给本人，也可填已授权的群组 ID。支持文字、图片和文件，以及编辑、删除和按钮确认。')
  row(workflows, '消息触发', '添加消息触发器，填写前缀并连到首步骤，保存后开启自动触发。先满足等待收取的节点，再匹配触发器，最后才交给 Codex。')
  node.append(el('small', 'tg-foot', '主机运行时持续接收消息。更换机器人或断开连接会清除绑定和群组授权，原会话保留在通讯会话历史中。'))
  pair.disabled = save.disabled = projects.disabled = true
  open.hidden = true

  const rows = new Map()
  function render(next) {
    const previous = data
    data = next
    profile.label.textContent = data.owner ? data.name + ' · ' + data.owner : '请完成私聊绑定'
    profile.sub.textContent = data.owner ? '已绑定本人。切换账号请通过管理重新绑定机器人。' : '确认下方项目后，用本人账号打开 Telegram 并点击 Start（开始）。'
    pair.hidden = !!data.owner
    pair.disabled = false
    pair.textContent = data.link ? '重新生成' : '生成绑定链接'
    linkRow.hidden = !data.link
    if (data.link !== previous?.link) {
      if (data.link) link.href = data.link
      else link.removeAttribute('href')
      command.value = data.link ? '/start ' + new URL(data.link).searchParams.get('start') : ''
    }
    open.hidden = !data.connected
    setAgentChat(data.connected ? { project: data.project, chat: data.chat } : undefined)
    chat.label.textContent = data.connected ? '已启用 · ' + (data.projects.find(p => p.id === data.project)?.name || app.label)
      : !data.projects.length ? '请先在 Agent 添加本地项目'
        : data.pendingProject ? '绑定私聊后自动开启' : '未启用'
    if (JSON.stringify(data.projects) !== JSON.stringify(previous?.projects) || data.project !== previous?.project ||
        data.pendingProject !== previous?.pendingProject || data.owner !== previous?.owner) {
      const selected = data.owner
        ? previous?.owner && data.project === previous.project ? projects.value : data.project
        : data.pendingProject ?? projects.value
      const options = [{ id: '', name: '仅使用工作流' }, ...data.projects].map(p => {
        const option = el('option', '', p.name)
        option.value = p.id
        option.selected = p.id === selected
        return option
      })
      projects.replaceChildren(...options)
    }
    projects.disabled = !data.projects.length
    save.hidden = !data.owner
    save.disabled = projects.value === (data.project || '') && (!data.chat || data.connected)
    const visible = new Set()
    for (const item of [...data.groups, ...(data.candidate ? [data.candidate] : [])]) {
      const action = item === data.candidate ? 'allow' : 'remove'
      visible.add(item.id)
      let entry = rows.get(item.id)
      if (entry?.action === action) continue
      const control = button(action === 'allow' ? '授权' : '移除', action === 'allow' ? 'fx-btn-primary' : '',
        () => request(action, { group: item.id }))
      const box = el('div', '')
      row(box, item.name, '群组 ID · ' + item.id, control)
      const element = box.firstChild
      if (entry) entry.element.replaceWith(element)
      else list.append(element)
      rows.set(item.id, { element, action })
    }
    for (const [id, entry] of rows) if (!visible.has(id)) {
      entry.element.remove()
      rows.delete(id)
    }
  }

  async function request(action, args = {}) {
    if (pending && pending.action !== 'status') return
    clearTimeout(timer)
    pending?.controller.abort()
    const controller = new AbortController()
    pending = { controller, action }
    const signal = AbortSignal.any([controller.signal, lifetime.signal])
    try {
      const { ok, result } = await post(app, 'settings', { action, binding: data?.binding, ...args }, signal)
      if (signal.aborted) return
      if (!ok || result.error) throw new Error(result.error?.message || result.error || '请重新检测连接')
      render(result)
      status.classList.toggle('error', !!data.warning)
      status.textContent = data.warning || (data.owner ? '已连接 · 正在接收消息' : '机器人已连接，请绑定本人以启用收发。')
    } catch (error) {
      if (signal.aborted) return
      if (action === 'pair') projects.disabled = pair.disabled = false
      status.classList.add('error')
      status.textContent = error.message || '无法读取设置'
    } finally {
      if (!signal.aborted) {
        pending = undefined
        timer = setTimeout(() => request(data ? 'status' : 'setup'), data?.link ? 1500 : 6000)
      }
    }
  }
  request('setup')
  return { node, dispose() { lifetime.abort(); clearTimeout(timer); node.remove() } }
}
