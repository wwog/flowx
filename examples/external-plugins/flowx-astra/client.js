export const inject = ['shell']

const themes = [
  ['assembly', '开箱', '万象归位'],
  ['world', '世界', '晨昏航线'],
  ['universe', '宇宙', '引力之环'],
]

const style = `
.astra-stage { margin-top:22px; position:relative; overflow:hidden; border-radius:16px; background:#04060d; color:white; aspect-ratio:2 }
.astra-stage canvas,.astra-choice canvas { display:block; width:100%; height:100%; object-fit:cover }
.astra-stage .astra-play { position:absolute; right:16px; bottom:16px; display:flex; align-items:center; gap:7px; color:#fff;
  font-size:13px; border-radius:32px; background:#161923a6; padding:7px 14px; border:1px solid #ffffff40 }
.astra-play:hover { background:#464d61aa }
.astra-themes { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; margin:18px 0 }
.astra-choice { position:relative; padding:5px; background:transparent; border:1px solid var(--fx-border-strong); border-radius:14px }
.astra-choice:hover { background:var(--fx-hover) }
.astra-choice[aria-pressed=true] { border-color:var(--fx-ink); box-shadow:0 0 0 1px var(--fx-ink) }
.astra-choice[aria-pressed=true]::after { content:'✓'; position:absolute; top:14px; right:14px; color:#141519; font:600 13px/20px system-ui;
  width:20px; height:20px; background:white; border-radius:100% }
.astra-choice canvas { height:auto; aspect-ratio:2; border-radius:9px; background:#04060d }
.astra-choice strong { display:block; font-size:14px; font-weight:550; padding:9px 0 5px }
.astra-choice small { color:var(--fx-muted); margin-left:8px; font-size:12px; font-weight:400 }
.astra-preview { position:fixed; inset:0; margin:0; border:0; padding:0; background:#04060d; width:100%; height:100%;
  max-width:none; max-height:none; overflow:hidden; outline:none }
.astra-preview::backdrop { background:#04060d }
@container (max-width:520px) {
  .astra-stage { aspect-ratio:1.42 }
  .astra-themes { gap:8px }
  .astra-choice canvas { aspect-ratio:1.18 }
  .astra-choice small { display:block; margin:2px 0 0 }
  .astra-choice[aria-pressed=true]::after { top:9px; right:9px; width:16px; font:600 11px/16px system-ui }
  .astra-stage .astra-play { right:9px; bottom:9px; padding:7px }
  .astra-play span { display:none }
}`

function settings(ctx) {
  const node = document.createElement('div')
  node.className = 'fx-settings'
  node.innerHTML = `<style>${style}</style><div class="fx-settings-inner">
    <h1>开屏动画</h1>
    <p>Astra · 选择下次打开 Flowx 时播放的动画。点击画面或按 Esc 可跳过。</p>
    <div class="astra-stage"><canvas aria-hidden="true"></canvas>
      <button type="button" class="astra-play" aria-label="全屏预览" disabled>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2 14 8 4 14Z"/></svg>
        <span>全屏预览</span>
      </button>
    </div>
    <div class="astra-themes" role="group" aria-label="开屏主题"></div>
    <p role="status"></p>
  </div>`
  const choices = node.querySelector('.astra-themes')
  const stage = node.querySelector('.astra-stage canvas')
  const play = node.querySelector('.astra-play')
  const status = node.querySelector('[role=status]')
  let active, sequence = 0, preview, disposed = false
  const graphics = import('./client.modules/splash.js')
  const failed = error => { status.textContent = '开屏动画出错：' + error.message }
  for (const [id, label, title] of themes) {
    const button = document.createElement('button')
    button.className = 'astra-choice'
    button.value = id
    button.innerHTML = `<canvas aria-hidden="true"></canvas><strong>${label}<small>${title}</small></strong>`
    button.onclick = () => sync(id)
    choices.append(button)
  }
  graphics.then(({ poster }) => {
    if (disposed) return
    for (const button of choices.children) poster(button.firstChild, button.value, true)
  }).catch(failed)

  async function sync(id) {
    const current = ++sequence
    try {
      if (id) await ctx.storage.set('splash', id)
      const value = id || await ctx.storage.get('splash')
      const { poster } = await graphics
      if (disposed || current !== sequence) return
      const selected = themes.find(([key]) => key === value)?.[0] ?? 'assembly'
      if (selected !== active) poster(stage, selected)
      active = selected
      for (const button of choices.children) button.setAttribute('aria-pressed', button.value === active)
      play.disabled = false
      status.textContent = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? '已跟随系统减少动态效果，开屏时将短暂显示静态画面。' : ''
    } catch (error) {
      if (!disposed && current === sequence) failed(error)
    }
  }

  play.onclick = async () => {
    const { play } = await graphics
    if (disposed || preview) return
    const dialog = document.createElement('dialog')
    dialog.className = 'astra-preview'
    dialog.setAttribute('aria-label', '开屏动画预览，按 Esc 退出')
    const controller = new AbortController()
    const close = () => {
      if (controller.signal.aborted) return
      controller.abort()
      dialog.close()
      dialog.remove()
      preview = undefined
    }
    preview = close
    dialog.onclick = dialog.oncancel = close
    document.body.append(dialog)
    try {
      dialog.showModal()
      await play({ container: dialog, value: active, signal: controller.signal })
    } catch (error) {
      failed(error)
    } finally {
      close()
    }
  }
  const off = ctx.storage.onChange(key => { if (!key || key === 'splash') void sync() })
  void sync()
  return { node, dispose() { disposed = true; off(); preview?.() } }
}

export function apply(ctx) {
  ctx.shell.registerSettings('astra', '开屏动画',
    'M12 2c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10ZM19 2v5m-2.5-2.5h5',
    () => settings(ctx))
}
