const english = {
  '欢迎使用 Flowx': 'Welcome to Flowx',
  '跳过，进入工作台': 'Skip to workbench',
  '跳过': 'Skip',
  'Flowx 功能介绍': 'Flowx introduction',
  '在微信中请求外网访问，打开一次性链接，用手机继续电脑上的会话。通过 Telegram Bot 或微信 ClawBot 安装天气插件、设置每天早上八点的天气工作流，再给应用添加骑行指数。': 'Request remote access in WeChat and open the one-time link to continue on your phone. Install the weather plugin through Telegram or WeChat, schedule an 8 AM workflow and add a cycling index.',
  '播放': 'Play',
  '暂停': 'Pause',
  '打开声音': 'Unmute',
  '静音': 'Mute',
  '未能保存引导播放记录': 'Could not save welcome status',
  '无法打开首次使用引导': 'Could not open welcome guide',
}
const t = key => window.__FLOWX_CLIENT__.get('locale').current === 'en' ? english[key] ?? key : key
t.label = key => ({ zh: key, en: english[key] })

export const inject = ['desktop', 'shell']

const css = `
.fx-welcome {
  width: min(940px, 94vw, calc((100dvh - 96px) * 16 / 9));
  max-width: none; padding: 0; border: 0; border-radius: 18px;
  background: #111; box-shadow: 0 22px 80px #0004; overflow: hidden;
}
.fx-welcome::backdrop {
  background: var(--fx-scrim); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  overflow: hidden; overscroll-behavior: contain;
}
.fx-welcome video { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9 }
.fx-welcome form, .fx-welcome-controls {
  position: absolute; z-index: 1; display: flex; margin: 0;
  border-radius: 18px; background: #12151ab0; box-shadow: inset 0 0 0 1px #ffffff30;
  -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
}
.fx-welcome form { top: 16px; right: 16px }
.fx-welcome-controls { left: 16px; bottom: 16px }
.fx-welcome button {
  display: grid; place-items: center; width: 34px; height: 34px; padding: 0;
  color: white; background: transparent; border: none; border-radius: 18px;
}
.fx-welcome form button {
  display: flex; gap: 4px; width: auto; height: 32px; padding: 0 10px 0 14px;
  font-size: 13px; font-weight: 500;
}
.fx-welcome button:hover { background: #0003 }
@media (max-width: 520px), (max-height: 400px) {
  .fx-welcome { border-radius: 12px }
  .fx-welcome form { top: 8px; right: 8px }
  .fx-welcome form button { height: 28px; padding-inline: 10px; font-size: 12px }
  .fx-welcome form svg { display: none }
  .fx-welcome-controls { left: 8px; bottom: 8px }
  .fx-welcome-controls button { width: 28px; height: 28px }
}
`

const invoke = action => window.__TAURI_INTERNALS__.invoke('welcome_action', { action })

export function apply(ctx) {
  if (ctx.desktop.label !== 'main') return
  const shell = ctx.root.querySelector('.fx-shell')
  const style = document.createElement('style')
  style.textContent = css
  const dialog = document.createElement('dialog')
  dialog.className = 'fx-welcome'
  dialog.setAttribute('aria-label', t('欢迎使用 Flowx'))
  dialog.innerHTML = `
    <form method="dialog">
      <button type="submit" autofocus aria-label="${t('跳过，进入工作台')}">${t('跳过')}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="m4 4 4 4-4 4m5-8 4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </form>
    <video width="1920" height="1080" playsinline
      aria-label="${t('Flowx 功能介绍')}" aria-describedby="fx-welcome-description"></video>
    <div class="fx-welcome-controls">
      <button type="button"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path/></svg></button>
      <button type="button"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M2 7h3l5-4v14l-5-4H2Z"/><path/>
      </svg></button>
    </div>
    <p hidden id="fx-welcome-description">${t('在微信中请求外网访问，打开一次性链接，用手机继续电脑上的会话。通过 Telegram Bot 或微信 ClawBot 安装天气插件、设置每天早上八点的天气工作流，再给应用添加骑行指数。')}</p>`
  const video = dialog.querySelector('video')
  const [play, sound] = dialog.querySelectorAll('.fx-welcome-controls button')
  let disposed = false
  let seen = false
  let url
  const observer = new window.MutationObserver(show)

  function syncControls() {
    play.setAttribute('aria-label', video.paused ? t('播放') : t('暂停'))
    play.querySelector('path').setAttribute('d', video.paused ? 'M5 3v14l12-7Z' : 'M4 3h4v14H4ZM12 3h4v14h-4Z')
    sound.setAttribute('aria-label', video.muted ? t('打开声音') : t('静音'))
    sound.querySelector('path:last-child').setAttribute('d', video.muted
      ? 'm13 8 4 4m0-4-4 4' : 'M13 7q2.5 3 0 6m2.5-8q4.5 5 0 10')
  }
  function start() {
    // Keep a play button available if WebKit requires user interaction.
    video.play().catch(syncControls)
  }
  play.onclick = () => video.paused ? start() : video.pause()
  sound.onclick = () => { video.muted = !video.muted }
  video.onplay = video.onpause = video.onvolumechange = syncControls
  syncControls()

  function remember() {
    if (seen) return
    seen = true
    invoke('seen').catch(error => console.warn(t('未能保存引导播放记录'), error))
  }

  function dispose() {
    if (disposed) return
    disposed = true
    observer.disconnect()
    document.removeEventListener('visibilitychange', show)
    dialog.onclose = video.onplaying = video.onended = video.onerror = null
    video.onplay = video.onpause = video.onvolumechange = null
    if (url) {
      // WebKit can still be cancelling range reads after load() resets a playing movie.
      const releaseDelay = video.networkState === video.NETWORK_EMPTY ? 0 : 1000
      video.pause()
      video.removeAttribute('src')
      video.load()
      window.setTimeout(() => window.URL.revokeObjectURL(url), releaseDelay)
    }
    if (dialog.open) dialog.close()
    dialog.remove()
    style.remove()
  }

  // Wait for a visible, interactive workbench without holding up its first frame.
  async function show() {
    if (disposed || document.hidden || ctx.root.hasAttribute('inert')) return
    observer.disconnect()
    document.removeEventListener('visibilitychange', show)
    try {
      const bytes = await invoke('video')
      if (disposed || !bytes.byteLength || document.querySelector('dialog[open]')) return
      if (document.hidden || ctx.root.hasAttribute('inert')) return waitForWorkbench()
      url = window.URL.createObjectURL(new window.Blob([bytes], { type: 'video/mp4' }))
      dialog.onclose = () => {
        remember()
        dispose()
      }
      video.onplaying = remember
      video.onended = () => dialog.close()
      video.onerror = dispose
      video.defaultPlaybackRate = 1.25
      video.src = url
      video.playbackRate = video.defaultPlaybackRate
      document.head.append(style)
      shell.append(dialog)
      dialog.showModal()
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) start()
    } catch (error) {
      dispose()
      console.warn(t('无法打开首次使用引导'), error)
    }
  }

  function waitForWorkbench() {
    observer.observe(ctx.root, { attributeFilter: ['inert'] })
    document.addEventListener('visibilitychange', show)
    void show()
  }

  ctx.effect(() => {
    waitForWorkbench()
    return dispose
  })
}
