import { transfers, download } from './remote-files.js'
import { request } from './ui.js'
import { t } from './locale.js'
import { browserControls, annotatePage } from './browser-controls.js'
import { streamPreferences, streamStatus } from './stream-status.js'
import { liveVideo } from './remote-video.js'
import { remoteInput } from './remote-input.js'

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// A history entry identifies this window across reloads. Session data,
// website state and permissions stay in the managed desktop process.
function windowId() {
  const key = history.state?.flowxBrowser
  if (/^hosted-[a-f0-9]{32}$/.test(key)) return key
  const id = 'hosted-' + randomId()
  history.replaceState({ ...history.state, flowxBrowser: id }, '')
  return id
}

export function remoteBrowser(ctx, browser, restore, signal) {
  const client = windowId()
  const preferences = streamPreferences(ctx.storage)
  const translate = (zh, en) => ctx.get('locale').current === 'en' ? en : zh
  const views = new Map(), listeners = new Set(), closing = new Set(), creating = new Set()
  const notify = () => { for (const listener of listeners) listener() }
  const call = (data, cancel = signal) => request('browser', { client, ...data }, cancel)
  let ready, focus, tunnel, stun, provided = false, version, active
  let visible = Promise.resolve()
  const send = async data => { await ready; return call(data) }
  function syncVisible() {
    const id = browser.visiblePage()?.view.guestId
    if (active === id) return
    active = id
    visible = visible.then(() => send({ op: 'visible', id })).catch(() => { active = undefined })
  }
  function lookup(id, session) {
    return [...views.values()].find(v => v.agent && (session ? v.agent.session === session : v.agent.id === id))
  }
  function show(view) {
    browser.pages().find(page => page.view.guestId === view?.id)?.show()
  }
  const toggle = view => {
    if (!view?.agent) return
    const { session, paused } = view.agent
    if (!paused) show(view)
    void send({ op: 'toggle', id: view.id, session, paused }).catch(view.fail)
  }
  const titles = {}
  async function reference(id, chat) {
    const { mention, title } = await send({ op: 'mention', id, chat })
    titles[mention.slice(9, -1)] = title
    if (Object.keys(titles).length > 100) delete titles[Object.keys(titles)[0]]
    return mention
  }
  const state = {
    id: client, titles,
    choices(chat) {
      return browser.pages().filter(page => {
        const tab = views.get(page.view.guestId)?.agent
        return !tab || (tab.chat === chat && !tab.paused)
      }).map(page => ({
        title: page.view.info().title || page.view.info().url.split('/')[2] || t('网页'),
        selected: browser.visiblePage()?.view === page.view,
        mention: () => reference(page.view.guestId, chat),
      }))
    },
    async context(chat, text) {
      const tokens = [...new Set(text.match(/@Browser\[[a-f0-9]{12}\]/g))].slice(0, 9)
      await visible
      return send({ op: 'context', chat, text: tokens.join(' ') })
    },
    async annotate(chat, cancel) {
      const page = browser.visiblePage()
      if (!page) throw Error(translate('请在侧栏打开要批注的网页', 'Open the page in the side panel first'))
      const id = page.view.guestId
      const mention = await reference(id, chat)
      const result = await annotatePage(page, cancel, (_, { target, region }) =>
        send({ op: 'annotate', id, chat, target, region }), translate)
      if (!result) return
      await state.context(chat, mention)
      return { ...result, mention }
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    snapshot(id, session) { return (lookup(id, session) ?? lookup(id))?.agent },
    focus(id) { show(lookup(id)) },
    toggle(id) { toggle(lookup(id)) },
  }
  async function watch() {
    while (!signal.aborted) {
      try {
        const initial = version == null
        const snapshot = await (initial ? ready : call({ op: 'watch', version }))
        if (signal.aborted) return
        if (initial) { tunnel = snapshot.tunnel; stun = snapshot.stun }
        version = snapshot.version
        if (!provided) {
          ctx.provide('agent.browser', state)
          ctx.emit('agent.browser.ready')
          provided = true
        }
        for (const page of snapshot.pages) {
          if (closing.has(page.id) || creating.has(page.id)) continue
          if (!views.has(page.id)) restore(page)
          views.get(page.id)?.update(page)
        }
        const ids = new Set(snapshot.pages.map(page => page.id))
        for (const id of closing) if (!ids.has(id)) closing.delete(id)
        for (const view of views.values()) if (view.known && !ids.has(view.id)) view.remove()
        if (focus !== snapshot.focus && snapshot.current) show(views.get(snapshot.current))
        if (snapshot.current !== browser.visiblePage()?.view.guestId && active === undefined) syncVisible()
        focus = snapshot.focus
        notify()
      } catch (e) {
        if (signal.aborted) return
        await sleep(1100)
        if (signal.aborted) return
        if (version == null || e.code === 'BROWSER_CLOSED') connect()
      }
    }
  }
  function connect() {
    version = undefined
    ready = call({ op: 'connect', english: ctx.get('locale').current === 'en' })
    ready.catch(() => {})
  }
  connect()
  void watch()

  function bind({ id, tab, surface, node, update, failed, remove, fail, viewport, onFocus, signal: lifetime }) {
    const status = streamStatus(tab, preferences, lifetime)
    node.append(status.node)
    let input, resize
    const { image, keyboard, target } = remoteInput(surface, events => {
      if (!input?.(events)) return send({ op: 'input', id, events })
    }, fail, lifetime)
    const transfer = transfers(node, data => send({ ...data, id }), fail, lifetime)
    keyboard.onfocus = onFocus
    let visible = false, stream, controls, size, override, src, preview
    function redraw() {
      const agent = view.agent
      if (agent) {
        controls ??= browserControls(node, () => toggle(view), translate)
        controls.render(agent)
      }
      const mode = document.hidden ? null : visible ? 'live' : agent?.running && !agent.paused ? 'preview' : null
      const key = mode === 'preview' ? mode + agent.session : mode
      if (stream?.key === key) return
      stream?.abort()
      stream = input = null
      if (mode) {
        stream = new AbortController()
        stream.key = key
        if (mode === 'preview') void frames(stream.signal, true, agent.session)
        else input = liveVideo({
          target, signal: stream.signal, token: randomId, tunnel, stun, fail, preferences,
          status: status.update, ping: cancel => call({ op: 'ping' }, cancel),
          jpeg: cancel => frames(cancel, false),
          request: (data, cancel) => call({ id, op: 'video', ...data }, cancel),
          async packets(token, sequence, slow, cancel) {
            const response = await fetch('/api/resources/browser', {
              method: 'POST', signal: cancel, headers: { 'content-type': 'application/json', 'x-flowx-resource': '1' },
              body: JSON.stringify({ client, id, op: 'video', action: 'read', token, sequence, slow }),
            })
            if (!response.ok) throw Error()
            return response.arrayBuffer()
          },
        })
      }
    }
    function resized() {
      if (stream?.key !== 'live') return
      clearTimeout(resize)
      resize = setTimeout(() => {
        if (stream?.key !== 'live') return
        stream.key = null
        redraw()
      }, 180)
    }
    async function frames(cancel, small, session) {
      let since = -1
      while (!cancel.aborted) {
        try {
          const response = await fetch('/api/resources/browser', {
            method: 'POST', signal: cancel, headers: { 'content-type': 'application/json', 'x-flowx-resource': '1' },
            body: JSON.stringify({ client, op: 'frame', id, since, preview: small, session,
              ...preferences.current, connecting: target.dataset.transport === 'connecting' }),
          })
          if (!response.ok) throw Error()
          since = +response.headers.get('x-flowx-frame')
          if (response.status === 204) continue
          const blob = await response.blob()
          if (cancel.aborted) return
          const next = URL.createObjectURL(blob)
          if (small) {
            if (preview) URL.revokeObjectURL(preview)
            preview = next
            view.agent = { ...view.agent, preview }
            notify()
            await sleep(300)
          } else {
            image.src = next
            if (src) URL.revokeObjectURL(src)
            src = next
            await image.decode().catch(() => {})
          }
        } catch { if (!cancel.aborted) await sleep(750) }
      }
    }
    const view = { id, fail, remove, update(data) {
      view.known = true
      transfer(data)
      if (data.failure) failed(data.failure)
      else update(data)
      if (data.agent?.session !== view.agent?.session || (data.agent?.paused && (!data.agent.handoff?.pending || visible))) {
        if (preview) URL.revokeObjectURL(preview)
        preview = undefined
      }
      view.agent = data.agent && { ...data.agent, visible, preview }
      target.style.cursor = data.cursor || 'default'
      if (JSON.stringify(override) !== JSON.stringify(data.override)) {
        override = data.override
        viewport(override || null)
        resized()
      }
      redraw()
    } }
    creating.delete(id)
    views.set(id, view)
    document.addEventListener('visibilitychange', redraw, { signal: lifetime })
    window.addEventListener('online', resized, { signal: lifetime })
    lifetime.addEventListener('abort', () => {
      clearTimeout(resize)
      views.delete(id)
      stream?.abort()
      if (src) URL.revokeObjectURL(src)
      if (preview) URL.revokeObjectURL(preview)
      notify()
    }, { once: true })
    return {
      translate: status.translate,
      visible(value) {
        if (!value) status.close()
        visible = value
        if (view.agent) { view.agent = { ...view.agent, visible }; notify() }
        queueMicrotask(syncVisible)
        redraw()
      },
      layout(scale) {
        if (!visible || override || !surface.clientWidth || !surface.clientHeight) return
        const zoom = Math.min(5, Math.max(.1, scale))
        const width = Math.min(4096, surface.clientWidth), height = Math.min(4096, surface.clientHeight)
        const key = [width, height, zoom].join()
        if (key === size) return
        if (size) resized()
        size = key
        send({ op: 'resize', id, width, height, zoom }).catch(() => { size = null })
      },
    }
  }
  async function resourcePage(id, action) {
    if (action.type === 'prepare') {
      creating.add(id)
      try { return await send({ op: 'create', id, visible: browser.visiblePage()?.view.guestId === id }) }
      catch (e) { creating.delete(id); throw e }
    }
    if (action.type === 'close') {
      if (signal.aborted) return
      creating.delete(id)
      closing.add(id)
      return send({ op: 'close', id })
    }
    if (action.type === 'screenshot' || action.type === 'print') {
      const result = await send({ op: action.type, id })
      const screenshot = !!result.png
      const blob = await (await fetch('data:' + (screenshot ? 'image/png' : 'application/pdf') + ';base64,' + (result.png || result.pdf))).blob()
      if (screenshot && navigator.clipboard?.write && window.ClipboardItem) {
        try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); return true } catch {}
      }
      download(blob, screenshot ? 'Flowx.png' : 'Flowx.pdf')
      return 'download'
    }
    return send({ op: 'page', id, action })
  }
  return { bind, resourcePage, syncVisible }
}
