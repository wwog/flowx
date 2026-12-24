const SVG_TAGS = new Set(['svg', 'path', 'defs', 'linearGradient', 'stop'])
const SVG_NS = 'http://www.w3.org/2000/svg'

// Sidebar rows supply label/value pairs lazily. The shell owns the single tooltip.
export const titleDetails = new WeakMap()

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
    h('strong', {}, '以下 ' + workflows.length + ' 个' + label + '将自动停用'),
    workflowList(workflows, '将停用的' + label),
    reminder)
}

export function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = text
  return node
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
    const error = new Error(data?.error?.message || `请求失败（HTTP ${response.status}）`)
    throw Object.assign(error, { code: data?.error?.code, status: response.status })
  }
  return data
}
