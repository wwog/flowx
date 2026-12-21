import { h } from '../ui/dom.js'

export function askAboutDraft(app) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'fx-step-picker fx-unsaved', 'aria-label': '未保存的改动' })
    const finish = (choice) => {
      dialog.close?.()
      dialog.remove()
      resolve(choice)
    }
    const action = (choice, text, style) => h('button', {
      class: `fx-btn ${style}`, 'data-draft-choice': choice, text, onclick: () => finish(choice),
    })
    dialog.append(
      h('h2', { class: 'fx-side-title', text: '保存当前改动？' }),
      h('div', { class: 'fx-muted', text: `「${app.state.workflow.title}」有未保存的改动。` }),
      h('div', { class: 'fx-top-actions' },
        action('discard', '放弃改动', 'fx-btn-ghost'),
        h('div', { class: 'fx-top-spacer' }),
        action('cancel', '取消', ''),
        action('save', '保存并继续', 'fx-btn-primary')),
    )
    dialog.addEventListener('cancel', () => finish('cancel'))
    app.rootEl.append(dialog)
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
  })
}
