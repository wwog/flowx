import { confirmModal, remindToEnableWorkflows } from '@flowx/client-modules/modal'
import { approveInstall, summary } from './client.modules/approval.js'
import { css } from './client.modules/style.js'
import { h, apiRequest, workflowImpact } from '@flowx/client-modules/ui'
import { icon } from './client.modules/ui.js'
import { details, status } from './client.modules/details.js'

export const inject = ['slots', 'shell']
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024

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
  const folder = h('input', {
    type: 'file', multiple: true, webkitdirectory: true, hidden: true,
    'data-plugin-folder': '', disabled,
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
          h('span', { class: 'fx-plugin-hint', text: '上传上限 16 MB' })),
        h('div', { class: 'fx-plugin-install-row' },
          h('input', {
            class: 'fx-plugin-input', 'aria-label': '本机插件路径', 'data-plugin-path': '',
            placeholder: '/path/to/plugin-folder', value: state.localPath, disabled,
          }),
          h('button', { class: 'fx-btn', 'data-action': 'install-local-path', text: '从路径安装', disabled })))),
    h('section', { class: 'fx-plugin-install-card' }, icon('git'),
      h('div', { class: 'fx-plugin-install-card-body' },
        h('h2', { text: '从 Git 仓库安装' }),
        h('p', { text: '支持 HTTPS、SSH 和 Git 地址。仓库根目录或唯一的一级子目录需包含 plugin.json。' }),
        h('div', { class: 'fx-plugin-install-row' },
          h('input', {
            class: 'fx-plugin-input', 'aria-label': 'Git 仓库地址', 'data-plugin-git-url': '',
            placeholder: 'https://github.com/you/flowx-plugin', value: state.gitUrl, disabled,
          })),
        h('div', { class: 'fx-plugin-install-row' },
          h('input', {
            class: 'fx-plugin-input', 'aria-label': '分支或标签', 'data-plugin-git-ref': '',
            placeholder: '分支或标签（可选）', value: state.gitRef, disabled,
          }),
          h('button', { class: 'fx-btn fx-btn-primary', 'data-action': 'install-git', text: '安装 Git 仓库', disabled })))),
    h('div', { class: 'fx-plugin-installed-dir' }, '安装目录', h('code', { text: state.installedDir || '—' })),
  ]
}

let view

function selectPlugin(name, marketOpen = false) {
  view.closeSidebar()
  if (name === state.selected && marketOpen === !!view.marketOpen) return
  state.selected = name
  view.marketOpen = marketOpen
  state.notice = null
  view.root.scrollTop = 0
  render()
}

function renderList() {
  const { list, search } = view
  const query = search.value.trim().toLowerCase()
  const results = state.plugins.filter(plugin =>
    [plugin.name, plugin.description].join(' ').toLowerCase().includes(query))
  const group = (system, label) => {
    const plugins = results.filter(plugin => (plugin.source === 'system') === system)
    if (query && !plugins.length) return null
    return h('section', { 'data-plugin-group': system ? 'system' : 'external' },
      h('div', { class: 'fx-side-heading' }, label, h('span', { class: 'fx-side-count', text: plugins.length })),
      plugins.length ? plugins.map(plugin => {
        const [kind, statusText] = status(plugin)
        const source = plugin.source === 'installed' ? '自行安装' : system ? '系统内置' : '外部目录'
        return h('button', {
          class: 'fx-side-row fx-plugin-row', 'data-plugin-name': plugin.name, disabled: !!state.busy,
          'aria-current': plugin.name === state.selected ? 'page' : null,
          title: [plugin.name, source, statusText].join(' · '), onClick: () => selectPlugin(plugin.name),
        }, icon(system ? 'system' : 'box'),
        h('span', { class: 'fx-plugin-name', text: plugin.name }),
        h('span', { class: 'fx-plugin-dot ' + kind, role: 'img', 'aria-label': statusText, title: statusText }))
      }) : h('div', { class: 'fx-plugin-empty', text: '暂无' + label }))
  }
  const scroll = list.scrollTop
  const focused = list.contains(document.activeElement)
  list.replaceChildren()
  if (state.loading && !state.plugins.length) list.append(h('div', { class: 'fx-plugin-empty', text: '正在加载…' }))
  else if (query && !results.length) list.append(h('div', { class: 'fx-plugin-empty', text: '没有匹配的插件' }))
  else list.appendChild(h('div', {}, group(false, '外部插件'), group(true, '系统插件')))
  list.scrollTop = scroll
  if (focused) list.querySelector('[aria-current]')?.focus({ preventScroll: true })
}

