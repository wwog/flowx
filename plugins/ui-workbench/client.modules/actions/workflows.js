import { askAboutDraft } from '../views/unsaved.js'
import { renderWorkflowTree } from '../views/workflow-tree.js'
import { closeHistory } from './history.js'
import { refreshRuns } from './runs.js'
import { apiRequest } from '../api.js'
import { triggerMetaFor, uniqueNodeId } from '../model/graph.js'
import { defaultConfigFromSchema } from '../model/values.js'
import { applyWorkflow, viewWorkflow } from '../model/workflow.js'
import { showToast } from '../ui/toast.js'
import { renderEditor } from '../views/editor.js'

export async function loadAll(app) {
  const { state } = app
  state.loading = true
  state.error = null
  renderEditor(app)
  try {
    const [workflowsBody, nodesBody] = await Promise.all([
      apiRequest('/workflows'),
      apiRequest('/nodes'),
    ])
    state.workflows = workflowsBody.workflows || []
    state.nodeMeta = nodesBody.nodes || []
    state.triggerMeta = nodesBody.triggers || []
    const preferred =
      state.workflows.find((item) => item.id === state.selectedWorkflowId) ||
      state.workflows.find((item) => item.id === 'chengdu-weather') ||
      state.workflows.find((item) => item.graph) ||
      state.workflows[0]
    if (preferred) {
      state.selectedWorkflowId = preferred.id
      applyWorkflow(state, viewWorkflow(preferred))
      await refreshRuns(app, { silent: true, preservePanel: false })
    } else {
      state.workflow = null
      state.draft = null
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error)
  } finally {
    state.loading = false
    renderEditor(app)
  }
}

async function canLeaveDraft(app) {
  const choice = await askAboutDraft(app)
  if (choice === 'save') return saveWorkflow(app, { quiet: true })
  return choice === 'discard'
}

export async function selectWorkflow(app, id) {
  const { state } = app
  if (!id || state.busy) return
  if (id === state.selectedWorkflowId) return closeHistory(app)
  if (state.dirty && !(await canLeaveDraft(app))) return
  closeHistory(app)
  const workflow = state.workflows.find((item) => item.id === id)
  if (!workflow) return
  state.selectedWorkflowId = id
  state.error = null
  state.paletteQuery = ''
  applyWorkflow(state, viewWorkflow(workflow))
  renderEditor(app)
  await refreshRuns(app, { silent: true })
}

export async function toggleTriggers(app) {
  const { state } = app
  const workflow = state.workflow
  if (!workflow || state.busy) return
  state.busy = 'triggers'
  const button = app.rootEl.querySelector('[data-action="toggle-triggers"]')
  button.disabled = true
  try {
    const { enabled } = await apiRequest(`/workflows/${encodeURIComponent(workflow.id)}/triggers`, {
      method: 'PUT', body: { enabled: !workflow.triggersEnabled },
    })
    workflow.triggersEnabled = enabled
    const item = state.workflows.find((item) => item.id === workflow.id)
    if (item) item.triggersEnabled = enabled
    void refreshRuns(app, { silent: true })
  } catch (error) {
    showToast(app, `切换自动触发失败：${error.message}`, 'error')
  } finally {
    state.busy = null
    renderEditor(app)
  }
}

