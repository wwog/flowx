import { t } from './locale.js'
import { createElement as h, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

const css = `
.fx-market-card {
  display:grid; grid-template-columns:40px minmax(0,1fr) auto; align-items:center; gap:12px;
  margin:12px 0; border:1px solid var(--fx-border); border-radius:14px; padding:14px;
  background:var(--fx-bg); overflow-anchor:none; line-height:1.5;
}
.fx-market-card > :is(img,svg) { width:100%; height:auto; aspect-ratio:1; object-fit:cover; border-radius:25%; box-sizing:border-box }
.fx-market-card > svg { color:var(--fx-blue); background:var(--fx-tint); padding:8px }
.fx-market-card strong { font-size:15px; font-weight:600 }
.fx-market-card span { margin-left:8px; color:var(--fx-muted); font-size:12px }
.fx-market-card p { font-size:13px; color:var(--fx-label); margin:3px 0; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden }
.fx-market-card .fx-market-meta { display:block; font-size:12px; line-height:19px; height:19px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:var(--fx-muted) }
.fx-market-card .fx-market-meta[role=alert] { color:var(--fx-red) }
.fx-agent .fx-market-card button { width:80px; height:32px; border-radius:16px; font-size:13px; font-weight:550; background:var(--fx-tint); color:var(--fx-blue) }
.fx-agent .fx-market-card button[aria-disabled=true] { color:var(--fx-muted); background:var(--fx-panel-2); cursor:default }
.fx-agent .fx-market-card button[data-installed=true] { color:var(--fx-green) }
.fx-agent .fx-market-card button:not(:disabled):hover { background:var(--fx-tint) }
.fx-agent .fx-market-card button[aria-disabled=false]:hover { color:var(--fx-ink) }
@media (max-width:520px) {
  .fx-market-card { grid-template-columns:32px minmax(0,1fr) auto; gap:8px; padding:12px }
  .fx-agent .fx-market-card button { width:64px }
}
`

function sourceLabel(market) {
  if (!market) return t('市场不可用')
  const { id, url, ref, dir } = market.repository
  if (id === 'flowx') return t('Flowx 默认市场')
  const name = url.startsWith('file:')
    ? t('本机市场 · ') + url.split('/').at(-1)
    : url.replace(/^https:\/\//, '').replace(/\.git$/, '')
  return [name, ref, dir].filter(Boolean).join(' · ')
}

function CardIcon({ image }) {
  const [failed, setFailed] = useState(false)
  if (image && !failed) return h('img', {
    src: image, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', onError: () => setFailed(true),
  })
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('path', { d: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5' }))
}

export function registerCards(ctx, { summary, catalogs, cachedCatalog, lifetime, refresh, post, origin }) {
  const pending = new Set()
  const subscribers = new Set()
  let revision = 0
  const changed = () => {
    revision++
    for (const notify of subscribers) notify()
  }
  const subscribe = notify => {
    subscribers.add(notify)
    return () => subscribers.delete(notify)
  }
  const snapshot = () => revision
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  })
  ctx.provide('agent.card.marketplace', function MarketplaceCard({ card, readOnly }) {
    useSyncExternalStore(subscribe, snapshot)
    const owner = useRef(null)
    const request = useRef(null)
    const [phase, setPhase] = useState('')
    const [error, setError] = useState('')
    const [done, setDone] = useState(null)
    useLayoutEffect(() => () => request.current?.abort(), [])
    const { name, version, description, repositoryId, protectedSource } = card.data
    const canInstall = card.data.canInstall && !readOnly
    useLayoutEffect(() => {
      if (!canInstall) {
        request.current?.abort()
        setPhase('')
      }
    }, [canInstall])
    const market = summary.catalogs.find(c => c.repository.id === repositoryId)
    const repo = market?.repository
    // Share the marketplace view's revision cache. Chat history contains no image URLs.
    useEffect(() => {
      if (market?.revision && !lifetime.aborted) cachedCatalog(market)
    }, [market])
    const catalog = catalogs.get(repositoryId)?.result
    const listing = catalog && catalog.revision === market?.revision
      ? catalog.plugins.find(item => item.name === name) : undefined
    const image = listing?.image
    const platformError = (listing || card.data).platformError
    const approve = ctx.get('plugins.approveInstall')
    const updateFrom = Object.hasOwn(market?.updateFrom ?? {}, name) ? market.updateFrom[name] : undefined
    const installed = Object.hasOwn(summary.installed ?? {}, name) || !!protectedSource
    const unavailable = lifetime.aborted || !approve || summary.unavailable || !market?.revision
    const blocked = !canInstall || unavailable || !!platformError || pending.has(name) || (installed && !updateFrom)
    const action = updateFrom ? t('更新') : t('安装')
    const label = phase || (pending.has(name) ? t('处理中') : installed && !updateFrom ? t('已安装')
      : platformError ? t('不兼容') : !canInstall ? t('只读') : unavailable ? t('不可用') : action)
    const source = sourceLabel(market)
    const info = source + ' · ' + name
    const status = error || platformError || (done && installed && !updateFrom ? done : '') ||
      (summary.unavailable ? t('无法读取市场状态') : !approve ? t('安装服务不可用') : info)

    async function install() {
      if (blocked || pending.has(name)) return
      const controller = new AbortController()
      request.current = controller
      const { signal } = controller
      const abort = () => controller.abort()
      lifetime.addEventListener('abort', abort, { once: true })
      pending.add(name)
      setError('')
      setPhase(t('预览中'))
      changed()
      try {
        const preview = await post(signal, market, 'preview', { name, updateFrom })
        if (signal.aborted) return
        const reviewed = { repository: repo, revision: preview.revision, source: preview.source }
        if (preview.plugin.name !== name || !preview.revision || preview.currentVersion !== updateFrom) {
          throw new Error(t('插件信息已变化，请重新搜索'))
        }
        setPhase(t('待批准'))
        if (!await approve(owner.current, origin(reviewed), [preview]) || signal.aborted) return
        setPhase(action + t('中'))
        const result = await post(signal, reviewed, updateFrom ? 'update' : 'install',
          { name, updateFrom, fingerprint: preview.fingerprint })
        if (signal.aborted) return
        setDone(!result.plugin.enabled ? t('已安装，插件未启用') : result.restartRequired ? t('重启 Flowx 后生效') : '')
        ctx.emit('plugins/installed')
        await refresh()
      } catch (cause) {
        if (!signal.aborted) {
          setError(cause.message)
          void refresh()
        }
      } finally {
        lifetime.removeEventListener('abort', abort)
        pending.delete(name)
        if (!signal.aborted) setPhase('')
        changed()
      }
    }

    return h('section', { className: 'fx-market-card', 'aria-label': card.title + ' · ' + source },
      h(CardIcon, { key: market?.revision, image }),
      h('div', null, h('strong', null, card.title), version && h('span', null, version.startsWith('v') ? version : 'v' + version),
        description && h('p', null, description),
        h('small', { className: 'fx-market-meta', role: error ? 'alert' : 'status' }, status)),
      // Removing the approval owner closes its modal without remounting the card.
      h('button', { type: 'button', ref: owner, key: String(canInstall), 'aria-label': label + ' ' + card.title + ' · ' + source, 'aria-disabled': !!blocked,
        'data-installed': label === t('已安装'), onClick: install }, label))
  })
  return changed
}
