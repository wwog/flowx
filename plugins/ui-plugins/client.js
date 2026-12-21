export const inject = ['slots', 'shell']

const STYLE_ID = 'flowx-plugins-style'
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024

const CSS = `
.fx-plugins-page {
  height: 100%; width: 100%; overflow: auto; padding: 28px 30px 60px;
  color: var(--fx-ink, #eceef4);
  background:
    radial-gradient(ellipse at 78% 4%, rgba(96, 72, 30, 0.14), transparent 42%),
    radial-gradient(ellipse at 16% 22%, rgba(72, 82, 124, 0.12), transparent 48%),
    var(--fx-bg, #0a0b0e);
}
.fx-plugin-page-inner { max-width: 1320px; margin: 0 auto; display: flex; flex-direction: column; gap: 22px; }
.fx-plugin-hero { display: flex; align-items: flex-start; gap: 18px; justify-content: space-between; flex-wrap: wrap; }
.fx-plugin-eyebrow { font-family: var(--fx-mono, monospace); font-size: 10px; letter-spacing: .18em; color: #8f7b55; margin-bottom: 5px; }
.fx-plugin-hero h1 { margin: 0; font-size: 25px; line-height: 1.15; letter-spacing: .01em; color: #f2f4f9; }
.fx-plugin-hero p { margin: 9px 0 0; max-width: 760px; color: #8f95a6; font-size: 12px; line-height: 1.7; }
.fx-plugin-hero-actions { display: flex; align-items: center; gap: 10px; padding-top: 4px; }
.fx-plugin-count { font-family: var(--fx-mono, monospace); font-size: 10.5px; color: #7e8495; white-space: nowrap; }
.fx-plugin-notice { position: sticky; top: 0; z-index: 1; display: flex; align-items: flex-start; gap: 8px; padding: 11px 13px; border: 1px solid #2d4e3d; border-radius: 10px; background: #142119; color: #a9e1c1; font-size: 11.5px; line-height: 1.55; }
.fx-plugin-notice.error { border-color: #6a3636; background: #251618; color: #ffc0c0; }
.fx-plugin-notice.info { border-color: #36415f; background: #141a28; color: #b8c9f1; }
.fx-plugin-busy { display: inline-flex; align-items: center; gap: 8px; font-size: 11.5px; color: #d7bd83; }
.fx-plugin-spinner { width: 11px; height: 11px; border-radius: 50%; border: 2px solid rgba(245, 166, 35, 0.25); border-top-color: #f5a623; animation: fx-plugin-spin .7s linear infinite; }
@keyframes fx-plugin-spin { to { transform: rotate(360deg); } }
.fx-plugin-install-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.fx-plugin-install-card { display: flex; align-items: flex-start; gap: 14px; padding: 18px; border: 1px solid #292c36; border-radius: 15px; background: linear-gradient(180deg, #171920 0%, #13151a 100%); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18); }
.fx-plugin-install-icon { width: 38px; height: 38px; flex: 0 0 38px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid #3a3d49; border-radius: 11px; background: #1d1f27; color: #e9ad46; font-size: 19px; }
.fx-plugin-install-card h2 { margin: 0 0 4px; font-size: 13px; color: #e9ecf4; }
.fx-plugin-install-card p { margin: 0 0 12px; color: #7e8495; font-size: 11px; line-height: 1.6; }
.fx-plugin-install-card-body { flex: 1; min-width: 0; }
.fx-plugin-install-row { display: flex; align-items: center; gap: 7px; margin-top: 7px; min-width: 0; flex-wrap: wrap; }
.fx-plugin-input { flex: 1; min-width: 130px; height: 34px; padding: 0 10px; border: 1px solid #2b2f3a; border-radius: 8px; background: #0d0e12; color: #dfe3ed; font-size: 11.5px; outline: none; }
.fx-plugin-input:focus { border-color: #555b70; }
.fx-plugin-ref { flex: 0 1 170px; }
.fx-plugin-pick { cursor: pointer; }
.fx-plugin-pick.disabled { opacity: .45; pointer-events: none; }
.fx-plugin-hint { color: #666d7e; font-size: 10px; line-height: 1.5; }
.fx-plugin-busy-row { margin-top: 2px; }
.fx-plugin-section { display: flex; flex-direction: column; gap: 10px; }
.fx-plugin-section-head { display: flex; align-items: baseline; gap: 8px; margin-top: 4px; }
.fx-plugin-section-head h2 { margin: 0; font-size: 13px; color: #dfe3ed; letter-spacing: .01em; }
.fx-plugin-section-head span { font-family: var(--fx-mono, monospace); font-size: 10.5px; color: #666d7e; }
.fx-plugin-installed-dir { font-family: var(--fx-mono, monospace); font-size: 10px; color: #707788; word-break: break-all; }
.fx-plugin-installed-dir code { color: #a4aabb; }
.fx-plugin-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 10px; }
.fx-plugin-card { display: flex; flex-direction: column; gap: 8px; padding: 13px 14px; border: 1px solid #272a34; border-radius: 12px; background: #15171c; min-width: 0; }
.fx-plugin-card-head { display: flex; align-items: center; gap: 9px; min-width: 0; }
.fx-plugin-avatar { width: 30px; height: 30px; flex: 0 0 30px; display: inline-flex; align-items: center; justify-content: center; border-radius: 9px; background: linear-gradient(135deg, #2a2d39, #1a1c24); border: 1px solid #393d4b; color: #e2b25e; font-family: var(--fx-mono, monospace); font-size: 12px; font-weight: 700; }
.fx-plugin-title-wrap { flex: 1; min-width: 0; }
.fx-plugin-name { color: #eceff6; font-size: 12.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-plugin-version { margin-top: 2px; color: #747b8d; font-family: var(--fx-mono, monospace); font-size: 9.5px; }
.fx-plugin-status { flex: 0 0 auto; padding: 2px 7px; border-radius: 999px; font-size: 9.5px; font-weight: 600; white-space: nowrap; }
.fx-plugin-status.running { background: rgba(85, 201, 139, 0.12); color: #7fdba6; }
.fx-plugin-status.pending { background: rgba(245, 166, 35, 0.13); color: #f3bd61; }
.fx-plugin-status.disabled { background: rgba(140, 144, 156, 0.12); color: #9ba1b1; }
.fx-plugin-description { margin: 0; min-height: 32px; color: #8e95a6; font-size: 11px; line-height: 1.55; }
.fx-plugin-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.fx-plugin-chip { padding: 1px 5px; border: 1px solid #303441; border-radius: 5px; color: #8d95a8; font-family: var(--fx-mono, monospace); font-size: 9px; }
.fx-plugin-hot { padding: 1px 6px; border: 1px solid #2f4d3d; border-radius: 5px; color: #8fceb0; font-family: var(--fx-mono, monospace); font-size: 9px; white-space: nowrap; }
.fx-plugin-hot.restart { border-color: #4c3d2c; color: #d1ad75; }
.fx-plugin-source { margin-left: auto; font-size: 9.5px; color: #858c9c; }
.fx-plugin-source.system { color: #9fb0d7; }
.fx-plugin-source.external { color: #c0a2ff; }
.fx-plugin-source.installed { color: #d4b170; }
.fx-plugin-dir { color: #5f6676; font-family: var(--fx-mono, monospace); font-size: 9px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-plugin-actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; margin-top: auto; padding-top: 8px; border-top: 1px solid #272a34; }
.fx-plugin-actions .fx-btn[data-action="remove-plugin"] { color: #ef9a99; }
.fx-plugin-empty { padding: 18px; border: 1px dashed #2b2f3a; border-radius: 12px; color: #747b8c; font-size: 11.5px; text-align: center; }
.fx-plugin-loading { padding: 60px 0; text-align: center; color: #7c8394; font-size: 12px; }
.fx-plugin-load-error { padding: 18px; border: 1px solid #6a3636; border-radius: 12px; background: #251618; color: #ffc0c0; font-size: 12px; line-height: 1.6; }
@media (max-width: 1050px) {
  .fx-plugins-page { padding: 22px 18px 50px; }
  .fx-plugin-install-grid { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .fx-plugin-spinner { animation: none; }
}
`

