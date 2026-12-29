import { confirmModal, remindToEnableWorkflows } from '@flowx/client-modules/modal'
import { dropdown } from '@flowx/client-modules/dropdown'
import { approveInstall, summary } from './client.modules/approval.js'
import { css } from './client.modules/style.js'
import { h, apiRequest, pluginUpload, pluginUploadLimit, officialPluginIcon, setChildren, workflowImpact } from '@flowx/client-modules/ui'
import { icon } from './client.modules/ui.js'
import { details, installedOwner, policyLabels, status, viewFacts } from './client.modules/details.js'

export const inject = ['slots', 'shell']

const state = {
  loading: false,
  error: null,
  selected: null,
  plugins: [],
  installedDir: '',
  busy: null,
  notice: null,
  localPath: '',
  gitUrl: '',
  gitRef: '',
}

function installedNotice(result) {
  const plugin = result.plugin
  if (result.restartRequired === false) {
    if (plugin.hasHostEntry) return `已安装并热加载 ${plugin.name} v${plugin.version}，无需重启 Flowx。`
    return `已安装 ${plugin.name} v${plugin.version} 到数据目录（${plugin.dir}），并已热加载到当前页面，无需重启 flowx。`
  }
  const suffix = plugin.enabled
    ? '重启 flowx 后生效。'
    : plugin.allowed === false
      ? '请把插件名加入 enabledPlugins 并重启 flowx。'
      : '插件已停用，可在详情中启用。'
  return `已安装 ${plugin.name} v${plugin.version} 到数据目录（${plugin.dir}）。${suffix}`
}

function installPage() {
  const disabled = !!state.busy || state.loading
  const field = (key, attr, label, placeholder) => h('input', {
    class: 'fx-plugin-input', 'aria-label': label, ['data-plugin-' + attr]: '',
    placeholder, value: state[key], disabled, onInput: event => { state[key] = event.target.value },
  })
  const folder = h('input', {
    type: 'file', multiple: true, webkitdirectory: true, hidden: true,
    'data-plugin-folder': '', disabled, onChange: event => installFolder(event.target.files),
  })
  return [
    h('h1', { text: '安装插件' }),
    h('p', { text: '仅安装你信任的插件。声明 hotReload 的主机插件会在测试通过后立即运行，可访问本机文件和网络。其他主机插件需重启 Flowx。' }),
    h('section', { class: 'fx-plugin-install-card' }, icon('folder'),
      h('div', { class: 'fx-plugin-install-card-body' },
        h('h2', { text: '从本地文件夹安装' }),
        h('p', { text: '选择包含 plugin.json 的文件夹，或填写插件在主机上的路径。' }),
        h('div', { class: 'fx-plugin-install-row' }, folder,
          h('button', {
            class: 'fx-btn fx-btn-primary', disabled, text: '选择本地文件夹', onClick: () => folder.click(),
          }),
          h('span', { class: 'fx-plugin-hint', text: '上传上限 32 MiB' })),
        h('div', { class: 'fx-plugin-install-row' },
          field('localPath', 'path', '本机插件路径', '/path/to/plugin-folder'),
          h('button', {
            class: 'fx-btn', 'data-action': 'install-local-path', text: '从路径安装', disabled, onClick: installLocalPath,
          })))),
    h('section', { class: 'fx-plugin-install-card' }, icon('git'),
      h('div', { class: 'fx-plugin-install-card-body' },
        h('h2', { text: '从 Git 仓库安装' }),
        h('p', { text: '支持 HTTPS、SSH 和 Git 地址。仓库根目录或唯一的一级子目录需包含 plugin.json。' }),
        h('div', { class: 'fx-plugin-install-row' },
          field('gitUrl', 'git-url', 'Git 仓库地址', 'https://github.com/you/flowx-plugin')),
        h('div', { class: 'fx-plugin-install-row' },
          field('gitRef', 'git-ref', '分支或标签', '分支或标签（可选）'),
          h('button', {
            class: 'fx-btn fx-btn-primary', 'data-action': 'install-git', text: '安装 Git 仓库', disabled, onClick: installGit,
          })))),
    h('div', { class: 'fx-plugin-installed-dir' }, '安装目录', h('code', { text: state.installedDir || '—' })),
  ]
}

let view
const filters = [['', '全部插件'], ['views', '已注册视图'], ...Object.entries(policyLabels), ['downgraded', '常驻已降级']]
const filterText = { '': '', views: '有视图', pinned: '常驻', default: 'LRU', disposable: '离开释放', downgraded: '已降级' }