export async function saveWorkflow(app, options = {}) {
  const { state } = app
  if (!state.workflow?.graph || !state.draft || state.busy) return false
  state.busy = 'save'
  try {
    await app.titleSave
    const body = await apiRequest(`/workflows/${encodeURIComponent(state.selectedWorkflowId)}/graph`, {
      method: 'PUT',
      body: {
        title: state.workflow.title,
        description: state.workflow.description,
        nodes: state.draft.nodes,
        edges: state.draft.edges,
      },
    })
    const updated = body.workflow
    const index = state.workflows.findIndex((item) => item.id === updated.id)
    if (index >= 0) state.workflows[index] = updated
    else state.workflows.push(updated)
    state.workflow = viewWorkflow(updated)
    state.dirty = false
    state.busy = null
    renderEditor(app)
    if (!options.quiet) {
      showToast(app, '已保存并重新编译', 'success')
    }
    return true
  } catch (error) {
    state.busy = null
    showToast(app, `保存失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    if (!options.quiet) renderEditor(app)
    return false
  } finally {
    state.busy = null
  }
}

export async function runWorkflow(app) {
  const { state } = app
  if (!state.workflow || state.busy) return
  try {
    if (state.dirty && state.draft) {
      const saved = await saveWorkflow(app, { quiet: true })
      if (!saved) return
    }
    state.busy = 'run'
    renderEditor(app)
    let input = {}
    try {
      input = JSON.parse(state.runInputText || '{}')
    } catch {
      state.busy = null
      renderEditor(app)
      showToast(app, '手动运行输入不是有效 JSON', 'error')
      return
    }
    const result = await apiRequest('/runs', {
      method: 'POST',
      body: { definitionId: state.selectedWorkflowId, input },
    })
    state.busy = null
    state.runPanelOpen = true
    state.overview.set(state.selectedWorkflowId, {
      ...state.overview.get(state.selectedWorkflowId), status: 'running',
    })
    state.latestRun = {
      runId: result.runId,
      definitionId: state.selectedWorkflowId,
      status: 'running',
      trigger: { type: 'manual', source: 'http' },
      createdAt: new Date().toISOString(),
    }
    state.latestEvents = []
    state.latestEventsRunId = result.runId
    renderEditor(app)
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    state.busy = null
    renderEditor(app)
    showToast(app, `运行失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export async function cancelLatestRun(app) {
  const { state } = app
  const run = state.latestRun
  if (!run) return
  try {
    await apiRequest(`/runs/${encodeURIComponent(run.runId)}/cancel`, { method: 'POST', body: { reason: 'cancelled from canvas' } })
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, `取消失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export async function retryLatestRun(app) {
  const { state } = app
  const run = state.latestRun
  if (!run) return
  try {
    await apiRequest(`/runs/${encodeURIComponent(run.runId)}/retry`, { method: 'POST', body: {} })
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, `重试失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export async function resumeLatestWait(app) {
  const { state } = app
  const run = state.latestRun
  const wait = run?.wait
  if (!wait) return
  let payload
  try {
    payload = JSON.parse(state.resumeText || 'null')
  } catch {
    showToast(app, '应答内容不是有效 JSON', 'error')
    return
  }
  try {
    await apiRequest(`/waits/${encodeURIComponent(wait.waitId)}/resume`, { method: 'POST', body: { payload } })
    state.resumeText = 'true'
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, `提交失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export async function createNewWorkflow(app) {
  const { state } = app
  if (state.busy || state.loading) return
  if (state.dirty && !(await canLeaveDraft(app))) return
  const titles = new Set(state.workflows.map((item) => item.title || item.id))
  let title = '未命名工作流'
  for (let index = 2; titles.has(title); index++) title = `未命名工作流 ${index}`
  const id = `workflow-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`
  const triggerType = state.triggerMeta.some((item) => item.type === 'trigger.manual') ? 'trigger.manual' : null
  const firstNode =
    state.nodeMeta.find((node) => node.name === 'bash') ||
    state.nodeMeta.find((node) => node.name === 'delay') ||
    state.nodeMeta.find((node) => !['flow.loop', 'flow.foreach'].includes(node.name))
  const nodes = []
  if (triggerType) {
    nodes.push({
      id: 'manual',
      type: triggerType,
      title: triggerMetaFor(state, triggerType)?.title || '手动触发',
      description: triggerMetaFor(state, triggerType)?.description || '',
      config: {},
      position: { x: 100, y: 240 },
    })
  }
  if (firstNode) {
    const firstConfig = defaultConfigFromSchema(firstNode.inputSchema)
    if (firstNode.name === 'delay') firstConfig.durationMs = 0
    if (firstNode.name === 'bash' && !firstConfig.command) firstConfig.command = 'echo "hello flowx"'
    nodes.push({
      id: uniqueNodeId({ draft: { nodes } }, firstNode.name),
      type: firstNode.name,
      title: firstNode.title || firstNode.name,
      description: firstNode.description || '',
      config: firstConfig,
      position: { x: 420, y: 240 },
    })
  }
  if (!firstNode) {
    showToast(app, '没有可用节点，无法创建图形工作流', 'error')
    return
  }
  const edges = nodes.length >= 2 ? [{ id: 'edge-1', from: nodes[0].id, to: nodes[1].id }] : []
  state.busy = 'create'
  renderWorkflowTree(app)
  try {
    const body = await apiRequest(`/workflows/${encodeURIComponent(id)}/graph`, {
      method: 'PUT',
      body: { title, description: '通过画布新建', nodes, edges },
    })
    closeHistory(app)
    state.workflows.unshift(body.workflow)
    state.selectedWorkflowId = id
    applyWorkflow(state, viewWorkflow(body.workflow))
    state.busy = null
    renderEditor(app)
    app.tree.scrollTop = 0
    app.rootEl.querySelector('[data-workflow-title]')?.focus()
  } catch (error) {
    state.busy = null
    renderEditor(app)
    showToast(app, `创建失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}
