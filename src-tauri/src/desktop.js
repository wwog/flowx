(() => {
  if (window !== window.top || location.origin !== '__FLOWX_ORIGIN__' || location.pathname !== '/') return
  const send = action => window.__TAURI_INTERNALS__.invoke('window_action', { action })
  const plugins = __FLOWX_PLUGINS__
  let decoration = Promise.resolve()
  const desktop = Object.freeze({
    plugins: Object.freeze(plugins.map(({ name, source }) => Object.freeze({
      name, url: 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source),
    }))),
    label: '__FLOWX_LABEL__',
    page: new URL(location.href).searchParams.get('page'),
    open({ label, page, width, height }) {
      return send({ type: 'open', label, page, width, height })
    },
    setDecoration(view) {
      const apply = () => send({ type: 'setDecoration', view })
      decoration = decoration.then(apply, apply)
      return decoration
    },
    resize: (width, height, label) => send({ type: 'resize', width, height, label }),
    focus: label => send({ type: 'focus', label }),
    minimize: label => send({ type: 'minimize', label }),
    toggleMaximize: label => send({ type: 'toggleMaximize', label }),
    close: label => send({ type: 'close', label }),
    startDragging: () => send({ type: 'startDragging' }),
  })
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: desktop })

  const observer = new MutationObserver(() => {
    const surface = document.getElementById('flowx-splash') ?? document.getElementById('flowx-root')
    if (!surface?.hasChildNodes()) return
    observer.disconnect()
    let sent = false
    const show = () => {
      if (sent) return
      sent = true
      clearTimeout(fallback)
      send({ type: 'firstFrame' }).catch(console.error)
    }
    const fallback = setTimeout(show, 100)
    requestAnimationFrame(() => requestAnimationFrame(show))
  })
  observer.observe(document, { childList: true, subtree: true })
})()
