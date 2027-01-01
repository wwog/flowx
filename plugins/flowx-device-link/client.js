import { t } from './client.modules/locale.js'
import { dropdown } from '@flowx/client-modules/dropdown'
import { h } from '@flowx/client-modules/ui'
import { confirmModal, copyModal } from '@flowx/client-modules/modal'
import { createElement, useEffect, useState } from 'react'

export const inject = ['shell']

const styles = `
.fx-link-devices { list-style:none; padding:0; margin:0; container-type:inline-size }
.fx-link-device { display:flex; align-items:center; gap:10px; padding:9px; border-radius:9px }
.fx-link-device:hover { background:var(--fx-hover) }
.fx-link-device[data-highlighted] { background:color-mix(in srgb, var(--fx-blue) 20%, transparent) }
@media (prefers-reduced-motion:no-preference) {
  .fx-link-device:not([data-highlighted]):not(:hover) { transition:background-color .35s ease-out }
}
.fx-link-device svg { flex:none; color:var(--fx-muted) }
.fx-link-device > div { min-width:0; flex:1 }
.fx-link-device strong, .fx-link-device small { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.fx-link-device strong { font-size:13px; font-weight:500 }
.fx-link-device small, .fx-link-empty { color:var(--fx-muted); font-size:12px }
.fx-link-device small { margin-top:4px; font-variant-numeric:tabular-nums }
.fx-link-presence::before {
  content:""; display:inline-block; width:7px; height:7px; border-radius:50%;
  margin:0 5px 1px 0; background:var(--fx-faint);
}
.fx-link-presence[data-online=true]::before { background:var(--fx-green) }
.fx-link-empty { margin:6px 9px; line-height:1.6 }
.fx-link-device button, .fx-link-revoke-all {
  flex:none; padding:6px; border:0; border-radius:6px; background:transparent; color:var(--fx-muted); font-size:12px;
}
.fx-link-device button:hover, .fx-link-revoke-all:hover { color:var(--fx-red); background:var(--fx-red-bg) }
.fx-link-device button[aria-disabled=true], .fx-link-revoke-all[aria-disabled=true] { opacity:.55 }
@container (max-width:265px) {
  .fx-link-device { gap:6px; padding-inline:6px }
  .fx-link-device small { font-size:11.5px }
  .fx-link-device button, .fx-link-revoke-all { padding-inline:4px }
}
.fx-link .fx-pref-row { flex-wrap:nowrap; gap:12px }
.fx-link .fx-pref-row > div { min-width:0; overflow-wrap:anywhere }
.fx-link .fx-dropdown { flex:none; width:112px }
.fx-link .fx-mono { color:var(--fx-label); -webkit-user-select:all; user-select:all }
.fx-link .fx-btn { flex:none; min-width:70px; justify-content:center }
.fx-link .fx-trigger-switch { position:static; flex:none; margin-right:-8px }
.fx-link [role=alert], .fx-link [data-state=failed] { color:var(--fx-amber); font-size:13px }
.fx-link-pair:not([hidden]) {
  display:flex; align-items:center; gap:24px; padding:20px 0; border-top:1px solid var(--fx-border);
}
.fx-link-pair img { flex:none; width:180px; height:180px; background:white; border-radius:10px }
.fx-link-pair > div { min-width:0; flex:1 }
.fx-link-pair strong { font-weight:550 }
.fx-link-pair .fx-mono { word-break:break-all; font-size:13px }
.fx-link-actions { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,132px),1fr)); gap:8px; margin-top:14px; max-width:340px }
.fx-link-actions .fx-btn { min-width:0; padding-inline:8px }
.fx-link-pair p { margin-top:8px; font-size:13px }
.fx-link-pair [role=status] { font-size:13px; color:var(--fx-muted) }
.fx-link-install:not([hidden]) { display:flex; align-items:center; gap:12px; padding:0 0 18px; flex-wrap:wrap }
.fx-link-install code { flex:auto; font-size:13px }
.fx-link .fx-link-more.fx-btn {
  display:flex; align-items:center; gap:9px; width:100%; min-height:52px;
  margin-top:22px; font-size:15px; border-radius:14px; border-color:var(--fx-border);
}
.fx-modal[open]:has(.fx-link-prompts) {
  display:grid; grid-template-rows:auto auto minmax(110px,1fr) auto; width:min(680px,92vw);
}
.fx-link-prompts { container-type:inline-size; margin-top:16px; padding:0 16px; border-radius:12px; background:var(--fx-panel-2) }
.fx-link-prompt {
  display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center;
  gap:8px 14px; padding:15px 0; font-size:13px;
}
.fx-link-prompt-actions { display:flex; flex-wrap:wrap; gap:8px }
.fx-link-prompt + .fx-link-prompt { border-top:1px solid var(--fx-border) }
.fx-link-prompt .fx-btn { min-width:80px; justify-content:center; padding:5px 9px; font-size:12px }
.fx-link-prompt p { margin-top:4px; -webkit-user-select:all; user-select:all }
@container (max-width:575px) {
  .fx-link-prompt { grid-template-columns:minmax(0,1fr) }
}
.fx-modal:has(.fx-link-prompts) .fx-btn-primary {
  background:#000; color:#fff; border-color:var(--fx-border-strong); font-weight:550;
}
.fx-modal:has(.fx-link-prompts) .fx-btn-primary:hover { background:#222 }
@container (max-width:500px) {
  .fx-link .fx-pref-group { padding-inline:14px }
  .fx-link-pair:not([hidden]) { flex-direction:column; gap:16px; text-align:center }
  .fx-link-actions { margin-inline:auto }
}
`

