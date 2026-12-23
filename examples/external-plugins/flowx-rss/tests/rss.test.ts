import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { z } from '@flowx/sdk'
import { allowedAddress, parseFeed, feedUrl } from '../feed.mjs'
import { apply, feedReader } from '../index.mjs'
import { apply as client } from '../client.js'

const base = 'https://example.org/news/'
const rss = `<rss version="2.0"><channel><title>科技新闻</title>
  <item><title>新工具</title><guid>1</guid><link>/a</link>
  <description><![CDATA[<p>Flowx &amp; RSS</p>]]></description><pubDate>Tue, 20 Oct 2026 12:00:00 GMT</pubDate></item>
  <item><title>重复</title><guid>2</guid><link>/a</link></item>
  <item><title>无链接</title><link>javascript:alert(1)</link></item></channel></rss>`
const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
  <entry xml:base="/posts/"><id>post</id><title>订阅更新</title><author><name>Li</name></author>
  <updated>2026-10-21T10:00:00Z</updated><link rel="self" href="self"/><link href="article"/></entry></feed>`

test('RSS and Atom handle markup, relative links, dates, invalid XML and unsafe targets', () => {
  const news = parseFeed(rss, base)
  assert.equal(news.items[0].summary, 'Flowx & RSS')
  assert.equal(news.items[0].url, 'https://example.org/a')
  assert.equal(news.items[2].url, '')
  const entry = parseFeed(atom, base).items[0]
  assert.equal(entry.url, 'https://example.org/posts/article')
  assert.equal(entry.author, 'Li')
  for (const bad of ['<html/>', '<rss>', '<!DOCTYPE rss><rss><channel/></rss>']) assert.throws(() => parseFeed(bad, base))
  for (const url of ['file:///etc/hosts', 'https://a:b@example.org/', 'http://127.1', 'http://[::1]', 'http://10.1.2.3',
    'http://[::ffff:127.0.0.1]/', 'https://198.18.1.2', 'http://169.254.169.254']) assert.throws(() => feedUrl(url))
  assert.equal(allowedAddress('198.18.1.2', 'example.org', true), true)
  assert.equal(allowedAddress('198.18.1.2', 'example.org', false), false)
  assert.equal(allowedAddress('192.168.0.2', 'example.org', true), false)
})

test('subscriptions survive reload, aggregate by date, honor filters and isolate a failed source', async () => {
  const data = new Map()
  const storage = { get: (key: string) => structuredClone(data.get(key)), set: data.set.bind(data), delete: data.delete.bind(data) }
  let offline = false
  const fetchFeed = async (url: string) => {
    if (offline && url === base) throw new Error('offline')
    return parseFeed(url === base ? rss : atom, url)
  }
  const reader = feedReader(storage, fetchFeed)
  const signal = new AbortController().signal
  await reader.subscribe(base, signal)
  await assert.rejects(reader.subscribe(base, signal), /已订阅/)
  await reader.subscribe(base + 'posts', signal)
  const nodes = new Map()
  apply({ storage, nodes: { z, register(node: any) { nodes.set(node.name, node) } }, server: { route() {} } })
  const latest = nodes.get('rss.latest')
  const input = latest.input.parse({ unreadOnly: true })
  const next = feedReader(storage, fetchFeed)
  const all = latest.output.parse(await next.latest(input, { signal }))
  assert.deepEqual(all.items.map((item: any) => item.title), ['订阅更新', '新工具', '无链接'])
  assert.equal(all.count, 3)
  next.mark([all.items[0].id], true)
  assert.equal((await next.latest(input, { signal })).items.length, 2)
  const one = nodes.get('rss.read')
  const single = await reader.single(one.input.parse({ url: base, keyword: 'flowx' }), { signal })
  assert.equal(one.output.parse(single).count, 1)
  offline = true
  const partial = await next.latest(input, { signal })
  assert.equal(partial.failed[0].error, 'offline')
  assert.equal(partial.count, 0)
  assert.equal(reader.snapshot().feeds[0].items.length, 3)
  next.remove(next.snapshot().feeds[0].id)
  assert.equal(reader.snapshot().feeds.length, 1)
})

test('RSS tab adds a source, filters content and marks articles read', async t => {
  const { window } = new JSDOM('<aside></aside>')
  const { document } = window
  Object.assign(globalThis, { document })
  const sidebar = document.querySelector('aside')!
  let mount: any
  client({ shell: { registerPage({ id }: any, view: any) { assert.equal(id, 'rss'); mount = view } } })
  const feeds: any[] = []
  let refreshes = 0
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body || '{}'))
    if (url === '/api/rss/feeds') {
      assert.equal(body.url, base)
      feeds.push({ ...parseFeed(rss, base), id: 'id', url: base, updatedAt: Date.now() })
    }
    if (url === '/api/rss/refresh') refreshes++
    if (url === '/api/rss/read') for (const item of feeds[0].items) if (body.ids.includes(item.id)) item.read = body.read
    return Response.json({ feeds })
  })
  const page = mount({ sidebar, closeSidebar() {} })
  t.after(() => { page.dispose(); window.close(); Reflect.deleteProperty(globalThis, 'document') })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  await tick()
  sidebar.querySelector('input')!.value = base
  sidebar.querySelector('form')!.requestSubmit()
  await tick()
  assert.equal(page.node.querySelector('h1').textContent, '科技新闻')
  assert.equal(page.node.querySelectorAll('article a').length, 2)
  const search = page.node.querySelector('input')
  search.value = 'flowx'
  search.dispatchEvent(new window.Event('input'))
  assert.equal(page.node.querySelectorAll('article').length, 1)
  page.node.querySelector('article button').click()
  await tick()
  page.node.querySelector('[aria-pressed]').click()
  assert.equal(page.node.querySelectorAll('article').length, 0)
  assert.equal(feeds[0].items[0].read, true)
  assert.equal(refreshes, 0)
  t.mock.timers.tick(900000)
  await tick()
  assert.equal(refreshes, 1)
  page.dispose()
  t.mock.timers.tick(900000)
  assert.equal(refreshes, 1)
})
