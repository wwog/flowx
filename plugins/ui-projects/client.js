import { t } from './client.modules/locale.js'
import { dropdown } from '@flowx/client-modules/dropdown'

export const inject = []

export function apply(ctx) {
  ctx.provide('apps.view.projects', explorer)
}

const CSS = `
.fx-explorer-head, .fx-explorer-crumb, .fx-explorer-auth { display: flex; align-items: center; gap: 12px; }
.fx-explorer-head { justify-content: space-between; }
.fx-explorer-head p { margin: 2px 0 0; }
.fx-explorer-crumb { margin-top: 28px; color: var(--fx-muted); overflow-wrap: anywhere; }
.fx-explorer-crumb strong { color: var(--fx-ink); }
.fx-explorer-auth { margin-top: 22px; border-radius: 12px; padding: 12px 16px; font-size: 13px;
  background: var(--fx-tint); justify-content: space-between; line-height: 1.6; }
.fx-explorer .fx-btn { flex-shrink: 0; }
.fx-explorer .fx-apps-search { margin-top: 14px; padding-right: 6px; }
.fx-explorer-type { max-width: 36%; border: 0; color: var(--fx-label); background: var(--fx-input); padding: 6px; font-size: 13px; }
.fx-explorer-sync { color: var(--fx-muted); font-size: 12px; margin: 12px 0; line-height: 1.6; }
.fx-explorer-list { margin-top: 12px; }
.fx-explorer-list .fx-apps-group { overflow: hidden; padding: 0; margin: 0; }
.fx-explorer-row { display: flex; align-items: center; gap: 14px; padding: 16px; width: 100%; border: 0;
  color: inherit; text-align: left; background: var(--fx-card); }
.fx-explorer-row:hover { background: var(--fx-hover); }
.fx-explorer-item { display:flex; gap:6px; align-items:center; padding-right:10px }
.fx-explorer-item .fx-explorer-row { flex:1; min-width:0 }
.fx-explorer-item + .fx-explorer-item,.fx-explorer-row + .fx-explorer-row { border-top: 1px solid var(--fx-border); }
.fx-explorer-row strong { font-size: 14px; font-weight: 550; }
.fx-explorer-row small { display: block; margin-top: 5px; font-size: 12px; color: var(--fx-muted); }
.fx-explorer-key { color: var(--fx-blue); font: 600 12px var(--fx-mono); min-width: 76px; max-width: 30%; overflow-wrap: anywhere; user-select: text; }
.fx-explorer-status { background: var(--fx-tint); border-radius: 6px; padding: 4px 8px; font-size: 12px; max-width: 30%; overflow-wrap: anywhere; }
.fx-explorer-arrow { font-size: 20px; color: var(--fx-muted); }
.fx-explorer-more { margin: 14px auto; }
.fx-explorer-pages { display: flex; align-items: center; justify-content: center; gap: 14px;
  margin: 16px 0; font-size: 12px; color: var(--fx-muted); }
.fx-explorer .fx-explorer-detail { width: min(640px, 92vw); max-height: 82vh; overflow-wrap: anywhere; }
.fx-explorer-detail .fx-explorer-head { margin-bottom: 16px; }
.fx-explorer-description { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--fx-border);
  white-space: pre-wrap; line-height: 1.7; }
@container (max-width: 440px) {
  .fx-explorer-row { gap: 8px; padding: 12px 10px; }
  .fx-explorer-key { min-width: 0; }
  .fx-explorer-arrow { display: none; }
  .fx-explorer .fx-apps-group { padding: 0; }
}
`

