import { t } from '../locale.js'
import { apiRequest, h } from '@flowx/client-modules/ui'
import { showToast } from '../ui/toast.js'

function workflowRow(app, id) {
  return [...app.tree.querySelectorAll('[data-workflow-id]')].find(row => row.dataset.workflowId === id)
}

export function editTitle(app, id) {
  const row = workflowRow(app, id)
  const item = app.state.workflows.find(workflow => workflow.id === id)
  if (!row || !item || app.state.busy) return
  app.openSidebar?.()
  const input = h('input', {
    'data-workflow-title': id, 'aria-label': t('工作流名称'), autocomplete: 'off', value: item.title,
    onkeydown(event) {
      if (event.isComposing || !['Escape', 'Enter'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') input.value = item.title
      row.focus({ preventScroll: true })
    },
    onblur: () => {
      input.remove()
      commitTitle(app, item, input.value.trim())
    },
  })
  row.after(input)
  input.focus({ preventScroll: true })
  input.select()
}

export function displayTitle(app, item, title) {
  item.title = title
  if (app.state.workflow?.id === item.id) {
    const heading = app.rootEl?.querySelector('.fx-workflow-title bdi')
    if (heading) heading.textContent = title
  }
  const row = workflowRow(app, item.id)
  if (row) {
    row.querySelector('.fx-workflow-name bdi').textContent = title
  }
}

function commitTitle(app, item, title) {
  const previous = item.title
  if (!title || title === previous) return
  displayTitle(app, item, title)
  item.titleSave ??= saveTitle(app, item, previous)
}

// Only a successful response advances the rollback title for this workflow.
async function saveTitle(app, item, saved) {
  while (item.title !== saved) {
    const { title } = item
    try {
      await apiRequest('/workflows/' + encodeURIComponent(item.id) + '/title', { method: 'PUT', body: { title } })
      saved = title
    } catch (error) {
      if (item.title !== title) continue
      if (!app.tree) break
      displayTitle(app, item, saved)
      showToast(app, t('改名失败：') + error.message, 'error')
    }
  }
  item.titleSave = null
}
