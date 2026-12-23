import { presets } from './client.modules/cities.js'

export const inject = ['nodes', 'server']
const hour = 3600000
const preset = city => presets.find(place => place.name === city.replace(/市$/, ''))

// The geocoder and the shortcut can refer to slightly different city centers.
function usePresetCenter(place) {
  const match = preset(place.name)
  if (!match || Math.abs(place.latitude - match.latitude) > 0.2 ||
      Math.abs(place.longitude - match.longitude) > 0.2) return place
  return { ...place, latitude: match.latitude, longitude: match.longitude }
}

function condition(code) {
  if (!Number.isInteger(code)) return '未知'
  if (code <= 3) return ['晴', '晴间多云', '多云', '阴'][code] || '未知'
  if (code <= 48) return '雾'
  if (code <= 55) return '毛毛雨'
  if ([56, 57, 66, 67].includes(code)) return '冻雨'
  if (code <= 65) return '降雨'
  if (code <= 77) return '降雪'
  if (code <= 82) return '阵雨'
  if (code <= 86) return '阵雪'
  return '雷暴'
}

function forecast(data) {
  const { current: now, daily } = data
  if (!Number.isFinite(now?.temperature_2m) || typeof now.time !== 'string' || !Array.isArray(daily?.time) ||
      !daily.time.length || !daily.time.every(date => typeof date === 'string')) throw new Error('天气数据不完整')
  const number = n => Number.isFinite(n) ? n : null
  return {
    timezone: data.timezone || '',
    current: {
      time: now.time, temperature: now.temperature_2m, condition: condition(now.weather_code),
      feelsLike: number(now.apparent_temperature), humidity: number(now.relative_humidity_2m),
      windSpeed: number(now.wind_speed_10m), precipitation: number(now.precipitation), pressure: number(now.surface_pressure),
    },
    daily: daily.time.slice(0, 7).map((date, i) => ({
      date, condition: condition(daily.weather_code?.[i]),
      min: number(daily.temperature_2m_min?.[i]), max: number(daily.temperature_2m_max?.[i]),
      rainChance: number(daily.precipitation_probability_max?.[i]),
      sunrise: daily.sunrise?.[i] ?? null, sunset: daily.sunset?.[i] ?? null,
    })),
  }
}

export function apply(ctx) {
  const { z } = ctx.nodes
  const { HttpError } = ctx.server
  const lifetime = new AbortController()
  const pending = new Map()
  ctx.effect(() => () => lifetime.abort())

  async function request(url, params) {
    const response = await fetch(url + '?' + new URLSearchParams(params), {
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12000)]), redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Object.assign(new Error('天气服务请求失败（' + response.status + '）'), {
        kind: response.status === 429 || response.status >= 500 ? 'transient' : 'permanent',
      })
    }
    return response.json()
  }

  // One caller leaving the page must not cancel an update another caller is waiting for.
  async function cached(bucket, key, load, signal) {
    signal.throwIfAborted()
    const rows = () => (ctx.storage.get(bucket) || []).filter(row =>
      row.fetchedAt <= Date.now() && Date.now() - row.fetchedAt < hour)
    const hit = rows().find(row => row.key === key)
    if (hit) return hit
    const id = bucket + ':' + key
    if (!pending.has(id)) {
      const work = load().then(value => {
        lifetime.signal.throwIfAborted()
        const row = { key, fetchedAt: Date.now(), value }
        ctx.storage.set(bucket, [...rows(), row])
        return row
      }).finally(() => pending.delete(id))
      pending.set(id, work)
    }
    const row = await pending.get(id)
    signal.throwIfAborted()
    return row
  }

  const name = z.string().trim().min(1).max(80)
  const latitude = z.number().min(-90).max(90)
  const longitude = z.number().min(-180).max(180)
  const input = z.object({
    city: name.describe('城市名称'), latitude: latitude.optional().describe('纬度（可选）'),
    longitude: longitude.optional().describe('经度（可选）'),
  })
  const n = z.number().nullable()
  const output = z.object({
    city: z.string(), latitude, longitude, timezone: z.string(), fetchedAt: z.number(),
    current: z.object({ time: z.string(), condition: z.string(), temperature: z.number(), feelsLike: n,
      humidity: n, windSpeed: n, precipitation: n, pressure: n }),
    daily: z.array(z.object({ date: z.string(), condition: z.string(), min: n, max: n, rainChance: n,
      sunrise: z.string().nullable(), sunset: z.string().nullable() })),
  })

  async function search(city, signal) {
    const row = await cached('places', city.toLowerCase(), async () => {
      const data = await request('https://geocoding-api.open-meteo.com/v1/search', { name: city, count: 8, language: 'zh' })
      return z.array(z.object({ name, latitude, longitude, admin1: z.string().optional(), country: z.string().optional() }))
        .parse(data.results ?? []).map(usePresetCenter)
    }, signal)
    return row.value
  }

  async function query({ city, latitude, longitude }, { signal }) {
    if ((latitude == null) !== (longitude == null)) throw new HttpError(400, 'BAD_COORDS', '经纬度需要一起填写')
    if (latitude == null) {
      const place = preset(city) ?? (await search(city, signal))[0]
      if (!place) throw new HttpError(404, 'CITY_NOT_FOUND', '找不到城市，请尝试拼音或英文名')
      ;({ name: city, latitude, longitude } = place)
    }
    const row = await cached('forecast', latitude + ',' + longitude, async () => {
      const data = await request('https://api.open-meteo.com/v1/forecast', {
        latitude, longitude, timezone: 'auto', forecast_days: 7,
        current: 'temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,wind_speed_10m,precipitation,surface_pressure',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
      })
      return forecast(data)
    }, signal)
    return { city, latitude, longitude, fetchedAt: row.fetchedAt, ...row.value }
  }

  ctx.nodes.register({
    name: 'weather.query', title: '查询城市天气', effect: 'idempotent',
    description: '获取实时天气和七天预报。',
    help: '填写城市名，默认使用搜索首项。同名城市可同时指定经纬度。current.temperature 为摄氏温度，windSpeed 为千米/小时，daily 是按当地日期排列的预报。相同坐标的成功结果复用 60 分钟。',
    input, output, execute: query,
  })
  for (const action of ['search', 'forecast']) {
    ctx.server.route('GET', '/api/city-weather/' + action, async ({ query: params, signal }) => {
      try {
        if (action === 'search') return { results: await search(name.parse(params.get('name')), signal) }
        const coord = key => params.get(key)?.trim() ? Number(params.get(key)) : undefined
        return await query(input.parse({ city: params.get('city'), latitude: coord('latitude'), longitude: coord('longitude') }), { signal })
      } catch (error) {
        if (error instanceof HttpError) throw error
        if (error instanceof z.ZodError) throw new HttpError(400, 'INVALID_CITY', '请检查城市和经纬度')
        throw new HttpError(502, 'WEATHER_FAILED', '天气服务暂不可用，请稍后重试')
      }
    })
  }
}