function render() {
  if (!view) return
  const { root, install, market, marketOpen, refresh, slots } = view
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
  const content = marketOpen
    ? !state.loading && view.marketplace({
        h, icon, apiRequest, approveInstall, selectPlugin, plugins: state.plugins, signal: view.request.signal,
        refreshPlugins: refreshAfterMarketChange, scrollContainer: root,
      })
    : plugin ? details(plugin, slots.describePlugin?.(plugin.name), refresh.disabled, view.request.signal) : installPage()
  root.replaceChildren(h('div', { class: 'fx-settings-inner' },
    notice && h('div', { class: 'fx-plugin-notice ' + notice.kind, role: 'status', text: notice.message }),
    state.error && h('div', { class: 'fx-plugin-notice error', role: 'alert' }, state.error,
      h('button', { class: 'fx-btn', 'data-action': 'reload-plugins', text: '重试' })),
    content))
}

async function refreshAfterMarketChange(results, signal) {
  // Keep the view (and other approvals) mounted. Apply each result even if
  // refreshing live services fails, and ignore out-of-order list responses.
  const plugins = state.plugins
  for (const { plugin } of results) {
    const index = plugins.findIndex(item => item.name === plugin.name)
    if (index < 0) plugins.push(plugin)
    else plugins[index] = plugin
  }
  renderList()
  const request = apiRequest('/plugins', { signal })
  view.marketRefresh = request
  try {
    const latest = await request
    if (signal.aborted || view.marketRefresh !== request) return
    plugins.splice(0, plugins.length, ...latest.plugins)
    renderList()
  } catch {
    // The install response already populated the sidebar.
  }
}

