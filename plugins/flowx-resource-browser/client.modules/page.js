import { h, focus, icon, label, request, tool, urlFor } from './ui.js'

// Only this small navigation bridge can run in a proxied document. Never inject a
// third party page into the workbench DOM or grant the frame the workbench origin.
function documentFor(data, nonce) {
  const csp = "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline' http: https:; " +
    "img-src http: https: data:; font-src http: https: data:; media-src http: https:; form-action 'none'"
  const base = data.url.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const prefix = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '"><base href="' + base + '">' +
    '<script nonce="' + nonce + '">const key = document.currentScript.nonce;' +
    'const notify = data => parent.postMessage({key, ...data}, ' + JSON.stringify(window.location.origin) + ');' +
    `addEventListener('DOMContentLoaded', () => notify({title:document.title}))
     addEventListener('click', event => {
       const a = event.target.closest('a[href]')
       if (!a) return
       event.preventDefault()
       if (!event.isTrusted) return
       const url = new URL(a.getAttribute('href'), document.baseURI)
       if (url.hash && url.href.split('#')[0] === document.baseURI.split('#')[0]) {
         document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView()
       } else notify({href:url.href, newTab:event.metaKey || event.ctrlKey || a.target === '_blank'})
     }, true)</script>`
  return prefix + (data.plain ? '<pre>' + data.content.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</pre>' : data.content)
}

export function page({ tab, target, desktop, create }) {
  const native = desktop?.resourcePage
  const id = tab.id + '-' + crypto.getRandomValues(new Uint32Array(1))[0]
  let visible, url, loading, controller, disposed, frame, timer, lastRect, busy, proxy = true, key, title
  const history = []
  let index = -1
  const input = h('input', { type: 'text', 'aria-label': '地址栏', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', placeholder: '输入网址', onFocus: () => input.select() })
  const back = tool('back', '后退', () => navigate(null, 'back'))
  const forward = tool('forward', '前进', () => navigate(null, 'forward'))
  const reload = tool('reload', '重新加载', () => navigate(null, loading ? 'stop' : 'reload'))
  const external = h('a', { class: 'rb-tool', title: '在外部浏览器中打开', 'aria-label': '在外部浏览器中打开',
    target: '_blank', rel: 'noopener noreferrer', hidden: true }, icon('external', 17))
  const mode = tool('proxy', '使用服务代理', () => {
    proxy = !proxy
    mode.setAttribute('aria-pressed', String(proxy))
    mode.title = proxy ? '正在使用服务代理，点击直接访问' : '正在直接访问，点击使用服务代理'
    if (url) navigate(null, 'reload')
  })
  mode.hidden = !!native
  mode.setAttribute('aria-pressed', 'true')
  mode.title = '正在使用服务代理，点击直接访问'
  const field = h('div', { class: 'rb-field' }, input)
  const bar = h('div', { class: 'rb-tools' }, back, forward, reload, field, mode, external)
  const error = h('div', { class: 'rb-error', role: 'alert' })
  const surface = h('div', { class: 'rb-web' })
  const node = h('div', { class: 'rb-pane' }, bar, error, surface)
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Enter') {
      const address = urlFor(input.value, true)
      if (!address) { error.textContent = '请输入有效的 HTTP 或 HTTPS 地址'; return }
      input.select()
      navigate(address)
    }
    if (event.key === 'Escape') { input.value = url || ''; input.select() }
  }
  node.onkeydown = event => {
    if (event.metaKey || event.ctrlKey) {
      if (event.key === 'l') { event.preventDefault(); focus(input); input.select() }
      if (event.key === 'r' && url) { event.preventDefault(); navigate(null, 'reload') }
    }
  }
  function state(next) {
    if (disposed || !next) return
    if (next.url && /^https?:\/\//i.test(next.url) && next.url !== url) {
      url = next.url
      input.value = external.href = url
      external.hidden = false
      next.title ||= new URL(url).host
    }
    if (next.title && next.title !== title) {
      title = next.title
      tab.title('page', title.slice(0, 150), url)
    }
    if (next.loading !== undefined && next.loading !== loading) {
      loading = next.loading
      surface.classList.toggle('rb-busy', loading)
      label(reload, loading ? 'close' : 'reload', loading ? '停止加载' : '重新加载')
    }
    reload.disabled = !url
    back.disabled = native ? !next.back : index <= 0
    forward.disabled = native ? !next.forward : index + 1 >= history.length
  }
  function message(event) {
    if (!proxy || !visible || !frame || event.source !== frame.contentWindow || event.origin !== 'null' ||
        !key || event.data?.key !== key) return
    const { href, title, newTab } = event.data ?? {}
    if (typeof title === 'string' && title) state({ title })
    if (typeof href === 'string' && /^https?:\/\//i.test(href) && urlFor(href)) {
      if (newTab) create('page', href)
      else navigate(href)
    }
  }
  async function navigate(next, type = 'navigate') {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    error.textContent = ''
    if (!native && type === 'stop') {
      if (loading) { frame?.remove(); frame = null }
      state({ loading: false })
      return
    }
    try {
      if (native) {
        if (next) state({ url: next, loading: true })
        const result = await native(id, next ? { type, url: next } : { type })
        if (!signal.aborted) {
          state(result)
          lastRect = null
          layout()
        }
        return
      }
      if (type === 'navigate') history.splice(++index, Infinity, next)
      if (type === 'back') index--
      if (type === 'forward') index++
      state({ url: history[index], loading: true })
      const current = h('iframe', { title: '网页内容', sandbox: proxy ? 'allow-scripts' : 'allow-scripts allow-forms',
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
    } catch (e) {
      if (!signal.aborted) {
        state({ loading: false })
        error.textContent = String(e.message || e)
      }
    }
  }
  // A native WebKit child sits above DOM content. Hide it while a workbench
  // dialog covers the page, and keep its frame synchronized with the split.
  function layout() {
    if (!native || !url || disposed) return
    const { x, y, width, height } = surface.getBoundingClientRect()
    const show = visible && width && height && !document.querySelector('dialog[open], .rb-drag')
    const rect = show ? { type: 'layout', x, y, width, height } : { type: 'hide' }
    const key = JSON.stringify(rect)
    if (key === lastRect) return
    lastRect = key
    native(id, rect).catch(console.error)
  }
  const observer = native && new ResizeObserver(layout)
  const dialogs = native && new MutationObserver(layout)
  observer?.observe(surface)
  if (!native) window.addEventListener('message', message)
  tab.title('page', '页面')
  state({ loading: false })
  if (target) void navigate(target)
  return {
    node, layout, focus() { if (!url) focus(input) },
    visible(value) {
      visible = value
      if (!native) return
      clearInterval(timer)
      dialogs.disconnect()
      if (visible) {
        dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'], childList: true })
        timer = setInterval(async () => {
          if (busy || !url) return
          busy = true
          try { state(await native(id, { type: 'state' })); layout() }
          catch (e) { error.textContent = String(e) }
          finally { busy = false }
        }, 400)
      }
      layout()
    },
    dispose() {
      disposed = true
      controller?.abort()
      clearInterval(timer)
      observer?.disconnect()
      dialogs?.disconnect()
      window.removeEventListener('message', message)
      if (native && url) native(id, { type: 'close' }).catch(console.error)
    },
  }
}
