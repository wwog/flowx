import { t } from './locale.js'
import { focus, h, icon, label, request, tool, urlFor } from './ui.js'
import { command, finder, notice, popup, shortcut } from './controls.js'
import { addressBar } from './address.js'
import { devices } from './devices.js'
import { siteIcon } from './history.js'
import { documentFor } from './proxy.js'

const levels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500]

export function page({ tab, target, desktop, create, web }) {
  const native = desktop?.resourcePage
  const id = tab.id + '-' + crypto.getRandomValues(new Uint32Array(1))[0]
  let visible, url, loading, controller, disposed, frame, timer, lastRect, busy, proxy = true, key, title
  const history = []
  let index = -1, zoom = 100, findSequence = 0
  const menu = popup(tab, t('浏览器操作'))
  const toast = notice()
  const back = tool('back', t('后退'), () => navigate(null, 'back'))
  const forward = tool('forward', t('前进'), () => navigate(null, 'forward'))
  const reload = tool('reload', t('重新加载页面'), () => navigate(null, loading ? 'stop' : 'reload'))
  const options = tool('more', t('浏览器选项'), () => showOptions())
  options.setAttribute('aria-haspopup', 'menu')
  const device = devices(layout, !!native)
  const { surface } = device
  const error = h('div', { class: 'rb-page-error', role: 'alert', hidden: true })
  const address = addressBar(tab, web, destination => {
    if (!destination) return toast.show(t('请输入有效网址或搜索内容'))
    focus(node)
    void navigate(destination)
  }, siteInfo, layout)
  const navigation = h('div', { class: 'rb-navigation', role: 'group', 'aria-label': t('导航') }, back, forward, h('i'), reload)
  const bar = h('div', { class: 'rb-tools rb-navigation-bar' }, navigation, address.field, options)
  const find = finder(t('在页面中查找'), search, () => { layout(); focus(node) })
  const node = h('div', { class: 'rb-pane rb-page', tabindex: -1 },
    bar, device.bar, find.node, device.stage, error, address.list, toast.node)
  let iconHint, image
  const readNative = native && (() => native(id, { type: 'favicon' }))
  function updateTitle() {
    image = web.visits.get(url)?.image || image
    tab.title('globe', title.slice(0, 150), url, image)
  }
  void web.load()
  const unsubscribe = web.subscribe(() => {
    address.refresh()
    const saved = web.visits.get(url)?.image
    if (title && saved && image !== saved) updateTitle()
    // Swap just the icon if history is already open. Keep menu focus and scroll.
    if (menu.menu.isConnected) {
      for (const row of menu.menu.querySelectorAll('button[data-tooltip]')) {
        const next = web.visits.get(row.dataset.tooltip)?.image
        if (next && row.firstElementChild.src !== next) row.firstElementChild.replaceWith(siteIcon(next))
      }
    }
  })
  const toggleMode = () => {
    proxy = !proxy
    if (url) navigate(null, 'reload')
  }
  const proxyCommand = () => !native && command(proxy ? 'check' : 'proxy', t('使用服务代理'), toggleMode, proxy ? t('已开启') : t('直连'))
  const openExternal = () => command('external', t('在外部浏览器中打开'), () => address.external.click(), '', !url)
  const copy = () => toast.copy(url)
  function siteInfo() {
    if (!url) return
    const site = new URL(url)
    menu.show(address.site, [
      h('div', { class: 'rb-site' }, h('strong', {}, site.host), h('small', {},
        site.protocol === 'https:' ? 'HTTPS' : t('HTTP · 不安全'), native ? '' : proxy ? t(' · 服务代理') : t(' · 直连'))),
      command('copy', t('复制网址'), copy), openExternal(), proxyCommand(),
    ])
  }
  function changeZoom(direction) {
    zoom = direction ? levels[levels.indexOf(zoom) + direction] ?? zoom : 100
    layout()
  }
  function zoomRow() {
    const reset = h('button', { class: 'rb-percentage', 'aria-label': t('重置缩放比例'), onClick: () => update(0) }, zoom + '%')
    const minus = tool('minus', t('缩小'), () => update(-1))
    const plus = tool('add', t('放大'), () => update(1))
    function update(direction) {
      changeZoom(direction)
      reset.textContent = zoom + '%'
      minus.disabled = zoom === levels[0]
      plus.disabled = zoom === levels.at(-1)
    }
    minus.disabled = zoom === levels[0]
    plus.disabled = zoom === levels.at(-1)
    return h('div', { class: 'rb-zoom-row', 'data-stay': true }, h('span', {}, t('缩放')), minus, reset, plus)
  }
  function collection() {
    const rows = [...web.visits.values()].reverse().map(({ url: href, title: name, image }) => {
      const row = command(siteIcon(image), name || href, () => navigate(href))
      row.dataset.tooltip = href
      return row
    })
    menu.show(options, [command('back', t('返回浏览器选项'), showOptions), h('hr'),
      ...rows, !rows.length && h('div', { class: 'rb-note' }, t('暂无历史记录'))])
  }
  function startFind() {
    if (!url || !native && !proxy) return toast.show(t('请切换到服务代理后查找'))
    find.show()
    layout()
  }
  async function nativeAction(type) {
    try {
      // Restore the native page immediately after the menu closes, before capturing it.
      layout()
      const result = await native(id, { type })
      if (type === 'screenshot' && !disposed && visible) {
        toast.show(result ? t('截图已保存到剪贴板') : t('无法截取或复制网页截图'))
      }
    } catch {
      if (!disposed && visible) toast.show(type === 'screenshot' ? t('无法截取或复制网页截图') : t('无法打开打印窗口'))
    }
  }
  function showOptions() {
    menu.show(options, [
      url && command('search', t('在页面中查找'), startFind, shortcut('F'), !native && !proxy),
      native && url && command('camera', t('截取屏幕截图'), () => nativeAction('screenshot')),
      native && url && command('print', t('打印'), () => nativeAction('print'), shortcut('P')),
      url && zoomRow(),
      url && command('device', device.bar.hidden ? t('显示设备工具栏') : t('隐藏设备工具栏'),
        () => device.enable(device.bar.hidden)),
      url && h('hr'),
      command('history', t('历史记录'), collection, '›'),
      web.visits.size > 0 && command('clear', t('清除历史记录'), async () => {
        try { await web.remove(); toast.show(t('已清除历史记录')) }
        catch { toast.show(t('无法清除历史记录')) }
      }),
      url && h('hr'), url && command('copy', t('复制网址'), copy), url && openExternal(), proxyCommand(),
    ])
  }
  function context(e) {
    menu.show(tab.select, [
      command('add', t('在右侧新建标签页'), () => tab.toRight('add')),
      command('split', t('创建副本'), () => tab.toRight('page', url)),
      command('rename', t('重命名标签页'), tab.rename),
      command('reload', t('重新加载'), () => navigate(null, 'reload'), shortcut('R'), !url),
      url && command('copy', t('复制网址'), copy), url && openExternal(),
      h('hr'), command('close', t('关闭标签页'), tab.close, shortcut('W')),
    ], e)
  }
  function search(text, direction) {
    const sequence = ++findSequence
    if (!native) {
      if (proxy && key) frame?.contentWindow?.postMessage({ key, text, direction }, '*')
    } else if (url) {
      native(id, { type: 'find', query: text, backwards: direction < 0, initial: direction === 0 }).then(result => {
        if (sequence === findSequence) find.result(result?.found ? '' : t('0 个结果'))
      }).catch(() => find.result(t('无法查找')))
    }
  }
  function handleKey(key) {
    if (key === 'l') address.focus()
    else if (key === 'f' && url) startFind()
    else if (key === 'r' && url) navigate(null, 'reload')
    else if (key === 'p' && url && native) nativeAction('print')
    else if (key === '[' && !back.disabled) back.click()
    else if (key === ']' && !forward.disabled) forward.click()
    else if (url && ['=', '+', '-', '0'].includes(key)) changeZoom(key === '0' ? 0 : key === '-' ? -1 : 1)
    else return false
    return true
  }
  function nativeShortcut({ detail }) {
    if (!visible || detail?.id !== id) return
    if (detail.key === 'w') tab.close()
    else handleKey(detail.key)
  }
  node.onkeydown = event => {
    if (event.isComposing || event.defaultPrevented) return
    if ((event.metaKey || event.ctrlKey) && handleKey(event.key.toLowerCase())) event.preventDefault()
    if (event.key === 'Escape' && loading) { event.preventDefault(); reload.click() }
    if (event.altKey && event.key === 'ArrowLeft') back.click()
    if (event.altKey && event.key === 'ArrowRight') forward.click()
  }
  function state(next) {
    if (disposed || !next) return
    const wasLoading = loading
    let changed = false
    if (next.url && /^https?:\/\//i.test(next.url) && next.url !== url && urlFor(next.url)) {
      url = next.url
      iconHint = undefined
      image = undefined
      address.state(url)
      changed = true
    }
    const newTitle = next.title && next.title !== title
    if (changed || newTitle) {
      title = next.title || new URL(url).host
      updateTitle()
    }
    if (next.loading !== undefined && next.loading !== loading) {
      loading = next.loading
      bar.classList.toggle('rb-busy', loading)
      label(reload, loading ? 'close' : 'reload', loading ? t('停止加载') : t('重新加载页面'))
    }
    if (url && !loading && (changed || wasLoading || newTitle) && error.hidden && !next.stopped) {
      web.visit(url, title, { hint: iconHint, readNative, updateOnly: !changed && !wasLoading })
        .catch(() => toast.show(t('无法保存访问记录')))
    }
    reload.disabled = !url
    if (native) {
      if (next.back !== undefined) back.disabled = !next.back
      if (next.forward !== undefined) forward.disabled = !next.forward
    } else {
      back.disabled = index <= 0
      forward.disabled = index + 1 >= history.length
    }
  }
  function message(event) {
    if (!proxy || !frame || event.source !== frame.contentWindow || event.origin !== 'null' || !key || event.data?.key !== key) return
    const data = event.data
    if (typeof data.icon === 'string') iconHint = data.icon
    if (typeof data.title === 'string' && data.title) state({ title: data.title })
    if (!visible) return
    if (data.text === find.input.value && typeof data.total === 'number') {
      find.result(data.total ? (data.index + 1) + ' / ' + data.total : t('0 个结果'))
    }
    if (['l', 'f', 'r'].includes(data.shortcut)) handleKey(data.shortcut)
    if (typeof data.href === 'string' && /^https?:\/\//i.test(data.href) && urlFor(data.href)) {
      if (data.newTab) create('page', data.href)
      else navigate(data.href)
    }
  }
  function failed(reason) {
    error.replaceChildren(icon('globe', 32), h('strong', {}, t('无法打开此页面')), h('span', {}, reason),
      h('div', {}, command('reload', t('重试'), () => navigate(null, 'reload')),
        url && command('external', t('在外部浏览器中打开'), () => address.external.click())))
    error.hidden = false
    state({ loading: false })
    layout()
  }
  async function navigate(next, type = 'navigate') {
    if (disposed || type === 'back' && back.disabled || type === 'forward' && forward.disabled) return
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    error.hidden = true
    if (!find.node.hidden) find.close()
    if (!native && type === 'stop') {
      if (loading) { frame?.remove(); frame = null }
      state({ loading: false, stopped: true })
      return
    }
    try {
      if (native) {
        if (next) state({ url: next, loading: true })
        const result = await native(id, next ? { type, url: next } : { type })
        if (!signal.aborted) {
          state(type === 'stop' ? { ...result, stopped: true } : result)
          lastRect = null
          layout()
        }
        return
      }
      if (type === 'navigate') history.splice(++index, Infinity, next)
      if (type === 'back') index--
      if (type === 'forward') index++
      state({ url: history[index], loading: true })
      const current = h('iframe', { title: t('网页内容'), sandbox: proxy ? 'allow-scripts' : 'allow-scripts allow-forms',
        referrerpolicy: 'no-referrer', allow: "camera 'none'; microphone 'none'; geolocation 'none'" })
      frame = null
      surface.replaceChildren()
      if (proxy) {
        const data = await request('page', { url }, signal)
        if (signal.aborted) return
        history[index] = data.url
        state({ url: data.url })
        key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
        current.srcdoc = documentFor(data, key)
      } else current.src = url
      current.onload = () => { if (!signal.aborted) state({ loading: false }) }
      frame = current
      surface.replaceChildren(frame)
      layout()
    } catch (e) {
      if (!signal.aborted) failed(String(e.message || e))
    }
  }
  function layout() {
    if (disposed || !visible) return
    const scale = device.fit(zoom / 100, frame)
    if (!native || !url) return
    const { x, y, width, height } = surface.getBoundingClientRect()
    const overlay = !address.list.hidden || menu.menu.isConnected || document.querySelector('dialog[open], .rb-drag')
    const rect = !width || !height || !error.hidden ? { type: 'hide' }
      : overlay ? { type: 'preview', zoom: scale }
      : { type: 'layout', x, y, width, height, zoom: scale }
    if (JSON.stringify(rect) === JSON.stringify(lastRect)) return
    lastRect = rect
    if (rect.type === 'preview') {
      void cover(rect)
    } else {
      native(id, rect).then(() => {
        if (lastRect === rect) surface.replaceChildren()
      }).catch(console.error)
    }
  }

  // WebContentsView draws above DOM popovers. Paint the current frame in the
  // same viewport first, then let the menu receive pointer and keyboard input.
  async function cover(rect) {
    const current = () => !disposed && visible && lastRect === rect
    try {
      const src = await native(id, rect)
      if (!current()) return
      if (typeof src === 'string' && src.startsWith('data:image/png;base64,')) {
        const image = h('img', { src, alt: '', draggable: false })
        await image.decode()
        if (!current()) return
        surface.replaceChildren(image)
        await new Promise(done => window.requestAnimationFrame(() => window.requestAnimationFrame(done)))
      }
    } catch {
      // A loading or discarded page may not have a frame yet. Keep controls usable.
    }
    if (current()) native(id, { type: 'hide' }).catch(console.error)
  }
  const observer = window.ResizeObserver && new ResizeObserver(layout)
  const dialogs = native && new MutationObserver(records => {
    // Ignore ordinary streaming updates in the other panes.
    if (records.some(record => {
      if (record.type === 'attributes') return record.attributeName === 'open' || record.target.matches('.rb-resize,.rb-grip')
      const overlay = element => element === menu.menu || element.nodeType === 1 &&
        (element.matches('dialog') || element.querySelector('dialog[open]'))
      return [...record.addedNodes, ...record.removedNodes].some(overlay)
    })) layout()
  })
  observer?.observe(device.stage)
  if (native) window.addEventListener('flowx-page-shortcut', nativeShortcut)
  else window.addEventListener('message', message)
  state({ loading: false, back: false, forward: false })
  if (target) void navigate(target)
  else tab.title('globe', t('网页'))
  return {
    node, layout, context, focus() { if (url) focus(node); else address.focus() },
    translate() {
      menu.menu.setAttribute('aria-label', t('浏览器操作'))
      navigation.setAttribute('aria-label', t('导航'))
      back.setAttribute('aria-label', t('后退'))
      forward.setAttribute('aria-label', t('前进'))
      reload.setAttribute('aria-label', loading ? t('停止加载') : t('重新加载页面'))
      options.setAttribute('aria-label', t('浏览器选项'))
      address.translate()
      device.translate()
      find.translate(t('在页面中查找'))
    },
    visible(value) {
      visible = value
      if (!visible) {
        menu.close(false)
        address.finish()
      }
      if (!native) { layout(); return }
      clearInterval(timer)
      dialogs.disconnect()
      if (!visible) {
        if (url) native(id, { type: 'hide' }).catch(console.error)
        lastRect = null
        surface.replaceChildren()
        return
      }
      dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'class'], childList: true })
      timer = setInterval(async () => {
        if (busy || !url || !error.hidden) return
        busy = true
        const request = controller
        try {
          const data = await native(id, { type: 'state' })
          if (request === controller && visible) state(data)
        } catch (e) { if (!disposed && request === controller && visible) failed(String(e)) }
        finally { busy = false }
      }, 400)
      layout()
    },
    dispose() {
      disposed = true
      menu.close(false)
      unsubscribe()
      toast.dispose()
      controller?.abort()
      clearInterval(timer)
      observer?.disconnect()
      dialogs?.disconnect()
      window.removeEventListener('message', message)
      window.removeEventListener('flowx-page-shortcut', nativeShortcut)
      if (native && url) native(id, { type: 'close' }).catch(console.error)
    },
  }
}