async function loadPlugins() {
  if (state.loading) {
    render()
    return
  }
  state.loading = true
  state.error = null
  render()
  try {
    const body = await apiRequest('/plugins')
    state.plugins = body.plugins || []
    if (view?.pluginDir) {
      state.selected = state.plugins.find(item => item.source === 'installed' && item.dir === view.pluginDir)?.name
      if (!state.selected) state.notice = { kind: 'info', message: '未找到该目录对应的已安装插件。' }
      view.pluginDir = undefined
    }
    if (!state.plugins.some(item => item.name === state.selected)) state.selected = null
    state.installedDir = body.installedDir || ''
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error)
  } finally {
    state.loading = false
    render()
  }
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const text = String(reader.result || '')
      const comma = text.indexOf(',')
      resolve(comma >= 0 ? text.slice(comma + 1) : text)
    }
    reader.onerror = () => reject(reader.error || new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

async function installed(result) {
  if (view) {
    view.marketOpen = false
    state.selected = result.plugin.name
    view.search.value = ''
    view.root.scrollTop = 0
  }
  state.notice = { kind: 'success', message: installedNotice(result) }
  state.busy = null
  await loadPlugins()
}

async function install(kind, source, prepare) {
  if (state.busy || state.loading) return
  state.notice = null
  state.busy = '正在读取插件信息…'
  render()
  const { root, request: { signal } } = view
  try {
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
    await installed(result)
  } catch (error) {
    if (view?.root === root) state.notice = { kind: 'error', message: '安装失败：' + error.message }
  } finally {
    if (state.busy) {
      state.busy = null
      render()
    }
  }
}

function installFolder(fileList) {
  const files = [...(fileList || [])]
  if (files.length === 0) return
  return install('local', '上传文件夹 · ' + (files[0].webkitRelativePath || files[0].name).split('/')[0], async () => {
    let total = 0
    const payload = []
    for (const file of files) {
      total += file.size
      if (total > MAX_UPLOAD_BYTES) {
        throw new Error('插件文件夹超过 16 MB 上传上限，可改用主机路径或 Git 仓库安装')
      }
      payload.push({
        path: file.webkitRelativePath || file.name,
        contentBase64: await readFileBase64(file),
      })
    }
    return { files: payload }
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

function onInput(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.matches('[data-plugin-path]')) state.localPath = target.value
  else if (target.matches('[data-plugin-git-url]')) state.gitUrl = target.value
  else if (target.matches('[data-plugin-git-ref]')) state.gitRef = target.value
}

async function onChange(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.matches('[data-plugin-folder]')) {
    await installFolder(target.files)
  }
}

async function exportPlugin(name) {
  if (state.busy || state.loading || view.previewing) return
  const pick = view.ctx.get('pickExportDirectory')
  const filename = name + '.flowx-plugin.json'
  const path = '/plugins/' + encodeURIComponent(name) + '/export'
  state.busy = '正在导出 ' + name + '…'
  render()
  const { signal } = view.request
  try {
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
    state.notice = { kind: 'success', message: '已导出到 ' + result.path }
  } catch (error) {
    state.notice = { kind: 'error', message: '导出失败：' + error.message }
  } finally {
    state.busy = null
    render()
  }
}

async function managePlugin(plugin, operation, changed = false) {
  if (!plugin || state.busy || state.loading || view.previewing) return
  const current = view
  const { name, enabled } = plugin
  const installed = plugin.source === 'installed'
  const remove = operation === 'remove-plugin'
  const reload = operation === 'reload-plugin'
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
    if (state.busy || state.loading || !state.plugins.includes(plugin)) return
  }
  state.busy = `正在${action} ${name}…`
  state.notice = null
  render()
  let recheck = false
  try {
    const result = await apiRequest(reload ? '/plugins/reload' : remove ? '/plugins/remove' : '/plugins/enabled', {
      method: 'POST', body: { name, enabled: remove || reload ? undefined : !enabled, confirmation: plan?.fingerprint },
    })
    state.notice = {
      kind: result.restartRequired ? 'info' : 'success',
      message: result.restartRequired ? `${name} 将在重启 flowx 后完成${action}。` : `已${action} ${name}。`,
    }
    if (remove) state.selected = null
    await loadPlugins()
    if (!result.restartRequired) remindToEnableWorkflows(current.root, current.ctx.shell, result, `插件「${name}」已启用。`)
  } catch (error) {
    recheck = error.code === 'PLUGIN_STOP_REQUIRED' && !!plan && view === current && state.plugins.includes(plugin)
    if (!recheck) state.notice = { kind: 'error', message: `${action}失败：${error.message}` }
  } finally {
    state.busy = null
    render()
  }
  if (recheck) return managePlugin(plugin, operation, true)
}

async function onClick(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  const actionEl = target.closest('[data-action]')
  if (!actionEl) return
  const action = actionEl.dataset.action
  if (action === 'export-plugin') {
    await exportPlugin(actionEl.closest('[data-plugin-name]').dataset.pluginName)
  } else if (['toggle-plugin', 'remove-plugin', 'reload-plugin'].includes(action)) {
    const name = actionEl.closest('[data-plugin-name]').dataset.pluginName
    await managePlugin(state.plugins.find((plugin) => plugin.name === name), action)
  } else if (action === 'reload-plugins') await loadPlugins()
  else if (action === 'install-local-path') await installLocalPath()
  else if (action === 'install-git') await installGit()
}

function updateBadge(count) {
  if (!count) return null
  const label = count + ' 个插件可更新'
  return h('span', { class: 'fx-plugin-update-count', role: 'status', 'aria-label': label, title: label, text: count })
}

function createView({ sidebar, closeSidebar, target }, ctx, count) {
  const marketplace = ctx.get('pluginMarketplace')
  const root = h('div', { class: 'fx-plugins-page fx-settings', 'data-plugins-page': '' })
  const market = marketplace && h('button', {
    class: 'fx-side-row', 'data-action': 'show-marketplace', onClick: () => selectPlugin(null, true),
  }, icon('market', 18), '插件市场', updateBadge(count))
  const install = h('button', {
    class: 'fx-side-row', 'data-action': 'show-install', onClick: () => selectPlugin(null),
  }, icon('add', 18), '安装插件')
  const refresh = h('button', {
    class: 'fx-side-row fx-refresh', title: '刷新插件', 'aria-label': '刷新插件',
    'data-action': 'reload-plugins', onClick: loadPlugins,
  }, icon('refresh'))
  const search = h('input', { type: 'search', placeholder: '搜索已安装插件', 'aria-label': '搜索已安装插件', onInput: renderList })
  const list = h('div', { class: 'fx-plugin-list fx-scroll', role: 'group', 'aria-label': '已安装插件' })
  sidebar.append(h('div', { class: 'fx-plugin-sidebar' }, market,
    h('div', { class: 'fx-plugin-toolbar' }, install, refresh),
    h('label', { class: 'fx-plugin-search' }, icon('search'), search), list))
  root.addEventListener('input', onInput)
  root.addEventListener('change', onChange)
  root.addEventListener('click', onClick)
  view = {
    root, install, refresh, search, list, closeSidebar, ctx, slots: ctx.slots, market, marketplace,
    pluginDir: target?.pluginDir, marketOpen: !!market && !target?.pluginDir,
  }
  state.selected = null
  state.notice = null
  void loadPlugins()
  return { node: root, dispose() {
    view.request?.abort()
    view = null
  } }
}

export function apply(ctx) {
  ctx.provide?.('plugins.summary', summary)
  ctx.on('plugins/installed', () => { if (view) void loadPlugins() })
  ctx.effect(() => {
    const style = h('style', { text: css })
    document.head.append(style)
    return () => style.remove()
  })
  const { shell } = ctx
  let count = ctx.get('marketplaceUpdates')?.count ?? 0
  shell.setPageBadge('plugins', updateBadge(count))
  ctx.effect(() => () => shell.setPageBadge('plugins', null))
  ctx.on('marketplace/updates', summary => {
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
