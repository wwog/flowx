import { browserSession } from './session.js'
import { annotatePage, browserControls } from '../../../plugins/flowx-resource-browser/client.modules/browser-controls.js'

// Injected only into trusted Electron workbench windows.
async function native(tab, action) {
  const result = await window.__FLOWX_NATIVE__.invoke('agent_browser', { id: tab.page.view.guestId, action })
  if (result?.error) throw Error(result.error)
  return result
}
export const inject = ['desktop', 'resourceBrowser']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const english = () => window.__FLOWX_CLIENT__.get('locale').current === 'en'
const t = (zh, en) => english() ? en : zh

export function apply(ctx) {
  const desktop = ctx.get('desktop')
  const browser = ctx.get('resourceBrowser')
  const client = crypto.randomUUID()
  const lifetime = new AbortController()
  const { signal } = lifetime
  const send = data => desktop.browserRequest({ ...data, client }, signal)
  const controller = browserSession({ browser, client, native, signal, t, frame,
    annotate: (page, cancel) => annotatePage(page, cancel, native, t),
    paint(tab) {
      tab.controls ??= browserControls(tab.page.view.node, () => state.toggle(tab.id), t)
      tab.controls.render({ ...tab.display, title: tab.title })
    },
  })
  const { state, sessions, render, end, finishTurn } = controller
  // A Chromium guest can take focus even when its host element is inert.
  // Return it only if a background agent tab displaced the current editor.
  let editor
  function remember(target) {
    editor = target?.matches?.('input,textarea,[contenteditable=true]') ? new WeakRef(target) : undefined
  }
  window.addEventListener('focusout', ({ target }) => remember(target), { capture: true, signal })
  window.addEventListener('focus', ({ target }) => {
    if (target === window) return
    const previous = editor?.deref()
    editor = undefined
    if (!previous?.isConnected || target.localName !== 'webview') return
    const tab = [...sessions.values()].find(t => !t.visible && t.page.view.node.contains(target))
    if (tab) previous.focus({ preventScroll: true })
  }, { capture: true, signal })
  window.addEventListener('flowx-browser-cursor', ({ detail }) => controller.pointer(detail), { signal })
  async function execute(job) {
    // Chromium can change activeElement without sending focusout when
    // another native window is active. Snapshot the editor before each job.
    remember(document.activeElement)
    const reply = await controller.execute(job)
    if (reply) await send({ op: 'reply', request: job.id, reply })
  }
  async function poll() {
    let registered = false
    while (!signal.aborted) {
      try {
        if (!registered) {
          if (!(await send({ op: 'connect' }))?.ok) return
          registered = true
          ctx.provide('agent.browser', state)
          ctx.emit('agent.browser.ready')
        }
        const next = await send({ op: 'poll' })
        if (!next) return
        const job = next.job
        if (!job) continue
        if (job.command.action === 'cancel') {
          controller.cancel(job.id)
          if (!sessions.get(job.session)?.paused) end(job.session)
        }
        else if (job.command.action === 'end') finishTurn(job)
        else void execute(job).catch(() => end(job.session))
      } catch { if (!signal.aborted) await sleep(1000) }
    }
  }
  ctx.on('locale/change', () => { for (const tab of sessions.values()) render(tab) })
  ctx.effect(() => {
    void poll()
    return () => {
      lifetime.abort()
      void desktop.browserRequest({ op: 'disconnect', client }).catch(() => {})
      controller.dispose()
    }
  })
}