function selectPlugin(name, marketOpen = false) {
  view.closeSidebar()
  if (name === state.selected && marketOpen === !!view.marketOpen) return
  state.selected = name
  view.marketOpen = marketOpen
  state.notice = null
  view.root.scrollTop = 0
  render()
}

function rowOwnerUpdater(plugin, row, dot, statusText) {
  let shown, badge
  return summary => {
    const owner = installedOwner(plugin, summary)
    if (shown === owner) return
    shown = owner
    badge?.remove()
    badge = officialPluginIcon(owner)
    if (badge) {
      dot.before(badge)
      row.setAttribute('aria-label', [plugin.name, '官方插件', statusText].join('，'))
    } else row.removeAttribute('aria-label')
  }
}

function renderList() {
  const { list, search, filter, ownerUpdates } = view
  const market = view.ctx.get('marketplaceUpdates')
  ownerUpdates.length = 0
  const query = search.value.trim().toLowerCase()
  const policy = filter.value
  const policies = policy && view.ctx.shell.viewPolicies()
  const results = state.plugins.filter(plugin => {
    if (![plugin.name, plugin.description].join(' ').toLowerCase().includes(query)) return false
    return !policy || policies.get(plugin.name)?.some(item =>
      policy === 'views' || item.cache === policy || (policy === 'downgraded' && item.requested !== item.cache))
  })
  const group = (system, label) => {
    const plugins = results.filter(plugin => (plugin.source === 'system') === system)
    if ((query || policy) && !plugins.length) return null
    return h('section', { 'data-plugin-group': system ? 'system' : 'external' },
      h('div', { class: 'fx-side-heading' }, label, h('span', { class: 'fx-side-count', text: plugins.length })),
      plugins.length ? plugins.map(plugin => {
        const [kind, statusText] = status(plugin)
        const source = plugin.source === 'installed' ? '自行安装' : system ? '系统内置' : '外部目录'
        const dot = h('span', { class: 'fx-plugin-dot ' + kind, role: 'img', 'aria-label': statusText, title: statusText })
        const row = h('button', {
          class: 'fx-side-row fx-plugin-row', 'data-plugin-name': plugin.name, disabled: !!state.busy,
          'aria-current': plugin.name === state.selected ? 'page' : null,
          title: [plugin.name, source, statusText].join(' · '), onClick: () => selectPlugin(plugin.name),
        }, icon(system ? 'system' : 'box'), h('span', { class: 'fx-plugin-name', text: plugin.name }), dot)
        if (plugin.source === 'installed' && plugin.owner !== null) {
          const syncOwner = rowOwnerUpdater(plugin, row, dot, statusText)
          syncOwner(market)
          if (plugin.owner === undefined) ownerUpdates.push(syncOwner)
        }
        return row
      }) : h('div', { class: 'fx-plugin-empty', text: '暂无' + label }))
  }
  const scroll = list.scrollTop
  const focused = list.contains(document.activeElement)
  list.replaceChildren()
  if (state.loading && !state.plugins.length) list.append(h('div', { class: 'fx-plugin-empty', text: '正在加载…' }))
  else if ((query || policy) && !results.length) list.append(h('div', { class: 'fx-plugin-empty', text: '没有匹配的插件' }))
  else list.appendChild(h('div', {}, group(false, '外部插件'), group(true, '系统插件')))
  list.scrollTop = scroll
  if (focused) list.querySelector('[aria-current]')?.focus({ preventScroll: true })
}

function refreshPolicies() {
  if (!view) return
  view.policiesChanged = !view.page.active
  if (view.policiesChanged) return
  if (view.filter.value) renderList()
  const facts = view.root.querySelector('.fx-plugin-views')
  if (facts) setChildren(facts, viewFacts(view.ctx.shell.viewPolicies().get(state.selected)))
}

