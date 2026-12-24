import { h } from '@flowx/client-modules/ui'

export function renderToast(state) {
  return state.toast
    ? h('div', { class: `fx-toast ${state.toast.kind || ''}`, 'data-toast-slot': '', text: state.toast.message })
    : h('div', { 'data-toast-slot': '' })
}

export function renderToastOnly(app) {
  const { state } = app
  if (!app.rootEl) return
  const slot = app.rootEl.querySelector('[data-toast-slot]')
  if (slot) {
    slot.className = state.toast ? `fx-toast ${state.toast.kind || ''}` : ''
    slot.textContent = state.toast ? state.toast.message : ''
  }
}

export function showToast(app, message, kind = '') {
  const { state } = app
  state.toast = { message, kind }
  renderToastOnly(app)
  if (app.toastTimer !== null) window.clearTimeout(app.toastTimer)
  app.toastTimer = window.setTimeout(() => {
    app.toastTimer = null
    state.toast = null
    renderToastOnly(app)
  }, kind === 'error' ? 6000 : 3200)
}
