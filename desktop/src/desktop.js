(() => {
  if (window !== window.top || location.origin !== '__FLOWX_ORIGIN__' || location.pathname !== '/') return
  const send = action => window.__FLOWX_NATIVE__.invoke('window_action', { action })
  const plugins = __FLOWX_PLUGINS__
  // The native callback arrives just before the matching Chromium event.
  // Keep the three sources separate and consume each batch only once.
  const batches = new Map()
  const attachments = new WeakMap()
  function clearFiles(type) {
    clearTimeout(batches.get(type)?.timer)
    batches.delete(type)
  }
  Object.defineProperty(window, '__FLOWX_FILES__', { value(type, entries) {
    clearFiles(type)
    if (!entries.length) return
    batches.set(type, { entries, timer: setTimeout(() => clearFiles(type), 1500) })
  } })
  window.addEventListener('dragenter', () => clearFiles('drop'), true)
  for (const type of ['drop', 'paste', 'change']) window.addEventListener(type, event => {
    const batch = batches.get(type)
    if (!event.isTrusted || !batch) return
    if (type === 'change' && event.target.type !== 'file') return
    clearFiles(type)
    const list = (event.dataTransfer || event.clipboardData || event.target).files
    const files = Array.from(list || [], file => ({ file, name: file.name, size: file.size }))
    const originals = batch.entries.map(([path, size]) => ({ path, size, name: path.slice(path.lastIndexOf('/') + 1) }))
    // Finder may supply URLs while the DOM paste only contains display names.
    if (type === 'paste' && !files.length) {
      attachments.set(event, originals)
      return
    }
    const key = ref => ref.size + '/' + ref.name.normalize()
    const groups = new Map()
    for (const ref of originals) {
      const id = key(ref)
      if (!groups.has(id)) groups.set(id, { paths: [], files: [] })
      groups.get(id).paths.push(ref.path)
    }
    for (const ref of files) groups.get(key(ref))?.files.push(ref)
    for (const group of groups.values()) {
      if (group.paths.length !== group.files.length) continue
      group.files.forEach((ref, i) => { ref.path = group.paths[i] })
    }
    attachments.set(event, files)
  }, true)

  async function desktopRequest(path, method, body, signal) {
    const response = await fetch(path, {
      method, signal, redirect: 'error',
      headers: { 'x-flowx-desktop': '__FLOWX_SERVER_KEY__', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (response.status === 404) return null // The desktop reused a standalone CLI host.
    const data = await response.json()
    if (!response.ok) throw new Error(data.error.message)
    return data
  }

  let decoration = Promise.resolve()
  const desktop = Object.freeze({
    plugins: Object.freeze(plugins.map(({ name, source }) => Object.freeze({
      name, url: 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source),
    }))),
    label: '__FLOWX_LABEL__',
    page: new URL(location.href).searchParams.get('page'),
    filesForEvent: event => attachments.get(event),
    async speak(text, language, signal, onStart) {
      if (signal.aborted) return false
      const id = crypto.randomUUID()
      const start = event => { if (event.detail === id) onStart() }
      const stop = () => window.__FLOWX_NATIVE__.invoke('speech_action', { id }).catch(() => {})
      window.addEventListener('flowx-speech-start', start)
      signal.addEventListener('abort', stop, { once: true })
      try {
        return await window.__FLOWX_NATIVE__.invoke('speech_action', { id, text, language })
      } finally {
        window.removeEventListener('flowx-speech-start', start)
        signal.removeEventListener('abort', stop)
      }
    },
    deviceLink(change, signal) {
      const method = change === undefined ? 'GET' : change.id || change.ids ? 'DELETE' : 'PUT'
      return desktopRequest('/api/device-link', method, change, signal)
    },
    browserRequest: (body, signal) => desktopRequest('/api/agent/desktop-browser', 'POST', body, signal),
    pairedDevices: signal => desktopRequest('/api/device-link/devices', 'GET', undefined, signal),
    open({ label, page, width, height }) {
      return send({ type: 'open', label, page, width, height })
    },
    setDecoration(view) {
      const apply = () => send({ type: 'setDecoration', view })
      decoration = decoration.then(apply, apply)
      return decoration
    },
    resize: (width, height, label) => send({ type: 'resize', width, height, label }),
    resourcePage: (id, action) => window.__FLOWX_NATIVE__.invoke('resource_page', { id, action }),
    focus: label => send({ type: 'focus', label }),
    minimize: label => send({ type: 'minimize', label }),
    toggleMaximize: label => send({ type: 'toggleMaximize', label }),
    close: label => send({ type: 'close', label }),
    restart: () => send({ type: 'restart' }),
    startDragging: () => send({ type: 'startDragging' }),
  })
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: desktop })

  function openExternal(event) {
    if (event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement)
    if (!link || link.hasAttribute('download') || link.origin === location.origin) return
    if (!['https:', 'http:', 'mailto:', 'tel:'].includes(link.protocol)) return
    event.preventDefault()
    send({ type: 'openExternal', url: link.href }).catch(console.error)
  }
  document.addEventListener('click', openExternal)
  document.addEventListener('auxclick', openExternal)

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