function copyButton(node, label, text, value, format = link => link) {
  const copy = h('button', { class: 'fx-btn', 'aria-label': label }, text)
  let timer
  copy.onclick = async () => {
    const link = format(value.textContent)
    try {
      await window.navigator.clipboard.writeText(link)
      if (!value.textContent || format(value.textContent) !== link) return
      clearTimeout(timer)
      copy.textContent = t('已复制')
      timer = setTimeout(() => { copy.textContent = text }, 1800)
    } catch {
      await copyModal(node, link, label)
    }
  }
  return copy
}

function accessCard(node, mode, change) {
  const remote = mode === 'remote'
  const name = remote ? t('远程') : t('局域网')
  const toggle = h('button', {
    class: 'fx-trigger-switch', role: 'switch', 'aria-label': name + t('访问'),
    'aria-checked': 'false', 'aria-disabled': 'true', onClick: async () => {
      if (toggle.getAttribute('aria-disabled') === 'true') return
      const enabled = toggle.getAttribute('aria-checked') !== 'true'
      if (enabled && !await confirmModal(node, {
        title: t('开启') + name + t('访问？'), action: t('开启访问'), danger: true,
        message: remote
          ? t('Flowx 将通过 Cloudflare Tunnel 创建临时公网地址，流量会经过 Cloudflare。任何获得配对链接的人都能访问工作台、读写文件和执行命令。请只分享给可信的人。')
          : t('配对设备可以读写文件和执行命令。HTTP 传输未加密，配对 Cookie 会保存在浏览器中，同一 IP 的其他端口也可能收到它。请只在可信网络和设备上使用。'),
      })) return
      await change({ mode, enabled })
    },
  }, h('span', { class: 'fx-switch-track' }))
  const hint = h('p')
  const qr = h('img', { alt: name + t('配对二维码'), width: 180, height: 180 })
  const link = h('p', { class: 'fx-mono' })
  const copy = copyButton(node, remote ? t('复制远程配对链接') : t('复制局域网配对链接'), t('复制配对链接'), link)
  const address = copyButton(node, remote ? t('复制远程访问地址') : t('复制局域网访问地址'), t('复制访问地址'), link, url => new URL(url).origin)
  const status = h('p', { role: 'status' })
  const pair = h('div', { class: 'fx-link-pair', hidden: true }, qr,
    h('div', {}, h('strong', {}, t('配对新设备')), link, status,
      h('div', { class: 'fx-link-actions' }, copy, address)))
  const group = h('section', { class: 'fx-pref-group' },
    h('div', { class: 'fx-pref-row' }, h('div', {},
      h('strong', {}, remote ? t('远程访问 · Cloudflare Tunnel') : t('局域网访问')), hint), toggle), pair)
  function update(state, invite, message) {
    toggle.setAttribute('aria-checked', String(state === 'starting' || !!invite))
    hint.dataset.state = state
    hint.textContent = message
    const url = invite?.url || ''
    if (link.textContent === url) return
    const rotated = !!link.textContent && !!invite
    pair.hidden = !invite
    link.textContent = url
    copy.textContent = t('复制配对链接')
    if (!invite) address.textContent = t('复制访问地址')
    if (invite) qr.src = invite.image
    else qr.removeAttribute('src')
    status.textContent = rotated ? t('配对成功，已刷新二维码。') : t('扫码或打开链接配对，成功后自动换码。')
  }
  return { group, update, disable: disabled => toggle.setAttribute('aria-disabled', String(disabled)) }
}

