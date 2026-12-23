import { presets } from './client.modules/cities.js'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({
    id: 'city-weather', label: '天气', order: 30, sidebar: true, icon: '☀',
    iconPath: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  }, props => weatherPage(props, ctx.storage))
}

function validCity(city) {
  return typeof city?.name === 'string' && city.name.trim() &&
    Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90 &&
    Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}

async function request(url, params, signal) {
  const response = await fetch(url + '?' + new URLSearchParams(params), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    credentials: 'same-origin',
  })
  if (!response.ok) throw new Error('Weather service unavailable')
  return response.json()
}

function weatherPage({ sidebar, closeSidebar }, storage) {
  const node = element('section', null, 'cw-page')
  node.innerHTML = `
    <style>
      .cw-page,.cw-side{box-sizing:border-box;color:var(--fx-ink);font-size:14px}
      .cw-side{display:flex;flex-direction:column;justify-content:flex-end;min-height:100%;padding:12px 8px;gap:10px}
      .cw-side form,.cw-top,.cw-reading,.cw-day{display:flex;align-items:center;gap:10px}
      .cw-side input,.cw-side button,.cw-page button{border:1px solid var(--fx-border);border-radius:9px;padding:8px;color:inherit;background:var(--fx-card);font:inherit}
      .cw-side input{flex:1;min-width:0;width:0}
      .cw-side button,.cw-page button{cursor:pointer;white-space:nowrap}
      .cw-side button:hover,.cw-page button:hover,.cw-side button[aria-pressed=true]{background:var(--fx-tint);color:var(--fx-purple)}
      .cw-choices{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
      .cw-results{display:grid;gap:4px;max-height:30vh;overflow:auto}
      .cw-results button{white-space:normal;text-align:left}
      .cw-page{flex:1;min-width:0;overflow:auto;padding:clamp(16px,4vw,56px);background:var(--fx-bg)}
      .cw-wrap{max-width:920px;margin:auto}
      .cw-page small,.cw-side small,.cw-page footer{font-size:12px;color:var(--fx-muted)}
      .cw-page a{color:inherit}
      .cw-top,.cw-day{justify-content:space-between}
      .cw-page h1{font-size:24px;margin:0 0 6px}
      .cw-page h2{font-size:16px;margin:24px 0 12px}
      .cw-hero{margin:24px 0 16px;padding:28px;border-radius:20px;color:white;background:radial-gradient(circle at 90% 0%,#ffde96 0 8%,transparent 8.3%),linear-gradient(125deg,#154570,#397caa 70%,#77b8d7)}
      .cw-reading{flex-wrap:wrap;font-size:20px;margin:10px 0}
      .cw-reading strong{font-size:clamp(44px,7vw,76px);font-weight:500;letter-spacing:-2px}
      .cw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:10px}
      .cw-card,.cw-week{background:var(--fx-card);border:1px solid var(--fx-border);border-radius:14px;padding:16px}
      .cw-card b{display:block;margin-top:8px;font-size:19px}
      .cw-day{padding:11px 0;font-variant-numeric:tabular-nums;flex-wrap:wrap}
      .cw-day+.cw-day{border-top:1px solid var(--fx-border)}
      .cw-day span{flex:1;min-width:65px}
      .cw-day b{min-width:94px;text-align:right}
      .cw-page footer{margin:20px 0}
    </style>
    <div class="cw-wrap">
      <header class="cw-top"><div><h1>天气</h1><small></small></div><button hidden>刷新</button></header>
      <div role="status"></div>
      <footer>天气与城市数据来自 <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> / GeoNames</footer>
    </div>`
  const side = element('section', null, 'cw-side')
  side.innerHTML = `
    <strong>绑定城市</strong>
    <form><input aria-label="城市名称" placeholder="输入城市名" required minlength="2" maxlength="80"><button>搜索</button></form>
    <div class="cw-results" role="status"></div>
    <small>常用城市</small><div class="cw-choices"></div>
    <small class="cw-note">所选城市保存在主机，所有窗口共享</small>`
  sidebar.append(side)
  const results = side.querySelector('.cw-results')
  const choices = side.querySelector('.cw-choices')
  const panel = node.querySelector('[role=status]')
  const refresh = node.querySelector('button')
  const input = side.querySelector('input')
  let search, forecast, city, timer

  async function load() {
    clearTimeout(timer)
    forecast?.abort()
    forecast = new AbortController()
    const { signal } = forecast
    refresh.disabled = true
    panel.replaceChildren(element('p', '正在获取天气…'))
    try {
      const { name, latitude, longitude } = city
      const data = await request('/api/city-weather/forecast', { city: name, latitude, longitude }, signal)
      if (signal.aborted) return
      render(panel, data)
      const next = data.fetchedAt + 3600000
      const clock = time => new Date(time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      node.querySelector('header small').textContent = [city.region || '中国', clock(data.fetchedAt) + ' 获取', clock(next) + ' 后更新'].join(' · ')
      timer = setTimeout(load, Math.max(1000, next - Date.now()))
    } catch {
      if (!signal.aborted) panel.replaceChildren(element('p', '天气获取失败，请检查网络后点击刷新。'))
    } finally {
      if (!signal.aborted) refresh.disabled = false
    }
  }

  function select(next, save = true) {
    city = next
    if (save) {
      storage.set('city', city).catch(() => {
        side.querySelector('.cw-note').textContent = '无法保存，当前选择仅在本页有效'
      })
      closeSidebar()
    }
    search?.abort()
    results.replaceChildren()
    input.value = ''
    node.querySelector('h1').textContent = city.name
    node.querySelector('header small').textContent = city.region || '中国'
    for (const button of choices.children) button.setAttribute('aria-pressed', String(button.textContent === city.name))
    refresh.hidden = false
    load()
  }

  function option(place) {
    const button = element('button', [place.name, place.region].filter(Boolean).join(' · '))
    button.onclick = () => select(place)
    return button
  }
  choices.append(...presets.map(option))
  refresh.onclick = load
  input.oninput = () => {
    search?.abort()
    results.replaceChildren()
  }
  side.querySelector('form').onsubmit = async event => {
    event.preventDefault()
    search?.abort()
    const name = input.value.trim()
    if (name.length < 2) {
      results.textContent = '请输入至少两个字符'
      return
    }
    search = new AbortController()
    const { signal } = search
    results.textContent = '正在搜索…'
    try {
      const data = await request('/api/city-weather/search', { name }, signal)
      if (signal.aborted) return
      const matches = (data.results ?? []).filter(validCity)
      results.replaceChildren(...matches.map(({ name, latitude, longitude, admin1, country }) =>
        option({ name, latitude, longitude, region: [admin1, country].filter(Boolean).join(' · ') })))
      if (!matches.length) results.textContent = '未找到城市，请尝试拼音或英文名'
    } catch {
      if (!signal.aborted) results.textContent = '搜索失败，请稍后重试'
    }
  }

  let disposed = false
  async function syncCity() {
    const previous = city
    try {
      const saved = await storage.get('city')
      if (disposed || city !== previous) return
      if (validCity(saved)) {
        if (city?.latitude !== saved.latitude || city?.longitude !== saved.longitude || city?.name !== saved.name) select(saved, false)
      } else if (!city) {
        panel.replaceChildren(element('h2', '先绑定一座城市'), element('p', '在导航栏下方搜索或选择城市，即可查看当地天气和七天预报。'))
      }
    } catch {
      if (!disposed && !city) panel.textContent = '无法读取已绑定的城市，请重新选择。'
    }
  }
  const unsubscribe = storage.onChange(syncCity)
  void syncCity()
  return { node, dispose() {
    disposed = true
    unsubscribe()
    clearTimeout(timer)
    search?.abort()
    forecast?.abort()
    side.remove()
  } }
}

function render(panel, { current: now, daily }) {
  if (!Number.isFinite(now.temperature) || !daily.length) throw new Error('Missing forecast')
  const value = (n, unit) => Number.isFinite(n) ? Math.round(n) + unit : '—'
  const range = i => value(daily[i].min, '°') + ' / ' + value(daily[i].max, '°')
  const hero = element('div', null, 'cw-hero')
  const reading = element('div', null, 'cw-reading')
  reading.append(element('strong', value(now.temperature, '°C')), now.condition)
  hero.append('当地时间 ' + now.time.replace('T', ' '), reading,
    '体感 ' + value(now.feelsLike, '°C') + '　今日 ' + range(0))
  const grid = element('div', null, 'cw-grid')
  for (const [label, detail] of [
    ['相对湿度', value(now.humidity, '%')], ['风速', value(now.windSpeed, ' km/h')],
    ['降水量', Number.isFinite(now.precipitation) ? now.precipitation + ' mm' : '—'],
    ['地面气压', value(now.pressure, ' hPa')],
    ['日出', daily[0].sunrise?.slice(11)], ['日落', daily[0].sunset?.slice(11)],
  ]) {
    const card = element('div', null, 'cw-card')
    card.append(element('small', label), element('b', detail || '—'))
    grid.append(card)
  }
  const week = element('div', null, 'cw-week')
  daily.forEach(({ date, condition, rainChance }, i) => {
    const row = element('div', null, 'cw-day')
    row.append(element('span', i ? date.slice(5).replace('-', '/') : '今天'),
      element('span', condition),
      element('small', '降水概率 ' + value(rainChance, '%')), element('b', range(i)))
    week.append(row)
  })
  panel.replaceChildren(hero, grid, element('h2', '七天预报'), week)
}
