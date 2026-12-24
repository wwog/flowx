import { confirmModal } from '@flowx/client-modules/modal'

const base = '/marketplace/repositories'
const versionLabel = version => version.startsWith('v') ? version : 'v' + version

function origin({ repository, source, revision }) {
  if (source === 'local') return 'Flowx 本地示例'
  return [repository.url, repository.ref, repository.dir, revision.slice(0, 8), source === 'local-index' && '随附索引']
    .filter(Boolean).join(' · ')
}

export function apply(ctx) {
  let selected
  let showingUpdates = false
  let readingUpdates
  const listeners = new Set()
  const lifetime = new AbortController()
  const catalogs = new Map()
  const summary = { count: 0, repositories: {}, plugins: [], failed: [], catalogs: [] }
  ctx.provide('marketplaceUpdates', summary)
  function syncViews() {
    for (const sync of listeners) sync()
  }

  // Requests belong to the plugin, so remounting a view can reuse a pending read.
  function cachedCatalog({ repository: { id }, revision }, apiRequest) {
    if (!revision) return
    const previous = catalogs.get(id)
    if (previous?.revision === revision) return previous
    const entry = { revision, result: previous?.result }
    catalogs.set(id, entry)
    if (entry.result?.revision === revision) return entry
    apiRequest(base + '/' + id + '/plugins', { signal: lifetime.signal })
      .then(result => { entry.result = result }, error => { entry.error = error.message })
      .finally(() => {
        if (!lifetime.signal.aborted && selected === id && !showingUpdates && catalogs.get(id) === entry) syncViews()
      })
    return entry
  }

  async function refreshUpdates(key) {
    if (key && key !== 'marketplace') return
    readingUpdates?.abort()
    readingUpdates = new AbortController()
    const { signal } = readingUpdates
    try {
      const response = await fetch('/api/marketplace/updates', { signal, cache: 'no-store' })
      if (!response.ok) throw new Error('无法读取更新列表')
      const next = await response.json()
      if (signal.aborted) return
      Object.assign(summary, next, { unavailable: false })
      const ids = new Set(summary.catalogs.map(item => item.repository.id))
      for (const [id, entry] of catalogs) {
        if (!ids.has(id)) catalogs.delete(id)
        else if (entry.error) entry.revision = undefined
      }
      ctx.emit('marketplace/updates', summary)
    } catch {
      if (signal.aborted) return
      summary.unavailable = true
    }
    syncViews()
  }
  ctx.on('invalidate', refreshUpdates)
  ctx.effect(() => {
    void refreshUpdates()
    return () => {
      lifetime.abort()
      readingUpdates?.abort()
      ctx.emit('marketplace/updates', { count: 0, repositories: {} })
    }
  })
  ctx.provide('pluginMarketplace', ({
    h, icon, apiRequest, approveInstall, refreshPlugins, selectPlugin, plugins, signal, scrollContainer,
  }) => {
    let catalog
    let busy = false
    const pending = new Map()
    const messages = new Map()
    const source = h('select', { class: 'fx-plugin-input', 'aria-label': '市场仓库', onChange: () => {
      selected = source.value
      search.value = ''
      notice('')
      syncSummary()
    } })
    const refresh = h('button', { class: 'fx-btn', 'data-action': 'refresh-market', onClick: () => {
      if (!source.value) return refreshUpdates()
      return change('', async () => {
        await apiRequest(base + '/' + source.value + '/refresh', { method: 'POST', signal })
        if (!signal.aborted) await refreshUpdates()
      })
    } }, icon('refresh'), '刷新')
    const remove = h('button', { class: 'fx-btn fx-btn-danger', onClick: removeRepo }, '移除仓库')
    const browse = h('button', { type: 'button', onClick: () => switchList(false), text: '浏览市场' })
    const available = h('button', {
      type: 'button', 'data-action': 'show-updates', onClick: () => switchList(true),
    })
    const recheck = h('button', {
      class: 'fx-btn', 'data-action': 'check-updates', onClick: () => change('正在检测所有市场…', async () => {
        await apiRequest('/marketplace/updates/refresh', { method: 'POST', signal })
        if (signal.aborted) return
        await refreshUpdates()
        notice('')
      }),
    }, icon('refresh'), '重新检测')
    const controls = h('div', { class: 'fx-plugin-install-row' }, source, refresh, remove)
    const info = h('p', { class: 'fx-market-source' })
    const hint = h('div', { class: 'fx-plugin-notice info', hidden: true })
    const status = h('div', { role: 'status', hidden: true })
    const list = h('div', { class: 'fx-market-list' })
    const search = h('input', {
      type: 'search', class: 'fx-plugin-input', placeholder: '搜索名称或简介', 'aria-label': '搜索市场插件', onInput: renderList,
    })
    const count = h('span', { class: 'fx-plugin-hint' })
    const updateAll = h('button', {
      class: 'fx-btn fx-btn-primary', 'data-action': 'update-all', onClick: () => install(updates(), true),
    })
    const filters = h('div', { class: 'fx-plugin-install-row', hidden: true }, search, count, updateAll)
    const field = (label, placeholder, required = false) => h('input', {
      class: 'fx-plugin-input', 'aria-label': label, placeholder, required, autocomplete: 'off',
    })
    const url = field('市场 Git 仓库地址', 'https://github.com/owner/repo.git', true)
    const ref = field('市场分支或标签', '分支或标签（可选）')
    const dir = field('市场根目录', '市场目录（默认仓库根目录）')
    const submit = h('button', { class: 'fx-btn fx-btn-primary', type: 'submit' }, '验证并添加')
    const form = h('form', { class: 'fx-market-form', hidden: true, onSubmit: addRepo },
      h('strong', { text: 'Git 仓库地址' }),
      h('p', { text: '支持 HTTPS 和本机 file:// 仓库。市场目录中需有 index.jsonl 文件。' }),
      h('div', { class: 'fx-plugin-install-row' }, url),
      h('div', { class: 'fx-plugin-install-row' }, ref, dir, submit))
    const add = h('button', { class: 'fx-btn', 'aria-expanded': 'false', onClick: () => {
      form.hidden = !form.hidden
      add.setAttribute('aria-expanded', String(!form.hidden))
      if (!form.hidden) url.focus()
    } }, icon('add'), '添加仓库')

    function notice(message, error = false) {
      status.hidden = !message
      status.className = 'fx-plugin-notice ' + (error ? 'error' : 'info')
      status.textContent = message || ''
    }

    function updates() {
      const items = showingUpdates ? summary.plugins : catalog.plugins.filter(item => item.updateFrom)
      return items.filter(item => !pending.has(item.name))
    }

    function switchList(show) {
      if (busy || (show === showingUpdates && browse.hasAttribute('aria-pressed'))) return
      showingUpdates = show
      browse.setAttribute('aria-pressed', String(!show))
      available.setAttribute('aria-pressed', String(show))
      controls.hidden = add.hidden = show
      recheck.hidden = !show
      form.hidden = true
      add.setAttribute('aria-expanded', 'false')
      search.value = ''
      notice('')
      syncSummary()
    }

    function renderList() {
      // Capture each render separately so a pending download never undoes a user's scroll.
      const scrollTop = scrollContainer.scrollTop
      const rows = []
      const entries = showingUpdates ? summary.plugins : catalog?.plugins
      filters.hidden = !entries?.length
      available.textContent = '可更新（' + summary.count + '）'
      browse.disabled = available.disabled = busy
      recheck.disabled = busy || summary.checking
      if (showingUpdates) {
        info.textContent = summary.unavailable ? '无法读取更新列表，请重新检测。'
          : summary.checking ? '正在检测所有市场…'
          : '汇总所有市场，每个插件只显示最高版本。' +
            (summary.failed.length ? '有 ' + summary.failed.length + ' 个市场刷新失败，列表可能不是最新的。' : '')
      }
      if (!entries) return list.replaceChildren()
      const total = updates().length
      const locked = busy || (showingUpdates && (summary.checking || summary.unavailable))
      updateAll.hidden = !total
      updateAll.disabled = locked || !total
      updateAll.textContent = '一键更新全部（' + total + '）'
      const query = search.value.trim().toLowerCase()
      const results = entries.filter(item =>
        [item.title, item.name, item.description].join(' ').toLowerCase().includes(query))
      count.textContent = results.length + ' 个插件'
      if (!results.length && (!showingUpdates || !locked)) {
        rows.push(h('p', { text: query ? '没有匹配的插件' : showingUpdates ? '暂无可更新的插件' : '仓库中还没有插件' }))
      }
      for (const item of results) {
        const current = plugins.find(plugin => plugin.name === item.name)
        const phase = pending.get(item.name)
        const message = messages.get(item.name)
        const market = showingUpdates ? item : catalog
        const version = item.updateFrom ? '可更新 · ' + versionLabel(item.updateFrom) + ' → ' + versionLabel(item.version)
          : item.version && versionLabel(item.version)
        const logo = h('div', { class: 'fx-market-icon' }, icon('box', 24))
        if (item.image) logo.replaceChildren(h('img', {
          alt: '', referrerpolicy: 'no-referrer', loading: 'lazy', onError: () => logo.replaceChildren(icon('box', 24)),
          src: item.image,
        }))
        rows.push(h('article', { class: 'fx-market-item' }, logo,
          h('div', { class: 'fx-market-text' },
            h('h2', { text: item.title || item.name }),
            h('div', { class: item.updateFrom ? 'fx-market-new' : 'fx-plugin-hint',
              text: [item.title && item.name, version].filter(Boolean).join(' · ') }),
            h('p', { text: item.description }),
            showingUpdates && h('div', { class: 'fx-plugin-hint', text: '来源 · ' + origin(item) }),
            message?.repository === market.repository.id && h('div', {
              class: 'fx-market-message', role: message.error ? 'alert' : 'status', text: message.text,
            })),
          h('div', { class: 'fx-plugin-actions' },
            phase && h('button', {
              class: 'fx-btn fx-btn-primary', disabled: true, 'aria-busy': 'true', 'aria-label': item.name + ' ' + phase,
            }, h('span', { class: 'fx-market-spinner', 'aria-hidden': 'true' }), phase),
            !phase && item.updateFrom && h('button', {
              class: 'fx-btn fx-btn-primary', disabled: locked, onClick: () => install([item]), text: '更新',
            }),
            !phase && (current ? h('button', { class: 'fx-btn', disabled: busy, onClick: () => selectPlugin(item.name) },
              current.source === 'installed' ? '已安装 · 查看' : '查看已有插件')
              : !item.updateFrom && h('button', { class: 'fx-btn fx-btn-primary', disabled: busy, onClick: () => install([item]) },
                catalog.source === 'local' ? '安装本地示例' : '安装')))))
      }
      list.replaceChildren(...rows)
      scrollContainer.scrollTop = scrollTop
    }

    function catalogHint(current, entry) {
      if (entry?.error) return entry.error
      if (summary.unavailable || (summary.failed.includes(selected) && !current?.checking)) {
        return catalog ? '刷新失败，当前显示上次保存的插件列表。' : '无法读取市场索引，请刷新重试。'
      }
      if (current?.checking && !current.revision) return '正在读取市场索引…'
      if (catalog?.source === 'local') return '远端市场暂不可用或尚未发布全部插件，当前显示源码中的本地示例。'
      if (catalog?.source === 'local-index') return '正在使用随附的市场索引，插件将从上方 Git 仓库下载。'
      return ''
    }

    function syncSummary() {
      if (busy || signal.aborted) return
      hint.hidden = true
      if (showingUpdates) return renderList()
      const current = summary.catalogs.find(item => item.repository.id === selected)
        || summary.catalogs.find(item => summary.repositories[item.repository.id]) || summary.catalogs[0]
      selected = current?.repository.id
      source.replaceChildren(...summary.catalogs.map(({ repository: repo }) => {
        const name = repo.id === 'flowx' ? 'Flowx 默认市场' : [repo.url, repo.ref, repo.dir].filter(Boolean).join(' · ')
        const count = summary.repositories[repo.id]
        return h('option', { value: repo.id, selected: repo.id === selected, text: count ? name + '（' + count + ' 个可更新）' : name })
      }))
      remove.hidden = !selected || selected === 'flowx'
      refresh.disabled = !!current?.checking
      const entry = current && cachedCatalog(current, apiRequest)
      catalog = entry?.result
      if (catalog && catalog.revision === current.revision) {
        // Version comparisons change independently of the repository revision.
        catalog = { ...catalog, plugins: catalog.plugins.map(item => ({
          ...item, updateFrom: Object.hasOwn(current.updateFrom, item.name) ? current.updateFrom[item.name] : undefined,
        })) }
      }
      const repo = current?.repository
      info.textContent = repo ? [repo.url, repo.ref, repo.dir, catalog && catalog.source !== 'local' && catalog.revision.slice(0, 8)]
        .filter(Boolean).join(' · ') : ''
      hint.textContent = catalogHint(current, entry)
      hint.hidden = !hint.textContent
      renderList()
    }
    listeners.add(syncSummary)
    signal.addEventListener('abort', () => listeners.delete(syncSummary), { once: true })

    async function change(message, work) {
      if (busy) return
      busy = true
      for (const el of [add, submit, url, ref, dir, source, refresh, remove]) el.disabled = true
      renderList()
      notice(message)
      try {
        await work()
      } catch (error) {
        if (!signal.aborted) notice(error.message, true)
      } finally {
        busy = false
        for (const el of [add, submit, url, ref, dir, source, refresh, remove]) el.disabled = false
        syncSummary()
      }
    }

    function addRepo(event) {
      event.preventDefault()
      return change('正在验证仓库…', async () => {
        const result = await apiRequest(base, {
          method: 'POST', signal, body: { url: url.value.trim(), ref: ref.value.trim(), dir: dir.value.trim() },
        })
        if (signal.aborted) return
        selected = result.repository.id
        catalogs.set(selected, { revision: result.revision, result })
        await refreshUpdates()
        form.reset()
        form.hidden = true
        add.setAttribute('aria-expanded', 'false')
        search.value = ''
        notice('')
      })
    }

    async function removeRepo() {
      const id = source.value
      if (!await confirmModal(source, {
        title: '移除市场仓库', action: '确认移除', danger: true,
        message: `确定移除「${source.selectedOptions[0].textContent}」吗？已安装的插件将保留。`,
      })) return
      return change('正在移除…', async () => {
        await apiRequest(base + '/' + id, { method: 'DELETE', signal })
        if (signal.aborted) return
        selected = 'flowx'
        await refreshUpdates()
        search.value = ''
        notice('')
      })
    }

    async function install(items, all = false) {
      if (!items.length || busy || items.some(item => pending.has(item.name))) return
      const combined = showingUpdates
      const update = !!items[0].updateFrom
      const groups = new Map()
      for (const item of items) {
        const { repository, revision, source } = combined ? item : catalog
        if (!groups.has(repository.id)) {
          groups.set(repository.id, { market: { repository, revision, source }, choices: [], approved: [] })
        }
        groups.get(repository.id).choices.push({ name: item.name, updateFrom: item.updateFrom })
        pending.set(item.name, source === 'local' ? '读取中' : '下载中')
        messages.delete(item.name)
      }
      const first = groups.values().next().value
      const failures = []
      const post = (market, action, data) => apiRequest(base + '/' + market.repository.id + '/' + action, {
        method: 'POST', signal, body: { revision: market.revision, ...data },
      })
      function failed(group, choices, error) {
        failures.push(choices.map(item => item.name).join('、') + '：' + error.message)
        for (const { name } of choices) {
          messages.set(name, { repository: group.market.repository.id, error: true, text: error.message })
        }
      }
      async function batch(group, action, choices) {
        try {
          const response = await post(group.market, action, { items: choices })
          if (action === 'preview') {
            // Pin the revision actually reviewed, independent of later list changes.
            const { revision, source } = response
            if (revision !== group.market.revision) void refreshUpdates()
            group.market = { ...group.market, revision, source }
          }
          for (const row of response.results) if (row.error) failed(group, [row], row.error)
          return response.results.filter(row => !row.error)
        } catch (error) {
          if (signal.aborted) throw error
          failed(group, choices, error)
          return []
        }
      }
      notice('')
      renderList()
      try {
        const previews = []
        for (const group of groups.values()) {
          const rows = await batch(group, 'preview', group.choices)
          if (signal.aborted) return
          for (const row of rows) {
            previews.push(combined ? { ...row, origin: origin(group.market) } : row)
            group.approved.push({ name: row.plugin.name, updateFrom: row.currentVersion, fingerprint: row.fingerprint })
            pending.set(row.plugin.name, '待批准')
          }
        }
        if (!previews.length) {
          if (all) notice(failures.join('；'), true)
          await refreshUpdates()
          return
        }
        renderList()
        const approved = await approveInstall(list, combined ? null : origin(first.market), previews, failures)
        if (!approved || signal.aborted) return
        for (const { plugin } of previews) pending.set(plugin.name, update ? '更新中' : '安装中')
        renderList()
        const done = []
        for (const group of groups.values()) {
          if (!group.approved.length) continue
          if (update) done.push(...await batch(group, 'update', group.approved))
          else done.push(await post(group.market, 'install', group.approved[0]))
          if (signal.aborted) return
        }
        if (done.length) await refreshPlugins(done, signal)
        if (!signal.aborted) await refreshUpdates()
        if (signal.aborted) return
        if (!all) {
          const result = done[0]
          if (result?.restartRequired) messages.set(result.plugin.name, {
            repository: first.market.repository.id,
            text: result.plugin.enabled ? '重启 Flowx 后生效' : '插件已停用',
          })
          return
        }
        const restart = done.filter(row => row.restartRequired && row.plugin.enabled).map(row => row.plugin.name)
        const disabled = done.filter(row => !row.plugin.enabled).map(row => row.plugin.name)
        notice([
          '已更新 ' + done.length + ' 个插件。',
          restart.length && '重启 Flowx 后生效：' + restart.join('、') + '。',
          disabled.length && '保持停用：' + disabled.join('、') + '。',
          failures.length && '未更新：' + failures.join('；'),
        ].filter(Boolean).join(''), !!failures.length)
      } catch (error) {
        if (signal.aborted) return
        if (all) notice(error.message, true)
        else failed(first, items, error)
        if (error.code === 'MARKET_CHANGED') await refreshUpdates()
      } finally {
        for (const item of items) pending.delete(item.name)
        if (!signal.aborted) renderList()
      }
    }

    switchList(showingUpdates)
    return h('section', { class: 'fx-market' },
      h('style', { text: styles }),
      h('header', { class: 'fx-plugin-heading' }, h('h1', { text: '插件市场' }), add),
      h('p', { text: '仅安装来自可信仓库的插件。插件可能立即运行，并访问本机文件和网络。' }),
      h('div', { class: 'fx-market-tabs' },
        h('div', { role: 'group', 'aria-label': '插件列表' }, browse, available), recheck),
      form, controls,
      info, hint, status, filters, list)
  })
}

