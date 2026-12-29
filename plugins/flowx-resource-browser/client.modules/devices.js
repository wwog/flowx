import { h, tool } from './ui.js'

const presets = [
  ['自适应', 390, 844], ['4K', 2560, 1440], ['笔记本电脑 L', 1440, 900], ['笔记本电脑', 1024, 768],
  ['Surface Pro 7', 912, 1368], ['iPad Air', 820, 1180], ['iPad Mini', 768, 1024], ['Surface Duo', 540, 720],
  ['iPhone 15 Pro Max', 430, 932], ['Pixel 8', 412, 915], ['iPhone 15 Pro', 393, 852],
  ['Samsung Galaxy S24 Ultra', 384, 824], ['iPhone SE', 375, 667],
]

export function devices(layout, native) {
  const select = h('select', { 'aria-label': '设备尺寸' }, presets.map(([name], index) => h('option', { value: index }, name)))
  const dimension = name => h('input', { 'aria-label': name, type: 'number', min: 100, max: 4096, inputmode: 'numeric' })
  const width = dimension('视口宽度')
  const height = dimension('视口高度')
  const rotate = tool('rotate', '旋转视口', () => resize(y, x))
  const close = tool('close', '退出设备工具栏模式', () => enable(false))
  const scale = h('span', { class: 'rb-ratio', dataset: { hint: '适应可用空间' } })
  const bar = h('div', { class: 'rb-devices rb-tools', hidden: true }, select, width, '×', height, scale, rotate, close)
  const surface = h('div', { class: 'rb-web' })
  const viewport = h('div', { class: 'rb-viewport' }, surface)
  const stage = h('div', { class: 'rb-stage' }, viewport)
  let x = 390, y = 844, factor = 1
  function enable(value) {
    bar.hidden = !value
    stage.classList.toggle('rb-emulate', value)
    layout()
  }
  function resize(w, h, index = 0) {
    x = Math.min(4096, Math.max(100, Math.round(w || x)))
    y = Math.min(4096, Math.max(100, Math.round(h || y)))
    width.value = x
    height.value = y
    select.selectedIndex = index
    layout()
  }
  width.value = x
  height.value = y
  width.onchange = height.onchange = () => resize(+width.value, +height.value)
  width.onkeydown = height.onkeydown = e => {
    if (e.key === 'Enter') { resize(+width.value, +height.value); e.target.select() }
    if (e.key === 'Escape') { e.preventDefault(); width.value = x; height.value = y }
  }
  select.onchange = () => {
    const i = select.selectedIndex
    resize(presets[i][1], presets[i][2], i)
  }
  const edges = [
    ['left', -1, 0, '左侧'], ['right', 1, 0, '右侧'], ['bottom', 0, 1, '底部'],
    ['sw', -1, 1, '左下角'], ['se', 1, 1, '右下角'],
  ]
  for (const [side, horizontal, vertical, label] of edges) {
    const grip = h('div', { class: 'rb-grip fx-nav-resizer ' + side, dataset: { hint: '从' + label + '调整视口大小' } })
    grip.onpointerdown = e => {
      if (e.button) return
      e.preventDefault()
      grip.setPointerCapture(e.pointerId)
      grip.classList.add('rb-drag')
      const w = x, h = y, ratio = factor
      grip.onpointermove = event => resize(w + horizontal * (event.clientX - e.clientX) * 2 / ratio,
        h + vertical * (event.clientY - e.clientY) / ratio)
      grip.onlostpointercapture = () => {
        grip.onpointermove = null
        grip.classList.remove('rb-drag')
      }
    }
    viewport.append(grip)
  }
  function fit(zoom, frame) {
    if (bar.hidden) {
      viewport.style.width = viewport.style.height = '100%'
      factor = 1
    } else {
      factor = Math.max(.01, Math.min(1, (stage.clientWidth - 40) / x, (stage.clientHeight - 36) / y))
      // WKWebView truncates fractional frame sizes before applying page zoom.
      const size = value => (native ? Math.round(value * factor) : value * factor) + 'px'
      viewport.style.width = size(x)
      viewport.style.height = size(y)
      const percent = Math.round(factor * 100) + '%'
      if (scale.textContent !== percent) scale.textContent = percent
    }
    const ratio = zoom * factor
    if (frame) {
      frame.style.width = 100 / ratio + '%'
      frame.style.height = 100 / ratio + '%'
      frame.style.transform = 'scale(' + ratio + ')'
    }
    return ratio
  }
  return { stage, surface, bar, fit, enable }
}
