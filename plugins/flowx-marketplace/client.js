import { confirmModal } from '@flowx/client-modules/modal'

const base = '/marketplace/repositories'
const versionLabel = version => version.startsWith('v') ? version : 'v' + version

function origin({ repository, source, revision }) {
  if (source === 'local') return 'Flowx 本地示例'
  return [repository.url, repository.ref, repository.dir, revision.slice(0, 8)].filter(Boolean).join(' · ')
}

export function apply(ctx) {
  let selected
  let showingUpdates = false
  let readingUpdates
  const listeners = new Set()
  const summary = { count: 0, repositories: {}, plugins: [], failed: [] }
  ctx.provide('marketplaceUpdates', summary)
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
      ctx.emit('marketplace/updates', summary)
    } catch {
      if (signal.aborted) return
      summary.unavailable = true
    }
    for (const sync of listeners) sync()
  }
  ctx.on('invalidate', refreshUpdates)
  ctx.effect(() => {
    void refreshUpdates()
    return () => {
      readingUpdates?.abort()
      ctx.emit('marketplace/updates', { count: 0, repositories: {} })
    }
  })
  ctx.provide('pluginMarketplace', ({ h, icon, apiRequest, approveInstall, installed, updated, selectPlugin, plugins, signal }) => {
    let repos = []
    let catalog
    let reading
    let busy = false
    const source = h('select', { class: 'fx-plugin-input', 'aria-label': '市场仓库', onChange: () => load(source.value) })
    const refresh = h('button', { class: 'fx-btn', onClick: () => load(source.value) }, icon('refresh'), '刷新')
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
    const status = h('div', { role: 'status', hidden: true })
    const list = h('div', { class: 'fx-market-list' })
    const search = h('input', {
      type: 'search', class: 'fx-plugin-input', placeholder: '搜索名称或简介', 'aria-label': '搜索市场插件', onInput: renderList,
    })
    const count = h('span', { class: 'fx-plugin-hint' })
    const updateAll = h('button', {
      class: 'fx-btn fx-btn-primary', 'data-action': 'update-all', onClick: () => install(updates()),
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
      return showingUpdates ? summary.plugins : catalog.plugins.filter(item => item.updateFrom)
    }

    function switchList(show) {
      if (busy) return
      showingUpdates = show
      reading?.abort()
      browse.setAttribute('aria-pressed', String(!show))
      available.setAttribute('aria-pressed', String(show))
      controls.hidden = add.hidden = show
      recheck.hidden = !show
      form.hidden = true
      add.setAttribute('aria-expanded', 'false')
      search.value = ''
      notice('')
      catalog = undefined
      renderList()
      if (show) void refreshUpdates()
      else void load(selected)
    }

    function renderList() {
      const entries = showingUpdates ? summary.plugins : catalog?.plugins
      filters.hidden = !entries?.length
      list.replaceChildren()
      available.textContent = '可更新（' + summary.count + '）'
      browse.disabled = available.disabled = busy
      recheck.disabled = busy || summary.checking
      if (showingUpdates) {
        info.textContent = summary.unavailable ? '无法读取更新列表，请重新检测。'
          : summary.checking ? '正在检测所有市场…'
          : '汇总所有市场，每个插件只显示最高版本。' +
            (summary.failed.length ? '有 ' + summary.failed.length + ' 个市场读取失败，未计入本次结果。' : '')
      }
      if (!entries) return
      const total = updates().length
      const locked = busy || (showingUpdates && (summary.checking || summary.unavailable))
      updateAll.hidden = !total
      updateAll.disabled = locked
      updateAll.textContent = '一键更新全部（' + total + '）'
      const query = search.value.trim().toLowerCase()
      const results = entries.filter(item =>
        [item.title, item.name, item.description].join(' ').toLowerCase().includes(query))
      count.textContent = results.length + ' 个插件'
      if (!results.length && (!showingUpdates || !locked)) {
        list.append(h('p', { text: query ? '没有匹配的插件' : showingUpdates ? '暂无可更新的插件' : '仓库中还没有插件' }))
      }
      for (const item of results) {
        const current = plugins.find(plugin => plugin.name === item.name)
        const version = item.updateFrom ? '可更新 · ' + versionLabel(item.updateFrom) + ' → ' + versionLabel(item.version)
          : item.version && versionLabel(item.version)
        const logo = h('div', { class: 'fx-market-icon' }, icon('box', 24))
        if (item.image) logo.replaceChildren(h('img', {
          alt: '', referrerpolicy: 'no-referrer', loading: 'lazy', onError: () => logo.replaceChildren(icon('box', 24)),
          src: item.image,
        }))
        list.append(h('article', { class: 'fx-market-item' }, logo,
          h('div', { class: 'fx-market-text' },
            h('h2', { text: item.title || item.name }),
            h('div', { class: item.updateFrom ? 'fx-market-new' : 'fx-plugin-hint',
              text: [item.title && item.name, version].filter(Boolean).join(' · ') }),
            h('p', { text: item.description }),
            showingUpdates && h('div', { class: 'fx-plugin-hint', text: '来源 · ' + origin(item) })),
          h('div', { class: 'fx-plugin-actions' },
            item.updateFrom && h('button', {
              class: 'fx-btn fx-btn-primary', disabled: locked, onClick: () => install([item]), text: '更新',
            }),
            current ? h('button', { class: 'fx-btn', disabled: busy, onClick: () => selectPlugin(item.name) },
              current.source === 'installed' ? '已安装 · 查看' : '查看已有插件')
              : !item.updateFrom && h('button', { class: 'fx-btn fx-btn-primary', disabled: busy, onClick: () => install([item]) },
                catalog.source === 'local' ? '安装本地示例' : '下载并安装'))))
      }
    }

    function syncSummary() {
      available.textContent = '可更新（' + summary.count + '）'
      if (showingUpdates) renderList()
      for (const [i, item] of repos.entries()) {
        const name = item.id === 'flowx' ? 'Flowx 默认市场' : [item.url, item.ref, item.dir].filter(Boolean).join(' · ')
        const count = summary.repositories[item.id]
        source.options[i].textContent = count ? name + '（' + count + ' 个可更新）' : name
      }
    }
    listeners.add(syncSummary)
    signal.addEventListener('abort', () => listeners.delete(syncSummary), { once: true })

    function showRepo(id, result) {
      selected = id
      catalog = result
      const repo = repos.find(item => item.id === id)
      source.replaceChildren(...repos.map(item => h('option', { value: item.id, selected: item.id === id })))
      syncSummary()
      remove.hidden = id === 'flowx'
      info.textContent = [repo.url, repo.ref, repo.dir, result && result.source !== 'local' && result.revision.slice(0, 8)].filter(Boolean).join(' · ')
      notice(result?.source === 'local' ? '远端市场暂不可用或尚未发布全部插件，当前显示源码中的本地示例。'
        : result?.source === 'local-index' ? '正在使用随附的市场索引，插件将从上方 Git 仓库下载。' : '')
      search.value = ''
      renderList()
    }

    async function load(id) {
      reading?.abort()
      reading = new AbortController()
      const request = AbortSignal.any([signal, reading.signal])
      try {
        if (!repos.length) {
          const response = await apiRequest(base, { signal: request })
          if (request.aborted) return
          repos = response.repositories
        }
        if (!repos.some(item => item.id === id)) {
          id = (repos.find(item => summary.repositories[item.id]) || repos[0]).id
        }
        showRepo(id)
        notice('正在读取市场索引…')
        const result = await apiRequest(base + '/' + id + '/plugins', { signal: request })
        if (!request.aborted) showRepo(id, result)
      } catch (error) {
        if (!request.aborted) notice(error.message, true)
      }
    }

    async function change(message, work) {
      if (busy) return
      busy = true
      reading?.abort()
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
        renderList()
      }
    }

    function addRepo(event) {
      event.preventDefault()
      return change('正在验证仓库…', async () => {
        const result = await apiRequest(base, {
          method: 'POST', signal, body: { url: url.value.trim(), ref: ref.value.trim(), dir: dir.value.trim() },
        })
        if (signal.aborted) return
        repos.push(result.repository)
        form.reset()
        form.hidden = true
        add.setAttribute('aria-expanded', 'false')
        showRepo(result.repository.id, result)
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
        repos = repos.filter(item => item.id !== id)
        void load(repos[0].id)
      })
    }

    function install(items) {
      if (!items.length || busy) return
      const combined = showingUpdates
      const update = !!items[0].updateFrom
      // Freeze the chosen sources before preview. Live changes must not retarget an approval.
      const groups = new Map()
      for (const item of items) {
        const market = combined ? item : catalog
        const id = market.repository.id
        if (!groups.has(id)) groups.set(id, { market, choices: [], approved: [] })
        groups.get(id).choices.push({ name: item.name, updateFrom: item.updateFrom })
      }
      const post = (market, action, data) => apiRequest(base + '/' + market.repository.id + '/' + action, {
        method: 'POST', signal, body: { revision: market.revision, ...data },
      })
      return change('正在读取插件信息…', async () => {
        const failures = []
        async function batch(group, action, choices) {
          try {
            const { results } = await post(group.market, action, { items: choices })
            for (const row of results) if (row.error) failures.push(row.name + '：' + row.error.message)
            return results.filter(row => !row.error)
          } catch (error) {
            if (signal.aborted) throw error
            failures.push(choices.map(item => item.name).join('、') + '：' + error.message)
            return []
          }
        }
        const previews = []
        for (const group of groups.values()) {
          const rows = await batch(group, 'preview', group.choices)
          if (signal.aborted) return
          for (const row of rows) {
            previews.push(combined ? { ...row, origin: origin(group.market) } : row)
            group.approved.push({ name: row.plugin.name, updateFrom: row.currentVersion, fingerprint: row.fingerprint })
          }
        }
        if (!previews.length) return notice(failures.join('；'), true)
        notice('等待审批…')
        const approved = await approveInstall(list, combined ? null : origin(catalog), previews, failures)
        if (!approved || signal.aborted) return notice('')
        if (!update) {
          notice('正在安装 ' + items[0].name + '…')
          const result = await post(catalog, 'install', { name: items[0].name, fingerprint: previews[0].fingerprint })
          if (!signal.aborted) await installed(result)
          return
        }
        notice('正在更新 ' + previews.length + ' 个插件…')
        const done = []
        for (const group of groups.values()) {
          if (!group.approved.length) continue
          done.push(...await batch(group, 'update', group.approved))
          if (signal.aborted) return
        }
        if (!combined) {
          const names = new Set(done.map(row => row.plugin.name))
          for (const item of items) if (names.has(item.name)) delete item.updateFrom
        }
        if (done.length) await updated(done, signal)
        if (combined && !signal.aborted) await refreshUpdates()
        if (signal.aborted) return
        const restart = done.filter(row => row.restartRequired && row.plugin.enabled).map(row => row.plugin.name)
        const disabled = done.filter(row => !row.plugin.enabled).map(row => row.plugin.name)
        notice([
          '已更新 ' + done.length + ' 个插件。',
          restart.length && '重启 Flowx 后生效：' + restart.join('、') + '。',
          disabled.length && '保持停用：' + disabled.join('、') + '。',
          failures.length && '未更新：' + failures.join('；'),
        ].filter(Boolean).join(''), !!failures.length)
      })
    }

    switchList(showingUpdates)
    return h('section', { class: 'fx-market' },
      h('style', { text: styles }),
      h('header', { class: 'fx-plugin-heading' }, h('h1', { text: '插件市场' }), add),
      h('p', { text: '仅安装来自可信仓库的插件。插件可能立即运行，并访问本机文件和网络。' }),
      h('div', { class: 'fx-market-tabs' },
        h('div', { role: 'group', 'aria-label': '插件列表' }, browse, available), recheck),
      form, controls,
      info, status, filters, list)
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