function render() {
  if (!view) return
  const { root, install, market, marketOpen, refresh } = view
  const plugin = state.plugins.find(item => item.name === state.selected)
  if (!plugin && !marketOpen) install.setAttribute('aria-current', 'page')
  else install.removeAttribute('aria-current')
  if (marketOpen) market.setAttribute('aria-current', 'page')
  else market?.removeAttribute('aria-current')
  if (market) market.disabled = !!state.busy || state.loading
  install.disabled = !!state.busy
  refresh.disabled = state.loading || !!state.busy
  renderList()
  view.request?.abort()
  view.request = new AbortController()
  const notice = state.busy ? { kind: 'info', message: state.busy } : state.notice
  view.marketView = marketOpen && !state.loading ? view.marketplace({
    icon, approveInstall, selectPlugin, plugins: state.plugins, signal: view.request.signal,
    refreshPlugins: loadPlugins, scrollContainer: root, page: view.page,
  }) : null
  const content = marketOpen ? view.marketView?.node
    : plugin ? details(plugin, view.ctx, refresh.disabled, view.request.signal, managePlugin) : installPage()
  root.replaceChildren(h('div', { class: 'fx-settings-inner' },
    notice && h('div', { class: 'fx-plugin-notice ' + notice.kind, role: 'status', text: notice.message }),
    state.error && h('div', { class: 'fx-plugin-notice error', role: 'alert' }, state.error,
      h('button', { class: 'fx-btn', 'data-action': 'reload-plugins', text: '重试', onClick: () => loadPlugins() })),
    content))
}

function refreshPanel() {
  if (view && !state.busy && !state.loading && !view.previewing) void loadPlugins([], view.request.signal)
}

function showInstalled() {
  view.marketOpen = false
  view.search.value = ''
  view.filter.setOptions(filters, '')
  view.root.scrollTop = 0
  state.notice = null
}

async function loadPlugins(results = [], signal) {
  if (!view || signal?.aborted || (signal && state.loading)) return
  const plugins = state.plugins
  if (signal) {
    // Keep the marketplace mounted and successful installs visible even if the read fails.
    for (const { plugin } of results) {
      const index = plugins.findIndex(item => item.name === plugin.name)
      if (index < 0) plugins.push(plugin)
      else plugins[index] = plugin
    }
    if (results.length) renderList()
  } else {
    state.loading = true
    state.error = null
    render()
  }
  view.catalog?.abort()
  const request = view.catalog = new AbortController()
  try {
    const body = await apiRequest('/plugins', { signal: request.signal })
    if (request.signal.aborted || signal?.aborted) return
    state.installedDir = body.installedDir || ''
    if (signal && JSON.stringify(plugins) === JSON.stringify(body.plugins)) return
    const selected = plugins.find(item => item.name === state.selected)
    plugins.splice(0, plugins.length, ...body.plugins)
    if (view.pluginDir) {
      state.selected = plugins.find(item => item.source === 'installed' && item.dir === view.pluginDir)?.name
      if (!state.selected) state.notice = { kind: 'info', message: '未找到该目录对应的已安装插件。' }
      view.pluginDir = undefined
    }
    const current = plugins.find(item => item.name === state.selected)
    if (!current) state.selected = null
    if (signal && JSON.stringify(selected) === JSON.stringify(current)) {
      // The mounted action buttons still refer to the selected plugin.
      if (current) plugins[plugins.indexOf(current)] = selected
      renderList()
      view.marketView?.syncSummary()
      return
    }
  } catch (error) {
    if (signal || request.signal.aborted) return
    state.error = error.message
  }
  state.loading = false
  render()
}

async function operate(action, message, work) {
  if (!view || state.busy || state.loading || view.previewing) return
  const current = view
  state.busy = message
  state.notice = null
  render()
  // Only a committed installation or state change returns a mutation result.
  let result
  try {
    result = await work(current)
  } catch (error) {
    if (view === current) state.notice = { kind: 'error', message: action + '失败：' + error.message }
  }
  if (view !== current) return
  state.busy = null
  if (result) await loadPlugins()
  else render()
  return result
}

function install(kind, source, prepare) {
  return operate('安装', '正在读取插件信息…', async current => {
    const { root, request: { signal } } = current
    const body = await prepare()
    const preview = await apiRequest('/plugins/preview/' + kind, { method: 'POST', body, signal })
    if (signal.aborted) return
    const approved = await approveInstall(root, source, [preview])
    if (!approved || signal.aborted) return
    state.busy = '正在安装到数据目录…'
    render()
    const result = await apiRequest('/plugins/install/' + kind, {
      method: 'POST', body: { ...body, fingerprint: preview.fingerprint }, signal: view.request.signal,
    })
    if (view !== current) return
    showInstalled()
    state.selected = result.plugin.name
    state.notice = { kind: 'success', message: installedNotice(result) }
    return result
  })
}

function installFolder(fileList) {
  const files = [...(fileList || [])]
  if (files.length === 0) return
  return install('local', '上传文件夹 · ' + (files[0].webkitRelativePath || files[0].name).split('/')[0], async () => {
    const hint = '，可改用主机路径或 Git 仓库安装'
    if (files.length > pluginUploadLimit.files) throw new Error(pluginUploadLimit.label + hint)
    const upload = pluginUpload(hint)
    for (const file of files) await upload.add(file.webkitRelativePath || file.name, file)
    return { files: upload.files }
  })
}

