import { apiRequest } from '../api.js'
import { showToast } from '../ui/toast.js'

function displayTitle(app, item, title) {
  item.title = title
  if (app.state.workflow?.id === item.id) {
    app.state.workflow.title = title
    const input = app.rootEl?.querySelector('[data-workflow-title]')
    if (input) input.value = title
  }
  const row = [...app.tree.querySelectorAll('[data-workflow-id]')].find((row) => row.dataset.workflowId === item.id)
  if (row) {
    row.title = `${title} · ${item.id}`
    row.querySelector('.fx-workflow-name').textContent = title
  }
}

export function commitTitle(app, event) {
  const input = event.target
  const id = input.dataset?.workflowTitle
  if (!id) return
  const item = app.state.workflows.find((workflow) => workflow.id === id)
  if (!item) return
  const title = input.value.trim()
  const previous = item.title || id
  input.value = title || previous
  if (!title || title === previous) return
  displayTitle(app, item, title)
  // A blur can be followed immediately by another rename, save or run.
  app.titleSave = Promise.resolve(app.titleSave).then(async () => {
    try {
      await apiRequest(`/workflows/${encodeURIComponent(id)}/title`, { method: 'PUT', body: { title } })
    } catch (error) {
      if (!app.tree || item.title !== title) return
      displayTitle(app, item, previous)
      showToast(app, `改名失败：${error.message}`, 'error')
    }
  })
}