// The account explorer only receives display metadata. All upstream requests
// and resource checks stay in the connector on the host.
export function explorer({ app, space, el, button, icon, post, authorize, issue, issueTasks }) {
  const node = el('div', 'fx-explorer')
  node.append(el('style', '', CSS))
  const header = el('header', 'fx-explorer-head')
  const identity = el('div', 'fx-apps-info')
  identity.append(el('h1', '', space.name), el('p', '', [app.name, space.account].filter(Boolean).join(' · ')))
  header.append(icon(app.icon), identity)
  const refresh = button('', '', () => load('sync'))
  const full = button('', '', () => load('full'))
  header.append(refresh, full)
  node.append(header)
  let prompt
  if (space.reauthorize) {
    prompt = el('div', 'fx-explorer-auth')
    prompt.append(el('span'))
    if (app.oauth) prompt.append(button('', 'fx-btn-primary', () => authorize(app)))
    node.append(prompt)
  }
  const crumb = el('div', 'fx-explorer-crumb')
  const search = el('form', 'fx-apps-search')
  const input = el('input')
  input.type = 'search'
  input.maxLength = 512
  const types = dropdown({ label: t('事项类型'), className: 'fx-explorer-type' })
  types.hidden = true
  const submit = button('', 'fx-btn-sm')
  submit.type = 'submit'
  search.append(input, types, submit)
  const status = el('div', 'fx-explorer-sync')
  status.setAttribute('role', 'status')
  const list = el('div', 'fx-explorer-list')
  node.append(crumb, search, status, list)
  const limit = 30
  let current, rows = [], offset = 0, generation = 0, timer, detail, disposed = false
  let lastRender, lastResult, disposeTasks, active = true, syncing = false
  function translate() {
    refresh.textContent = current ? t('增量同步') : t('同步项目')
    full.textContent = t('完整同步')
    full.dataset.tooltip = t('重新核对全部记录，包括已移除的项目或事项')
    if (prompt) {
      prompt.firstChild.textContent = t('当前授权仅支持浏览。重新授权后可显示用户名并在工作流中更新事项。')
      if (app.oauth) prompt.lastChild.textContent = t('重新授权')
    }
    input.placeholder = current ? t('搜索事项编号、标题、状态或处理人') : t('搜索项目名称或编号')
    input.setAttribute('aria-label', input.placeholder)
    types.setAttribute('aria-label', t('事项类型'))
    submit.textContent = t('打开')
    crumb.firstChild.textContent = t('全部项目')
    if (lastResult) {
      const focused = [...list.querySelectorAll('button')].indexOf(document.activeElement)
      render(lastResult)
      if (focused >= 0) list.querySelectorAll('button')[focused]?.focus({ preventScroll: true })
    } else if (refresh.disabled) status.textContent = t('正在读取本地数据…')
  }
  function exactMatch() {
    const key = input.value.trim().toUpperCase()
    const matches = rows.filter(row => (row.key || row.id).toUpperCase() === key)
    if (matches.length === 1) return matches[0]
    if (!matches.length && current && key.startsWith(current.key + '-') && /-\d+$/.test(key)) return { id: key }
  }
  function render(result) {
    lastResult = result
    const time = result.syncedAt && new Date(result.syncedAt).toLocaleString(t.tag)
    status.textContent = [
      t('本地 ') + result.total + (current ? t(' 条事项') : t(' 个项目')),
      result.syncing ? t('正在同步…') : time && t('最近同步 ') + time,
      ...result.warnings || [],
    ].filter(Boolean).join(' · ')
    const query = input.value.trim()
    const signature = JSON.stringify([t.language, result.items, result.total, result.types, result.syncing, result.warnings, offset, query])
    rows = result.items
    submit.hidden = !exactMatch()
    if (lastRender === signature) return
    lastRender = signature
    const selected = types.value
    const choices = [...new Set([...(result.types || []), selected].filter(Boolean))]
    types.hidden = !current || !choices.length
    types.setOptions([['', t('全部类型')], ...choices.map(type => [type, type])], selected)
    list.replaceChildren()
    if (rows.length) {
      const group = el('div', 'fx-apps-group')
      for (const row of rows) {
        const item = el('button', 'fx-explorer-row')
        const info = el('span', 'fx-apps-info')
        info.append(el('strong', '', row.name || row.title))
        const meta = current ? [row.type, row.assignee || t('未指派'), row.updated?.slice(0, 10)].filter(Boolean).join(' · ') : ''
        if (meta) info.append(el('small', '', meta))
        item.append(el('span', 'fx-explorer-key', row.key || row.id), info)
        if (row.status) item.append(el('span', 'fx-explorer-status', row.status))
        item.append(el('span', 'fx-explorer-arrow', '›'))
        item.onclick = () => current ? showIssue(row) : open(row)
        if (current && issueTasks && ['jira', 'tapd'].includes(app.id)) {
          const wrapper = el('div', 'fx-explorer-item')
          const actions = button(t('智能体'), 'fx-btn-sm', () => showTasks(row))
          actions.dataset.tooltip = t('智能体会话、执行历史与撤回')
          actions.setAttribute('aria-label', row.id + t(' 的智能体操作'))
          wrapper.append(item, actions)
          group.append(wrapper)
        } else group.append(item)
      }
      list.append(group)
    } else if (!result.syncing) {
      list.append(el('p', 'fx-empty', query || selected ? t('没有匹配的结果') : result.warnings?.length
        ? t('暂无本地数据，请检查权限或重试。') : !result.syncedAt ? t('本地暂无数据，请点击上方同步按钮或运行同步工作流。')
          : current ? t('此项目暂无事项。') : t('暂无可访问的项目。')))
    }
    if (offset || rows.length < result.total) {
      const pager = el('div', 'fx-explorer-pages')
      const go = step => {
        offset += step
        load('local').then(() => status.scrollIntoView?.({ block: 'nearest' }))
      }
      if (offset) pager.append(button(t('上一页'), 'fx-btn-sm', () => go(-limit)))
      pager.append(el('span', '', t('第 ') + (offset / limit + 1) + ' / ' + Math.ceil(result.total / limit) + t(' 页')))
      if (offset + rows.length < result.total) pager.append(button(t('下一页'), 'fx-btn-sm', () => go(limit)))
      list.append(pager)
    }
  }
  async function request(action, fields) {
    const { ok, result } = await post(app, action, { site: space.site, ...fields })
    if (!ok) throw new Error(result.error?.message || t('读取失败，请重试。'))
    return result
  }
  async function load(mode) {
    const version = ++generation
    clearTimeout(timer)
    refresh.disabled = full.disabled = true
    try {
      const result = await request('catalog', { project: current?.key, mode, limit, offset,
        type: types.value, search: input.value.trim() })
      if (version !== generation) return
      if (offset && offset >= result.total) {
        offset = 0
        return load('local')
      }
      refresh.disabled = full.disabled = result.syncing
      render(result)
      // Only follow an active sync. Idle pages never schedule a remote check.
      syncing = result.syncing
      if (active && syncing) timer = setTimeout(() => load('local'), 1000)
    } catch (error) {
      if (version !== generation) return
      refresh.disabled = full.disabled = false
      lastResult = undefined
      status.textContent = error.message
    }
  }
  function open(project) {
    current = project
    full.hidden = !project
    rows = []
    offset = 0
    lastRender = lastResult = undefined
    list.replaceChildren()
    refresh.disabled = full.disabled = true
    input.value = ''
    submit.hidden = types.hidden = true
    types.setOptions([])
    crumb.replaceChildren()
    if (project) {
      crumb.append(button('', '', () => open()), el('span', '', '/'),
        el('strong', '', [project.key, project.name].filter(Boolean).join(' · ')))
    } else crumb.append(el('strong'))
    translate()
    load('local')
  }
  function showTasks(row) {
    const pane = el('dialog', 'fx-explorer-detail fx-scroll')
    disposeTasks?.()
    detail?.remove()
    detail = pane
    const header = el('div', 'fx-explorer-head')
    header.append(el('strong', '', row.id + t(' · 智能体任务')), button(t('关闭'), '', () => pane.close()))
    const body = el('div')
    pane.setAttribute('aria-label', t('智能体任务 ') + row.id)
    pane.append(header, body)
    node.append(pane)
    disposeTasks = issueTasks(body, { app: app.id, site: space.site, project: current.key, kind: row.kind, id: row.id })
    pane.onclose = () => {
      if (detail === pane) { disposeTasks?.(); disposeTasks = undefined }
      pane.remove()
    }
    pane.showModal()
  }
  async function showIssue(row) {
    const pane = el('dialog', 'fx-explorer-detail fx-scroll')
    disposeTasks?.()
    disposeTasks = undefined
    detail?.remove()
    detail = pane
    const header = el('div', 'fx-explorer-head')
    header.append(el('strong', 'fx-explorer-key', row.id), button(t('关闭'), '', () => pane.close()))
    const body = el('div', '', t('正在读取事项…'))
    pane.setAttribute('aria-label', t('事项详情 ') + row.id)
    pane.append(header, body)
    node.append(pane)
    pane.onclose = () => pane.remove()
    pane.showModal()
    try {
      const item = await request('issue', { project: current.key, id: row.id, kind: row.kind || undefined })
      if (detail !== pane || disposed) return
      const info = { ...row, ...item }
      load('local')
      body.replaceChildren(el('h2', '', item.title), el('p', '', [info.type, info.status,
        info.assignee || t('未指派'), info.updated?.slice(0, 10)].filter(Boolean).join(' · ')))
      if (info.assigneeId) body.append(el('p', '', t('处理人 ID  ') + info.assigneeId))
      body.append(el('div', 'fx-explorer-description', item.description || t('暂无描述')))
    } catch (error) {
      body.replaceChildren(el('p', 'fx-apps-state', error.message), button(t('重试'), 'fx-explorer-more', () => showIssue(row)))
    }
  }
  input.oninput = () => {
    generation++
    clearTimeout(timer)
    submit.hidden = !exactMatch()
    offset = 0
    timer = setTimeout(() => load('local'), 250)
  }
  types.onchange = () => {
    offset = 0
    load('local')
  }
  search.onsubmit = event => {
    event.preventDefault()
    const match = exactMatch()
    if (match) current ? showIssue(match) : open(match)
  }
  if (issue) {
    open({ key: issue.project })
    queueMicrotask(() => { if (!disposed && active) showIssue(issue) })
  } else open()
  function deactivate() {
    active = false
    if (syncing) clearTimeout(timer)
    detail?.close()
  }
  function activate() {
    active = true
    if (syncing) load('local')
  }
  return { node, translate, activate, deactivate, dispose() {
    disposed = true
    generation++
    clearTimeout(timer)
    disposeTasks?.()
    detail?.remove()
    node.remove()
  } }
}