function lastSeenLabel(timestamp, now) {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 15) return t('刚刚')
  if (seconds < 60) return seconds + t(' 秒前')
  if (seconds < 3600) return Math.floor(seconds / 60) + t(' 分钟前')
  const date = new Date(timestamp)
  const clock = date.toLocaleTimeString(t.tag, { hour: '2-digit', minute: '2-digit', hour12: false })
  if (date.toDateString() === new Date(now).toDateString()) return clock
  return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + clock
}

function deviceList(sidebar, change, openSidebar) {
  const count = h('span', { class: 'fx-side-count' })
  const empty = h('p', { class: 'fx-link-empty' }, t('暂无已配对设备'))
  const list = h('ul', { class: 'fx-link-devices', 'aria-label': t('已配对设备') })
  const rows = new Map()
  const all = h('button', { class: 'fx-link-revoke-all', hidden: true }, t('全部解除'))
  all.onclick = async () => {
    if (all.getAttribute('aria-disabled') === 'true') return
    const ids = [...rows.keys()]
    if (await confirmModal(all, {
      title: t('解除全部配对？'), action: t('全部解除'), danger: true,
      message: t('列表中的所有设备都将断开。再次访问需要重新配对。'),
    })) await change({ ids })
  }
  sidebar.append(h('div', { class: 'fx-side-heading' }, t('已配对设备'), count, all), list, empty)
  let highlighted, timer
  function clearHighlight() {
    clearTimeout(timer)
    highlighted?.removeAttribute('data-highlighted')
    highlighted = undefined
  }
  function reveal(id) {
    const row = rows.get(id)?.row
    if (!row) return
    openSidebar()
    // Keep the main pane still. The compact sidebar has a border above its scrollport.
    const box = row.getBoundingClientRect()
    const top = box.top - sidebar.getBoundingClientRect().top - sidebar.clientTop
    if (top < 0 || top + box.height > sidebar.clientHeight) {
      sidebar.scrollTop += top + (box.height - sidebar.clientHeight) / 2
    }
    highlighted = row
    row.setAttribute('data-highlighted', '')
    timer = setTimeout(clearHighlight, 1500)
  }
  const time = new Intl.DateTimeFormat(t.tag, {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })
  const expiry = new Intl.DateTimeFormat(t.tag, { year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false })
  function createRow({ id, name, mode, pairedAt, expiresAt }) {
    const mobile = /^(iPhone|iPad|Android)/.test(name)
    const icon = h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.7, 'stroke-linecap': 'round', 'aria-hidden': true },
    h('path', { d: mobile ? 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm4 17h2'
      : 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm8 14v3m-4 0h8' }))
    const via = mode === 'lan' ? t('局域网') : t('远程')
    const when = time.format(pairedAt)
    const remove = h('button', { 'aria-label': t('解除配对 ') + name + ' ' + via + ' ' + when }, t('解除'))
    remove.onclick = async () => {
      if (remove.getAttribute('aria-disabled') === 'true') return
      if (await confirmModal(remove, {
        title: t('解除配对？'), action: t('解除配对'), danger: true,
        message: t('将断开「') + name + t('」于 ') + when + t(' 建立的') + via + t('连接。再次访问需要重新配对。'),
      })) await change({ id })
    }
    const presence = h('span', { class: 'fx-link-presence' })
    const seen = h('time')
    const row = h('li', { class: 'fx-link-device' }, icon,
      h('div', {}, h('strong', {}, name), h('small', {}, via + ' · ' + when),
        h('small', {}, presence, t(' · 最后访问 '), seen),
        expiresAt && h('small', {}, t('到期 ') + expiry.format(expiresAt))), remove)
    function update({ online, lastSeenAt }, now) {
      if (presence.dataset.online !== String(online)) {
        presence.dataset.online = String(online)
        presence.textContent = online ? t('在线') : t('离线')
      }
      const label = lastSeenLabel(lastSeenAt, now)
      if (seen.textContent !== label) seen.textContent = label
      const iso = new Date(lastSeenAt).toISOString()
      if (seen.dateTime !== iso) {
        seen.dateTime = iso
        seen.setAttribute('aria-label', time.format(lastSeenAt))
      }
    }
    return { row, update, remove }
  }
  return {
    reveal, clearHighlight, has: id => rows.has(id),
    refreshPresence(devices) {
      if (devices.length !== rows.size || devices.some(device => !rows.has(device.id))) return false
      const now = Date.now()
      for (const device of devices) rows.get(device.id).update(device, now)
      return true
    },
    update(devices) {
      const current = new Set(devices.map(device => device.id))
      for (const [id, { row }] of rows) {
        if (current.has(id)) continue
        if (row === highlighted) clearHighlight()
        const next = row.nextElementSibling || row.previousElementSibling
        if (row.contains(document.activeElement)) next?.querySelector('button').focus({ preventScroll: true })
        row.remove()
        rows.delete(id)
      }
      for (const device of devices) {
        if (rows.has(device.id)) continue
        const entry = createRow(device)
        rows.set(device.id, entry)
        list.append(entry.row)
      }
      this.refreshPresence(devices)
      count.textContent = String(devices.length)
      empty.hidden = !!devices.length
      all.hidden = devices.length < 2
    },
    disable(disabled) {
      all.setAttribute('aria-disabled', String(disabled))
      for (const { remove } of rows.values()) remove.setAttribute('aria-disabled', String(disabled))
    },
  }
}

// The navigation icon outlives the disposable page. Share a single presence
// request between both, and never request pairing URLs for the icon alone.
function watchDevices(ctx) {
  const controller = new AbortController()
  const { signal } = controller
  let view, timer, online = false, version = 0
  function pause() {
    version++
    clearTimeout(timer)
  }
  function update(devices) {
    const next = devices.some(device => device.online)
    if (next !== online) {
      online = next
      ctx.shell.setPageBadge('device-link', online
        ? h('span', { class: 'fx-link-online', role: 'status', 'aria-label': t('有设备在线') }) : null)
    }
    pause()
    if (devices.length && !document.hidden) timer = setTimeout(read, 2000)
  }
  async function read() {
    if (document.hidden || signal.aborted) return
    pause()
    const current = version
    try {
      const devices = await ctx.desktop.pairedDevices(signal) ?? []
      if (signal.aborted || current !== version) return
      if (view && !view.devices.refreshPresence(devices)) return view.refresh()
      update(devices)
    } catch {
      if (signal.aborted || current !== version) return
      if (view) view.refresh()
      else timer = setTimeout(read, 3000)
    }
  }
  const refresh = () => view ? view.refresh() : void read()
  function visibilityChanged() {
    if (document.hidden) pause()
    else refresh()
  }
  ctx.on('invalidate', key => {
    if (!key || key === 'device-link') refresh()
  })
  ctx.effect(() => {
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      controller.abort()
      pause()
      document.removeEventListener('visibilitychange', visibilityChanged)
      window.removeEventListener('focus', refresh)
    }
  })
  return {
    pause, update,
    start() { if (!view) void read() },
    attach(page) { view = page },
    detach() { view = undefined; void read() },
  }
}

