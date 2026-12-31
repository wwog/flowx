// Keep each workbench's native speech tied to the document that requested it.
export function speech(ctx) {
  const playing = new Map()
  const stop = win => playing.get(win)?.finish(false)
  ctx.events.on('reset', stop)
  ctx.events.on('shutdown', () => { for (const win of playing.keys()) stop(win) })
  ctx.command('speech_action', 'workbench', ({ win }, { id, text, language }) => {
    if (typeof id !== 'string' || !id || id.length > 64) throw Error('Invalid speech request')
    if (text === undefined) {
      if (playing.get(win)?.id === id) stop(win)
      return
    }
    if (ctx.blocked() || typeof text !== 'string' || !text.trim() || text.length > 4096 ||
        typeof language !== 'string' || language.length > 64) throw Error('Invalid speech request')
    stop(win)
    return new Promise(resolve => {
      const web = win.webContents
      const cancel = ctx.mac.speak(JSON.stringify({ text, language, muted: web.audioMuted }), event => {
        if (playing.get(win) !== request) return
        if (event === 'start') {
          clearTimeout(timer)
          ctx.notify(win, 'flowx-speech-start', id)
        } else finish(event === 'end')
      })
      const interrupt = () => finish(false)
      const timer = setTimeout(interrupt, 10000)
      const request = { id, finish }
      playing.set(win, request)
      web.once('render-process-gone', interrupt)
      function finish(completed) {
        if (playing.get(win) !== request) return
        clearTimeout(timer)
        web.off('render-process-gone', interrupt)
        playing.delete(win)
        cancel()
        resolve(completed)
      }
    })
  })
}
