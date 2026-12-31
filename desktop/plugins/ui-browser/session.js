const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Both workbench guests and headless desktop pages use this controller.
// Browser adapters provide the native page, layout and optional UI hooks.
export function browserSession({ browser, client, native, signal, t, frame, paint, annotate, previews = true }) {
  function stop(tab) {
    clearTimeout(tab.timer)
    tab.pointer = undefined
    void native(tab, { type: 'cancel' }).catch(() => {})
  }
  async function thumbnail(tab) {
    const { data, ratio } = await native(tab, { type: 'capture', preview: true })
    return { src: 'data:image/jpeg;base64,' + data, ratio }
  }
  const tabs = new Map()
  const sessions = new Map()
  const approvals = new Map()
  const active = new Map()
  const listeners = new Set()
  const jobs = new Map()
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
    const { url, title, loading, document } = await page.view.invoke({ type: 'state' })
    if (loading || !/^https?:/.test(url)) throw Error(t('请等待网页加载完成', 'Wait for the page to load'))
    return { url, title, document }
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
    if (saved.document !== now.document || saved.url !== now.url || saved.title !== now.title) throw stale()
    return saved.page
  }
  const state = {
    id: client,
    get titles() {
      return Object.fromEntries([...mentions].map(([key, page]) => [key, page.title || new URL(page.url).hostname]))
    },
    choices(chat) {
      return browser.pages().filter(page => accessible(page, chat)).map(page => ({
        title: page.view.info().title || page.view.info().url.split('/')[2] || t('网页', 'Page'),
        selected: browser.visiblePage()?.view === page.view,
        async mention() { return reference(page, await readPage(page)) },
      }))
    },
    async mention(page, chat) {
      if (!accessible(page, chat)) throw stale()
      return reference(page, await readPage(page))
    },
    async context(chat, text) {
      const selected = [...new Set(Array.from(text.matchAll(/@Browser\[([a-f0-9]{12})\]/g), m => m[1]))]
      if (selected.length > 8) throw Error(t('最多引用 8 个网页', 'Mention up to 8 tabs'))
      for (const token of selected) if (!accessible(await resolveMention(token), chat)) throw stale()
      const visible = browser.visiblePage()
      const raw = visible && accessible(visible, chat) ? visible.view.info().url : undefined
      const url = raw?.split(/[?#]/, 1)[0]
      const titles = selected.length ? state.titles : undefined
      return { titles: titles && Object.fromEntries(selected.map(key => [key, titles[key]])),
        count: browser.pages().filter(page => accessible(page, chat)).length, url, mentions: selected,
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
    const { paused, session, preview } = tab
    if (!tab.visible && preview) tab.ratio = Math.max(1.5, preview.ratio)
    clearTimeout(tab.timer)
    if (previews && session && !paused && !tab.visible && !tab.refreshing) tab.timer = setTimeout(() => refresh(tab), 300)
    tab.display = { id: tab.id, paused, visible: tab.visible, preview: preview?.src, ratio: tab.ratio,
      handoff: tab.handoff,
      pointer: tab.pointer, running: !!session, session: session ?? tab.display?.session }
    paint?.(tab)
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
    if (existing && existing.chat !== chat) throw Error('Tab belongs to another conversation')
    if (existing) return existing
    const tab = { id: crypto.randomUUID(), page, chat, paused: false,
      created, keep: created ? keep ?? 'temporary' : 'deliverable' }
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
      if (!page || owner(page)?.userOwned || (id && !accessible(page, chat))) throw Error('Open an available browser tab first')
      const { url, loading, document } = await page.view.invoke({ type: 'state' })
      if (loading || !/^https?:/.test(url)) throw Error('Wait for the visible page to load')
      approvals.set(session, { view: page.view, url, id, document })
      return { origin: new URL(url).origin }
    }
    let approved
    if (action === 'attach') {
      const pinned = approvals.get(session)
      approvals.delete(session)
      approved = id ? await resolveMention(id) : browser.visiblePage()
      if (!approved || !accessible(approved, chat) || approved.view !== pinned?.view || pinned.id !== id) throw Error('The selected tab changed. Request approval again.')
      const { url, loading, document } = await approved.view.invoke({ type: 'state' })
      if (loading || document !== pinned.document || url !== pinned.url || (!id && browser.visiblePage()?.view !== approved.view)) throw Error('The approved page changed')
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
    // Preview pixels stay outside tool results.
    if (!previews) return { tab: tab.id, image, result }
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
    if (!abort.signal.aborted && !signal.aborted) return reply
  }
  function cancel(id) {
    const job = jobs.get(id)
    job?.abort()
  }
  function pointer(detail) {
    const tab = [...sessions.values()].find(t => t.page.view.guestId === detail.id)
    if (!tab || tab.paused) return
    tab.pointer = { left: detail.x * 100 + '%', top: detail.y * 100 + '%' }
    render(tab)
  }
  function dispose() {
    for (const job of jobs.values()) job.abort()
    for (const tab of tabs.values()) {
      stop(tab)
      tab.controls?.remove()
    }
    tabs.clear()
    approvals.clear()
    sessions.clear()
    mentions.clear()
    changed()
  }
  return { state, sessions, owner, execute, cancel, finishTurn, end, render, pointer, dispose }
}
