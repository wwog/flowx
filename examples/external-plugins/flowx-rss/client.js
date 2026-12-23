import { confirmModal } from '@flowx/client-modules/modal'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({
    id: 'rss', label: 'RSS', order: 31, sidebar: true,
    iconPath: 'M4 5a15 15 0 0 1 15 15M4 11a9 9 0 0 1 9 9M6 18a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  }, page)
}

function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}

function page({ sidebar, closeSidebar }) {
  const node = el('section', '', 'fx-settings rss-page')
  const side = el('div', '', 'rss-side')
  side.innerHTML = `
    <form><label for="rss-new">订阅地址</label><input id="rss-new" type="url" required placeholder="https://…/feed.xml">
      <button class="fx-btn fx-btn-primary">添加订阅</button></form>
    <div role="alert"></div><div class="fx-side-heading">我的订阅</div><nav></nav>`
  sidebar.append(side)
  node.innerHTML = `
    <style>
      .rss-side { padding: 8px 4px; display:flex; flex-direction:column; max-height:100%; font-size:13px }
      .rss-side form { display:grid; gap:9px; margin:0 4px 8px }
      .rss-side form button { justify-content:center }
      .rss-side nav { overflow:auto; min-height:0 }
      .rss-side button span:first-child { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
      .rss-side button span+span { margin-left:auto; color:var(--fx-muted); font-size:12px }
      .rss-page input,.rss-side input { min-width:0; padding:9px 12px; border-radius:9px; border:1px solid var(--fx-border); background:var(--fx-panel-2); color:var(--fx-ink) }
      .rss-page header,.rss-tools,.rss-page article div { display:flex; align-items:center; gap:9px; flex-wrap:wrap }
      .rss-page h1 { flex:1; min-width:140px; overflow-wrap:anywhere }
      .rss-page [role=alert],.rss-side [role=alert] { color:var(--fx-red); line-height:1.65; overflow-wrap:anywhere; font-size:13px }
      .rss-page [role=alert]:not(:empty) { margin:14px 0 }
      .rss-tools { margin:22px 0 10px }
      .rss-tools input { flex:1; min-width:120px }
      .rss-page .fx-btn[aria-pressed=true] { color:var(--fx-inverse); background:var(--fx-ink) }
      .rss-page article { padding:19px 0; border-top:1px solid var(--fx-border); overflow-wrap:anywhere }
      .rss-page article div { font-size:12px; color:var(--fx-muted); margin-bottom:6px }
      .rss-page article h2 { font-size:17px; margin:0; line-height:1.55 }
      .rss-page article a { color:inherit; text-decoration:none }
      .rss-page article a:hover { text-decoration:underline }
      .rss-page article button { margin-left:auto; cursor:pointer; background:none; border:0; color:inherit; padding:5px }
      .rss-page article b { color:light-dark(#b64a12,#ffa673); font-weight:550 }
      .rss-read h2 { color:var(--fx-muted) }
      .rss-page article p { font-size:13px; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden }
      .rss-empty { padding:44px 10px; text-align:center }
      .rss-page [hidden] { display:none }
    </style>
    <div class="fx-settings-inner">
      <header><h1>全部文章</h1><button class="fx-btn" data-remove hidden>取消订阅</button><button class="fx-btn" data-refresh>刷新订阅</button></header>
      <p data-info role="status"></p><div role="alert"></div>
      <div class="rss-tools"><button class="fx-btn" aria-pressed="false">只看未读</button>
        <input type="search" aria-label="搜索文章" placeholder="搜索标题或摘要"><button class="fx-btn" data-read>全部标为已读</button></div>
      <div data-list></div><button class="fx-btn" data-more hidden>显示更多</button>
    </div>`
  const get = selector => node.querySelector(selector)
  const lifetime = new AbortController()
  const { signal } = lifetime
  const input = side.querySelector('input')
  const search = get('input')
  const unread = get('[aria-pressed]')
  const list = get('[data-list]')
  let feeds = [], selected = '', busy = false, limit = 30, visible = []

  function select(id) {
    selected = id
    search.value = ''
    limit = 30
    node.scrollTop = 0
    closeSidebar()
    render()
  }
  function render() {
    const nav = side.querySelector('nav')
    nav.replaceChildren()
    for (const feed of [{ id: '', title: '全部文章', items: feeds.flatMap(f => f.items) }, ...feeds]) {
      const button = el('button', '', 'fx-side-row')
      button.append(el('span', feed.title), el('span', String(feed.items.filter(item => !item.read).length)))
      button.title = feed.url || feed.title
      if (selected === feed.id) button.setAttribute('aria-current', 'page')
      button.onclick = () => select(feed.id)
      nav.append(button)
    }
    const sources = feeds.filter(feed => !selected || feed.id === selected)
    get('h1').textContent = selected ? sources[0]?.title || '订阅' : '全部文章'
    get('[data-remove]').hidden = !selected
    get('[role=alert]').textContent = sources.filter(f => f.error).map(f => f.title + ' 刷新失败，保留上次结果。' + f.error).join(' · ')
    const text = search.value.trim().toLowerCase()
    const items = sources.flatMap(f => f.items)
    visible = items.filter(item => (!item.read || unread.getAttribute('aria-pressed') === 'false') &&
      (item.title + ' ' + item.summary).toLowerCase().includes(text)).sort((a,b) => b.publishedAt.localeCompare(a.publishedAt))
    get('[data-info]').textContent = busy ? '正在更新…' : sources.length + ' 个来源 · ' + visible.length + ' 篇文章 · ' +
      visible.filter(item => !item.read).length + ' 篇未读'
    list.replaceChildren()
    if (!visible.length && !busy) list.append(el('p', feeds.length ? '没有符合条件的文章' : '在侧栏粘贴 RSS 或 Atom 地址，开始阅读。', 'rss-empty'))
    for (const item of visible.slice(0, limit)) {
      const article = el('article', '', item.read ? 'rss-read' : '')
      const meta = el('div')
      const action = el('button', item.read ? '标为未读' : '标为已读')
      action.onclick = () => mark([item.id], !item.read)
      meta.append(el('b', item.source), el('span', item.author),
        el('span', item.publishedAt && new Date(item.publishedAt).toLocaleString('zh-CN')), action)
      const heading = el('h2')
      const link = el(item.url ? 'a' : 'span', item.title)
      if (item.url) {
        link.href = item.url
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.onclick = () => { if (!item.read) void mark([item.id], true) }
      }
      heading.append(link)
      article.append(meta, heading, el('p', item.summary))
      list.append(article)
    }
    get('[data-more]').hidden = visible.length <= limit
    for (const button of node.querySelectorAll('button')) button.disabled = busy
    get('[data-read]').disabled = busy || !visible.some(item => !item.read)
    get('[data-refresh]').disabled = busy || !feeds.length
    side.querySelector('form button').disabled = input.disabled = busy
  }

  async function update(path = '', body, method = 'POST') {
    if (busy) return
    busy = true
    side.querySelector('[role=alert]').textContent = ''
    render()
    try {
      const response = await fetch('/api/rss' + path, {
        method, signal, headers: body ? { 'content-type': 'application/json' } : {}, body: JSON.stringify(body),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error.message)
      if (signal.aborted) return
      feeds = data.feeds
      if (path === '/feeds') {
        input.value = ''
        select(feeds.at(-1).id)
      } else if (!feeds.some(f => f.id === selected)) selected = ''
      return true
    } catch (error) {
      if (!signal.aborted) side.querySelector('[role=alert]').textContent = error.message
    } finally {
      busy = false
      if (!signal.aborted) render()
    }
  }
  const mark = (ids, read) => update('/read', { ids, read })
  side.querySelector('form').onsubmit = event => { event.preventDefault(); void update('/feeds', { url: input.value.trim() }) }
  get('[data-remove]').onclick = async () => {
    const id = selected
    if (await confirmModal(node, { title: '取消订阅', message: '移除这个订阅源及其文章？', action: '确认移除', danger: true })) {
      void update('/feeds/' + id, undefined, 'DELETE')
    }
  }
  get('[data-refresh]').onclick = () => update('/refresh')
  get('[data-read]').onclick = () => mark(visible.map(item => item.id), true)
  get('[data-more]').onclick = () => { limit += 30; render() }
  unread.onclick = () => { unread.setAttribute('aria-pressed', String(unread.getAttribute('aria-pressed') !== 'true')); render() }
  search.oninput = () => { limit = 30; render() }
  const interval = 15 * 60 * 1000
  function refreshStale() {
    if (!signal.aborted && !busy && feeds.some(f => Date.now() - f.updatedAt >= interval)) void update('/refresh')
  }
  void update('', undefined, 'GET').then(ok => { if (ok) refreshStale() })
  const timer = setInterval(refreshStale, interval)
  return { node, dispose() { clearInterval(timer); lifetime.abort(); side.remove() } }
}
