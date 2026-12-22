export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({
    id: 'city-weather', label: '天气', order: 30, sidebar: true, icon: '☀',
    iconPath: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  }, weatherPage)
}

const key = 'flowx-city-weather.city.v1'
const presets = [
  ['北京', 39.90, 116.41], ['上海', 31.23, 121.47], ['广州', 23.13, 113.26],
  ['深圳', 22.54, 114.06], ['成都', 30.57, 104.07], ['杭州', 30.27, 120.15],
].map(([name, latitude, longitude]) => ({ name, latitude, longitude }))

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
    referrerPolicy: 'no-referrer', credentials: 'omit',
  })
  if (!response.ok) throw new Error('Weather service unavailable')
  return response.json()
}

function weatherPage({ sidebar, closeSidebar }) {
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
    <small class="cw-note">选择后保存在此浏览器</small>`
  sidebar.append(side)
  const results = side.querySelector('.cw-results')
  const choices = side.querySelector('.cw-choices')
  const panel = node.querySelector('[role=status]')
  const refresh = node.querySelector('button')
  const input = side.querySelector('input')
  let search, forecast, city

  async function load() {
    forecast?.abort()
    forecast = new AbortController()
    const { signal } = forecast
    refresh.disabled = true
    panel.replaceChildren(element('p', '正在获取天气…'))
    try {
      const data = await request('https://api.open-meteo.com/v1/forecast', {
        latitude: city.latitude, longitude: city.longitude, timezone: 'auto', forecast_days: 7,
        current: 'temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,wind_speed_10m,precipitation,surface_pressure',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
      }, signal)
      if (!signal.aborted) render(panel, data)
    } catch {
      if (!signal.aborted) panel.replaceChildren(element('p', '天气获取失败，请检查网络后点击刷新。'))
    } finally {
      if (!signal.aborted) refresh.disabled = false
    }
  }

  function select(next, save = true) {
    city = next
    if (save) {
      try {
        localStorage.setItem(key, JSON.stringify(city))
      } catch {
        side.querySelector('.cw-note').textContent = '无法保存，当前选择仅在本页有效'
      }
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
      const data = await request('https://geocoding-api.open-meteo.com/v1/search',
        { name, count: 8, language: 'zh' }, signal)
      if (signal.aborted) return
      const matches = (data.results ?? []).filter(validCity)
      results.replaceChildren(...matches.map(({ name, latitude, longitude, admin1, country }) =>
        option({ name, latitude, longitude, region: [admin1, country].filter(Boolean).join(' · ') })))
      if (!matches.length) results.textContent = '未找到城市，请尝试拼音或英文名'
    } catch {
      if (!signal.aborted) results.textContent = '搜索失败，请稍后重试'
    }
  }

  let saved
  try { saved = JSON.parse(localStorage.getItem(key)) } catch {}
  if (validCity(saved)) select(saved, false)
  else panel.append(element('h2', '先绑定一座城市'), element('p', '在导航栏下方搜索或选择城市，即可查看当地天气和七天预报。'))
  return { node, dispose() {
    search?.abort()
    forecast?.abort()
    side.remove()
  } }
}

function condition(code) {
  if (!Number.isInteger(code)) return '未知'
  if (code <= 3) return ['晴', '晴间多云', '多云', '阴'][code]
  if (code <= 48) return '雾'
  if (code <= 55) return '毛毛雨'
  if ([56,57,66,67].includes(code)) return '冻雨'
  if (code <= 65) return '降雨'
  if (code <= 77) return '降雪'
  if (code <= 82) return '阵雨'
  if (code <= 86) return '阵雪'
  return '雷暴'
}

function render(panel, { current: now, daily }) {
  if (!Number.isFinite(now.temperature_2m) || !daily.time.length) throw new Error('Missing forecast')
  const value = (n, unit) => Number.isFinite(n) ? Math.round(n) + unit : '—'
  const range = i => value(daily.temperature_2m_min[i], '°') + ' / ' + value(daily.temperature_2m_max[i], '°')
  const hero = element('div', null, 'cw-hero')
  const reading = element('div', null, 'cw-reading')
  reading.append(element('strong', value(now.temperature_2m, '°C')), condition(now.weather_code))
  hero.append('当地时间 ' + now.time.replace('T', ' '), reading,
    '体感 ' + value(now.apparent_temperature, '°C') + '　今日 ' + range(0))
  const grid = element('div', null, 'cw-grid')
  for (const [label, detail] of [
    ['相对湿度', value(now.relative_humidity_2m, '%')], ['风速', value(now.wind_speed_10m, ' km/h')],
    ['降水量', Number.isFinite(now.precipitation) ? now.precipitation + ' mm' : '—'],
    ['地面气压', value(now.surface_pressure, ' hPa')],
    ['日出', daily.sunrise?.[0]?.slice(11)], ['日落', daily.sunset?.[0]?.slice(11)],
  ]) {
    const card = element('div', null, 'cw-card')
    card.append(element('small', label), element('b', detail || '—'))
    grid.append(card)
  }
  const week = element('div', null, 'cw-week')
  daily.time.forEach((date, i) => {
    const row = element('div', null, 'cw-day')
    row.append(element('span', i ? date.slice(5).replace('-', '/') : '今天'),
      element('span', condition(daily.weather_code[i])),
      element('small', '降水概率 ' + value(daily.precipitation_probability_max?.[i], '%')), element('b', range(i)))
    week.append(row)
  })
  panel.replaceChildren(hero, grid, element('h2', '七天预报'), week)
}