async function moreConnections(ctx, node) {
  const market = ctx.get('pluginMarketplace') && ctx.get('plugins.summary')
  const agent = ctx.shell.pages().includes('agent')
  function example(title, text) {
    const prompt = h('p', {}, text)
    const build = agent && h('button', {
      type: 'button', class: 'fx-btn',
      onClick: () => {
        prompt.closest('dialog')?.close?.()
        if (node.isConnected && ctx.shell.pages().includes('agent')) {
          ctx.shell.navigate('agent', { newChatPrompt: text })
        }
      },
    }, t('用 Flowx 智能体构建'))
    return h('div', { class: 'fx-link-prompt', role: 'group', 'aria-label': title },
      h('div', {}, h('strong', {}, title), prompt),
      h('div', { class: 'fx-link-prompt-actions' }, copyButton(prompt, t('复制提示词'), t('复制提示词'), prompt), build))
  }
  const open = await confirmModal(node, {
    title: t('更多互联方式'),
    message: agent
      ? t('先去插件市场查找互联插件。也可以选择下方方案，在 Flowx 智能体新会话中修改并发送提示词。')
      : t('先去插件市场查找互联插件。也可以复制下方提示词，发给 Flowx 智能体。'),
    content: h('div', { class: 'fx-link-prompts fx-scroll' },
      example(t('花生壳'), t('帮我做个 Flowx 互联插件，让手机通过花生壳扫码访问。')),
      example(t('自建 frp'), t('帮我做个 Flowx 互联插件，用 frpc 连接自建的 frps。')),
      example(t('云端部署 Flowx CLI'), t('在云端部署 Flowx CLI，配置带认证的 HTTPS 反向代理。'))),
    action: market ? t('前往插件市场') : undefined,
  })
  if (open && market) ctx.shell.navigate('plugins', { marketplace: true })
}

