import { defineMessages } from '@flowx/client-modules/i18n'

export const t = defineMessages({ en: {
  '取消': 'Cancel',
  '重试': 'Retry',
  '关闭': 'Close',
  '需手动开启的工作流': 'Workflows to enable manually',
  '请手动开启工作流': 'Enable workflows manually',
  '以下 ': 'These ',
  ' 个工作流已通过检查，自动触发仍处于关闭状态。点击名称可查看画布。要恢复自动触发，请打开工作流列表中对应行右侧的开关。': ' workflows passed validation. Automatic triggers are still off. Click a name to view its canvas. Use the switch in the workflow list to enable it.',
  '复制内容': 'Copy content',
  '无法写入剪贴板，请手动复制下方内容。': 'Cannot write to clipboard. Copy the text below.',
  '正在获取一次性代码…': 'Getting one-time code…',
  '复制代码': 'Copy code',
  '连接 ': 'Connect ',
  '取消授权': 'Cancel authorization',
  '请在 ': 'At ',
  ' 输入一次性代码': ' enter the one-time code',
  '已复制': 'Copied',
  '请手动复制': 'Copy manually',
  '单个插件限 4000 个文件、32 MiB': 'Limit per plugin: 4,000 files, 32 MiB',
  ' 个': ' ',
  '将自动停用': ' will be disabled',
  '将停用的': 'To disable: ',
  '官方插件 ': 'Official plugin ',
  '，在 GitHub 查看市场仓库目录': ', view marketplace folder on GitHub',
  '官方': 'Official',
  ' 的 GitHub 主页': ' on GitHub',
  '所有者 · GitHub': 'Owner · GitHub',
  '请求失败（HTTP {status}）': 'Request failed (HTTP {status})',
} })

// Keep the import expression in the calling plugin so its revision and split
// point are preserved. Never retry the operation that consumes the module.
export async function importChunk(load) {
  try { return await load() }
  catch (error) {
    if (!(error instanceof TypeError) ||
        !/failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|load failed/i.test(error.message)) throw error
    await new Promise(resolve => setTimeout(resolve, 250))
    return load()
  }
}

export function openEvents(url, fallback = globalThis.EventSource) {
  const Source = window.__FLOWX_CLIENT__?.EventSource ?? fallback
  return Source && new Source(url)
}

export const pluginUploadLimit = { bytes: 32 * 1024 * 1024, files: 4000, get label() { return t('单个插件限 4000 个文件、32 MiB') } }

export async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.toBase64) return bytes.toBase64()
  // Older WebKit limits argument counts. Complete triples avoid padding between chunks.
  const chunk = 3 * 8192
  let encoded = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + chunk)))
  }
  return encoded
}

// All three folder entry points enforce the same budget before reading each file.
export function pluginUpload(hint = '') {
  const files = []
  let size = 0
  async function add(path, file) {
    size += file.size
    if (size > pluginUploadLimit.bytes || files.length >= pluginUploadLimit.files) throw new Error(pluginUploadLimit.label + hint)
    files.push({ path, contentBase64: await fileBase64(file) })
  }
  return { files, add }
}

const SVG_TAGS = new Set(['svg', 'path', 'defs', 'linearGradient', 'stop'])
const SVG_NS = 'http://www.w3.org/2000/svg'

// Sidebar rows supply label/value pairs lazily. The shell owns the single tooltip.
export const titleDetails = new WeakMap()

// Keep horizontal overflow automatic. The shell supplies the vertical fallback
// for WebKit versions without scrollbar-gutter.
export const scrollPane = 'overflow: auto var(--fx-overflow-y, auto); scrollbar-gutter: stable;'

// Custom properties accept unknown functions, even when substituting them would
// invalidate the whole declaration. Keep light-dark() behind a color feature test.
export function themePalette(colors, scope = ':root') {
  const entries = Object.entries(colors)
  const declarations = choose => entries.map(([name, pair]) => `--fx-${name}: ${choose(pair)};`).join('\n')
  const light = declarations(([value]) => value)
  const dark = declarations(([, value]) => value)
  const adaptive = declarations(([light, dark]) => `light-dark(${light}, ${dark})`)
  // :where keeps all rules equally specific, including scoped theme previews.
  return `
    ${scope} { ${light} }
    ${scope}:where([data-fx-theme="dark"]) { ${dark} }
    @media (prefers-color-scheme: dark) {
      ${scope}:where(:not([data-fx-theme="light"])) { ${dark} }
    }
    @supports (color: light-dark(black, white)) {
      ${scope} { ${adaptive} }
    }
  `
}

