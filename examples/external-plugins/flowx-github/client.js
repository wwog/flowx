export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({
    id: 'github', label: 'GitHub', order: 32, sidebar: true,
    iconPath: 'M6 8v8m0-2c0-6 12-1 12-7M9 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0m0 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  }, page)
}

function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}

function link(text, href) {
  const anchor = el('a', text)
  anchor.href = href
  anchor.target = '_blank'
  anchor.rel = 'noopener noreferrer'
  return anchor
}

function page({ sidebar, closeSidebar }) {
  const node = el('section', '', 'fx-settings gh-page')
  const side = el('div', '', 'gh-side')
  side.innerHTML = `
    <form><label for="gh-repo">仓库名称或链接</label>
      <input id="gh-repo" required placeholder="owner/repo" autocomplete="off">
      <button class="fx-btn fx-btn-primary">关注仓库</button></form>
    <div role="alert"></div><div class="fx-side-heading">已关注</div><nav></nav><small></small>`
  sidebar.append(side)
  node.innerHTML = `<style>
    .gh-side { display:flex; flex-direction:column; padding:8px 4px; font-size:13px; max-height:100% }
    .gh-side form { display:grid; gap:9px; margin:0 4px 8px }
    .gh-side form button { justify-content:center }
    .gh-side input,.gh-page select,.gh-page input { border:1px solid var(--fx-border); border-radius:9px; padding:9px 11px; min-width:0; background:var(--fx-panel-2); color:var(--fx-ink) }
    .gh-side nav { overflow:auto }
    .gh-side nav span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
    .gh-side small { padding:12px 8px; line-height:1.6; color:var(--fx-muted) }
    .gh-side [role=alert],.gh-page [role=alert] { color:var(--fx-red); font-size:13px; line-height:1.6; overflow-wrap:anywhere }
    .gh-page { overflow-wrap:anywhere }
    .gh-page [hidden] { display:none }
    .gh-page header,.gh-tabs,.gh-stats,.gh-row { display:flex; align-items:center; flex-wrap:wrap; gap:9px }
    .gh-page header h1 { flex:1; min-width:150px; font-size:23px }
    .gh-page a { color:inherit; text-decoration:none }
    .gh-page a:hover { text-decoration:underline }
    .gh-stats { gap:20px; margin-top:12px; font-size:13px }
    .gh-tabs { margin:24px 0 14px; border-bottom:1px solid var(--fx-border); gap:18px }
    .gh-tabs button { padding:10px 1px; color:var(--fx-muted); background:none; border:0; border-bottom:2px solid transparent; cursor:pointer }
    .gh-tabs button[aria-pressed=true] { color:var(--fx-ink); border-color:var(--fx-ink); font-weight:600 }
    .gh-page input { flex:1; min-width:100px }
    .gh-page article { border-bottom:1px solid var(--fx-border); padding:18px 0 }
    .gh-page article strong { font-size:15px; flex:1; min-width:140px; line-height:1.5 }
    .gh-page article small { color:var(--fx-muted); font-size:12px; display:block; margin-top:7px }
    .gh-page article p { font-size:13px; white-space:pre-line; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden }
    .gh-page article span { font-size:12px; color:var(--fx-green); background:var(--fx-green-bg); border-radius:6px; padding:3px 7px }
    .gh-page article span.gh-muted { color:var(--fx-muted); background:var(--fx-panel-2) }
  </style>
  <div class="fx-settings-inner">
    <header><h1>GitHub 助手</h1><button class="fx-btn" data-remove hidden>取消关注</button><button class="fx-btn" data-refresh>刷新</button></header>
    <div data-overview></div>
    <section data-items hidden>
      <nav class="gh-tabs"><button value="issues">Issues</button><button value="pulls">Pull Requests</button><button value="releases">发布版本</button></nav>
      <div class="gh-row"><input type="search" placeholder="搜索当前列表" aria-label="搜索当前列表">
        <select aria-label="筛选状态"><option value="open">未关闭</option><option value="closed">已关闭</option><option value="all">全部状态</option></select></div>
    </section>
    <p role="status"></p><div role="alert"></div><div data-list></div>
  </div>`
  const get = selector => node.querySelector(selector)
  const search = get('input')
  const filter = get('select')
  const input = side.querySelector('input')
  const status = get('[role=status]')
  const overview = get('[data-overview]')
  const list = get('[data-list]')
  const refresh = get('[data-refresh]')
  const remove = get('[data-remove]')
  const lifetime = new AbortController()
  let reading, selected, repos = [], tab = 'issues', items = [], saving = false, loaded = false

  async function request(path, method = 'GET', body, signal = lifetime.signal) {
    const response = await fetch('/api/github/' + path, {
      signal, method, headers: body ? { 'content-type': 'application/json' } : {}, body: JSON.stringify(body),
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error?.message || '请求失败')
    return data
  }
  function renderSide() {
    const nav = side.querySelector('nav')
    nav.replaceChildren()
    for (const repo of repos) {
      const button = el('button', '', 'fx-side-row')
      button.title = repo
      button.append(el('span', repo))
      if (selected === repo) button.setAttribute('aria-current', 'page')
      button.onclick = () => { closeSidebar(); void select(repo) }
      nav.append(button)
    }
  }
  const date = value => value && new Date(value).toLocaleDateString('zh-CN')
  function renderList() {
    list.replaceChildren()
    const q = search.value.toLowerCase().trim()
    const visible = items.filter(item => [item.title, item.tag, item.number, item.author, item.labels, item.body].join(' ').toLowerCase().includes(q))
    if (!visible.length && loaded) list.append(el('p', q ? '没有匹配的内容' : '当前列表为空'))
    for (const item of visible) {
      const article = el('article')
      const title = el('strong')
      title.append(link(item.title, item.url))
      const heading = el('div', '', 'gh-row')
      const label = item.tag ? (item.prerelease ? '预发布' : '正式版') :
        item.merged ? '已合并' : item.state === 'closed' ? '已关闭' : item.draft ? '草稿' : '进行中'
      heading.append(el('span', label, item.state === 'closed' || item.draft ? 'gh-muted' : ''), title)
      const meta = item.tag ? [item.tag, date(item.publishedAt)] :
        ['#' + item.number, item.author, date(item.updatedAt), item.head && item.head + ' → ' + item.base, ...item.labels]
      article.append(heading, el('small', meta.filter(Boolean).join(' · ')))
      if (item.body) article.append(el('p', item.body))
      list.append(article)
    }
  }
  function show(data) {
    get('h1').replaceChildren(link(data.repo, data.url))
    const stats = el('div', '', 'gh-stats')
    for (const text of [data.private && '私有', data.archived && '已归档', data.language,
      '★ ' + data.stars.toLocaleString(), data.forks.toLocaleString() + ' Fork', data.defaultBranch,
      data.pushedAt && '最近推送 ' + date(data.pushedAt)]) {
      if (text) stats.append(el('span', text))
    }
    overview.replaceChildren(el('p', data.description), stats)
  }
  async function load(withSummary) {
    reading?.abort()
    reading = new AbortController()
    const signal = AbortSignal.any([reading.signal, lifetime.signal])
    for (const button of node.querySelectorAll('.gh-tabs button')) button.setAttribute('aria-pressed', String(button.value === tab))
    filter.hidden = tab === 'releases'
    search.value = ''
    items = []
    loaded = false
    renderList()
    status.textContent = '正在读取 GitHub…'
    get('[role=alert]').textContent = ''
    const params = new URLSearchParams({ repo: selected })
    try {
      if (withSummary) {
        const info = await request('repository?' + params, 'GET', undefined, signal)
        if (signal.aborted) return
        show(info)
      }
      params.set('limit', 30)
      if (!filter.hidden) params.set('state', filter.value)
      const data = await request(tab + '?' + params, 'GET', undefined, signal)
      if (signal.aborted) return
      items = data.items
      loaded = true
      renderList()
    } catch (error) {
      if (!signal.aborted) get('[role=alert]').textContent = error.message
    } finally {
      if (!signal.aborted) status.textContent = ''
    }
  }
  function select(repo, data) {
    reading?.abort()
    selected = repo
    renderSide()
    node.scrollTop = 0
    get('h1').textContent = repo || 'GitHub 助手'
    remove.hidden = get('[data-items]').hidden = !repo
    get('[role=alert]').textContent = ''
    overview.replaceChildren()
    if (!repo) {
      list.replaceChildren()
      status.textContent = '在侧栏添加仓库，例如 wwog/flowx。关注列表只保存在本机。'
      return
    }
    if (data) show(data)
    return load(!data)
  }
  async function change(method) {
    if (saving) return
    saving = true
    input.disabled = side.querySelector('form button').disabled = remove.disabled = true
    side.querySelector('[role=alert]').textContent = ''
    try {
      const path = method === 'DELETE' ? 'repositories?repo=' + encodeURIComponent(selected) : 'repositories'
      const result = await request(path, method, method === 'POST' ? { repo: input.value.trim() } : undefined)
      if (lifetime.signal.aborted) return
      repos = result.repos
      if (method === 'GET') side.querySelector('small').textContent = result.authenticated ? '已使用主机授权' : '当前可查看公开仓库'
      if (result.data) { input.value = ''; closeSidebar() }
      void select(result.data?.repo || repos[0], result.data)
    } catch (error) {
      if (!lifetime.signal.aborted) side.querySelector('[role=alert]').textContent = error.message
    } finally {
      saving = false
      input.disabled = side.querySelector('form button').disabled = remove.disabled = false
    }
  }
  side.querySelector('form').onsubmit = event => { event.preventDefault(); void change('POST') }
  refresh.onclick = () => selected ? load(true) : change('GET')
  remove.onclick = () => change('DELETE')
  search.oninput = renderList
  filter.onchange = () => load(!overview.childElementCount)
  for (const button of node.querySelectorAll('.gh-tabs button')) button.onclick = () => {
    tab = button.value
    void load(!overview.childElementCount)
  }
  void change('GET')
  return { node, dispose() { lifetime.abort(); reading?.abort(); side.remove() } }
}