function page(ctx, { sidebar, openSidebar }, monitor) {
  const controller = new AbortController()
  const { signal } = controller
  const inner = h('div', { class: 'fx-settings-inner' })
  const node = h('div', { class: 'fx-settings fx-link' }, h('style', {}, styles), inner)
  const devices = deviceList(sidebar, sync, openSidebar)
  const durations = [[1, t('1 小时')], [24, t('1 天')], [168, t('7 天')], [720, t('30 天')],
    [2160, t('90 天')], [4320, t('180 天')], [8760, t('365 天')]]
  let durationHours = 720
  const duration = dropdown({ label: t('配对有效期'), options: durations, value: durationHours,
    onChange: value => sync({ durationHours: Number(value) }) })
  duration.disabled = true
  // Keep the focused trigger in place while saving, including for keyboard users.
  for (const event of ['click', 'keydown']) duration.addEventListener(event, e => {
    if (saving && e.key !== 'Tab') e.stopImmediatePropagation()
  }, true)
  const lan = accessCard(node, 'lan', sync)
  const remote = accessCard(node, 'remote', sync)
  const command = h('code', { class: 'fx-mono' }, 'brew install cloudflared')
  const install = h('div', { class: 'fx-link-install', hidden: true }, command,
    copyButton(node, t('复制安装命令'), t('复制命令'), command),
    h('button', { class: 'fx-btn', onClick: () => refresh() }, t('重新检测')))
  remote.group.append(install)
  const error = h('p', { role: 'alert' })
  inner.append(h('h1', {}, t('互联协议')),
    h('p', {}, t('在手机或另一台电脑上打开这台 Mac 的工作台。已配对的浏览器可直接打开原访问地址。')),
    h('div', { class: 'fx-pref-group' },
      h('div', { class: 'fx-pref-row' }, h('div', {}, h('strong', {}, t('配对有效期')),
        h('p', {}, t('从配对成功时开始计算。修改后只影响新配对。'))), duration)),
    lan.group, remote.group, error,
    h('button', { type: 'button', class: 'fx-btn fx-link-more', 'aria-haspopup': 'dialog',
      onClick: () => moreConnections(ctx, node) },
    h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'aria-hidden': true }, h('path', { d: 'M5 12h14M12 5v14' })),
    t('更多互联方式')))

  let version = 0
  let saving = false
  let retry, unavailable, pending, remoteDisabled = true
  let targetDevice
  function revealTarget() {
    if (!targetDevice || signal.aborted) return
    devices.reveal(targetDevice)
    targetDevice = undefined
  }
  function render(data) {
    unavailable = !data
    durationHours = data?.durationHours ?? 720
    duration.setOptions(durations, durationHours)
    devices.update(data?.devices ?? [])
    revealTarget()
    monitor.update(data?.devices ?? [])
    const { state, link, error } = data?.remote ?? { state: 'unavailable' }
    remoteDisabled = state === 'unavailable' || state === 'missing'
    install.hidden = state !== 'missing'
    lan.update(data?.lan ? 'running' : 'stopped', data?.lan, unavailable
      ? t('当前服务由 CLI 启动。请先停止 CLI，再重新启动桌面端。')
      : t('同一子网内直连，HTTP 未加密。关闭访问后保留配对。'))
    const hints = {
      unavailable: t('需要启用内置的 Cloudflare Tunnel 插件。'),
      missing: t('请在终端中安装 cloudflared，完成后重新检测。'),
      starting: t('正在建立临时隧道… 关闭开关可取消。'),
      failed: error + t(' 重新开启可重试。'),
      stopped: t('通过临时公网链接跨网络访问，无需 Cloudflare 账号。'),
      running: t('临时隧道已连接。关闭访问后保留配对，域名变化后需重新配对。'),
    }
    remote.update(state, link, unavailable ? t('请使用桌面端启动的服务。') : hints[state])
  }

  async function sync(change) {
    if (unavailable || signal.aborted) return
    if (saving) {
      pending = true
      return
    }
    const current = ++version
    clearTimeout(retry)
    monitor.pause()
    saving = !!change
    if (saving) {
      duration.setAttribute('aria-disabled', 'true')
      devices.disable(true)
      lan.disable(true)
      remote.disable(true)
    }
    try {
      const data = await ctx.desktop.deviceLink(change, signal)
      if (signal.aborted || version !== current) return
      render(data)
      error.textContent = ''
    } catch (cause) {
      if (signal.aborted || version !== current) return
      if (change?.durationHours) duration.setOptions(durations, durationHours)
      if (change?.id || change?.ids) void confirmModal(sidebar, { title: t('解除配对失败'), message: cause.message })
      else error.textContent = saving ? cause.message : t('无法读取互联协议状态，正在重试。')
      retry = setTimeout(refresh, 3000)
    } finally {
      if (!signal.aborted && version === current) {
        saving = false
        duration.removeAttribute('aria-disabled')
        duration.disabled = unavailable
        devices.disable(false)
        lan.disable(unavailable !== false)
        remote.disable(unavailable !== false || remoteDisabled)
        if (pending) {
          pending = false
          refresh()
        }
      }
    }
  }

  const refresh = () => { void sync() }
  monitor.attach({ devices, refresh })
  refresh()
  return {
    node,
    activate({ target, initial }) {
      devices.clearHighlight()
      targetDevice = target?.deviceId
      if (!targetDevice || initial) return
      // Let the shell finish attaching the sidebar before opening it on narrow windows.
      if (devices.has(targetDevice)) queueMicrotask(revealTarget)
      else refresh()
    },
    dispose() {
      controller.abort()
      clearTimeout(retry)
      devices.clearHighlight()
      monitor.detach()
    },
  }
}

