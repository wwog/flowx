import { builtinText } from '@flowx/client-modules/catalog'
import { t } from './client.modules/locale.js'
import { apiRequest, h } from '@flowx/client-modules/ui'
import { submissionPanel } from './client.modules/submissions.js'
import { confirmModal } from '@flowx/client-modules/modal'
import { recommendations } from './client.modules/banner.js'
import { marketGrid, typeLabel, typesOf } from './client.modules/grid.js'
import { styles } from './client.modules/style.js'
import { registerCards } from './client.modules/card.js'

const base = '/marketplace/repositories'

function marketRequest(signal, market, action, data) {
  return apiRequest(base + '/' + market.repository.id + '/' + action, {
    method: 'POST', signal, body: { revision: market.revision, ...data },
  })
}

function listingText(item) {
  if (item.owner?.toLowerCase() !== 'wwog') return item
  return { ...item, title: builtinText(item.title), banner: builtinText(item.banner), description: builtinText(item.description) }
}

function origin({ repository, revision }) {
  return [repository.url, repository.ref, repository.dir, revision.slice(0, 8)]
    .filter(Boolean).join(' · ')
}

export function apply(ctx) {
  let selected
  let showingUpdates = false
  let readingUpdates
  const listeners = new Set()
  const posts = new Set()
  ctx.on('invalidate', key => {
    if (key === 'submissions' || key === 'marketplace') for (const changed of posts) changed(key)
  })
  const lifetime = new AbortController()
  const catalogs = new Map()
  const summary = { count: 0, repositories: {}, plugins: [], failed: [], catalogs: [] }
  ctx.provide('marketplaceUpdates', summary)
  const syncCards = registerCards(ctx, {
    summary, catalogs, cachedCatalog, lifetime: lifetime.signal, refresh: refreshUpdates, post: marketRequest, origin,
  })
  function syncViews() {
    syncCards()
    for (const sync of listeners) sync()
  }

  // Requests belong to the plugin, so remounting a view can reuse a pending read.
  function cachedCatalog({ repository: { id }, revision, imageCount }) {
    if (!revision) return
    const previous = catalogs.get(id)
    if (previous?.revision === revision && previous.imageCount === imageCount) return previous
    const entry = { revision, imageCount, result: previous?.result }
    catalogs.set(id, entry)
    if (entry.result?.revision === revision && entry.result.plugins.filter(item => item.image).length === imageCount) return entry
    apiRequest(base + '/' + id + '/plugins', { signal: lifetime.signal })
      .then(result => { entry.result = result }, error => { entry.error = error.message })
      .finally(() => {
        if (lifetime.signal.aborted || catalogs.get(id) !== entry) return
        if (showingUpdates || selected === id) syncViews()
        else syncCards()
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
      if (!response.ok) throw new Error(t('无法读取更新列表'))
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
      syncCards()
      readingUpdates?.abort()
      ctx.emit('marketplace/updates', { count: 0, repositories: {} })
    }
  })
  ctx.provide('pluginMarketplace', ({
    icon, approveInstall, refreshPlugins, selectPlugin, plugins, signal, scrollContainer, page,
  }) => {
    let catalog
    let featured = []
    const updateListings = new Map()
    let busy = false
    let type = ''
    let exactName
    const grid = marketGrid(icon, scrollContainer, signal)
    const banner = recommendations(grid.logo, searchRecommendation, signal)
    const { list } = grid
    const pending = new Map()
    const messages = new Map()
    const source = h('select', { class: 'fx-plugin-input', 'aria-label': t('市场仓库'), onChange: () => {
      selected = source.value
      resetFilters()
      notice('')
      syncSummary()
    } })
    const refresh = h('button', {
      class: 'fx-market-refresh', 'data-tooltip': '', 'aria-label': t('刷新当前仓库'), 'data-action': 'refresh-market',
      onClick: refreshRepo,
    }, icon('refresh'))
    function refreshRepo() {
      if (!source.value) return refreshUpdates()
      return change('', async () => {
        await apiRequest(base + '/' + source.value + '/refresh', { method: 'POST', signal })
        if (!signal.aborted) await refreshUpdates()
      })
    }
    const remove = h('button', { class: 'fx-btn fx-btn-danger', onClick: removeRepo }, t('移除仓库'))
    const browse = h('button', { type: 'button', onClick: () => switchList(false), text: t('浏览市场') })
    const available = h('button', {
      type: 'button', 'data-action': 'show-updates', onClick: () => switchList(true),
    })
    const recheck = h('button', {
      class: 'fx-btn', 'data-action': 'check-updates', onClick: () => change(t('正在检测所有市场…'), async () => {
        await apiRequest('/marketplace/updates/refresh', { method: 'POST', signal })
        if (signal.aborted) return
        await refreshUpdates()
        notice('')
      }),
    }, icon('refresh'), t('重新检测'))
    const info = h('span', { class: 'fx-market-source' })
    const controls = h('div', { class: 'fx-market-controls' },
      h('div', { class: 'fx-market-repo' }, source, refresh), remove)
    const hint = h('div', { class: 'fx-plugin-notice info', hidden: true })
    const status = h('div', { role: 'status', hidden: true })
    const categories = h('div', { class: 'fx-market-types', role: 'group', 'aria-label': t('插件类型') })
    const search = h('input', {
      type: 'search', placeholder: t('搜索插件'), 'aria-label': t('搜索市场插件'),
      onInput: () => {
        exactName = undefined
        renderList()
      },
    })
    const clearSearch = h('button', {
      type: 'button', class: 'fx-market-clear', 'aria-label': t('清空搜索'), hidden: true,
      onMousedown: event => event.preventDefault(),
      onClick: event => {
        resetFilters()
        renderList()
        if (event.detail === 0) search.focus({ preventScroll: true })
      },
    }, icon('add', 16))

    const updateAll = h('button', {
      class: 'fx-btn fx-btn-primary', 'data-action': 'update-all', onClick: () => install(updates(), true),
    })
    const filters = h('div', { class: 'fx-market-filters', hidden: true },
      categories, h('div', { class: 'fx-plugin-search' }, icon('search'), search, clearSearch))
    const field = (label, placeholder, required = false) => h('input', {
      class: 'fx-plugin-input', 'aria-label': label, placeholder, required, autocomplete: 'off',
    })
    const url = field(t('市场 Git 仓库地址'), 'https://github.com/owner/repo.git', true)
    const ref = field(t('市场分支或标签'), t('分支或标签（可选）'))
    const dir = field(t('市场根目录'), t('市场目录（默认仓库根目录）'))
    const submit = h('button', { class: 'fx-btn fx-btn-primary', type: 'submit' }, t('验证并添加'))
    const form = h('form', { class: 'fx-market-form', hidden: true, onSubmit: addRepo },
      h('strong', { text: t('Git 仓库地址') }),
      h('p', { text: t('支持 HTTPS 和本机 file:// 仓库。市场目录中需有 index.jsonl 文件。') }),
      h('div', { class: 'fx-plugin-install-row' }, url),
      h('div', { class: 'fx-plugin-install-row' }, ref, dir, submit))
    const add = h('button', { class: 'fx-btn fx-market-add', 'aria-label': t('添加仓库'), 'aria-expanded': 'false', onClick: () => {
      form.hidden = !form.hidden
      add.setAttribute('aria-expanded', String(!form.hidden))
      if (!form.hidden) url.focus()
    } }, icon('add'), h('span', { text: t('添加仓库') }))

    function notice(message, error = false) {
      status.hidden = !message
      status.className = 'fx-plugin-notice ' + (error ? 'error' : 'info')
      status.textContent = message || ''
    }

    function updates() {
      const items = showingUpdates ? summary.plugins : catalog.plugins.filter(item => item.updateFrom)
      return items.filter(item => !pending.has(item.name))
    }

    const posting = submissionPanel({ signal, scrollContainer, owner: page, desktop: ctx.get('desktop'),
      showMarket(name) {
        selected = 'flowx'
        switchList(false)
        search.value = exactName = name
        renderList()
      },
    })
    const mine = h('button', { type: 'button', text: t('我的投稿'), onClick: () => openPosts() })
    const review = h('button', { type: 'button', 'data-action': 'review-pr', onClick: () => openPosts(false, true) })
    const tabs = h('div', { role: 'group', 'aria-label': t('插件列表') }, browse, available, mine)
    let readingReviews, reviewTimer, githubConnected = false
    function showCount(count) {
      review.textContent = count > 0 ? t('审核 PR（') + count + '）' : t('审核 PR')
    }
    function hideReview() {
      review.remove()
      if (review.getAttribute('aria-pressed') === 'true') switchList(false)
    }
    async function syncReviews() {
      if (signal.aborted || !page.active || !githubConnected) return
      const request = readingReviews = {}
      try {
        const result = await apiRequest('/marketplace/reviews/summary', {
          cache: 'no-store', signal, headers: { 'x-flowx-apps': '1' },
        })
        if (signal.aborted || readingReviews !== request) return
        if (result.canReview) {
          showCount(result.count)
          if (!review.parentNode) tabs.append(review)
        } else hideReview()
      } catch (error) {
        // Preserve the owner's draft during a transient failure, but revoke the view on auth loss.
        if (!signal.aborted && readingReviews === request && [401, 403].includes(error.status)) hideReview()
      } finally {
        if (!signal.aborted && readingReviews === request) {
          clearTimeout(reviewTimer)
          if (page.active && review.parentNode) reviewTimer = setTimeout(() => {
            if (!document.hidden) void syncReviews()
          }, 60_000)
        }
      }
    }
    function changed(key) {
      if (key === 'submissions') void syncReviews()
      posting.changed(key)
    }
    function visible() {
      if (!document.hidden) void syncReviews()
    }
    posts.add(changed)
    document.addEventListener('visibilitychange', visible)
    signal.addEventListener('abort', () => {
      clearTimeout(reviewTimer)
      posts.delete(changed)
      document.removeEventListener('visibilitychange', visible)
    }, { once: true })
    const upload = h('button', { class: 'fx-btn fx-btn-primary', onClick: () => openPosts(true) }, icon('add'), t('上架插件'))
    function openPosts(start, reviewing = false) {
      if (busy || (reviewing && !review.parentNode)) return
      mine.setAttribute('aria-pressed', String(!reviewing))
      review.setAttribute('aria-pressed', String(reviewing))
      for (const tab of [browse, available]) tab.setAttribute('aria-pressed', 'false')
      controls.hidden = recheck.hidden = add.hidden = form.hidden = true
      if (reviewing) posting.openReviews(showCount, syncReviews)
      else posting.open(start)
    }
    function switchList(show) {
      if (busy || (posting.panel.hidden && show === showingUpdates && browse.hasAttribute('aria-pressed'))) return
      if (!posting.panel.hidden) {
        posting.close()
        scrollContainer.scrollTop = 0
      }
      mine.setAttribute('aria-pressed', 'false')
      review.setAttribute('aria-pressed', 'false')
      showingUpdates = show
      browse.setAttribute('aria-pressed', String(!show))
      available.setAttribute('aria-pressed', String(show))
      controls.hidden = add.hidden = show
      recheck.hidden = !show
      form.hidden = true
      add.setAttribute('aria-expanded', 'false')
      resetFilters()
      notice('')
      syncSummary()
    }

    function searchRecommendation(item, keyboard) {
      // Titles may collide or appear in another listing's description.
      exactName = item.name
      search.value = item.title || item.name
      renderList()
      if (keyboard) search.focus({ preventScroll: true })
    }

    function resetFilters() {
      exactName = undefined
      search.value = ''
      type = ''
    }

    function renderTypes(entries) {
      const labels = new Set(entries.flatMap(typesOf))
      if (!labels.has(type)) type = ''
      const choices = ['', ...labels]
      if (categories.children.length !== choices.length ||
          choices.some((label, i) => categories.children[i].value !== label)) {
        categories.replaceChildren(...choices.map(value => h('button', {
          value, text: value ? typeLabel(value) : t('全部'), onClick: () => {
            type = value
            renderList()
          },
        })))
      }
      for (const button of categories.children) button.setAttribute('aria-pressed', String(button.value === type))
    }

    const searchIndex = new WeakMap()
    function searchText(item) {
      const cached = searchIndex.get(item)
      if (cached?.language === t.language) return cached.text
      const localized = listingText(item)
      const types = typesOf(item)
      const text = [item.title, item.name, item.description, localized.title, localized.description,
        ...types, ...types.map(typeLabel)].join(' ').toLowerCase()
      searchIndex.set(item, { language: t.language, text })
      return text
    }
    function renderList() {
      const scrollTop = scrollContainer.scrollTop
      const entries = showingUpdates ? summary.plugins : catalog?.plugins
      filters.hidden = !entries?.length
      clearSearch.hidden = !search.value
      available.textContent = t('可更新（') + summary.count + '）'
      browse.disabled = available.disabled = busy
      recheck.disabled = busy || summary.checking
      if (showingUpdates) {
        info.textContent = summary.unavailable ? t('无法读取更新列表，请重新检测。')
          : summary.checking ? t('正在检测所有市场…')
          : t('汇总所有市场，每个插件只显示最高版本。') +
            (summary.failed.length ? t('有 ') + summary.failed.length + t(' 个市场刷新失败，列表可能不是最新的。') : '')
      }
      const total = entries ? updates().length : 0
      const locked = busy || (showingUpdates && (summary.checking || summary.unavailable))
      updateAll.hidden = !total
      updateAll.disabled = locked || !total
      updateAll.textContent = t('一键更新全部（') + total + '）'
      if (entries) renderTypes(entries)
      const query = search.value.trim().toLowerCase()
      const results = !type && !query && !exactName ? entries || [] : (entries || []).filter(item =>
        (!type || typesOf(item).includes(type)) &&
        (exactName ? item.name === exactName :
          !query || searchText(item).includes(query)))
      banner.reset(!showingUpdates && !query && !type ? featured : [])
      const rows = []
      if (entries && !results.length && (!showingUpdates || !locked)) {
        rows.push(h('p', { text: query ? t('没有匹配的插件') : showingUpdates ? t('暂无可更新的插件') : t('仓库中还没有插件') }))
      }
      const installed = new Map(plugins.map(plugin => [plugin.name, plugin]))
      for (const item of results) {
        const current = installed.get(item.name)
        const phase = pending.get(item.name)
        const message = messages.get(item.name)
        const market = showingUpdates ? item : catalog
        const viewDetails = current && !item.updateFrom
        const action = viewDetails ? t('查看详情') : item.platformError ? t('不支持当前主机') : item.updateFrom ? t('更新') : t('安装')
        const listing = showingUpdates ? updateListings.get(item.repository.id + '/' + item.name) : item
        rows.push(grid.update(listingText(item), {
          image: listing?.image, owner: listing?.owner,
          current: current?.source, phase, message: message?.repository === market.repository.id ? message : undefined,
          source: showingUpdates && origin(item), action, disabled: locked || !!phase,
          activate: viewDetails ? () => selectPlugin(item.name) : item.platformError ? null : () => install([item]),
        }))
      }
      grid.commit(rows, entries)
      scrollContainer.scrollTop = scrollTop
    }

    function catalogHint(current, entry) {
      if (entry?.error) return entry.error
      if (summary.unavailable || (summary.failed.includes(selected) && !current?.checking)) {
        return catalog ? t('刷新失败，当前显示上次保存的插件列表。') : t('无法读取市场索引，请刷新重试。')
      }
      if (current?.checking && !current.revision) return t('正在读取市场索引…')
      return ''
    }

    function syncSummary() {
      if (busy || signal.aborted) return
      if (githubConnected !== !!summary.githubConnected) {
        githubConnected = !!summary.githubConnected
        if (githubConnected) void syncReviews()
        else {
          readingReviews = undefined
          clearTimeout(reviewTimer)
          hideReview()
        }
      }
      hint.hidden = true
      info.hidden = !showingUpdates
      if (showingUpdates) {
        // The badge summary omits thumbnails and owners. Use only the matching revision.
        updateListings.clear()
        const repos = new Set(summary.plugins.map(item => item.repository.id))
        for (const item of summary.catalogs) {
          if (!repos.has(item.repository.id)) continue
          const result = cachedCatalog(item)?.result
          if (result?.revision !== item.revision) continue
          for (const plugin of result.plugins) {
            updateListings.set(item.repository.id + '/' + plugin.name, plugin)
          }
        }
        return renderList()
      }
      const current = summary.catalogs.find(item => item.repository.id === selected)
        || summary.catalogs.find(item => summary.repositories[item.repository.id]) || summary.catalogs[0]
      selected = current?.repository.id
      source.replaceChildren(...summary.catalogs.map(({ repository: repo }) => {
        const name = repo.id === 'flowx' ? t('Flowx 默认市场') : [repo.url, repo.ref, repo.dir].filter(Boolean).join(' · ')
        const count = summary.repositories[repo.id]
        return h('option', { value: repo.id, selected: repo.id === selected, text: count ? name + '（' + count + t(' 个可更新）') : name })
      }))
      remove.hidden = !selected || selected === 'flowx'
      refresh.disabled = !!current?.checking
      refresh.setAttribute('aria-busy', String(!!current?.checking))
      const entry = current && cachedCatalog(current)
      catalog = entry?.result
      featured = catalog?.plugins.filter(item => item.banner && !item.platformError).slice(0, 3).map(listingText) || []
      if (catalog && catalog.revision === current.revision) {
        // Version comparisons change independently of the repository revision.
        catalog = { ...catalog, plugins: catalog.plugins.map(item => ({
          ...item, updateFrom: Object.hasOwn(current.updateFrom, item.name) ? current.updateFrom[item.name] : undefined,
        })) }
      }
      const repo = current?.repository
      info.textContent = repo ? [repo.url, repo.ref, repo.dir, catalog && catalog.revision.slice(0, 8)]
        .filter(Boolean).join(' · ') : ''
      source.dataset.tooltip = info.textContent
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
      return change(t('正在验证仓库…'), async () => {
        const result = await apiRequest(base, {
          method: 'POST', signal, body: { url: url.value.trim(), ref: ref.value.trim(), dir: dir.value.trim() },
        })
        if (signal.aborted) return
        selected = result.repository.id
        catalogs.set(selected, { revision: result.revision, imageCount: result.plugins.filter(item => item.image).length, result })
        await refreshUpdates()
        form.reset()
        form.hidden = true
        add.setAttribute('aria-expanded', 'false')
        resetFilters()
        notice('')
      })
    }

    async function removeRepo() {
      const id = source.value
      if (!await confirmModal(source, {
        title: t('移除市场仓库'), action: t('确认移除'), danger: true,
        message: t('确定移除「{name}」吗？已安装的插件将保留。', { name: source.selectedOptions[0].textContent }),
      })) return
      return change(t('正在移除…'), async () => {
        await apiRequest(base + '/' + id, { method: 'DELETE', signal })
        if (signal.aborted) return
        selected = 'flowx'
        await refreshUpdates()
        resetFilters()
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
        pending.set(item.name, t('下载中'))
        messages.delete(item.name)
      }
      const first = groups.values().next().value
      const failures = []
      const post = (market, action, data) => marketRequest(signal, market, action, data)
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
            pending.set(row.plugin.name, t('待批准'))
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
        for (const { plugin } of previews) pending.set(plugin.name, update ? t('更新中') : t('安装中'))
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
            text: result.plugin.enabled ? t('重启 Flowx 后生效') : t('插件已停用'),
          })
          return
        }
        const restart = done.filter(row => row.restartRequired && row.plugin.enabled).map(row => row.plugin.name)
        const disabled = done.filter(row => !row.plugin.enabled).map(row => row.plugin.name)
        notice([
          t('已更新 ') + done.length + t(' 个插件。'),
          restart.length && t('重启 Flowx 后生效：') + restart.join('、') + '。',
          disabled.length && t('保持停用：') + disabled.join('、') + '。',
          failures.length && t('未更新：') + failures.join('；'),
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

    switchList(false)
    const node = h('section', { class: 'fx-market' },
      h('style', { text: styles }),
      h('header', { class: 'fx-plugin-heading' }, h('h1', { text: t('插件市场') }),
        h('div', { class: 'fx-plugin-actions' }, updateAll, add, upload)),
      form,
      h('div', { class: 'fx-market-tabs' },
        tabs, controls, recheck),
      info, hint, status, filters, banner.root, list, posting.panel)
    return {
      node, syncSummary,
      translate() {
        node.querySelector('h1').textContent = t('插件市场')
        add.querySelector('span').textContent = t('添加仓库')
        add.setAttribute('aria-label', t('添加仓库'))
        upload.lastChild.data = t('上架插件')
        browse.textContent = t('浏览市场')
        mine.textContent = t('我的投稿')
        tabs.setAttribute('aria-label', t('插件列表'))
        source.setAttribute('aria-label', t('市场仓库'))
        remove.textContent = t('移除仓库')
        refresh.setAttribute('aria-label', t('刷新当前仓库'))
        recheck.lastChild.data = t('重新检测')
        categories.setAttribute('aria-label', t('插件类型'))
        categories.replaceChildren()
        search.placeholder = t('搜索插件')
        search.setAttribute('aria-label', t('搜索市场插件'))
        clearSearch.setAttribute('aria-label', t('清空搜索'))
        submit.textContent = t('验证并添加')
        form.querySelector('strong').textContent = t('Git 仓库地址')
        form.querySelector('p').textContent = t('支持 HTTPS 和本机 file:// 仓库。市场目录中需有 index.jsonl 文件。')
        url.setAttribute('aria-label', t('市场 Git 仓库地址'))
        ref.setAttribute('aria-label', t('市场分支或标签'))
        ref.placeholder = t('分支或标签（可选）')
        dir.setAttribute('aria-label', t('市场根目录'))
        dir.placeholder = t('市场目录（默认仓库根目录）')
        syncSummary()
      },
      activate() { void syncReviews(); posting.activate() },
      deactivate() { clearTimeout(reviewTimer); posting.deactivate(); grid.close() },
    }
  })
}
