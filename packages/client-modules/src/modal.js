import { h, workflowList } from './ui.js'

let nextId = 0

// Mount outside the view so polling and React renders cannot replace the dialog.
// Removing the owning view (e.g. a plugin reload) cancels its pending action.
export function confirmModal(owner, { title, message, action, danger, input, validate, content }) {
  if (!owner?.isConnected) return Promise.resolve(false)
  const doc = owner.ownerDocument
  const previous = doc.activeElement
  const dialog = doc.createElement('dialog')
  dialog.className = 'fx-modal'
  const heading = doc.createElement('h2')
  const description = doc.createElement('p')
  heading.id = 'fx-modal-' + ++nextId
  description.id = heading.id + '-description'
  heading.textContent = title
  description.textContent = message
  dialog.setAttribute('aria-labelledby', heading.id)
  dialog.setAttribute('aria-describedby', description.id)
  dialog.setAttribute('aria-modal', 'true')
  dialog.append(heading, description)
  if (content) dialog.append(content)
  const error = doc.createElement('div')
  if (input) {
    error.id = heading.id + '-error'
    error.setAttribute('role', 'alert')
    input.setAttribute('aria-describedby', error.id)
    input.oninput = () => {
      input.removeAttribute('aria-invalid')
      error.textContent = ''
    }
    dialog.append(input, error)
  }
  const footer = doc.createElement('footer')
  const cancel = doc.createElement('button')
  cancel.type = 'button'
  cancel.className = 'fx-btn'
  cancel.textContent = action ? '取消' : '关闭'
  footer.append(cancel)
  dialog.append(footer)
  return new Promise(resolve => {
    const observer = new doc.defaultView.MutationObserver(() => {
      if (!owner.isConnected || !dialog.isConnected) finish(false)
    })
    function finish(accepted) {
      observer.disconnect()
      dialog.onclose = null
      if (dialog.open) dialog.close?.()
      dialog.remove()
      if (previous?.isConnected && doc.activeElement === doc.body) previous.focus({ preventScroll: true })
      resolve(accepted && owner.isConnected)
    }
    cancel.onclick = () => finish(false)
    dialog.onclose = () => finish(false)
    dialog.oncancel = event => {
      event.preventDefault()
      finish(false)
    }
    dialog.onkeydown = event => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (event.isComposing) return
      event.preventDefault()
      finish(false)
    }
    if (action) {
      const accept = doc.createElement('button')
      accept.type = 'button'
      accept.className = 'fx-btn ' + (danger ? 'fx-btn-danger' : 'fx-btn-primary')
      accept.textContent = action
      accept.onclick = () => {
        const problem = validate?.(input.value)
        if (problem) {
          error.textContent = problem
          input.setAttribute('aria-invalid', 'true')
          input.focus()
          return
        }
        finish(true)
      }
      footer.append(accept)
    }
    doc.body.append(dialog)
    observer.observe(doc.body, { childList: true, subtree: true })
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    const focusTarget = input || cancel
    focusTarget.focus()
    if (input?.readOnly) input.select()
  })
}

export function remindToEnableWorkflows(owner, shell, result, message) {
  const workflows = result.workflowsToEnable
  if (!workflows?.length || !owner?.isConnected) return
  const content = h('div', { class: 'fx-workflow-impact fx-workflow-recovery' },
    workflowList(workflows, '需手动开启的工作流', definitionId => {
      content.closest('dialog')?.close?.()
      shell.navigate('main', { definitionId })
    }))
  void confirmModal(owner, {
    title: '请手动开启工作流',
    message: message + '以下 ' + workflows.length + ' 个工作流已通过检查，自动触发仍处于关闭状态。点击名称可查看画布。要恢复自动触发，请打开工作流列表中对应行右侧的开关。',
    content,
  })
}

export function copyModal(owner, text, title = '复制内容') {
  const input = document.createElement('textarea')
  input.setAttribute('aria-label', title)
  input.value = text
  input.readOnly = true
  input.rows = text.includes('\n') ? 8 : 2
  return confirmModal(owner, { title, message: '无法写入剪贴板，请手动复制下方内容。', input })
}
