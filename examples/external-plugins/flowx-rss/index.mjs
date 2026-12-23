import { randomUUID } from 'node:crypto'
import { feedUrl, readFeed } from './feed.mjs'

export const inject = ['nodes', 'server']

export function feedReader(storage, read = readFeed) {
  const feeds = () => storage.get('feeds') ?? []
  const readIds = () => new Set(storage.get('read') ?? [])
  function snapshot() {
    const read = readIds()
    const sources = feeds().map(feed => {
      const data = storage.get(feed.id)
      const items = data.items.map(item => ({ ...item, source: data.title, read: read.has(item.id) }))
      return { ...feed, ...data, items }
    })
    return { feeds: sources }
  }

  async function subscribe(raw, signal) {
    const url = feedUrl(raw)
    const check = () => {
      if (feeds().some(item => item.url === url)) throw new Error('已订阅这个地址')
      if (feeds().length >= 30) throw new Error('最多订阅 30 个来源')
    }
    check()
    const data = await read(url, signal)
    signal.throwIfAborted()
    check()
    const id = randomUUID()
    storage.set(id, { ...data, updatedAt: Date.now(), error: '' })
    storage.set('feeds', [...feeds(), { id, url }])
  }

  function remove(id) {
    if (!feeds().some(item => item.id === id)) throw new Error('找不到订阅源')
    storage.set('feeds', feeds().filter(item => item.id !== id))
    storage.delete(id)
  }

  function mark(ids, value) {
    if (!Array.isArray(ids) || ids.length > 3000 || typeof value !== 'boolean') throw new Error('请指定文章和阅读状态')
    const known = new Set(snapshot().feeds.flatMap(feed => feed.items.map(item => item.id)))
    const read = readIds()
    for (const id of ids) if (known.has(id)) value ? read.add(id) : read.delete(id)
    storage.set('read', [...read].slice(-5000))
  }

  async function refresh(signal) {
    const queue = [...feeds()]
    async function worker() {
      while (queue.length) {
        signal.throwIfAborted()
        const { id, url } = queue.shift()
        const before = storage.get(id)
        if (!before) continue
        let next
        try {
          const data = await read(url, signal)
          next = { ...data, updatedAt: Date.now(), error: '' }
        } catch (error) {
          next = { ...before, error: error.message }
        }
        signal.throwIfAborted()
        if (storage.get(id)?.updatedAt === before.updatedAt) storage.set(id, next)
      }
    }
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, worker))
    return snapshot()
  }

  function filter(items, { limit, keyword, hours, unreadOnly }) {
    const seen = new Set()
    return items.filter(item => {
      if (unreadOnly && item.read) return false
      if (hours && !(Date.parse(item.publishedAt) >= Date.now() - hours * 3600000)) return false
      if (keyword && !(item.title + ' ' + item.summary).toLowerCase().includes(keyword.toLowerCase())) return false
      const key = item.url || item.id
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, limit)
  }

  return {
    snapshot, subscribe, remove, mark, refresh,
    async single(input, { signal }) {
      const url = feedUrl(input.url)
      const feed = await read(url, signal)
      const readSet = readIds()
      const items = filter(feed.items.map(item => ({ ...item, source: feed.title, read: readSet.has(item.id) })), input)
      return { title: feed.title, url, count: items.length, items }
    },
    async latest(input, { signal }) {
      const { feeds } = await refresh(signal)
      const failed = feeds.filter(feed => feed.error).map(feed => ({ source: feed.title, error: feed.error }))
      const items = filter(feeds.filter(feed => !feed.error).flatMap(feed => feed.items), input)
      return { count: items.length, items, failed }
    },
  }
}

export function apply(ctx) {
  const { z } = ctx.nodes
  const reader = feedReader(ctx.storage)
  const filters = {
    limit: z.number().int().min(1).max(50).default(10).describe('最多返回篇数'),
    keyword: z.string().trim().max(200).optional().describe('标题或摘要关键词'),
    hours: z.number().int().min(1).max(8760).optional().describe('最近几小时（留空不限）'),
  }
  const article = z.object({
    id: z.string(), title: z.string(), url: z.string(), source: z.string(), author: z.string(),
    summary: z.string(), publishedAt: z.string(), read: z.boolean(),
  })
  const result = { count: z.number(), items: z.array(article) }
  ctx.nodes.register({
    name: 'rss.read', title: '读取订阅源', effect: 'idempotent', description: '查询一个 RSS 或 Atom 地址。',
    help: '填写公开订阅地址。按发布时间倒序返回 items，不会添加订阅或标记已读。可按标题、摘要和最近小时数筛选。没有日期的文章仅在不限时间时返回。',
    input: z.object({ url: z.string().trim().min(1).describe('订阅地址'), ...filters }),
    output: z.object({ ...result, title: z.string(), url: z.string() }), execute: reader.single,
  })
  ctx.nodes.register({
    name: 'rss.latest', title: '汇总 RSS 订阅', effect: 'idempotent', description: '刷新订阅并按链接合并最新文章。',
    help: '在 RSS 页面添加订阅源。返回 items、count 和刷新失败的来源 failed。失败源的旧文章保留在页面，不参与本次汇总。查询不会改变已读状态。',
    input: z.object({ ...filters, unreadOnly: z.boolean().default(false).describe('只看未读') }),
    output: z.object({ ...result, failed: z.array(z.object({ source: z.string(), error: z.string() })) }),
    execute: reader.latest,
  })

  ctx.server.route('GET', '/api/rss', reader.snapshot)
  function action(method, path, work) {
    ctx.server.route(method, '/api/rss/' + path, async request => {
      try { await work(request) }
      catch (error) { throw new ctx.server.HttpError(400, 'RSS_ERROR', error.message) }
      return reader.snapshot()
    })
  }
  action('POST', 'feeds', req => reader.subscribe(req.body?.url, req.signal))
  action('DELETE', 'feeds/:id', req => reader.remove(req.params.id))
  action('POST', 'refresh', req => reader.refresh(req.signal))
  action('POST', 'read', req => reader.mark(req.body?.ids, req.body?.read))
}
