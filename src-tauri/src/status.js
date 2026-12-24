(() => {
  if (window !== window.top || location.pathname !== '/flowx/status') return
  const send = action => window.__TAURI_INTERNALS__.invoke('status_action', { action }).catch(console.error)
  const css = `
    :root { color-scheme:light dark; background:transparent; overflow:hidden;
      --ink:#162138; --muted:#505d73; --line:#263d641c; --rim:#ffffffb8; --card:#ffffff6b;
      --glass:linear-gradient(145deg,#ffffff69,#f2f7ff42); --accent:#215cc5; --ok:#096f50; --warn:#a8450c }
    @media (prefers-color-scheme:dark) {
      :root { --ink:#f7f9ff; --muted:#c0cada; --line:#dce7ff26; --rim:#ffffff32; --card:#ffffff0d;
        --glass:linear-gradient(145deg,#33436149,#11182648); --accent:#88bbff; --ok:#6ee3b4; --warn:#ffb074 }
    }
    * { box-sizing:border-box }
    body { margin:0; background:transparent; color:var(--ink);
      user-select:none; font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif; font-variant-numeric:tabular-nums }
    .glass { height:100vh; padding:13px 15px; display:flex; flex-direction:column; gap:11px;
      background:var(--glass); border:1px solid var(--rim); border-radius:18px; overflow:hidden;
      box-shadow:inset 0 1px 0 #fff2; transform-origin:50% top;
      -webkit-backdrop-filter:blur(24px) saturate(150%); backdrop-filter:blur(24px) saturate(150%) }
    @media (prefers-reduced-transparency:reduce) {
      .glass { background:Canvas; -webkit-backdrop-filter:none; backdrop-filter:none }
    }
    header, section, .line, .provider { display:flex; align-items:center; gap:7px }
    header b { font-size:16px; letter-spacing:-.4px }
    small, span { font-size:12px; color:var(--muted) }
    #health { margin-left:auto; color:var(--ok); font-weight:550 }
    #health::before { content:""; display:inline-block; background:currentColor; width:7px; height:7px;
      border-radius:50%; margin-right:6px; vertical-align:1px }
    #health.offline, .warn { color:var(--warn) }
    main { display:grid; grid-template-columns:repeat(4,1fr); border:1px solid var(--line);
      border-radius:12px; background:var(--card); box-shadow:inset 0 1px 0 #fff2; padding:10px 0; text-align:center }
    main > :not(:first-child) { border-left:1px solid var(--line) }
    main b { display:block; font-size:19px; line-height:1.25; margin-bottom:2px }
    #running.active { color:var(--accent) }
    button { font:inherit; cursor:pointer; border:0; border-radius:8px; font-weight:550 }
    button:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
    #history { background:none; border-radius:0; padding:0; font-weight:inherit; color:inherit }
    #history:disabled { cursor:default }
    #history:enabled span { color:var(--warn); text-decoration:underline; text-underline-offset:3px }
    #history:enabled:hover { background:var(--line) }
    #refresh { padding:2px 4px; margin-left:auto; background:none; color:var(--accent); font-size:12px }
    #refresh:hover { background:var(--line) }
    #refresh:disabled { color:var(--muted); cursor:default }
    #refresh[aria-busy=true]::before { content:""; display:inline-block; margin-right:6px; vertical-align:-1px;
      width:9px; height:9px; border:1.5px solid currentColor; border-right-color:transparent; border-radius:50%;
      animation:spin .8s linear infinite }
    @keyframes spin { to { transform:rotate(1turn) } }
    @media (prefers-reduced-motion:reduce) { #refresh[aria-busy=true]::before { animation:none } }
    #providers { flex:1; overflow:auto; margin-top:-5px; scrollbar-width:thin }
    #providers > small { display:grid; place-items:center; text-align:center; height:100% }
    article + article { padding-top:10px; margin-top:10px; border-top:1px solid var(--line) }
    .provider { margin-bottom:6px; font-size:12px }
    .provider > * { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
    .provider span { margin-left:auto }
    .limits { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px 16px }
    .line { justify-content:space-between }
    .bar { margin:5px 0; height:5px; border-radius:4px; background:var(--line); overflow:hidden }
    .bar i { display:block; background:var(--accent); height:100%; border-radius:4px }
    .warn i { background:var(--warn) }
    #open { padding:8px; color:white; background:linear-gradient(180deg,#397befec,#1d60d5ee);
      box-shadow:0 2px 5px #133e811c,inset 0 1px 0 #ffffff3d; border-radius:10px }
    #open:hover { filter:brightness(1.08) }
  `
  function el(tag, text, className) {
    const node = document.createElement(tag)
    if (text != null) node.textContent = text
    if (className) node.className = className
    return node
  }

  function period(minutes, index) {
    if (!minutes) return '额度 ' + (index + 1)
    if (minutes === 10080) return '每周'
    if (minutes % 1440 === 0) return minutes / 1440 + ' 天'
    if (minutes % 60 === 0) return minutes / 60 + ' 小时'
    return minutes + ' 分钟'
  }

  function limit({ minutes, used, resetAt }, index) {
    const left = Number((100 - used).toFixed(2))
    const node = el('div', null, left <= 10 ? 'warn' : '')
    const line = el('div', null, 'line')
    line.append(el('span', period(minutes, index)), el('b', left + '%'))
    const bar = el('div', null, 'bar')
    bar.append(el('i'))
    bar.firstChild.style.width = left + '%'
    node.append(line, bar)
    if (resetAt) {
      const time = new Date(resetAt)
      node.append(el('small', time.toLocaleString('zh-CN', {
        month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false,
      }) + ' 重置'))
    }
    return node
  }

  function provider({ name, quota, unavailable, stale }) {
    const node = el('article')
    const heading = el('div', null, 'provider')
    heading.append(el('b', name))
    if (stale) heading.append(el('small', '上次结果', 'warn'))
    if (quota?.plan) heading.append(el('small', quota.plan.toUpperCase()))
    if (quota?.balance != null) heading.append(el('span', '积分 ' + quota.balance))
    node.append(heading)
    if (quota?.windows.length) {
      const limits = el('div', null, 'limits')
      limits.append(...quota.windows.map(limit))
      node.append(limits)
    } else if (quota?.balance == null) {
      node.append(el('small', unavailable || quota ? '暂时无法读取额度' : '当前登录方式不提供订阅额度'))
    }
    return node
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.head.append(el('style', css))
    const glass = el('div', null, 'glass')
    document.body.append(glass)
    glass.innerHTML = `
      <header><b>Flowx</b><small>v__FLOWX_VERSION__</small><span id="health" role="status">连接中</span></header>
      <main>
        <div><b id="workflows">—</b><span>工作流</span></div>
        <div><b id="running">—</b><span>运行中</span></div>
        <div><b id="waiting">—</b><span>等待中</span></div>
        <button id="history" disabled title="查看所有工作流的中断记录"><b id="interrupted">—</b><span>已中断</span></button>
      </main>
      <section><b>AI 订阅剩余</b><button id="refresh">刷新</button></section>
      <div id="providers" aria-live="polite"></div>
      <button id="open">打开 Flowx</button>`
    const get = id => document.getElementById(id)
    const health = get('health')
    const providers = get('providers')
    const refresh = get('refresh')
    const events = new EventSource('/api/status/events')
    function render(event) {
      const snapshot = event && JSON.parse(event.data)
      const running = snapshot?.running
      const waiting = snapshot && snapshot.waiting + snapshot.retry_wait
      const counts = { workflows: snapshot?.workflows, running, waiting, interrupted: snapshot?.interrupted }
      for (const [id, value] of Object.entries(counts)) get(id).textContent = value ?? '—'
      get('waiting').title = snapshot ? snapshot.waiting + ' 等待响应，' + snapshot.retry_wait + ' 等待重试' : ''
      get('running').classList.toggle('active', !!running)
      get('interrupted').classList.toggle('warn', !!snapshot?.interrupted)
      get('history').disabled = !snapshot?.interrupted
      health.textContent = !snapshot ? '主机离线' : running ? '正在运行' : '主机在线'
      health.classList.toggle('offline', !snapshot)
      send(snapshot ? { type:'status', ...counts } : { type:'offline' })
    }
    events.addEventListener('hello', render)
    events.addEventListener('status', render)
    events.addEventListener('error', () => render(null))

    let request, timer, nextRead = 0
    function schedule() {
      clearTimeout(timer)
      if (!window.__flowxPanelOpen) return
      const delay = nextRead - Date.now()
      timer = setTimeout(load, delay > 0 ? delay : 30_000)
    }
    function invalidate() {
      clearTimeout(timer)
      request?.abort()
      request = null
      nextRead = 0
      providers.replaceChildren()
      refresh.removeAttribute('aria-busy')
      refresh.disabled = false
    }
    events.addEventListener('bindings-changed', () => {
      invalidate()
      load()
    })
    events.addEventListener('hello', load)
    events.addEventListener('error', () => { nextRead = 0 })
    async function load() {
      if (!window.__flowxPanelOpen || request) return
      if (Date.now() < nextRead) return schedule()
      clearTimeout(timer)
      refresh.textContent = '刷新'
      const current = request = new AbortController()
      refresh.disabled = true
      const loading = setTimeout(() => {
        if (current !== request) return
        if (providers.childElementCount) refresh.setAttribute('aria-busy', 'true')
        else providers.append(el('small', '正在读取额度…'))
      }, 150)
      try {
        for (const wait of [false, true]) {
          const response = await fetch('/api/apps/quotas', {
            method:'POST', headers:{ 'x-flowx-apps':'1', 'content-type':'application/json' },
            signal:current.signal, body:wait ? JSON.stringify({ wait:true }) : undefined,
          })
          if (!response.ok && response.status !== 404) throw new Error()
          const list = response.ok ? await response.json() : []
          if (request !== current) return
          const refreshing = response.headers.get('x-flowx-refreshing') === '1'
          if (!refreshing || !providers.querySelector('article')) {
            providers.replaceChildren(...(list.length ? list.map(provider) : [el('small', '在 Apps 中连接支持订阅额度的 AI 助手')]))
          }
          if (!refreshing) {
            nextRead = Number(response.headers.get('x-flowx-next-read'))
            break
          }
          if (!window.__flowxPanelOpen) break
        }
      } catch {
        if (request === current) {
          if (providers.querySelector('article')) refresh.textContent = '刷新失败，重试'
          else providers.replaceChildren(el('small', '无法读取额度，请稍后刷新'))
        }
      } finally {
        clearTimeout(loading)
        if (request === current) {
          request = null
          refresh.removeAttribute('aria-busy')
          refresh.disabled = false
          schedule()
        }
      }
    }
    refresh.onclick = load
    get('history').onclick = () => send({ type:'openInterrupted' })
    get('open').onclick = () => send({ type:'open' })
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape') send({ type:'hide' })
    })
    function reveal() {
      window.__flowxPanelOpen = true
      if (window.matchMedia && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        glass.animate?.([
          { opacity:0, transform:'translateY(-7px) scale(.96)' },
          { opacity:1, transform:'translateY(0) scale(1)' },
        ], { duration:200, easing:'cubic-bezier(.2,.8,.25,1)' })
      }
      load()
    }
    window.addEventListener('flowx-panel-open', reveal)
    window.addEventListener('flowx-panel-close', () => {
      window.__flowxPanelOpen = false
      clearTimeout(timer)
    })
    if (window.__flowxPanelOpen) reveal()
  }, { once:true })
})()
