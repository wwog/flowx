// Test entry only. Check the actual visible window and renderer, without requiring keyboard focus.
import { setTimeout as wait } from 'node:timers/promises'
import { writeSync } from 'node:fs'
import { ready } from '../../desktop/main.mjs'

ready.then(async ctx => {
  const win = ctx.windows.get('main')
  win.webContents.audioMuted = true
  const deadline = performance.now() + 20000
  while (performance.now() < deadline) {
    if (win.isDestroyed()) throw Error('Main window closed before startup')
    if (win.isVisible() && !win.webContents.isLoadingMainFrame() && await win.webContents.executeJavaScript(`
      !!document.querySelector('[data-nav]') &&
      [...window.__FLOWX_BOOT__.plugins, ...window.__FLOWX_DESKTOP__.plugins]
        .every(entry => window.__FLOWX_CLIENT__?.plugins.has(entry.name))`)) {
      writeSync(1, 'FLOWX_WINDOW_READY\n')
      // End the isolated host before exiting this short-lived test process.
      ctx.quitting = true
      await ctx.stopHost()
      return process.exit(0)
    }
    await wait(8)
  }
  console.error('Window startup timed out')
  ctx.exit(1)
}).catch(error => {
  console.error(error)
  process.exit(1)
})
