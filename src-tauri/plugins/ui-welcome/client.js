export const inject = ['desktop', 'shell']

const css = `
.fx-welcome {
  width: min(940px, 94vw, calc((100dvh - 148px) * 16 / 9));
  max-width: none; max-height: 96dvh; padding: 0; border: 0; border-radius: 18px;
  color: var(--fx-ink); background: var(--fx-card); box-shadow: 0 22px 80px #0004;
  overscroll-behavior: contain;
}
.fx-welcome::backdrop {
  background: var(--fx-scrim); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  overflow: hidden; overscroll-behavior: contain;
}
.fx-welcome header { display: flex; align-items: center; gap: 12px; padding: 14px 18px }
.fx-welcome h1 { margin: 0; font-size: 17px; font-weight: 600 }
.fx-welcome form { margin-inline-start: auto }
.fx-welcome button {
  background: var(--fx-ink); color: var(--fx-inverse); border: 0; border-radius: 22px;
  min-height: 38px; padding: 6px 18px; font-size: 14px; font-weight: 550; white-space: nowrap;
}
.fx-welcome button:hover { background: var(--fx-primary-hover) }
.fx-welcome video { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; background: #111 }
@media (max-width: 520px), (max-height: 400px) {
  .fx-welcome { border-radius: 12px; width: min(94vw, calc((100dvh - 140px) * 16 / 9)) }
  .fx-welcome header { padding: 9px 12px; gap: 7px }
  .fx-welcome h1 { font-size: 15px }
  .fx-welcome button { padding-inline: 12px }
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
  dialog.setAttribute('aria-labelledby', 'fx-welcome-heading')
  dialog.innerHTML = `
    <header>
      <h1 id="fx-welcome-heading">欢迎使用 Flowx</h1>
      <form method="dialog"><button type="submit" autofocus>跳过，进入工作台</button></form>
    </header>
    <video width="1920" height="1080" playsinline controls muted
      aria-label="Flowx 功能介绍" aria-describedby="fx-welcome-description"></video>
    <p hidden id="fx-welcome-description">在微信中请求外网访问，打开一次性链接，用手机继续电脑上的会话。通过 Telegram Bot 或微信 ClawBot 安装天气插件、设置每天早上八点的天气工作流，再给应用添加骑行指数。</p>`
  const video = dialog.querySelector('video')
  let disposed = false
  let seen = false
  let url
  const observer = new window.MutationObserver(show)

  function remember() {
    if (seen) return
    seen = true
    invoke('seen').catch(error => console.warn('未能保存引导播放记录', error))
  }

  function dispose() {
    if (disposed) return
    disposed = true
    observer.disconnect()
    document.removeEventListener('visibilitychange', show)
    dialog.onclose = video.onplaying = video.onended = video.onerror = null
    if (dialog.open) dialog.close()
    dialog.remove()
    style.remove()
    if (url) {
      video.pause()
      video.removeAttribute('src')
      video.load()
      window.URL.revokeObjectURL(url)
    }
  }

  // Wait for a visible, interactive workbench without holding up its first frame.
  async function show() {
    if (disposed || document.hidden || ctx.root.hasAttribute('inert')) return
    observer.disconnect()
    document.removeEventListener('visibilitychange', show)
    try {
      const bytes = await invoke('video')
      if (disposed || !bytes.byteLength || document.querySelector('dialog[open]')) return
      url = window.URL.createObjectURL(new window.Blob([bytes], { type: 'video/mp4' }))
      dialog.onclose = () => {
        remember()
        dispose()
      }
      video.onplaying = remember
      video.onended = () => dialog.close()
      video.onerror = dispose
      video.muted = true
      video.src = url
      document.head.append(style)
      shell.append(dialog)
      dialog.showModal()
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        // The native controls also allow manual playback if WebKit blocks autoplay.
        video.play().catch(() => {})
      }
    } catch (error) {
      dispose()
      console.warn('无法打开首次使用引导', error)
    }
  }

  ctx.effect(() => {
    observer.observe(ctx.root, { attributeFilter: ['inert'] })
    document.addEventListener('visibilitychange', show)
    void show()
    return dispose
  })
}