function heartbeat(ctx, path) {
  let request
  async function beat() {
    if (request) return
    request = new AbortController()
    const timeout = setTimeout(() => request.abort(), 10_000)
    try {
      // WebKit sends Origin: null in same-origin mode under the tunnel's
      // no-referrer policy. The default fetch mode preserves the exact origin.
      const res = await fetch(path, { method: 'POST', redirect: 'error', signal: request.signal })
      if (res.status === 401 && res.headers.get('x-flowx-pair') === 'required') window.location.replace('/pair')
    } catch { /* a lost connection is retried on the next heartbeat */ }
    finally {
      clearTimeout(timeout)
      request = undefined
    }
  }
  const visible = () => { if (!document.hidden) void beat() }
  ctx.on('events-disconnected', beat)
  ctx.effect(() => {
    void beat()
    const timer = setInterval(beat, 20_000)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', beat)
    return () => {
      clearInterval(timer)
      request?.abort()
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('online', beat)
    }
  })
}

export function apply(ctx) {
  ctx.provide('agent.card.deviceLink', function DeviceLinkCard({ card, readOnly }) {
    const [busy, setBusy] = useState(false)
    const [copied, setCopied] = useState(false)
    useEffect(() => {
      if (!copied) return
      const timer = setTimeout(() => setCopied(false), 1800)
      return () => clearTimeout(timer)
    }, [copied])
    const desktop = ctx.get('desktop')
    if (!desktop || readOnly) return createElement('small', null, t('请在桌面端「互联协议」查看') + card.title)
    // The transcript contains only the mode. Fetch the current invite on demand,
    // even for a card opened after another device has consumed the original URL.
    async function copy(event) {
      if (busy) return
      const owner = event.currentTarget
      setBusy(true)
      setCopied(false)
      try {
        const state = await desktop.deviceLink()
        if (!owner.isConnected) return
        const url = card.data.mode === 'lan' ? state?.lan?.url : state?.remote?.link?.url
        if (!url) return ctx.shell.navigate('device-link')
        try { await window.navigator.clipboard.writeText(url); setCopied(true) }
        catch { await copyModal(owner, url, card.title) }
      } catch {
        if (owner.isConnected) ctx.shell.navigate('device-link')
      } finally { setBusy(false) }
    }
    return createElement('button', { className: 'fx-btn', type: 'button', onClick: copy, 'aria-disabled': busy,
      style: { width: '14em', maxWidth: '100%', justifyContent: 'center' } }, copied ? t('已复制') : t('复制当前') + card.title)
  })
  if (!ctx.get('desktop')) {
    if (ctx.manifest.heartbeat) heartbeat(ctx, ctx.manifest.heartbeat)
    return
  }
  const monitor = watchDevices(ctx)
  ctx.shell.registerPage({
    id: 'device-link', label: { zh: '互联协议', en: 'Link' }, order: 10, sidebar: true, cache: 'disposable',
  }, props => page(ctx, props, monitor))
  ctx.effect(() => {
    function openDeviceLink() {
      const deviceId = window.__flowxOpenDeviceLink
      delete window.__flowxOpenDeviceLink
      if (deviceId) ctx.shell.navigate('device-link', { deviceId })
    }
    window.addEventListener('flowx-open-device-link', openDeviceLink)
    // The tray can be used while the main window is still loading its plugins.
    if (window.__flowxOpenDeviceLink) openDeviceLink()
    return () => window.removeEventListener('flowx-open-device-link', openDeviceLink)
  })
  monitor.start()
}
