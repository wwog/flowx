// Injected only into trusted Electron workbench windows.
async function native(tab, action) {
  const result = await window.__FLOWX_NATIVE__.invoke('agent_browser', { id: tab.page.view.guestId, action })
  if (result?.error) throw Error(result.error)
  return result
}
const stop = tab => {
  clearTimeout(tab.timer)
  tab.cursor.hidden = true
  tab.pointer = undefined
  void native(tab, { type: 'cancel' }).catch(() => {})
}
export const inject = ['desktop', 'resourceBrowser']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const english = () => window.__FLOWX_CLIENT__.get('locale').current === 'en'
const t = (zh, en) => english() ? en : zh

async function thumbnail(tab) {
  const { data, ratio } = await native(tab, { type: 'capture', preview: true })
  return { src: 'data:image/jpeg;base64,' + data, ratio }
}

export function apply(ctx) {
  const desktop = ctx.get('desktop')
  const browser = ctx.get('resourceBrowser')
  const client = crypto.randomUUID()
  const lifetime = new AbortController()
  const { signal } = lifetime
  const tabs = new Map()
  const sessions = new Map()
  const approvals = new Map()
  const active = new Map()
  const listeners = new Set()
  const jobs = new Map()
  const send = data => desktop.browserRequest({ ...data, client }, signal)
  async function info(tab) {
    if (tab.userOwned) return { userControlled: true }
    const { url, title } = await tab.page.view.invoke({ type: 'state' })
    return { url, title }
  }
  const changed = () => { for (const listener of listeners) listener() }
  // The composer only carries opaque references. Pin the page and navigation
  // locally. Never use a different tab when the selected target disappears.
  const mentions = new Map()
  const owner = page => [...tabs.values()].find(tab => tab.page.view === page.view)
  const accessible = (page, chat) => {
    const tab = owner(page)
    return !tab || (tab.chat === chat && !tab.userOwned)
  }
  async function readPage(page) {
    const { url, title, loading } = await page.view.invoke({ type: 'state' })
    if (loading || !/^https?:/.test(url)) throw Error(t('请等待网页加载完成', 'Wait for the page to load'))
    return { url, title }
  }
  function reference(page, pinned) {
    const token = crypto.randomUUID().replaceAll('-', '').slice(0, 12)
    mentions.set(token, { page, ...pinned })
    page.view.signal.addEventListener('abort', () => mentions.delete(token), { once: true })
    if (mentions.size > 100) mentions.delete(mentions.keys().next().value)
    return '@Browser[' + token + ']'
  }
  const stale = () => Error(t('引用的网页已变化，请重新选择', 'The referenced tab changed. Select it again.'))
  async function resolveMention(token) {
    const saved = mentions.get(token)
    if (!saved || saved.page.view.signal.aborted) throw stale()
    const now = await readPage(saved.page)
    if (saved.url !== now.url || saved.title !== now.title) throw stale()
    return saved.page
  }
  const state = {
    id: client,
    choices(chat) {
      return browser.pages().filter(page => accessible(page, chat)).map(page => ({
        title: page.view.info().title || page.view.info().url.split('/')[2] || t('网页', 'Page'),
        selected: browser.visiblePage()?.view === page.view,
        async mention() { return reference(page, await readPage(page)) },
      }))
    },
    async context(chat, text) {
      const selected = [...new Set(Array.from(text.matchAll(/@Browser\[([a-f0-9]{12})\]/g), m => m[1]))]
      if (selected.length > 8) throw Error(t('最多引用 8 个网页', 'Mention up to 8 tabs'))
      for (const token of selected) if (!accessible(await resolveMention(token), chat)) throw stale()
      const visible = browser.visiblePage()
      const raw = visible && accessible(visible, chat) ? visible.view.info().url : undefined
      const url = raw?.split(/[?#]/, 1)[0]
      return { count: browser.pages().filter(page => accessible(page, chat)).length, url, mentions: selected,
        pending: [...tabs.values()].some(tab => tab.chat === chat && tab.userOwned) }
    },
    async annotate(chat, cancelled) {
      const page = browser.visiblePage()
      if (!page) throw Error(t('请在侧栏打开要批注的网页', 'Open the page in the side panel first'))
      if (!accessible(page, chat)) throw stale()
      const initial = await readPage(page)
      const result = await annotate(page, cancelled)
      if (!result) return
      const now = await readPage(page)
      if (browser.visiblePage()?.view !== page.view || now.url !== initial.url || !accessible(page, chat)) throw stale()
      return { ...result, mention: reference(page, now) }
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    snapshot(id, session) { return (sessions.get(session) ?? tabs.get(id))?.display },
    focus(id) { tabs.get(id)?.page.show() },
    toggle(id) {
      const tab = tabs.get(id)
      if (!tab?.session) return
      if (!tab.paused) tab.page.show()
      pause(tab, !tab.paused)
      if (tab.ended && !tab.paused) end(tab.session)
    },
  }
  function render(tab) {
    const { paused, session, status, label, toggle, preview } = tab
    if (!tab.visible && preview) tab.ratio = Math.max(1.5, preview.ratio)
    status.hidden = !session
    status.classList.toggle('rb-agent-live', !!session)
    status.classList.toggle('rb-agent-paused', paused)
    clearTimeout(tab.timer)
    if (session && !paused && !tab.visible && !tab.refreshing) tab.timer = setTimeout(() => refresh(tab), 300)
    label.textContent = paused ? t('你正在控制浏览器', 'You’re in control') : tab.title
    toggle.textContent = paused ? t('交还控制', 'Return control') : t('接管', 'Take over')
    tab.display = { id: tab.id, paused, visible: tab.visible, preview: preview?.src, ratio: tab.ratio,
      handoff: tab.handoff,
      pointer: tab.pointer, running: !!session, session: session ?? tab.display?.session }
    changed()
    tab.page.view.layout()
  }
  // Do not send frames to the model unless it explicitly requested a screenshot.
  async function refresh(tab) {
    const { session, epoch } = tab
    if (signal.aborted || !session || tab.paused || tab.visible) return
    tab.refreshing = true
    try {
      const preview = await thumbnail(tab)
      if (!signal.aborted && session === tab.session && epoch === tab.epoch && !tab.visible) {
        tab.preview = preview
      }
    } catch {
      // During navigation Chromium may not have presented the next frame yet.
    } finally {
      tab.refreshing = false
      if (!signal.aborted && !tab.page.view.signal.aborted && tab.session && !tab.visible && !tab.paused) render(tab)
    }
  }
  // A Chromium guest can take focus even when its host element is inert.
  // Return it only if a background agent tab displaced the current editor.
  let editor
  window.addEventListener('focusout', ({ target }) => {
    editor = target.matches?.('input,textarea,[contenteditable=true]') ? new WeakRef(target) : undefined
  }, { capture: true, signal })
  window.addEventListener('focus', ({ target }) => {
    if (target === window) return
    const previous = editor?.deref()
    editor = undefined
    if (!previous?.isConnected || target.localName !== 'webview') return
    const tab = [...sessions.values()].find(t => !t.visible && t.page.view.node.contains(target))
    if (tab) previous.focus({ preventScroll: true })
  }, { capture: true, signal })
  window.addEventListener('flowx-browser-cursor', ({ detail }) => {
    const tab = [...sessions.values()].find(t => t.page.view.guestId === detail.id)
    if (!tab || tab.paused) return
    tab.pointer = { left: detail.x * 100 + '%', top: detail.y * 100 + '%' }
    Object.assign(tab.cursor.style, tab.pointer)
    tab.cursor.hidden = false
    render(tab)
  }, { signal })
  function pause(tab, paused, handoff) {
    tab.handoff = handoff
    tab.userOwned = tab.paused = paused
    if (paused) tab.keep = 'handoff'
    void native(tab, { type: 'privacy', paused }).catch(() => {})
    if (paused) {
      stop(tab)
      // Only keep the last pre-handoff frame while the card is waiting for
      // the user to open it. No preview or inspection during manual input.
      if (!handoff || tab.visible) tab.preview = undefined
    }
    tab.epoch = (tab.epoch || 0) + 1
    render(tab)
  }
  function finishTurn(job) {
    const tab = sessions.get(job.session)
    if (tab?.paused) {
      tab.ended = true
      render(tab)
    } else end(job.session)
    for (const tab of tabs.values()) {
      if (tab.chat !== job.chat || tab.userOwned || !tab.created) continue
      if (tab.keep === 'temporary') void tab.page.close()
      else if (tab.keep === 'handoff') tab.keep = 'temporary'
    }
  }
  function end(session) {
    approvals.delete(session)
    const tab = sessions.get(session)
    if (!tab) return
    sessions.delete(session)
    stop(tab)
    tab.page.view.viewport(null)
    tab.session = null
    if (tab.paused) tab.preview = undefined
    tab.handoff = undefined
    tab.paused = false
    render(tab)
  }
  function connect(chat, page, created, keep) {
    if (!page) throw Error('Open a visible browser tab first')
    const existing = [...tabs.values()].find(tab => tab.page.view === page.view)
    if (existing) return existing
    const status = document.createElement('div')
    status.className = 'rb-agent-bar'
    const label = document.createElement('span')
    const toggle = document.createElement('button')
    toggle.type = 'button'
    status.append(label, toggle)
    page.view.node.firstElementChild.after(status)
    const cursor = document.createElement('span')
    cursor.className = 'rb-agent-cursor'
    cursor.hidden = true
    page.view.node.querySelector('.rb-viewport').append(cursor)
    const tab = { id: crypto.randomUUID(), cursor, page, status, label, toggle, chat, paused: false,
      created, keep: created ? keep ?? 'temporary' : 'deliverable' }
    toggle.onclick = () => state.toggle(tab.id)
    tabs.set(tab.id, tab)
    const detach = page.view.onVisibility(visible => {
      tab.visible = visible
      if (visible && tab.paused) {
        tab.preview = undefined
        if (tab.handoff) tab.handoff.pending = false
      }
      if (tab.display) render(tab)
    })
    page.view.signal.addEventListener('abort', () => {
      detach()
      clearTimeout(tab.timer)
      tabs.delete(tab.id)
      if (active.get(chat) === tab.id) active.delete(chat)
      if (tab.session) sessions.delete(tab.session)
      changed()
    }, { once: true })
    return tab
  }
  async function run({ chat, command, session }, cancel) {
    const { action, tab: id, title, ...params } = command
    signal.throwIfAborted()
    cancel.throwIfAborted()
    const current = sessions.get(session)
    if (action === 'finish') {
      if (current?.paused) throw Error('User has taken control. End this turn and wait for their reply.')
      end(session)
      return { tab: current?.id ?? active.get(chat), result: 'Finished' }
    }
    if (action !== 'tabs' && [...tabs.values()].some(t => t.chat === chat && t.userOwned)) {
      throw Error('End this turn and wait for the user to return control.')
    }
    if (action === 'prepareAttach') {
      const page = id ? await resolveMention(id) : browser.visiblePage()
      if (!page || owner(page)?.userOwned) throw Error('Open an available browser tab first')
      const { url, loading } = await page.view.invoke({ type: 'state' })
      if (loading || !/^https?:/.test(url)) throw Error('Wait for the visible page to load')
      approvals.set(session, { view: page.view, url, id })
      return { origin: new URL(url).origin }
    }
    let approved
    if (action === 'attach') {
      const pinned = approvals.get(session)
      approvals.delete(session)
      approved = id ? await resolveMention(id) : browser.visiblePage()
      if (!approved || approved.view !== pinned?.view || pinned.id !== id) throw Error('The selected tab changed. Request approval again.')
      const { url, loading } = await approved.view.invoke({ type: 'state' })
      if (loading || url !== pinned.url || (!id && browser.visiblePage()?.view !== approved.view)) throw Error('The approved page changed')
      cancel.throwIfAborted()
    }
    if (action === 'tabs') return { tab: active.get(chat), result: await Promise.all([...tabs.values()]
      .filter(tab => tab.chat === chat).map(async tab => ({ id: tab.id, ...await info(tab) }))) }
    const tab = action === 'open' ? connect(chat, browser.createPage(params.url), true, params.keep)
      : action === 'attach' ? connect(chat, approved, false) : tabs.get(id ?? active.get(chat))
    if (!tab || tab.chat !== chat) throw Error('No matching tab in this conversation. Use tabs or open.')
    if (tab.session && tab.session !== session) throw Error('Browser in use')
    if (action === 'mark') {
      tab.keep = params.keep
      return { tab: tab.id, result: { keep: tab.keep } }
    }
    if (action === 'close') { await tab.page.close(); return { tab: tab.id, result: 'Closed' } }
    if (sessions.get(session) !== tab) end(session)
    if (tab.display?.session !== session) tab.preview = undefined
    sessions.set(session, tab)
    active.set(chat, tab.id)
    tab.ended = false
    tab.session = session
    tab.title = title
    const { page } = tab
    cancel.addEventListener('abort', () => stop(tab), { once: true })
    if (action === 'focus' || params.visible || action === 'upload' || action === 'download') page.show()
    render(tab)
    const epoch = tab.epoch
    function check() {
      signal.throwIfAborted()
      cancel.throwIfAborted()
      page.view.signal.throwIfAborted()
      if (tab.session !== session || tab.paused || tab.epoch !== epoch) throw Error('Browser control paused')
    }
    if (action === 'takeover') {
      if (!tab.paused) pause(tab, true, { reason: params.reason, title, pending: !tab.visible })
      return { tab: tab.id, result: { waitingForUser: true, instruction: 'End this turn. Continue after the user returns control and replies.' } }
    }
    await page.view.ready
    await frame()
    check()
    const call = async (type, args = {}) => {
      check()
      const result = await (['navigate', 'reload', 'back', 'forward', 'state'].includes(type)
        ? page.view.invoke({ type, ...args }) : native(tab, { type, ...args }))
      check()
      return result
    }
    const navigating = ['navigate', 'reload', 'back', 'forward'].includes(action)
    if (navigating) await call(action, params)
    if (action === 'open' || action === 'attach' || navigating) {
      await sleep(100)
      for (let i = 0; i < 100 && (await call('state'))?.loading; i++) await sleep(100)
    }
    let image, result
    if (action === 'screenshot') {
      const capture = await call('capture', params)
      image = capture.data
      result = { ...await info(tab), ...capture.viewport }
      check()
    } else if (action === 'viewport') {
      page.view.viewport(params.reset ? null : params)
      await frame()
      await frame()
      result = await call('snapshot')
    } else if (action === 'wait') {
      const deadline = performance.now() + (params.timeoutMs ?? 10000)
      for (;;) {
        result = await call('wait', params)
        if (result.matched !== false) break
        if (performance.now() >= deadline) throw Error('Browser condition timed out')
        await sleep(120)
      }
    } else if (navigating || ['snapshot', 'open', 'attach', 'focus'].includes(action)) {
      result = await call('snapshot', params)
    } else {
      result = await call(action, params)
      if (result?.newTabUrl) {
        return run({ chat, session, command: { action: 'open', title, url: result.newTabUrl } }, cancel)
      }
      // Let edits, selections and other input paint before refreshing the local preview.
      await frame()
    }
    // The preview stays in this window. Only an explicit screenshot tool call sends pixels to the model.
    try {
      check()
      const preview = await thumbnail(tab)
      check()
      tab.preview = preview
      render(tab)
    } catch { check() }
    return { tab: tab.id, image, result }
  }
  async function execute(job) {
    const abort = new AbortController()
    jobs.set(job.id, abort)
    let reply
    try { reply = await run(job, abort.signal) }
    catch (e) { reply = { error: String(e?.message || e) } }
    finally { jobs.delete(job.id) }
    if (!abort.signal.aborted && !signal.aborted) await send({ op: 'reply', request: job.id, reply })
  }
  async function poll() {
    let registered = false
    while (!signal.aborted) {
      try {
        if (!registered) {
          if (!(await send({ op: 'connect' }))?.ok) return
          registered = true
          ctx.provide('agent.browser', state)
          ctx.emit('agent.browser.ready')
        }
        const next = await send({ op: 'poll' })
        if (!next) return
        const job = next.job
        if (!job) continue
        if (job.command.action === 'cancel') {
          jobs.get(job.id)?.abort()
          if (!sessions.get(job.session)?.paused) end(job.session)
        }
        else if (job.command.action === 'end') finishTurn(job)
        else void execute(job).catch(() => end(job.session))
      } catch { if (!signal.aborted) await sleep(1000) }
    }
  }
  ctx.on('locale/change', () => { for (const tab of sessions.values()) render(tab) })
  ctx.effect(() => {
    void poll()
    return () => {
      lifetime.abort()
      void desktop.browserRequest({ op: 'disconnect', client }).catch(() => {})
      for (const tab of tabs.values()) {
        stop(tab)
        tab.status.remove()
        tab.cursor.remove()
      }
      tabs.clear()
      approvals.clear()
      sessions.clear()
      changed()
    }
  })
}

// The selection layer belongs to the workbench. Guest content cannot submit
// an annotation. Nothing is attached or sent until the user makes a selection.
function annotate(page, cancelled) {
  const area = page.view.node.querySelector('.rb-viewport')
  const overlay = document.createElement('div')
  overlay.className = 'rb-annotate'
  overlay.tabIndex = 0
  const hint = document.createElement('span')
  hint.textContent = t('点击元素或拖选区域，Esc 取消', 'Click an element or drag an area. Esc to cancel')
  const rect = document.createElement('div')
  overlay.append(hint, rect)
  area.append(overlay)
  overlay.focus({ preventScroll: true })
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, cancelled, page.view.signal])
  return new Promise((resolve, reject) => {
    function done(value, error) {
      overlay.remove()
      if (error) reject(error)
      else resolve(value)
      stop.abort()
    }
    if (signal.aborted) return done()
    signal.addEventListener('abort', () => { overlay.remove(); resolve() }, { once: true })
    document.addEventListener('keydown', e => { if (e.key === 'Escape') done() }, { signal })
    document.addEventListener('pointerdown', e => { if (!overlay.contains(e.target)) done() }, { signal, capture: true })
    overlay.onpointerdown = event => {
      if (event.button !== 0) return
      event.preventDefault()
      const bounds = overlay.getBoundingClientRect()
      const x = event.clientX - bounds.x, y = event.clientY - bounds.y
      overlay.setPointerCapture(event.pointerId)
      const draw = e => {
        const a = Math.min(bounds.width, Math.max(0, e.clientX - bounds.x))
        const b = Math.min(bounds.height, Math.max(0, e.clientY - bounds.y))
        const left = Math.min(x, a), top = Math.min(y, b), width = Math.abs(x - a), height = Math.abs(y - b)
        Object.assign(rect.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' })
        return width > 5 && height > 5 && { x: left / bounds.width, y: top / bounds.height,
          width: width / bounds.width, height: height / bounds.height }
      }
      overlay.onpointermove = draw
      overlay.onpointercancel = () => done()
      overlay.onpointerup = async e => {
        try {
          const region = draw(e)
          if (region) {
            const { data } = await native({ page }, { type: 'capture', region })
            done({ text: t('网页选区', 'Page region'), image: 'data:image/jpeg;base64,' + data })
          } else {
            const hit = await native({ page }, { type: 'annotate', target: { x: x / bounds.width, y: y / bounds.height } })
            done({ text: t('网页批注', 'Page annotation') + ' ' + JSON.stringify(hit) })
          }
        } catch (e) { done(null, e) }
      }
    }
  })
}
