import { t, apiRequest, h, workflowList } from '@flowx/client-modules/ui'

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
  cancel.textContent = action ? t('取消') : t('关闭')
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
    workflowList(workflows, t('需手动开启的工作流'), definitionId => {
      content.closest('dialog')?.close?.()
      shell.navigate('main', { definitionId })
    }))
  void confirmModal(owner, {
    title: t('请手动开启工作流'),
    message: message + t('以下 ') + workflows.length + t(' 个工作流已通过检查，自动触发仍处于关闭状态。点击名称可查看画布。要恢复自动触发，请打开工作流列表中对应行右侧的开关。'),
    content,
  })
}

export function copyModal(owner, text, title = t('复制内容')) {
  const input = document.createElement('textarea')
  input.setAttribute('aria-label', title)
  input.value = text
  input.readOnly = true
  input.rows = text.includes('\n') ? 8 : 2
  return confirmModal(owner, { title, message: t('无法写入剪贴板，请手动复制下方内容。'), input })
}

function appRequest({ id }, action, body, signal) {
  return apiRequest('/apps/' + id + '/' + action, {
    method: 'POST', headers: { 'x-flowx-apps': '1' }, body, signal,
  })
}

// An abandoned ticket can still complete a binding. Cancel it even if polling failed.
export async function pollAuthorization(app, ticket, signal) {
  const check = cancel => appRequest(app, 'authorization', { ticket, cancel }, cancel ? undefined : signal)
  let timer, wake
  function stop() {
    clearTimeout(timer)
    wake?.()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    while (!signal.aborted) {
      const result = await check(false)
      if (result.status !== 'pending') return result
      if (!signal.aborted) await new Promise(resolve => {
        wake = resolve
        timer = setTimeout(resolve, 1000)
      })
    }
  } catch (error) {
    if (!signal.aborted) {
      check(true).catch(() => {})
      throw error
    }
  } finally {
    signal.removeEventListener('abort', stop)
  }
  return check(true)
}

// Reserve the tab in the click handler, before the device-code request can
// consume the browser's user activation. Desktop launches via the local host.
export async function deviceCodeModal(app, desktop, signal) {
  const { name, nativeHint } = app
  signal.throwIfAborted()
  const tab = desktop || nativeHint ? null : window.open('about:blank', '_blank')
  if (tab) tab.opener = null
  const connecting = new AbortController()
  let navigated = false, ticket
  const cancel = () => {
    connecting.abort()
    if (!navigated) tab?.close()
    dialog.close()
  }
  const title = 'fx-device-' + ++nextId
  const hint = h('p', { id: title + '-hint', role: 'status', text: nativeHint || t('正在获取一次性代码…') })
  const code = !nativeHint && h('code', { text: '····-····' })
  const copy = !nativeHint && h('button', { type: 'button', class: 'fx-btn', disabled: true, text: t('复制代码') })
  const dialog = h('dialog', { class: nativeHint ? 'fx-modal' : 'fx-modal fx-device', 'aria-labelledby': title, 'aria-describedby': hint.id,
    onCancel: event => { event.preventDefault(); cancel() } },
    h('h2', { id: title, text: t('连接 ') + name }), hint, code,
    h('footer', {}, h('button', { type: 'button', class: 'fx-btn', text: t('取消授权'), onClick: cancel }), copy))
  document.body.append(dialog)
  dialog.showModal()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const login = await appRequest(app, 'connect', desktop && !nativeHint ? { openBrowser: true } : {}, connecting.signal)
    ticket = login.ticket
    if (!connecting.signal.aborted && !nativeHint) {
      if (tab && !tab.closed) {
        tab.location.replace(login.url)
        navigated = true
      }
      hint.textContent = t('请在 ') + name + t(' 输入一次性代码')
      if (!desktop && !navigated) {
        hint.replaceChildren(t('请在 '), h('a', { text: name, href: login.url, target: '_blank', rel: 'noopener noreferrer' }), t(' 输入一次性代码'))
      }
      code.textContent = login.userCode
      copy.disabled = false
      copy.setAttribute('aria-live', 'polite')
      copy.focus({ preventScroll: true })
      code.onclick = copy.onclick = async () => {
        try {
          await window.navigator.clipboard.writeText(login.userCode)
          copy.textContent = t('已复制')
        } catch {
          if (!dialog.open) return
          window.getSelection()?.selectAllChildren(code)
          copy.textContent = t('请手动复制')
        }
      }
    }
    ticket = undefined
    return await pollAuthorization(app, login.ticket, connecting.signal)
  } catch (error) {
    if (connecting.signal.aborted) return { status: 'cancelled' }
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    if (ticket) appRequest(app, 'authorization', { ticket, cancel: true }).catch(() => {})
    if (!connecting.signal.aborted && !navigated) tab?.close()
    if (dialog.open) dialog.close()
    dialog.remove()
  }
}
