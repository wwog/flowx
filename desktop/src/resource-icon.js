// Run in the resource tab's isolated world, with the loaded site's network context.
async () => {
  if (!/^https?:$/.test(location.protocol)) return
  const url = location.href
  const candidates = new Set()
  for (const link of document.querySelectorAll('link[rel~="icon" i][href], link[rel~="apple-touch-icon" i][href]')) {
    const href = link.href
    if (href.length <= 256 * 1024 && /^data:image\//i.test(href)) candidates.add(href)
    else if (href.length <= 8192 && URL.canParse(href) && new URL(href).origin === location.origin) candidates.add(href)
    if (candidates.size === 2) break
  }
  candidates.add(new URL('/favicon.ico', url).href)
  const signal = AbortSignal.timeout(5000)
  const limit = 256 * 1024
  for (const href of candidates) {
    if (signal.aborted) break
    let src
    try {
      const response = await fetch(href, { mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', signal })
      if (!response.ok || !response.body) continue
      const reader = response.body.getReader()
      const chunks = []
      let size = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > limit) { await reader.cancel(); break }
        chunks.push(value)
      }
      if (!size || size > limit) continue
      const image = new Image()
      src = URL.createObjectURL(new Blob(chunks, { type: response.headers.get('content-type') || '' }))
      image.src = src
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      canvas.getContext('2d').drawImage(image, 0, 0, 32, 32)
      return JSON.stringify({ url, image: canvas.toDataURL() })
    } catch {
      // Try the next icon when a declared link is missing or cannot be decoded.
    } finally {
      if (src) URL.revokeObjectURL(src)
    }
  }
}
