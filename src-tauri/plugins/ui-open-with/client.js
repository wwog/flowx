const english = {
  '打开选项': 'Open options',
  '使用 ': 'Open with ',
  ' 打开': '',
  '打开文件': 'Open file',
  '打开': 'Open',
  '打开所在文件夹': 'Show in Finder',
  '另存为…': 'Save as…',
}
const t = key => window.__FLOWX_CLIENT__.get('locale').current === 'en' ? english[key] ?? key : key
t.label = key => ({ zh: key, en: english[key] })

export const inject = ['desktop']

const css = `
.rb-filebar > .rb-open { display:flex; flex:none; width:86px; height:32px;
  color:var(--fx-ink); background:var(--fx-bg); border-radius:20px;
  box-shadow:0 0 0 1px color-mix(in srgb,var(--fx-ink) 5%,transparent),0 3px 14px var(--fx-shadow) }
.rb-panel .rb-open button { display:flex; align-items:center; justify-content:center; gap:7px; font-size:13px; font-weight:500 }
.rb-open button:first-child { flex:1; padding-left:7px; border-radius:20px 0 0 20px }
.rb-open button:last-child { width:25px; padding-right:5px; border-radius:0 20px 20px 0; color:var(--fx-muted) }
.rb-open button:is(:enabled:hover,[aria-expanded=true]) { background:var(--fx-hover) }
.rb-open img,.rb-apps img { width:16px; height:16px; object-fit:contain; flex:none }
.rb-panel .rb-popup.rb-apps { width:max-content; min-width:172px; max-width:min(260px,calc(100vw - 12px));
  max-height:calc(100dvh - 98px); border-radius:16px; padding:6px }
.rb-panel .rb-apps .rb-row { gap:7px; height:30px; border-radius:11px }
.rb-filebar:has(> .rb-open:not([hidden])) ~ .rb-menu { right:min(166px,calc(100% - 190px)) }
@container resources (width < 390px) {
  .rb-filebar:has(> .rb-open:not([hidden])) { gap:3px; padding-left:4px }
}
@container resources (width < 350px) {
  .rb-filebar > .rb-open { width:54px }
  .rb-open button span { display:none }
  .rb-open button:first-child { padding-left:4px }
  .rb-filebar:has(> .rb-open:not([hidden])) ~ .rb-menu { right:min(130px,calc(100% - 190px)) }
}
@container resources (width < 312px) {
  .rb-filebar:has(> .rb-open:not([hidden])) > .rb-tool { width:28px; height:28px }
}
`

const invoke = (path, action) => window.__TAURI_INTERNALS__.invoke('file_action', { path, action })
const globalKey = 'preferredEditor'

// The host knows the resource browser's storage partition. Desktop-only modules
// have no host entry, so keep the preference with the file view that owns it.
function fileOpener({ h, icon, command, popup, storage, signal, draft, onError }) {
  const primary = h('button', { type: 'button', onClick: () => launch(current.primary) })
  const options = h('button', { type: 'button', 'aria-label': t('打开选项'), 'aria-haspopup': 'menu',
    'aria-expanded': 'false', dataset: { hint: t('打开选项') }, onClick: show }, icon('down', 14))
  const node = h('div', { class: 'rb-open', hidden: true }, primary, options)
  popup.menu.classList.add('rb-apps')
  let current

  function image(app) {
    return app?.icon ? h('img', { src: app.icon, alt: '' }) : icon('file')
  }
  function select(app) {
    current.primary = app
    const hint = app ? t('使用 ') + app.label + t(' 打开') : t('打开文件')
    primary.dataset.hint = hint
    primary.setAttribute('aria-label', hint)
    primary.replaceChildren(image(app), h('span', {}, t('打开')))
    primary.disabled = options.disabled = !app
  }
  async function preferred(state) {
    const { apps, key } = state
    const editor = id => apps.find(app => app.editor && app.id === id)
    let app
    if (apps.some(item => item.editor)) {
      try {
        app = key && editor(await storage.get(key)) || editor(await storage.get(globalKey))
      } catch { /* A preference read should never block opening a file. */ }
    }
    if (state === current && (app || apps[0]) !== state.primary) select(app || apps[0])
  }
  const unsubscribe = storage.onChange(key => {
    if (current?.apps && (!key || key === globalKey || key === current.key)) void preferred(current)
  })
  function close() { popup.close(false) }
  signal.addEventListener('abort', () => { current = null; close(); unsubscribe() })

  async function update(file, root) {
    if (current?.file === file && current?.root === root) return
    close()
    node.hidden = !file
    current = null
    if (!file) return
    const state = current = { file, root, key: root && globalKey + ':' + root }
    select(null)
    try {
      const apps = await invoke(file.path, { type: 'targets' })
      if (current !== state) return
      state.apps = apps
      if (apps.length) await preferred(state)
      else node.hidden = true
    } catch {
      // Deleted files can still have a Git diff or an Agent review.
      if (current === state) node.hidden = true
    }
  }
  async function run(action, remember) {
    const state = current
    onError('')
    try {
      await invoke(state.file.path, action)
      if (remember) {
        if (state === current) select(remember)
        if (state.key) await storage.set(state.key, remember.id)
        await storage.set(globalKey, remember.id)
      }
    } catch (error) {
      if (state === current) onError(error.message || String(error))
    }
  }
  function launch(app, explicit = false) {
    return run({ type: 'open', target: app.id }, explicit && app.editor && app)
  }
  const actions = [
    ['打开所在文件夹', () => run({ type: 'reveal' })],
    ['另存为…', () => run({ type: 'saveAs', content: draft() })],
  ].map(([key, action]) => ({ key, button: command(null, t(key), action) }))
  function show() {
    popup.show(options, [
      ...current.apps.map(app => command(image(app), app.label, () => launch(app, true))),
      h('hr', { 'aria-hidden': 'true' }),
      ...actions.map(({ button }) => button),
    ])
  }
  options.onkeydown = event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); show() }
  }
  function translate() {
    options.setAttribute('aria-label', t('打开选项'))
    options.dataset.hint = t('打开选项')
    for (const { key, button } of actions) {
      button.setAttribute('aria-label', t(key))
      button.querySelector('span').textContent = t(key)
    }
    if (current) select(current.primary)
  }
  return { node, update, close, translate }
}

export function apply(ctx) {
  ctx.provide('fileOpener', fileOpener)
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  })
}
