(() => {
  if (window !== window.top || location.origin !== '__FLOWX_ORIGIN__' || location.pathname !== '/flowx/status') return
  const send = action => window.__FLOWX_NATIVE__.invoke('status_action', { action }).catch(console.error)
  const css = `
    :root { color-scheme:light dark; background:transparent; overflow:hidden;
      --ink:#162138; --muted:#505d73; --line:#263d641c; --rim:#ffffffb8; --card:#ffffff6b;
      --glass:linear-gradient(145deg,#ffffff69,#f2f7ff42); --accent:#215cc5; --ok:#096f50; --warn:#a8450c }
    @media (prefers-color-scheme:dark) {
      :root { --ink:#f7f9ff; --muted:#c0cada; --line:#dce7ff26; --rim:#ffffff32; --card:#ffffff0d;
        --glass:linear-gradient(145deg,#33436149,#11182648); --accent:#88bbff; --ok:#6ee3b4; --warn:#ffb074 }
    }
    * { box-sizing:border-box; cursor:default }
    body { margin:0; background:transparent; color:var(--ink);
      user-select:none; -webkit-font-smoothing:antialiased; font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif; font-variant-numeric:tabular-nums }
    .glass { padding:13px 15px; display:flex; flex-direction:column; gap:12px;
      background:var(--glass); border:1px solid var(--rim); border-radius:18px; overflow:hidden;
      box-shadow:inset 0 1px 0 #fff2; transform-origin:50% top;
      -webkit-backdrop-filter:blur(24px) saturate(150%); backdrop-filter:blur(24px) saturate(150%) }
    @media (prefers-reduced-transparency:reduce) {
      .glass { background:Canvas; -webkit-backdrop-filter:none; backdrop-filter:none }
    }
    header, h2, li button { display:flex; align-items:center; gap:7px }
    header { height:22px }
    header b { font-size:16px; letter-spacing:-.4px }
    small, span { font-size:12px; color:var(--muted) }
    #health { margin-left:auto; color:var(--ok); font-weight:550 }
    #health::before, li button::before { content:""; display:inline-block; width:7px; height:7px; border-radius:50% }
    #health::before { background:currentColor; margin-right:6px; vertical-align:1px }
    #health.offline, .warn { color:var(--warn) }
    main { display:grid; grid-template-columns:repeat(4,1fr); border:1px solid var(--line); height:66px;
      border-radius:12px; background:var(--card); box-shadow:inset 0 1px 0 #fff2; padding:10px 0; text-align:center }
    main > :not(:first-child) { border-left:1px solid var(--line) }
    main b { display:block; font-size:19px; line-height:1.25; margin-bottom:2px }
    #running.active { color:var(--accent) }
    :focus-visible { outline:2px solid var(--accent); outline-offset:-2px }
    button { font:inherit; border:0; background:none; border-radius:0; padding:0; color:inherit }
    #history:enabled span { color:var(--warn) }
    #history-hint { position:absolute; top:32px; right:16px; padding:4px 9px; border-radius:7px;
      background:var(--ink); color:Canvas; font-size:12px; box-shadow:0 3px 12px #0002 }
    #history-hint::after { content:''; position:absolute; inset:100% 0 auto; height:3px }
    button:enabled:hover { background:var(--line) }
    h2 { margin:0 0 6px; font-size:13px; height:18px }
    h2 span { margin-left:auto; font-weight:400 }
    ul { padding:0; margin:0; max-height:150px; overflow:auto; overscroll-behavior:contain; scrollbar-gutter:stable }
    @supports not (scrollbar-gutter:stable) { ul { overflow-y:scroll } }
    @media (prefers-contrast:no-preference) { ul { scrollbar-width:thin } }
    li { height:30px; list-style:none }
    li button { width:100%; height:100%; padding:0 6px; border-radius:6px; text-align:left }
    li button::before { flex:none; background:var(--ok) }
    li + li { border-top:1px solid var(--line) }
    li b { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-weight:500 }
    li small { margin-left:auto; flex:none }
  `

  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    const glass = document.createElement('div')
    glass.className = 'glass'
    document.body.append(glass)
    glass.innerHTML = `
      <header><b>Flowx</b><small>v__FLOWX_VERSION__</small><span id="health" role="status">连接中</span></header>
      <main>
        <div><b id="workflows">—</b><span>工作流</span></div>
        <div><b id="running">—</b><span>运行中</span></div>
        <div><b id="waiting">—</b><span>等待中</span></div>
        <button id="history" disabled aria-describedby="history-hint"><b id="interrupted">—</b><span>已中断</span></button>
      </main>
      <div id="history-hint" role="tooltip" hidden>查看所有工作流的中断记录</div>
      <section id="members" hidden>
        <h2>互联协议<span id="count"></span></h2>
        <ul aria-label="在线设备"></ul>
      </section>`
    const get = id => document.getElementById(id)
    const health = get('health')
    const history = get('history')
    const hint = get('history-hint')
    let hintTimer
    function hideHint() {
      clearTimeout(hintTimer)
      hint.hidden = true
    }
    function showHint(event) {
      if (history.disabled || event.pointerType === 'touch' || event.buttons ||
          event.type === 'focus' && !history.matches(':focus-visible')) return
      clearTimeout(hintTimer)
      hintTimer = setTimeout(() => { hint.hidden = false }, 240)
    }
    history.onpointerenter = history.onfocus = showHint
    history.onpointerleave = hint.onpointerleave = event => {
      if (!history.contains(event.relatedTarget) && !hint.contains(event.relatedTarget)) hideHint()
    }
    history.onblur = history.onpointerdown = hideHint
    window.addEventListener('blur', hideHint)
    const members = get('members')
    const list = members.querySelector('ul')
    const rows = new Map()
    const events = new EventSource('/api/status/events')
    function render(event) {
      const snapshot = event && JSON.parse(event.data)
      const running = snapshot?.running
      const waiting = snapshot && snapshot.waiting + snapshot.retry_wait
      const counts = { workflows: snapshot?.workflows, running, waiting, interrupted: snapshot?.interrupted }
      for (const [id, value] of Object.entries(counts)) get(id).textContent = value ?? '—'
      get('running').classList.toggle('active', !!running)
      get('interrupted').classList.toggle('warn', !!snapshot?.interrupted)
      history.disabled = !snapshot?.interrupted
      if (history.disabled) hideHint()
      health.textContent = !snapshot ? '主机离线' : running ? '正在运行' : '主机在线'
      health.classList.toggle('offline', !snapshot)
      send(snapshot ? { type:'status', ...counts } : { type:'offline' })
    }

    let requestedHeight = window.innerHeight
    function showDevices(devices) {
      const online = devices.filter(device => device.online)
      const ids = new Set(online.map(device => device.id))
      const previous = rows.size
      for (const [id, row] of rows) {
        if (ids.has(id)) continue
        row.remove()
        rows.delete(id)
      }
      online.forEach(({ id, name, mode }, index) => {
        let row = rows.get(id)
        if (!row) {
          row = document.createElement('li')
          const label = document.createElement('b')
          label.textContent = name
          const via = document.createElement('small')
          via.textContent = mode === 'lan' ? '局域网' : '远程'
          const button = document.createElement('button')
          button.type = 'button'
          button.setAttribute('aria-label', name + '，' + via.textContent + '，打开互联协议')
          button.onclick = () => send({ type:'openDeviceLink', id })
          button.append(label, via)
          row.append(button)
          rows.set(id, row)
        }
        if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null)
      })
      if (rows.size === previous) return
      members.hidden = !rows.size
      get('count').textContent = rows.size + ' 台在线'
      if (list.scrollHeight > list.clientHeight) list.tabIndex = 0
      else list.removeAttribute('tabindex')
      // Measure layout, unaffected by the scale transform during the opening animation.
      const height = glass.offsetHeight
      if (height !== requestedHeight) {
        requestedHeight = height
        send({ type:'resize', height })
      }
    }

    let request, timer
    function stop() {
      clearTimeout(timer)
      request?.abort()
      request = undefined
    }
    async function readDevices() {
      stop()
      if (!window.__flowxPanelOpen || health.classList.contains('offline')) return
      const current = request = new AbortController()
      let poll = true
      try {
        const response = await fetch('/api/device-link/devices', {
          headers: { 'x-flowx-desktop': '__FLOWX_SERVER_KEY__' }, signal:current.signal, redirect:'error',
        })
        if (!response.ok && response.status !== 404) throw new Error()
        const devices = response.ok ? await response.json() : []
        if (request !== current) return
        showDevices(devices)
        // Pairing changes wake an empty panel. Paired devices can come back via heartbeat.
        poll = devices.length > 0
      } catch {
        if (request === current) showDevices([])
      } finally {
        if (request === current) {
          request = undefined
          if (poll) timer = setTimeout(readDevices, 2000)
        }
      }
    }
    events.addEventListener('hello', event => {
      render(event)
      if (!request) readDevices()
    })
    events.addEventListener('status', render)
    events.addEventListener('device-link', readDevices)
    events.addEventListener('error', () => {
      stop()
      showDevices([])
      render(null)
    })
    history.onclick = () => { hideHint(); send({ type:'openInterrupted' }) }
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      const showing = !hint.hidden
      hideHint()
      if (!showing) send({ type:'hide' })
    })
    function reveal() {
      window.__flowxPanelOpen = true
      if (window.matchMedia && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        glass.animate?.([
          { opacity:0, transform:'translateY(-7px) scale(.96)' },
          { opacity:1, transform:'translateY(0) scale(1)' },
        ], { duration:200, easing:'cubic-bezier(.2,.8,.25,1)' })
      }
      readDevices()
    }
    window.addEventListener('flowx-panel-open', reveal)
    window.addEventListener('flowx-panel-close', () => {
      window.__flowxPanelOpen = false
      hideHint()
      stop()
      showDevices([])
    })
    if (window.__flowxPanelOpen) reveal()
  }, { once:true })
})()
