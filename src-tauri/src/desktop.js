(() => {
  if (window !== window.top || location.origin !== '__FLOWX_ORIGIN__' || location.pathname !== '/') return
  const send = action => window.__TAURI_INTERNALS__.invoke('window_action', { action })
  const desktop = Object.freeze({
    label: '__FLOWX_LABEL__',
    page: new URL(location.href).searchParams.get('page'),
    open({ label, page, width, height }) {
      return send({ type: 'open', label, page, width, height })
    },
    resize: (width, height, label) => send({ type: 'resize', width, height, label }),
    focus: label => send({ type: 'focus', label }),
    minimize: label => send({ type: 'minimize', label }),
    toggleMaximize: label => send({ type: 'toggleMaximize', label }),
    close: label => send({ type: 'close', label }),
    startDragging: () => send({ type: 'startDragging' }),
  })
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: desktop })
})()
