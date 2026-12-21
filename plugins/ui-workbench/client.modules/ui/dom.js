const SVG_TAGS = new Set(['svg', 'path', 'defs', 'linearGradient', 'stop'])
const SVG_NS = 'http://www.w3.org/2000/svg'

export function h(tag, attrs = {}, ...children) {
  const isSvg = SVG_TAGS.has(tag)
  const element = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') {
      if (isSvg) element.setAttribute('class', String(value))
      else element.className = String(value)
    }
    else if (key === 'text') element.textContent = String(value)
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