function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') element.className = String(value)
    else if (key === 'text') element.textContent = String(value)
    else if (key === 'style' && typeof value === 'object') Object.assign(element.style, value)
    else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value)
    } else if (value === true) element.setAttribute(key, '')
    else element.setAttribute(key, String(value))
  }
  appendChildren(element, children)
  return element
}

function appendChildren(element, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue
    if (Array.isArray(child)) appendChildren(element, child)
    else if (child instanceof Node) element.appendChild(child)
    else element.appendChild(document.createTextNode(String(child)))
  }
}

function setChildren(container, children) {
  const list = (Array.isArray(children) ? children : [children]).filter(
    (child) => child !== undefined && child !== null && child !== false,
  )
  container.replaceChildren(...list)
}

async function apiRequest(path, init = {}) {
  const response = await fetch(`/api${path}`, {
    method: init.method || 'GET',
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!response.ok) {
    const error = new Error(
      data && data.error && data.error.message
        ? data.error.message
        : `请求失败（HTTP ${response.status}）`,
    )
    error.code = data && data.error ? data.error.code : undefined
    error.status = response.status
    throw error
  }
  return data
}

const state = {
  loading: true,
  error: null,
  plugins: [],
  installedDir: '',
  busy: null,
  notice: null,
  localPath: '',
  gitUrl: '',
  gitRef: '',
}

let rootEl = null

function sourceLabel(source) {
  if (source === 'system') return '系统'
  if (source === 'external') return '外部'
  return '数据目录'
}

function renderPluginCard(plugin) {
  const status = plugin.active
    ? (plugin.enabled ? ['running', '运行中'] : ['pending', '重启后停用'])
    : plugin.enabled
      ? ['pending', '待重启生效']
      : ['disabled', '未启用']
  const initial = plugin.name.replace(/^@/, '').charAt(0).toUpperCase() || 'P'
  return h(
    'article',
    { class: 'fx-plugin-card', 'data-plugin-name': plugin.name },
    h(
      'div',
      { class: 'fx-plugin-card-head' },
      h('div', { class: 'fx-plugin-avatar', text: initial }),
      h(
        'div',
        { class: 'fx-plugin-title-wrap' },
        h('div', { class: 'fx-plugin-name', text: plugin.name }),
        h('div', { class: 'fx-plugin-version', text: `v${plugin.version}` }),
      ),
      h('span', { class: `fx-plugin-status ${status[0]}`, text: status[1] }),
    ),
    h('p', { class: 'fx-plugin-description', text: plugin.description || '暂无说明。' }),
    h(
      'div',
      { class: 'fx-plugin-meta' },
      plugin.hasHostEntry ? h('span', { class: 'fx-plugin-chip', text: 'host' }) : null,
      plugin.hasClient ? h('span', { class: 'fx-plugin-chip', text: 'client' }) : null,
      plugin.hasTypes ? h('span', { class: 'fx-plugin-chip', text: 'types' }) : null,
      h('span', {
        class: `fx-plugin-hot${plugin.hotReloadable ? '' : ' restart'}`,
        'data-plugin-hot': plugin.hotReloadable ? 'true' : 'false',
        title: plugin.hotReloadable
          ? '仅含 client 入口：支持热重载和热安装'
          : '含 host 入口或未启用：需要重启 flowx 生效',
        text: plugin.hotReloadable ? '热重载' : '需重启',
      }),
      h('span', {
        class: `fx-plugin-source ${plugin.source}`,
        'data-plugin-source': plugin.source,
        text: sourceLabel(plugin.source),
      }),
    ),
    h('div', { class: 'fx-plugin-dir', title: plugin.dir, text: plugin.dir }),
    plugin.source !== 'system' && h(
      'div', { class: 'fx-plugin-actions' },
      plugin.allowed === false
        ? h('span', { class: 'fx-plugin-hint', text: '请先加入 enabledPlugins 并重启' })
        : h('button', {
            class: 'fx-btn fx-btn-sm', type: 'button', 'data-action': 'toggle-plugin',
            disabled: Boolean(state.busy) || state.loading,
            text: plugin.enabled ? '停用' : '启用',
          }),
      h('button', {
        class: 'fx-btn fx-btn-ghost fx-btn-sm', type: 'button', 'data-action': 'remove-plugin',
        disabled: Boolean(state.busy) || state.loading,
        text: plugin.source === 'installed' ? '删除' : '移除',
      }),
    ),
  )
}

function installedNotice(result) {
  const plugin = result.plugin
  if (result.restartRequired === false) {
    return `已安装 ${plugin.name} v${plugin.version} 到数据目录（${plugin.dir}），并已热加载到当前页面，无需重启 flowx。`
  }
  const suffix = plugin.enabled
    ? '重启 flowx 后生效。'
    : plugin.allowed === false
      ? '请把插件名加入 enabledPlugins 并重启 flowx。'
      : '插件已停用，可在插件卡片中启用。'
  return `已安装 ${plugin.name} v${plugin.version} 到数据目录（${plugin.dir}）。${suffix}`
}

function renderInstallCards() {
  const busy = Boolean(state.busy)
  const localCard = h(
    'section',
    { class: 'fx-plugin-install-card' },
    h('div', { class: 'fx-plugin-install-icon', text: '⇪' }),
    h(
      'div',
      { class: 'fx-plugin-install-card-body' },
      h('h2', { text: '从本地文件夹安装' }),
      h('p', {
        text: '选择包含 plugin.json 的插件文件夹；仅含 client 入口的视图插件会热加载，含 host 入口的插件需要重启 flowx 后生效。',
      }),
      h(
        'div',
        { class: 'fx-plugin-install-row' },
        h(
          'label',
          { class: `fx-btn fx-btn-primary fx-btn-sm fx-plugin-pick${busy ? ' disabled' : ''}` },
          '选择本地文件夹',
          h('input', {
            type: 'file',
            multiple: true,
            webkitdirectory: true,
            hidden: true,
            'data-plugin-folder': '',
            disabled: busy,
          }),
        ),
        h('span', { class: 'fx-plugin-hint', text: '目录选择受限时可填写 host 本机路径' }),
      ),
      h(
        'div',
        { class: 'fx-plugin-install-row' },
        h('input', {
          class: 'fx-plugin-input',
          type: 'text',
          placeholder: '/path/to/plugin-folder',
          'data-plugin-path': '',
          value: state.localPath,
          disabled: busy,
        }),
        h('button', {
          class: 'fx-btn fx-btn-sm',
          type: 'button',
          'data-action': 'install-local-path',
          disabled: busy,
          text: '安装路径',
        }),
      ),
      busy
        ? h(
            'div',
            { class: 'fx-plugin-busy-row' },
            h('span', { class: 'fx-plugin-busy' }, h('span', { class: 'fx-plugin-spinner' }), state.busy),
          )
        : null,
    ),
  )
  const gitCard = h(
    'section',
    { class: 'fx-plugin-install-card' },
    h('div', { class: 'fx-plugin-install-icon', text: '⌘' }),
    h(
      'div',
      { class: 'fx-plugin-install-card-body' },
      h('h2', { text: '从 Git 仓库安装' }),
      h('p', { text: '支持 HTTPS / SSH / git 地址；仓库根目录或唯一一级子目录需要包含 plugin.json。' }),
      h(
        'div',
        { class: 'fx-plugin-install-row' },
        h('input', {
          class: 'fx-plugin-input',
          type: 'url',
          placeholder: 'https://github.com/you/flowx-plugin',
          'data-plugin-git-url': '',
          value: state.gitUrl,
          disabled: busy,
        }),
      ),
      h(
        'div',
        { class: 'fx-plugin-install-row' },
        h('input', {
          class: 'fx-plugin-input fx-plugin-ref',
          type: 'text',
          placeholder: '分支 / tag（可选）',
          'data-plugin-git-ref': '',
          value: state.gitRef,
          disabled: busy,
        }),
        h('button', {
          class: 'fx-btn fx-btn-primary fx-btn-sm',
          type: 'button',
          'data-action': 'install-git',
          disabled: busy,
          text: '安装 Git 仓库',
        }),
      ),
    ),
  )
  return h('div', { class: 'fx-plugin-install-grid' }, localCard, gitCard)
}

function render() {
  if (!rootEl) return
  const system = state.plugins.filter((plugin) => plugin.source === 'system')
  const external = state.plugins.filter((plugin) => plugin.source === 'external')
  const installed = state.plugins.filter((plugin) => plugin.source === 'installed')
  const notice = state.notice
    ? h('div', { class: `fx-plugin-notice ${state.notice.kind || ''}`, text: state.notice.message })
    : null
  const content = []
  content.push(
    h(
      'div',
      { class: 'fx-plugin-hero' },
      h(
        'div',
        {},
        h('div', { class: 'fx-plugin-eyebrow', text: 'EXTENSIONS' }),
        h('h1', { text: '插件' }),
        h('p', {
          text: '系统插件随 flowx 发行；外部插件来自配置的 externalPluginDirs，原地加载；自行安装的插件会复制到数据目录的 plugins 文件夹。仅含 client 入口的视图插件支持热重载，含 host 入口的插件需要重启 flowx 后生效。',
        }),
      ),
      h(
        'div',
        { class: 'fx-plugin-hero-actions' },
        h('span', {
          class: 'fx-plugin-count',
          text: `系统 ${system.length} · 外部 ${external.length} · 数据目录 ${installed.length}`,
        }),
        h('button', {
          class: 'fx-btn fx-btn-ghost fx-btn-sm',
          type: 'button',
          'data-action': 'reload-plugins',
          disabled: state.loading || Boolean(state.busy),
          text: state.loading ? '刷新中…' : '刷新',
        }),
      ),
    ),
  )
  if (notice) content.push(notice)
  if (state.error) {
    content.push(
      h(
        'div',
        { class: 'fx-plugin-load-error' },
        state.error,
        h(
          'div',
          { style: { marginTop: '10px' } },
          h('button', {
            class: 'fx-btn fx-btn-sm',
            type: 'button',
            'data-action': 'reload-plugins',
            text: '重试',
          }),
        ),
      ),
    )
  }
  content.push(renderInstallCards())
  content.push(
    h(
      'section',
      { class: 'fx-plugin-section' },
      h(
        'div',
        { class: 'fx-plugin-section-head' },
        h('h2', { text: '系统插件' }),
        h('span', { text: String(system.length) }),
      ),
      system.length > 0
        ? h('div', { class: 'fx-plugin-grid' }, system.map((plugin) => renderPluginCard(plugin)))
        : h('div', { class: 'fx-plugin-empty', text: '没有找到系统插件。' }),
    ),
  )
  if (external.length > 0) {
    content.push(
      h(
        'section',
        { class: 'fx-plugin-section' },
        h(
          'div',
          { class: 'fx-plugin-section-head' },
          h('h2', { text: '外部插件' }),
          h('span', { text: String(external.length) }),
        ),
        h('div', { class: 'fx-plugin-grid' }, external.map((plugin) => renderPluginCard(plugin))),
      ),
    )
  }
  content.push(
    h(
      'section',
      { class: 'fx-plugin-section' },
      h(
        'div',
        { class: 'fx-plugin-section-head' },
        h('h2', { text: '数据目录插件' }),
        h('span', { text: String(installed.length) }),
      ),
      h(
        'div',
        { class: 'fx-plugin-installed-dir' },
        '安装目录 ',
        h('code', { text: state.installedDir || '—' }),
      ),
      installed.length > 0
        ? h('div', { class: 'fx-plugin-grid' }, installed.map((plugin) => renderPluginCard(plugin)))
        : h('div', {
            class: 'fx-plugin-empty',
            text: '还没有自行安装的插件。选择本地文件夹或填写 Git 仓库地址开始安装。',
          }),
    ),
  )
  if (state.loading && state.plugins.length === 0) {
    content.push(h('div', { class: 'fx-plugin-loading', text: '加载插件列表…' }))
  }
  rootEl.replaceChildren(h('div', { class: 'fx-plugin-page-inner' }, content))
}

async function loadPlugins() {
  state.loading = true
  state.error = null
  render()
  try {
    const body = await apiRequest('/plugins')
    state.plugins = body.plugins || []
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

async function installFolder(fileList) {
  const files = [...(fileList || [])]
  if (files.length === 0 || state.busy) return
  state.notice = null
  state.busy = '正在读取本地文件夹…'
  render()
  try {
    let total = 0
    const payload = []
    for (const file of files) {
      total += file.size
      if (total > MAX_UPLOAD_BYTES) {
        throw new Error('插件文件夹超过 16 MB 上传上限；较大插件可改用 host 本机路径或 Git 仓库安装')
      }
      payload.push({
        path: file.webkitRelativePath || file.name,
        contentBase64: await readFileBase64(file),
      })
    }
    state.busy = '正在安装到数据目录…'
    render()
    const result = await apiRequest('/plugins/install/local', {
      method: 'POST',
      body: { files: payload },
    })
    state.notice = { kind: 'success', message: installedNotice(result) }
    state.busy = null
    await loadPlugins()
  } catch (error) {
    state.busy = null
    state.notice = {
      kind: 'error',
      message: `安装失败：${error instanceof Error ? error.message : String(error)}`,
    }
    render()
  }
}

async function installLocalPath() {
  if (state.busy) return
  const path = state.localPath.trim()
  if (!path) {
    state.notice = { kind: 'error', message: '请填写 host 本机的插件文件夹路径。' }
    render()
    return
  }
  state.notice = null
  state.busy = '正在复制插件文件夹…'
  render()
  try {
    const result = await apiRequest('/plugins/install/local', {
      method: 'POST',
      body: { path },
    })
    state.notice = { kind: 'success', message: installedNotice(result) }
    state.busy = null
    await loadPlugins()
  } catch (error) {
    state.busy = null
    state.notice = {
      kind: 'error',
      message: `安装失败：${error instanceof Error ? error.message : String(error)}`,
    }
    render()
  }
}

async function installGit() {
  if (state.busy) return
  const url = state.gitUrl.trim()
  if (!url) {
    state.notice = { kind: 'error', message: '请填写 Git 仓库地址。' }
    render()
    return
  }
  state.notice = null
  state.busy = '正在克隆并安装 Git 仓库…'
  render()
  try {
    const result = await apiRequest('/plugins/install/git', {
      method: 'POST',
      body: { url, ref: state.gitRef.trim() || undefined },
    })
    state.notice = { kind: 'success', message: installedNotice(result) }
    state.busy = null
    await loadPlugins()
  } catch (error) {
    state.busy = null
    state.notice = {
      kind: 'error',
      message: `安装失败：${error instanceof Error ? error.message : String(error)}`,
    }
    render()
  }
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

async function managePlugin(plugin, remove) {
  if (!plugin || state.busy || state.loading) return
  const { name, enabled } = plugin
  const installed = plugin.source === 'installed'
  const action = remove ? (installed ? '删除' : '移除') : (enabled ? '停用' : '启用')
  if (remove) {
    const detail = installed ? `将永久删除安装目录及其内容：${plugin.dir}` : '仅从 flowx 移除，保留外部目录中的文件。'
    const restart = plugin.active && plugin.hasHostEntry ? '\n正在运行的 host 插件将在重启后停止。' : ''
    if (!window.confirm(`确定要${action}插件「${name}」吗？\n${detail}${restart}`)) return
  }
  state.busy = `正在${action} ${name}…`
  state.notice = null
  render()
  try {
    const result = await apiRequest(remove ? '/plugins/remove' : '/plugins/enabled', {
      method: 'POST', body: remove ? { name } : { name, enabled: !enabled },
    })
    state.notice = {
      kind: result.restartRequired ? 'info' : 'success',
      message: result.restartRequired ? `${name} 将在重启 flowx 后完成${action}。` : `已${action} ${name}。`,
    }
    await loadPlugins()
  } catch (error) {
    state.notice = { kind: 'error', message: `${action}失败：${error.message}` }
  } finally {
    state.busy = null
    render()
  }
}

async function onClick(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  const actionEl = target.closest('[data-action]')
  if (!actionEl) return
  const action = actionEl.dataset.action
  if (action === 'toggle-plugin' || action === 'remove-plugin') {
    const name = actionEl.closest('[data-plugin-name]').dataset.pluginName
    await managePlugin(state.plugins.find((plugin) => plugin.name === name), action === 'remove-plugin')
  } else if (action === 'reload-plugins') await loadPlugins()
  else if (action === 'install-local-path') await installLocalPath()
  else if (action === 'install-git') await installGit()
}

function createView() {
  if (rootEl) {
    void loadPlugins()
    return rootEl
  }
  rootEl = h('div', { class: 'fx-plugins-page', 'data-plugins-page': '' })
  rootEl.addEventListener('input', onInput)
  rootEl.addEventListener('change', onChange)
  rootEl.addEventListener('click', onClick)
  render()
  void loadPlugins()
  return rootEl
}

export function apply(ctx) {
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = CSS
    document.head.appendChild(style)
  }
  ctx.effect(() => () => {
    if (rootEl) {
      rootEl.removeEventListener('input', onInput)
      rootEl.removeEventListener('change', onChange)
      rootEl.removeEventListener('click', onClick)
      rootEl.replaceChildren()
      rootEl = null
    }
  })
  ctx.slots.register('plugins', () => createView())
}
