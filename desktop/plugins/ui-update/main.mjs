import { app, autoUpdater as native } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { compare, stable, newer, releasePage } from './versions.ts'

const repo = 'https://github.com/wwog/flowx/releases/'
const api = 'https://api.github.com/repos/wwog/flowx/releases'
async function readJSON(url) {
  const result = await fetch(url, { headers: { 'user-agent': 'Flowx-Desktop' }, signal: AbortSignal.timeout(15000) })
  if (!result.ok) throw Error('Update request returned ' + result.status)
  return result.json()
}

export function updates(ctx) {
  ctx.client('ui-update')
  const current = app.getVersion()
  const marker = readFileSync(join(ctx.root, 'force-marker.txt'), 'utf8').trim()
  const manual = ctx.dev || !existsSync(join(ctx.root, 'signed-updates'))
  const updater = manual ? null : require('electron-updater').autoUpdater
  const read = name => {
    try {
      const value = readFileSync(join(ctx.directory, name), 'utf8').trim()
      return stable(value) ? value : null
    } catch { return null }
  }
  const persist = (name, value) => {
    const file = join(ctx.directory, name)
    writeFileSync(file + '.tmp', value)
    renameSync(file + '.tmp', file)
  }
  let minimum = manual ? null : read('minimum-version')
  let highest, started, timer, staged, pending
  const state = {
    current, manual, phase: 'idle', checking: false, checkFailed: false,
    forced: !!minimum && compare(minimum, current) > 0, ignoredVersion: read('ignored-version'),
    revision: 0, version: null, notes: '', downloaded: 0, total: null,
  }
  ctx.blocked = () => state.forced || state.phase === 'installing'
  function publish(patch) {
    Object.assign(state, patch)
    state.revision++
    if (ctx.blocked()) ctx.events.emit('blocked')
    for (const win of ctx.windows.values()) ctx.notify(win, 'flowx-update')
  }
  function requireMinimum(version) {
    if (manual || !stable(version) || (minimum && compare(minimum, version) >= 0)) return
    minimum = version
    if (compare(minimum, current) > 0) publish({ forced: true })
    persist('minimum-version', minimum)
  }
  async function check() {
    if (state.checking || ['downloading', 'installing'].includes(state.phase)) return
    publish({ checking: true, checkFailed: false })
    try {
      for (let attempt = 0; !ctx.quitting; attempt++) {
        try { await loadOffer(); return } catch {
          if (attempt === 3) throw Error('Could not check for updates')
          await sleep(1000 * 2 ** attempt)
        }
      }
    } catch {
      publish({ checkFailed: true, ...(!state.version && { phase: 'checkFailed' }) })
    } finally { publish({ checking: false }) }
  }
  async function loadOffer() {
    let newest
    for (let page = 1; page <= 100; page++) {
      const items = await readJSON(api + '?per_page=100&page=' + page).catch(() => [])
      const { latest, floor } = releasePage(items, marker)
      if (latest && (!newest || compare(latest.version, newest.version) > 0)) newest = latest
      requireMinimum(floor)
      if (items.length < 100) break
    }
    highest = newer(highest, newer(newest?.version, minimum))
    if (state.version && compare(highest, state.version) > 0) {
      staged = null
      publish({ phase: 'idle', version: null, notes: '' })
    }
    let data = await readJSON(repo + 'latest/download/latest-mac.yml').catch(() => null)
    if (highest && (!stable(data?.version) || compare(highest, data.version) > 0)) {
      // A local build can already match the newest tag before a feed is published.
      if (newest?.version === highest && compare(highest, current) <= 0) data = { version: highest }
      else data = await readJSON(repo + 'download/v' + highest + '/latest-mac.yml')
    }
    if (!stable(data?.version) || (highest && compare(data.version, highest) < 0)) throw Error('Stale manifest')
    const { version } = data
    highest = version
    const body = String(newest?.version === version ? newest.notes : data.releaseNotes || '')
    const notes = body.replaceAll(marker, '').trim().slice(0, 65536)
    if (data.minimumVersion && (!stable(data.minimumVersion) || compare(data.minimumVersion, version) > 0)) {
      throw Error('Invalid minimumVersion')
    }
    requireMinimum(data.minimumVersion)
    if (body.split('\n').some(line => line.trim() === marker)) requireMinimum(version)
    const latest = { version, notes }
    if (manual || compare(version, current) <= 0) {
      publish({ latest, phase: manual ? 'manual' : 'current' })
    } else {
      if (state.version !== version) {
        staged = null
        publish({ phase: 'available', latest, version, notes: notes.slice(0, 600), downloaded: 0, total: null })
      } else {
        publish({ latest, notes: notes.slice(0, 600) })
        if (state.forced && state.phase === 'ready') install(true)
      }
    }
  }

  // Keep the host available while macOS validates the ZIP and obtains any
  // installation authorization. Only a native update-downloaded can stop it.
  function install(restart) {
    if (pending || staged !== state.version || !staged || !updater) return
    publish({ phase: 'installing' })
    pending = { restart, timer: setTimeout(failed, 120000) }
    try { native.checkForUpdates() } catch { failed() }
  }
  function failed() {
    if (!pending) return
    clearTimeout(pending.timer)
    pending = null
    publish({ phase: 'installFailed' })
  }
  if (updater) {
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    updater.allowDowngrade = false
    updater.disableDifferentialDownload = true
    updater.on('error', failed)
    updater.on('download-progress', ({ transferred, total }) => {
      if (state.phase === 'downloading') publish({ downloaded: transferred, total })
    })
    native.on('update-downloaded', async () => {
      if (!pending || staged !== state.version || ctx.quitting) return
      clearTimeout(pending.timer)
      updater.autoRunAppAfterInstall = pending.restart
      ctx.installing = true
      ctx.quitting = true
      ctx.events.emit('shutdown')
      await ctx.stopHost()
      updater.quitAndInstall()
    })
  }
  async function download(version) {
    publish({ phase: 'downloading', downloaded: 0, total: null })
    try {
      const base = repo + 'download/v' + version + '/'
      updater.setFeedURL({ provider: 'generic', url: base })
      const offer = await updater.checkForUpdates()
      const info = offer?.updateInfo
      const zip = 'Flowx-' + version + '-arm64.zip'
      if (!offer?.isUpdateAvailable || info.version !== version || info.files?.length !== 1 ||
          info.files[0].url !== zip || !info.files[0].sha512) throw Error('Unexpected Electron archive')
      await updater.downloadUpdate()
      if (version !== state.version) return
      staged = version
      publish({ phase: 'ready' })
      if (state.forced) install(true)
    } catch { if (state.version === version) publish({ phase: 'downloadFailed' }) }
  }

  ctx.deferExit = () => {
    if (state.phase === 'ready') install(false)
    return !!pending
  }
  ctx.restart = () => {
    if (state.phase === 'ready') return install(true)
    ctx.relaunch = true
    ctx.exit()
  }
  ctx.events.on('shutdown', () => clearInterval(timer))
  ctx.command('update_action', 'workbench', (_, { action, version }) => {
    if (action === 'start' && !started && !manual) {
      started = true
      check()
      timer = setInterval(check, 2 * 60 * 60 * 1000)
    } else if (action === 'check') check()
    else if (!manual && version && version === state.version && !state.checking) {
      if (action === 'ignore' && !state.forced && ['available', 'ready', 'downloadFailed', 'installFailed'].includes(state.phase)) {
        persist('ignored-version', version)
        staged = null
        publish({ phase: 'available', ignoredVersion: version })
      }
      if (action === 'download' && ['available', 'downloadFailed'].includes(state.phase)) download(version)
      if (action === 'restart' && ['ready', 'installFailed'].includes(state.phase)) install(true)
    }
    return state
  })
}