function installLocalPath() {
  const path = state.localPath.trim()
  if (path) return install('local', path, () => ({ path }))
  state.notice = { kind: 'error', message: '请填写插件在主机上的文件夹路径。' }
  render()
}

function installGit() {
  const url = state.gitUrl.trim()
  const ref = state.gitRef.trim() || undefined
  if (url) {
    const source = url.replace(/(\w+:\/\/)[^/]*@/, '$1').split(/[?#]/)[0]
    return install('git', [source, ref].filter(Boolean).join(' · '), () => ({ url, ref }))
  }
  state.notice = { kind: 'error', message: '请填写 Git 仓库地址。' }
  render()
}

function exportPlugin(name) {
  return operate('导出', '正在导出 ' + name + '…', async current => {
    const pick = current.ctx.get('pickExportDirectory')
    const filename = name + '.flowx-plugin.json'
    const path = '/plugins/' + encodeURIComponent(name) + '/export'
    const { signal } = current.request
    const choice = pick ? await pick({
      caption: '导出插件', note: filename + ' · 包含插件源码与资源，分享前请检查敏感信息。',
    }) : { download: true }
    if (signal.aborted || !choice) return
    if (choice.download) {
      h('a', { href: '/api' + path, download: filename }).click()
      return
    }
    const result = await apiRequest(path, {
      method: 'POST', body: { directory: choice.directory }, headers: { 'x-flowx-export': '1' },
    })
    if (view === current) state.notice = { kind: 'success', message: '已导出到 ' + result.path }
  })
}

async function managePlugin(plugin, operation, changed = false) {
  if (!plugin || state.busy || state.loading || view.previewing) return
  const current = view
  const { name, enabled } = plugin
  if (operation === 'export') return exportPlugin(name)
  const installed = plugin.source === 'installed'
  const remove = operation === 'remove'
  const reload = operation === 'reload'
  const action = reload ? '重新加载' : remove ? (installed ? '删除' : '移除') : (enabled ? '停用' : '启用')
  let plan
  if (!reload && plugin.hasHostEntry && plugin.active && enabled) {
    const { signal } = view.request
    current.previewing = true
    try {
      plan = await apiRequest('/plugins/preview/stop', { method: 'POST', body: { name, remove }, signal })
      if (signal.aborted) return
    } catch (error) {
      if (!signal.aborted) {
        state.notice = { kind: 'error', message: `无法确认工作流影响范围：${error.message}` }
        render()
      }
      return
    } finally {
      current.previewing = false
    }
  }
  if (remove || plan?.nodes.length || changed) {
    const detail = installed ? `将永久删除安装目录及其内容：${plugin.dir}` : '仅从 flowx 移除，保留外部目录中的文件。'
    const restart = plugin.active && plugin.hasHostEntry && !plugin.hotReloadable && '主机插件将在重启后卸载。'
    const cancel = plan?.runCount && `确认后将取消 ${plan.runCount} 个未结束的任务。`
    if (!await confirmModal(view.root, {
      title: action + '插件', action: '确认' + action, danger: true,
      message: [`确定要${action}插件「${name}」吗？`, remove && detail, restart,
        changed && '影响范围已更新，请重新确认。', cancel].filter(Boolean).join('\n'),
      content: workflowImpact(plan?.workflows, '工作流', '画布和执行历史会保留。恢复插件后需手动开启自动触发。'),
    })) return
    if (view !== current || !state.plugins.includes(plugin)) return
  }
  let recheck = false
  const changedPlugin = await operate(action, `正在${action} ${name}…`, async () => {
    const result = await apiRequest(reload ? '/plugins/reload' : remove ? '/plugins/remove' : '/plugins/enabled', {
      method: 'POST', body: { name, enabled: remove || reload ? undefined : !enabled, confirmation: plan?.fingerprint },
    }).catch(error => {
      if (error.code !== 'PLUGIN_STOP_REQUIRED' || !plan) throw error
      recheck = true
    })
    if (!result || view !== current) return
    state.notice = {
      kind: result.restartRequired ? 'info' : 'success',
      message: result.restartRequired ? `${name} 将在重启 flowx 后完成${action}。` : `已${action} ${name}。`,
    }
    if (remove) state.selected = null
    return result
  })
  if (changedPlugin && view === current && !changedPlugin.restartRequired) {
    remindToEnableWorkflows(current.root, current.ctx.shell, changedPlugin, '插件「' + name + '」已启用。')
  }
  if (recheck && view === current && state.plugins.includes(plugin)) return managePlugin(plugin, operation, true)
}

function updateBadge(count) {
  if (!count) return null
  const label = count + ' 个插件可更新'
  return h('span', { class: 'fx-plugin-update-count', role: 'status', 'aria-label': label, title: label, text: count })
}

function createView({ sidebar, closeSidebar, page }, ctx, count) {
  const marketplace = ctx.get('pluginMarketplace')
  const root = h('div', { class: 'fx-plugins-page fx-settings', 'data-plugins-page': '' })
  const market = h('button', {
    class: 'fx-side-row', 'data-action': 'show-marketplace', onClick: () => selectPlugin(null, true),
  }, icon('market', 18), '插件市场', updateBadge(count))
  const install = h('button', {
    class: 'fx-side-row', 'data-action': 'show-install', onClick: () => selectPlugin(null),
  }, icon('add', 18), '安装插件')
  const refresh = h('button', {
    class: 'fx-side-row fx-refresh', title: '刷新插件', 'aria-label': '刷新插件',
    'data-action': 'reload-plugins', onClick: () => loadPlugins(),
  }, icon('refresh'))
  const search = h('input', { type: 'search', placeholder: '搜索已安装插件', 'aria-label': '搜索已安装插件', onInput: renderList })
  const filter = dropdown({
    label: '视图缓存策略', className: 'fx-plugin-policy', options: filters, onChange: renderList,
    formatValue: value => filterText[value], minMenuWidth: 192,
  })
  filter.prepend(icon('filter'))
  const list = h('div', { class: 'fx-plugin-list fx-scroll', role: 'group', 'aria-label': '已安装插件' })
  sidebar.append(h('div', { class: 'fx-plugin-sidebar' }, marketplace && market,
    h('div', { class: 'fx-plugin-toolbar' }, install, refresh),
    h('div', { class: 'fx-plugin-search' }, h('label', {}, icon('search'), search), filter), list))
  view = {
    root, install, refresh, search, list, closeSidebar, ctx, market, marketplace,
    page, filter, marketOpen: !!marketplace, ownerUpdates: [],
  }
  state.selected = null
  state.notice = null
  function activate({ initial, target }) {
    if (view.policiesChanged) refreshPolicies()
    if (target?.marketplace && view.marketplace) {
      view.pluginDir = undefined
      if (!initial && !view.marketOpen) return selectPlugin(null, true)
    }
    if (initial || target?.pluginDir) {
      view.pluginDir = target?.pluginDir
      if (view.pluginDir) showInstalled()
      void loadPlugins()
    } else {
      view.marketView?.activate()
      refreshPanel()
    }
  }
  return {
    node: root, activate,
    deactivate() { view.marketView?.deactivate() },
    dispose() {
      view.catalog?.abort()
      view.request?.abort()
      state.loading = false
      state.busy = null
      view = null
    },
  }
}

export function apply(ctx) {
  ctx.provide?.('plugins.summary', summary)
  ctx.provide?.('plugins.approveInstall', approveInstall)
  ctx.on('plugins/installed', refreshPanel)
  ctx.on('view-cache-changed', refreshPolicies)
  ctx.effect(() => {
    const style = h('style', { text: css })
    document.head.append(style)
    return () => style.remove()
  })
  const { shell } = ctx
  ctx.on('modules-changed', () => {
    refreshPolicies()
    const marketplace = ctx.get('pluginMarketplace')
    if (!view || view.marketplace === marketplace) return
    view.marketplace = marketplace
    for (const sync of view.ownerUpdates) sync(ctx.get('marketplaceUpdates'))
    if (marketplace) view.install.closest('.fx-plugin-sidebar').prepend(view.market)
    else view.market.remove()
    if (view.marketOpen) {
      view.marketOpen = !!marketplace
      render()
    }
  })
  let count = ctx.get('marketplaceUpdates')?.count ?? 0
  shell.setPageBadge('plugins', updateBadge(count))
  ctx.effect(() => () => shell.setPageBadge('plugins', null))
  ctx.on('marketplace/updates', summary => {
    for (const sync of view?.ownerUpdates ?? []) sync(summary)
    if (summary.count === count) return
    count = summary.count
    shell.setPageBadge('plugins', updateBadge(count))
    if (view?.market) {
      view.market.querySelector('.fx-plugin-update-count')?.remove()
      if (count) view.market.append(updateBadge(count))
    }
  })
  ctx.slots.register('plugins', props => createView(props, ctx, count))
}
