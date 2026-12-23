import { createHash } from 'node:crypto'
import { lookup } from 'node:dns'
import { get as http } from 'node:http'
import { get as https } from 'node:https'
import { BlockList, isIP } from 'node:net'
import saxes from './vendor/saxes.cjs'

const blocked = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) blocked.addSubnet(ip, bits, 'ipv4')
blocked.addSubnet('2002::', 16, 'ipv6')
blocked.addSubnet('2001::', 32, 'ipv6')

function publicAddress(ip) {
  if (isIP(ip) === 4) return !blocked.check(ip, 'ipv4')
  return isIP(ip) === 6 && /^[23]/.test(ip) && !blocked.check(ip, 'ipv6')
}

// Use the checked address for the connection, including on each redirect.
export function allowedAddress(ip, host, secure) {
  // Some DNS proxies map HTTPS names to 198.18.0.0/15. Require the original
  // hostname and normal TLS verification. Never accept a literal proxy IP.
  return publicAddress(ip) || (secure && host.includes('.') && !isIP(host) &&
    isIP(ip) === 4 && /^198\.(18|19)\./.test(ip))
}

function publicLookup(secure, host, options, callback) {
  lookup(host, { all: true }, (error, addresses) => {
    if (error) return callback(error)
    const valid = addresses.filter(item => allowedAddress(item.address, host, secure))
    if (!valid.length) return callback(new Error('仅支持公网订阅源'))
    if (options.all) callback(null, valid)
    else callback(null, valid[0].address, valid[0].family)
  })
}

export function feedUrl(raw, base) {
  const url = typeof raw === 'string' && raw.trim() && raw.length <= 2048 && URL.parse(raw, base)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请填写有效的 HTTP 或 HTTPS 订阅地址')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || (isIP(host) && !publicAddress(host))) throw new Error('仅支持公网订阅源')
  url.hash = ''
  return url.href
}

async function download(raw, signal) {
  let url = feedUrl(raw)
  for (let i = 0; i <= 4; i++) {
    const get = url.startsWith('https:') ? https : http
    const response = await new Promise((resolve, reject) => {
      get(url, { signal, lookup: publicLookup.bind(null, get === https), agent: false, headers: {
        'User-Agent': 'Flowx-RSS/1.0', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      } }, resolve).on('error', reject)
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      response.destroy()
      url = feedUrl(response.headers.location, url)
      continue
    }
    if (response.statusCode !== 200) {
      response.destroy()
      throw new Error('订阅源返回 HTTP ' + response.statusCode)
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response) {
      bytes += chunk.length
      if (bytes > 2 * 1024 * 1024) throw new Error('订阅源超过 2 MiB')
      chunks.push(chunk)
    }
    return { xml: Buffer.concat(chunks).toString('utf8'), url }
  }
  throw new Error('订阅源重定向次数过多')
}

function plain(text) {
  return text.slice(0, 4096).replace(/<[^>]*>/g, ' ').replace(/&(amp|quot|lt|gt|apos|nbsp|#39);/g,
    (_, entity) => ({ amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", nbsp: ' ', '#39': "'" })[entity])
    .replace(/\s+/g, ' ').trim()
}

export function parseFeed(xml, base, source = base) {
  const parser = new saxes.SaxesParser()
  const stack = []
  const items = new Map()
  let title = '', entry, root, channel = false
  const add = text => {
    if (stack.length && stack.at(-1).text.length < 8192) stack.at(-1).text += text.slice(0, 8192)
  }
  parser.on('doctype', () => { throw new Error('不支持 XML 文档类型声明') })
  parser.on('text', add)
  parser.on('cdata', add)
  parser.on('opentag', tag => {
    const key = tag.name.split(':').at(-1).toLowerCase()
    if (stack.length >= 64) throw new Error('订阅源层级过深')
    if (!stack.length) root = key
    if (stack.length === 1 && key === 'channel') channel = true
    const parent = stack.at(-1)?.base || base
    stack.push({ key, text: '', base: URL.parse(tag.attributes['xml:base'] || '', parent)?.href || parent, attrs: tag.attributes })
    if (!entry && ((key === 'entry' && root === 'feed' && stack.length === 2) ||
        (key === 'item' && (stack.at(-2)?.key === 'channel' || root === 'rdf')))) {
      entry = { depth: stack.length, fields: Object.create(null) }
    }
  })
  parser.on('closetag', () => {
    const { key, text, attrs, base } = stack.pop()
    const value = text.trim()
    if (!entry) {
      if (key === 'title' && ['channel', 'feed'].includes(stack.at(-1)?.key) && !title) title = plain(value).slice(0, 160)
      return
    }
    const f = entry.fields
    if (stack.length > entry.depth) return add(' ' + value)
    if (stack.length === entry.depth) {
      if (key === 'link') {
        if (!attrs.rel || attrs.rel === 'alternate') {
          try { f.link = feedUrl(attrs.href || value, base) } catch {}
        }
      } else if (value) f[key] ??= value
      return
    }
    entry = undefined
    if (items.size >= 100 || (!f.title && !f.link)) return
    const id = createHash('sha256').update(source + '\n' + (f.id || f.guid || f.link || f.title)).digest('hex')
    const date = Date.parse(f.pubdate || f.published || f.updated || f.date)
    items.set(id, {
      id, title: plain(f.title || f.link).slice(0, 300), url: f.link || '', author: plain(f.author || f.creator || '').slice(0, 100),
      summary: plain(f.description || f.summary || f.encoded || f.content || '').slice(0, 500),
      publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : '',
    })
  })
  parser.write(xml).close()
  if (root !== 'feed' && (!['rss', 'rdf'].includes(root) || !channel)) throw new Error('未找到 RSS 或 Atom 频道')
  return { title: title || new URL(base).hostname, items: [...items.values()] }
}

export async function readFeed(url, signal) {
  const data = await download(url, AbortSignal.any([signal, AbortSignal.timeout(12000)]))
  try { return parseFeed(data.xml, data.url, url) }
  catch { throw new Error('无法解析订阅源，请检查 RSS 或 Atom 地址') }
}