export function groupBy(items, keyOf) {
  const groups = new Map()
  for (const item of items) {
    const key = keyOf(item)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return groups
}

export function workflowList(workflows, label, onSelect) {
  const titles = groupBy(workflows, item => item.title)
  return h('ul', { 'aria-label': label }, workflows.map(({ title, id }) => {
    const name = [title, titles.get(title).length > 1 && h('small', {}, ' · ' + id)]
    return h('li', {}, onSelect ? h('button', {
      type: 'button', 'data-workflow-id': id, onClick: () => onSelect(id),
    }, name) : name)
  }))
}

export function workflowImpact(workflows, label, reminder) {
  if (!workflows?.length) return null
  return h('div', { class: 'fx-workflow-impact' },
    h('strong', {}, t('以下 ') + workflows.length + t(' 个') + label + t('将自动停用')),
    workflowList(workflows, t('将停用的') + label),
    reminder)
}

export function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = text
  return node
}

export function sidebarIcon(side) {
  return h('svg', {
    width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.45, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true',
  }, h('path', {
    d: 'M7 4.5h10A3.5 3.5 0 0 1 20.5 8v8a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 16V8A3.5 3.5 0 0 1 7 4.5Zm7.5 0v15',
    transform: side === 'left' ? 'translate(24 0) scale(-1 1)' : undefined,
  }))
}

export function officialPluginIcon(login) {
  if (login?.toLowerCase() !== 'wwog') return
  return h('svg', { class: 'fx-plugin-official-icon', width: 14, height: 14, viewBox: '0 0 24 24', 'aria-hidden': true },
    h('path', { fill: 'currentColor', 'fill-rule': 'evenodd',
      d: 'M12 1 15 3.2 18.7 3.1 19.8 6.7 23 8.6 21.7 12 23 15.4 19.8 17.3 18.7 20.9 15 20.8 12 23 9 20.8 5.3 20.9 4.2 17.3 1 15.4 2.3 12 1 8.6 4.2 6.7 5.3 3.1 9 3.2Z M6.5 12.2 10.5 16.2 17.7 9 16 7.3 10.5 12.8 8.2 10.5Z' }))
}

export function renderPluginOwner(row, login, name) {
  const external = { target: '_blank', rel: 'noopener noreferrer' }
  const icon = officialPluginIcon(login)
  if (icon) {
    const link = h('a', {
      ...external, class: 'fx-plugin-official',
      href: 'https://github.com/wwog/flowx-marketplace/tree/main/' + encodeURIComponent(name),
      'aria-label': t('官方插件 ') + name + t('，在 GitHub 查看市场仓库目录'),
    }, icon, t('官方'), h('span', { 'aria-hidden': true, text: '↗' }))
    row.replaceChildren(link)
    return link
  }
  const link = h('a', {
    ...external, href: 'https://github.com/' + login,
    text: '@' + login + ' ↗', 'aria-label': '@' + login + t(' 的 GitHub 主页'),
  })
  row.replaceChildren(t('所有者 · GitHub'), link)
  return link
}

export function h(tag, attrs = {}, ...children) {
  const isSvg = SVG_TAGS.has(tag)
  const element = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'text') element.textContent = String(value)
    else if (key === 'dataset') Object.assign(element.dataset, value)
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

export function setChildren(container, children) {
  const list = (Array.isArray(children) ? children : [children]).filter(
    (child) => child !== undefined && child !== null && child !== false,
  )
  container.replaceChildren(...list)
}

export function escapeAttr(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

export async function apiRequest(path, init = {}) {
  const response = await fetch(`/api${path}`, {
    ...init,
    method: init.method || 'GET',
    headers: init.body === undefined ? init.headers : { 'content-type': 'application/json', ...init.headers },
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
    const error = new Error(data?.error?.message || t('请求失败（HTTP {status}）', { status: response.status }))
    throw Object.assign(error, { code: data?.error?.code, status: response.status })
  }
  return data
}
