import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@flowx/kernel'
import { pluginNamePattern, validPlatforms } from '@flowx/host'
import type { GitHub, GitHubSession } from '@flowx/app-github'
import { isNewer, MAX_UPLOAD_BODY_BYTES, parseUploadedFiles, type PluginInstaller } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { defaultRepository, marketplaceSlug } from './catalog.ts'
import { registerReviews } from './reviews.ts'
import { imageTypes } from './repository.ts'
import { categories, type DelistInput } from './delisting.ts'
import { canReplaceFailed, filePreview, prepare, prepareDelist, publish, review, terminal, type Submission } from './github.ts'
import { digest, formDefaults, inspectFiles, invalid, metadata, readSource, submissionAuthor, syntaxCheck, type Metadata } from './publication.ts'
import type { MarketUpdates } from './updates.ts'

type Draft = { name: string; version: string; fields: Metadata; source: string; updated: number }
const base = '/api/marketplace/submissions'
const submissionRoot = 'submission:' + marketplaceSlug + ':'
type Input = Partial<Metadata & DelistInput> & { source?: string; path?: string; files?: unknown; ticket?: string; confirm?: boolean }

export function submissions(ctx: Context, installer: PluginInstaller, dataDir: string, updates: MarketUpdates, lifetime: AbortSignal) {
  const dev = join(dataDir, 'plugin-dev')
  const tickets = new Map<string, { fingerprint: string; until: number; draftUpdated?: number }>()
  const busy = new Set<string>()
  const notify = () => ctx.emit('flowx/client-invalidate', 'submissions')
  ctx.on('flowx/bindings-changed', () => { tickets.clear(); notify() })
  const service = () => ctx.get<GitHub>('github')
  const history = (id: number) => ctx.storage.entries(submissionRoot + id + ':').map(([, value]) => value as Submission)
  function sources() {
    const systems: string[] = []
    const dirs = new Map<string, string>()
    for (const { name, source, dir } of installer.submissionSources()) {
      if (source === 'system') systems.push(name)
      else dirs.set(source + ':' + name, dir)
    }
    if (lstatSync(dev, { throwIfNoEntry: false })?.isDirectory()) {
      for (const file of readdirSync(dev, { withFileTypes: true })) {
        if (file.isDirectory() && pluginNamePattern.test(file.name) && !systems.includes(file.name)) {
          dirs.set('dev:' + file.name, join(dev, file.name))
        }
      }
    }
    return { systems, dirs }
  }

  function inspect(data: Input) {
    const { systems, dirs } = sources()
    const dir = dirs.get(data.source || '')
    const files = data.source === 'folder' ? parseUploadedFiles(data.files)
      : dir ? readSource(dir) : invalid('请选择插件源码，系统插件不能投稿')
    const snapshot = inspectFiles(files, systems)
    const { platforms } = data
    if (platforms !== undefined) {
      if (!Array.isArray(platforms) || (platforms.length && !validPlatforms(platforms))) invalid('请选择有效的支持平台')
      snapshot.platforms = platforms.length ? platforms : undefined
    }
    if (dir && data.source?.split(':')[1] !== snapshot.name) invalid('源码清单名称已变化，请重新选择')
    return snapshot
  }

  const session = async (signal: AbortSignal) => {
    const github = service()
    if (!github) invalid('请启用 flowx-apps 和 flowx-app-github')
    return github.session(signal)
  }
  registerReviews(ctx, session, lifetime)
  const lock = (id: number, name: string) => id + ':' + name
  const save = (row: Submission) => {
    row.updated = Date.now()
    ctx.storage.set(submissionRoot + row.author + ':' + row.id, row)
    notify()
  }

  ctx.server.route('GET', base, async req => {
    let gh: GitHubSession | undefined
    const github = service()
    let error = ''
    if (github) {
      try { gh = await github.session(req.signal) }
      catch (e) { if (!(e instanceof HttpError && e.status === 401)) error = '请检查 GitHub 连接或重新授权' }
    }
    const drafts = ctx.storage.entries('draft:').map(([, value]) => value as Draft)
    const records = gh ? history(gh.id).sort((a, b) => b.created - a.created) : []
    for (const row of records) {
      if (row.status === 'submitting' && !busy.has(lock(row.author, row.name))) {
        row.status = 'failed'
        row.detail = '上次提交中断，请重新检查后继续'
      }
    }
    const catalog = gh && updates.revision(defaultRepository.id)
      ? await updates.getCatalog(defaultRepository.id).catch(() => undefined) : undefined
    const owned = catalog?.plugins.filter(item => submissionAuthor(item) === gh?.id && item.version && item.dir === item.name)
      .map(({ name, title, version }) => ({ name, title: title || name, version })) ?? []
    return { owned, categories, enabled: !!github, account: gh?.login, error, sources: [...sources().dirs.keys()], drafts, records }
  })

  async function refresh(gh: GitHubSession) {
    let sync = false
    for (const row of history(gh.id)) {
      const key = lock(row.author, row.name)
      if ((!row.number && !row.head && !row.pendingHead) || busy.has(key) || ['published', 'delisted', 'closed'].includes(row.status)) continue
      const before = [row.status, row.detail, row.number].join()
      busy.add(key)
      try {
        if (row.status !== 'merged') await review(gh, row)
        if (row.status === 'merged') {
          const catalog = await updates.getCatalog(defaultRepository.id).catch(() => undefined)
          const listed = catalog?.plugins.find(p => p.name === row.name)
          if (row.delist) {
            if (catalog && !listed) {
              row.status = 'delisted'
              row.detail = '默认市场已下架，已安装的副本不受影响'
            } else sync = true
          } else if (listed && submissionAuthor(listed) !== row.author) {
            row.detail = '市场登记的原投稿人不匹配，请在 GitHub 核对'
            sync = true
          } else if (listed && (listed.version === row.version || isNewer(listed.version, row.version))) {
            row.status = 'published'
            row.detail = '默认市场已收录'
          } else sync = true
        }
        if (before !== [row.status, row.detail, row.number].join()) save(row)
      } finally { busy.delete(key) }
    }
    if (sync) updates.check([defaultRepository], lifetime)
    return { ok: true }
  }

  for (const action of ['inspect', 'draft', 'discard', 'preview', 'file', 'submit', 'delist-preview', 'delist-submit', 'refresh']) {
    ctx.server.route('POST', base + '/' + action, async req => {
      if (!ctx.apps) invalid('请启用应用')
      ctx.apps.checkRequest(req)
      const signal = AbortSignal.any([lifetime, req.signal])
      const data = (req.body || {}) as Input
      if (action === 'refresh') return refresh(await session(signal))
      if (action === 'discard') {
        if (typeof data.name !== 'string' || !pluginNamePattern.test(data.name)) invalid('无效草稿')
        ctx.storage.delete('draft:' + data.name)
        notify()
        return { ok: true }
      }
      const removing = action === 'delist-preview' || action === 'delist-submit'
      const snapshot = removing ? undefined : inspect(data)
      const name = snapshot?.name ?? data.name
      if (!name || typeof name !== 'string' || !pluginNamePattern.test(name)) invalid('请选择要下架的插件')
      if (snapshot && action === 'inspect') {
        const { files: _, ...info } = snapshot
        const catalog = await updates.getCatalog(defaultRepository.id).catch(() => undefined)
        const old = catalog?.plugins.find(p => p.name === name)
        return { ...info, ...formDefaults(snapshot, old) }
      }
      const draftKey = 'draft:' + name
      const values = snapshot ? { ...metadata(data), platforms: snapshot.platforms ?? [] } : undefined
      if (snapshot && action === 'draft') {
        ctx.storage.set(draftKey, { name, version: snapshot.version, source: data.source!, fields: values, updated: Date.now() })
        notify()
        return { ok: true }
      }
      const gh = await session(signal)
      const key = lock(gh.id, name)
      if (busy.has(key)) throw new HttpError(409, 'SUBMISSION_BUSY', '该插件正在提交或同步，请稍后重试')
      busy.add(key)
      try {
        const prior = history(gh.id).find(row => row.name === name && !terminal(row))
        const replacing = prior && !!prior.delist !== removing && await canReplaceFailed(gh, prior)
        const active = replacing ? undefined : prior
        const proposal = snapshot && values ? await prepare(gh, snapshot, values, active)
          : await prepareDelist(gh, { name, version: data.version ?? '', category: data.category ?? '', reason: data.reason ?? '' }, active)
        if ('snapshot' in proposal && action !== 'file') await syntaxCheck(proposal.snapshot)
        const version = proposal.entry.version
        const fingerprint = replacing ? digest([proposal.fingerprint, prior.id, prior.updated]) : proposal.fingerprint
        const fields = 'delist' in proposal ? { title: proposal.entry.title, description: proposal.entry.description,
          types: proposal.entry.types ?? [], image: '', notes: '' } : values!
        if (action === 'preview' || action === 'delist-preview') {
          for (const [key, value] of tickets) if (value.until <= Date.now()) tickets.delete(key)
          const ticket = randomUUID()
          const draft = ctx.storage.get(draftKey) as Draft | undefined
          tickets.set(ticket, { fingerprint, draftUpdated: draft?.updated, until: Date.now() + 15 * 60_000 })
          const shared = { ticket, account: gh.login, number: active?.number, previous: proposal.previous,
            entry: proposal.entry, changes: proposal.changes, title: proposal.title, body: proposal.body }
          if ('delist' in proposal) return { ...shared, archive: proposal.archive.path, delist: proposal.delist }
          const { files, ...info } = proposal.snapshot
          const icon = files.find(f => f.path === fields.image)
          return { ...shared, ...info, filesCount: files.length,
            icon: icon && 'data:' + imageTypes.get(extname(icon.path).toLowerCase()) + ';base64,' + icon.data.toString('base64') }
        }
        const ticket = tickets.get(data.ticket || '')
        if (!ticket || ticket.until <= Date.now() || ticket.fingerprint !== fingerprint) {
          throw new HttpError(409, 'SUBMISSION_CHANGED', '请重新检查插件并确认公开提交')
        }
        if (action === 'file') {
          if ('delist' in proposal) invalid('该申请不能预览文件')
          req.response.setHeader('cache-control', 'no-store')
          return filePreview(gh, proposal, data.path)
        }
        tickets.delete(data.ticket || '')
        if (data.confirm !== true) invalid(removing ? '请明确确认公开提交下架申请' : '请明确确认公开发布')
        if (replacing) save({ ...prior, status: 'closed', detail: '未创建 PR，已改为其他申请。已创建的分支会保留。' })
        const id = active?.id || randomUUID()
        const row: Submission = { ...active, id, author: gh.id, name, version, fields, status: 'submitting',
          ...('delist' in proposal ? { delist: proposal.delist, source: 'market' } : { source: data.source! }),
          created: active?.created || Date.now(), updated: Date.now(), detail: '正在准备投稿', branch: active?.branch || 'marketplace/' + name.replace(/\.+/g, '-') + '-' + id }
        save(row)
        try {
          await publish(gh, row, proposal, () => save(row), signal)
          // Another window can save a new draft while the PR is in flight.
          if (!row.delist && ticket.draftUpdated !== undefined) {
            const draft = ctx.storage.get(draftKey) as Draft | undefined
            if (draft?.updated === ticket.draftUpdated && draft.source === row.source && draft.version === version &&
                isDeepStrictEqual(draft.fields, fields)) ctx.storage.delete(draftKey)
          }
          return row
        } catch (e) {
          row.status = 'failed'
          row.detail = e instanceof HttpError ? e.message : '提交中断，重新检查后可继续'
          if (!lifetime.aborted) save(row)
          throw e
        }
      } finally { busy.delete(key) }
    }, ['inspect', 'draft', 'preview', 'file', 'submit'].includes(action) ? { maxBodyBytes: MAX_UPLOAD_BODY_BYTES } : {})
  }
}