const styles = `
.fx-market [hidden] { display: none; }
.fx-market-tabs { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 18px 0 12px; flex-wrap: wrap; }
.fx-market-tabs [role=group] { display: flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--fx-panel-2); }
.fx-market-tabs [aria-pressed] { padding: 6px 13px; border: 0; border-radius: 8px; font-size: 13px; color: var(--fx-muted); background: transparent; }
.fx-market-tabs [aria-pressed=true] { color: var(--fx-ink); background: var(--fx-card); box-shadow: 0 1px 4px var(--fx-shadow); font-weight: 550; }
.fx-market-form { margin-top: 18px; padding: 16px; border: 1px solid var(--fx-border); border-radius: 14px; }
.fx-market .fx-market-source { font-size: 12px; margin: 7px 0 20px; }
.fx-market .fx-plugin-input { color: var(--fx-ink); }
.fx-market-list { margin-top: 15px; }
.fx-market-item { display: flex; gap: 16px; align-items: center; padding: 19px 0; border-top: 1px solid var(--fx-border); }
.fx-market-text { flex: 1; min-width: 0; }
.fx-market-message { margin-top: 6px; font-size: 12px; color: var(--fx-muted); }
.fx-market-message[role=alert] { color: var(--fx-red); }
.fx-market-item button[aria-busy=true] { cursor: progress; opacity: .8; }
.fx-market-spinner {
  width: 14px; height: 14px; border: 2px solid currentColor; border-right-color: transparent;
  border-radius: 50%; animation: fx-market-spin .75s linear infinite;
}
@keyframes fx-market-spin { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: reduce) { .fx-market-spinner { animation: none; } }
.fx-market-new { font-size: 12px; font-weight: 600; color: var(--fx-green); }
.fx-market-text h2 { margin: 0 0 3px; font-size: 16px; }
.fx-market-text p, .fx-market-form p { font-size: 13px; }
.fx-market-icon { width: 56px; height: 56px; flex: none; display: grid; place-items: center; background: var(--fx-panel-2); border-radius: 13px; }
.fx-market-icon img { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; }
@container (max-width: 460px) {
  .fx-market-item { align-items: start; display: grid; grid-template-columns: auto 1fr; gap: 12px; }
  .fx-market-item .fx-plugin-actions { grid-column: 2; justify-self: start; }
}
`
