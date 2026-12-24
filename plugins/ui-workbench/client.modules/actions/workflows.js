import { apiRequest } from '@flowx/client-modules/ui'
import { confirmModal, copyModal } from '@flowx/client-modules/modal'
import { discardDraft, flushAutosave, restoreDraft } from './autosave.js'
import { showPendingReminders } from './reminders.js'
import { renderWorkflowTree, updateWorkflowStatuses } from '../views/workflow-tree.js'
import { closeHistory, openHistory } from './history.js'
import { refreshRuns, trackManualRun } from './runs.js'
import { renderTriggerSwitch, updateRunControls } from '../views/topbar.js'
import { nodeDisplayTitle, triggerMetaFor, uniqueNodeId } from '../model/graph.js'
import { defaultConfigFromSchema } from '../model/values.js'
import { applyWorkflow, isPendingEnable, viewWorkflow } from '../model/workflow.js'
import { showToast } from '../ui/toast.js'
import { renderEditor, replaceRunPanel } from '../views/editor.js'
import { showRunPicker } from '../views/history/run-picker.js'
import { renderPaletteListOnly } from '../views/palette.js'
import { refreshCatalogCards } from '../views/node-card.js'
import { nodeWarnings } from '../model/diagnostics.js'
import { truncate } from '../shared/format.js'

// A catalog change must not replace the graph, selection or an in-progress form.
export async function refreshNodes(app) {
  const request = app.nodeRequest = Symbol()
  const catalog = await apiRequest('/nodes')
  if (!app.rootEl || app.nodeRequest !== request) return
  app.state.nodeMeta = catalog.nodes || []
  app.state.unavailableNodes = new Map((catalog.unavailableNodes || []).map(node => [node.name, node]))
  app.state.disabledNodes = new Map((catalog.disabledNodes || []).map(node => [node.name, node.plugin]))
  app.state.retrySchema = catalog.retrySchema || null
  app.state.triggerMeta = catalog.triggers || []
  renderPaletteListOnly(app)
  refreshCatalogCards(app)
  if (app.state.workflows.length) await refreshCheck(app)
}

// A binding change can affect several rows. Merge diagnostics, never replace open drafts.
async function refreshCheck(app, selected) {
  const { state } = app
  const request = Symbol()
  const targets = new Map((selected ? [selected] : state.workflows).map(item => {
    item.checkRequest = request
    return [item.id, { item, enabled: item.triggersEnabled }]
  }))
  const response = await apiRequest(selected ? '/workflows/' + encodeURIComponent(selected.id) : '/workflows?checks=1')
  const results = selected ? [response.workflow] : response.workflows
  if (!app.rootEl) return
  for (const saved of results) {
    const target = targets.get(saved.id)
    if (!target) continue
    const { item, enabled } = target
    if (item.checkRequest !== request || item.revision !== saved.revision) continue
    const current = state.workflow === item
    const changed = JSON.stringify(item.check) !== JSON.stringify(saved.check)
    item.check = saved.check
    if (item.triggersEnabled === enabled && !item.savingTriggers) {
      item.triggersEnabled = saved.triggersEnabled
      item.needsManualEnable = saved.needsManualEnable
    }
    if (current && (changed || enabled !== item.triggersEnabled)) refreshCatalogCards(app, { checksOnly: true })
  }
  updateWorkflowStatuses(app)
  void showPendingReminders(app, response.pendingEnable)
}

export async function loadAll(app) {
  const { state } = app
  state.loading = true
  state.error = null
  renderEditor(app)
  try {
    const [workflowsBody, entries] = await Promise.all([
      apiRequest('/workflows'),
      app.storage.entries().catch(error => {
        console.error('工作流草稿读取失败', error)
        return []
      }),
      refreshNodes(app),
    ])
    state.workflows = (workflowsBody.workflows || []).filter((item) => item.graph).map(viewWorkflow)
    const drafts = new Map(entries)
    for (const workflow of state.workflows) {
      restoreDraft(app, workflow, drafts.get(`draft:${workflow.id}`))
      if (workflow.edit?.pending) void flushAutosave(app, workflow)
    }
    const preferred =
      state.workflows.find((item) => item.id === state.selectedWorkflowId) ||
      state.workflows.find((item) => item.id === 'chengdu-weather') ||
      state.workflows[0]
    applyWorkflow(state, preferred)
    if (preferred) await refreshRuns(app, { silent: true, preservePanel: false })
    void showPendingReminders(app, workflowsBody.pendingEnable)
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error)
  } finally {
    state.loading = false
    if (state.history.open) renderWorkflowTree(app)
    renderEditor(app)
  }
}

export function browseRuns(app, { interrupted = false, definitionId, opener } = {}) {
  const { state, rootEl } = app
  if (!interrupted) {
    definitionId = state.history.run?.definitionId || state.selectedWorkflowId
    if (!definitionId) return
  }
  if (state.runPanelOpen) {
    state.runPanelOpen = false
    replaceRunPanel(app)
  }
  rootEl.querySelector('.fx-run-picker')?.remove()
  showRunPicker(app, (run, query) => {
    // Keep the editor and its draft in place until a record is chosen.
    if (run.definitionId !== state.selectedWorkflowId && state.workflows.some(item => item.id === run.definitionId)) {
      void selectWorkflow(app, run.definitionId)
    }
    state.history.query = query
    if (run.runId !== state.history.runId) void openHistory(app, run.runId)
  }, { definitionId, interrupted, opener })
}

export async function selectWorkflow(app, id) {
  const { state } = app
  if (!id || state.busy) return
  if (id === state.selectedWorkflowId) return closeHistory(app)
  void flushAutosave(app)
  closeHistory(app)
  const workflow = state.workflows.find((item) => item.id === id)
  if (!workflow) return
  state.error = null
  applyWorkflow(state, workflow)
  renderEditor(app)
  void refreshCheck(app, workflow).catch(() => { app.retryNodes = true })
  await refreshRuns(app, { silent: true })
}

export function toggleTriggers(app) {
  const workflow = app.state.workflow
  if (workflow) return saveTriggerSwitch(app, workflow, !workflow.triggersEnabled)
}

export function setPendingTriggers(app, id, enabled) {
  const workflow = app.state.workflows.find(item => item.id === id)
  if (isPendingEnable(workflow)) return saveTriggerSwitch(app, workflow, enabled)
}

async function saveTriggerSwitch(app, workflow, enabled) {
  const { state } = app
  if (state.busy) return
  const changing = workflow.triggersEnabled !== enabled
  const toggle = workflow === state.workflow && app.rootEl.querySelector('[data-action="toggle-triggers"]')
  if (changing && toggle) toggle.disabled = true
  workflow.savingTriggers = true
  state.busy = 'triggers'
  try {
    await apiRequest(`/workflows/${encodeURIComponent(workflow.id)}/triggers`, {
      method: 'PUT', headers: { 'If-Match': `"${workflow.revision}"` },
      body: { enabled, expectedEnabled: workflow.triggersEnabled, ...(workflow.needsManualEnable && { expectedAutoPaused: true }) },
    })
    workflow.checkRequest = null
    workflow.triggersEnabled = enabled
    workflow.needsManualEnable = false
    if (changing) void refreshRuns(app, { silent: true, preservePanel: false })
  } catch (error) {
    showToast(app, `${changing ? '切换自动触发' : '保持停用'}失败：${error.message}`, 'error')
    void refreshCheck(app, workflow).catch(() => { app.retryNodes = true })
  } finally {
    state.busy = null
    workflow.savingTriggers = false
    updateWorkflowStatuses(app)
    if (changing && workflow === state.workflow) {
      app.rootEl?.querySelector('[data-action="toggle-triggers"]')?.replaceWith(renderTriggerSwitch(state))
    }
  }
}

async function ensureSaved(app, workflow, action) {
  const invalid = workflow === app.state.workflow && app.rootEl.querySelector('[data-sidebar] .invalid')
  if (invalid) {
    invalid.focus()
    showToast(app, '请先修正节点配置中的格式错误', 'error')
    return false
  }
  if (workflow.edit?.error?.retryable) workflow.edit.error = null
  while (workflow.edit && !workflow.edit.error) await flushAutosave(app, workflow)
  if (workflow.edit?.error) {
    showToast(app, `无法${action}，当前改动未保存：${workflow.edit.error.message}`, 'error')
    return false
  }
  return true
}

export async function runWorkflow(app, target) {
  const { state } = app
  if (!state.workflow || state.history.open || state.pendingRun || state.busy) return
  state.busy = 'run'
  updateRunControls(app)
  try {
    if (!await ensureSaved(app, state.workflow, '运行')) return
    let input = {}
    try {
      input = target?.reuseRunId ? undefined : JSON.parse(state.runInputText || '{}')
    } catch {
      showToast(app, '手动运行输入不是有效 JSON', 'error')
      return
    }
    const result = await apiRequest('/runs', {
      method: 'POST',
      body: { definitionId: state.selectedWorkflowId, revision: state.workflow.revision, input, target },
    })
    if (app.rootEl && !state.history.open) trackManualRun(app, result.runId)
  } catch (error) {
    const message = error.code === 'INVALID_GRAPH'
      ? `画布已保存，请补齐步骤和连线后再运行（${truncate(error.message, 160)}）`
      : `运行失败：${error instanceof Error ? error.message : String(error)}`
    showToast(app, message, 'error')
  } finally {
    state.busy = null
    updateRunControls(app)
  }
}

export async function cancelRun(app, runId) {
  if (!runId) return
  try {
    await apiRequest(`/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: { reason: 'cancelled from canvas' } })
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, `取消失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export async function recoverRun(app, target, confirmResult) {
  const { runId, nodeName } = target
  const body = { callIndex: Number(target.callIndex), attempt: Number(target.attempt) }
  if (confirmResult) {
    const input = document.createElement('textarea')
    input.setAttribute('aria-label', '步骤的 JSON 输出')
    input.placeholder = '填写 JSON 输出'
    input.rows = 6
    input.spellcheck = false
    if (!await confirmModal(app.rootEl, {
      title: '补录已核实的结果', action: '提交并继续', input,
      message: `仅在已核实 ${nodeName} 执行成功时，填写该步骤的 JSON 输出。提交后将直接继续下游步骤。`,
      validate(value) {
        try { body.output = JSON.parse(value) }
        catch { return '请填写有效的 JSON 输出' }
      },
    })) return
  } else if (!await confirmModal(app.rootEl, {
    title: '重新执行步骤', action: '重新执行', danger: true,
    message: `确定重新执行 ${nodeName}？请先核实上一次执行结果，避免重复写入。`,
  })) return
  try {
    await apiRequest(`/runs/${encodeURIComponent(runId)}/${confirmResult ? 'confirm' : 'retry'}`, { method: 'POST', body })
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, `恢复失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export async function resumeWait(app, waitId) {
  const { state } = app
  if (!waitId) return
  let payload
  try {
    payload = JSON.parse(state.resumeWaitId === waitId ? state.resumeText || 'null' : 'true')
  } catch {
    showToast(app, '应答内容不是有效 JSON', 'error')
    return
  }
  try {
    await apiRequest(`/waits/${encodeURIComponent(waitId)}/resume`, { method: 'POST', body: { payload } })
    if (state.resumeWaitId === waitId) state.resumeWaitId = null
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, `提交失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

function openNewWorkflow(app, saved) {
  const { state } = app
  closeHistory(app)
  const workflow = viewWorkflow(saved)
  state.workflows.unshift(workflow)
  state.busy = null
  state.error = null
  applyWorkflow(state, workflow)
  renderEditor(app)
  app.tree.scrollTop = 0
  app.rootEl.querySelector('[data-workflow-title]')?.focus()
}

export async function copyWorkflowId(app, id) {
  try {
    await window.navigator.clipboard.writeText(id)
    showToast(app, '已复制工作流 ID', 'success')
  } catch {
    await copyModal(app.rootEl, id, '复制工作流 ID')
  }
}

async function withSavedWorkflow(app, id, action, label, perform) {
  const { state } = app
  const source = state.workflows.find((item) => item.id === id)
  if (!source || state.busy || state.loading) return
  state.busy = action
  renderWorkflowTree(app)
  try {
    // A failed pending rename restores the previous title and shows its own error.
    const title = source.title
    await app.titleSave
    if (!app.rootEl || source.title !== title) return
    if (!await ensureSaved(app, source, label)) return
    await perform(`/workflows/${encodeURIComponent(id)}`)
  } catch (error) {
    showToast(app, `${label}失败：${error.message}`, 'error')
  } finally {
    if (state.busy === action) {
      state.busy = null
      renderWorkflowTree(app)
    }
  }
}

export function cloneWorkflow(app, id) {
  return withSavedWorkflow(app, id, 'clone', '克隆', async (path) => {
    if (id !== app.state.selectedWorkflowId) void flushAutosave(app)
    const { workflow } = await apiRequest(`${path}/clone`, { method: 'POST' })
    if (!app.rootEl) return
    openNewWorkflow(app, workflow)
    showToast(app, workflow.triggersEnabled ? '已克隆工作流' : '已克隆工作流，副本的自动触发已关闭', 'success')
  })
}

export function exportWorkflow(app, id) {
  return withSavedWorkflow(app, id, 'export', '导出', async (path) => {
    const revision = app.state.workflows.find(item => item.id === id).revision
    const spec = await apiRequest(`${path}/export`)
    if (!app.rootEl) return
    const filename = (spec.title || id).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 64) + '.flowx.json'
    const pick = app.get('pickExportDirectory')
    if (pick) {
      const note = filename + (spec.plugins?.length
        ? ' · 包含插件源码与资源：' + spec.plugins.map(p => p.name + ' v' + p.version).join('、') + '。分享前请检查敏感信息。' : '')
      const choice = await pick({ caption: '导出工作流', note })
      if (!choice || !app.rootEl) return
      if (choice.directory) {
        const { path: saved } = await apiRequest(path + '/export', {
          method: 'POST', body: { directory: choice.directory },
          headers: { 'x-flowx-export': '1', 'if-match': JSON.stringify(revision) },
        })
        showToast(app, '已导出到 ' + saved, 'success')
        return
      }
    }
    const file = new Blob([JSON.stringify(spec, null, 2) + '\n'], { type: 'application/json' })
    const link = document.createElement('a')
    link.download = filename
    link.href = URL.createObjectURL(file)
    try {
      link.click()
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }
  })
}

export async function acceptImports(app, saved) {
  await app.ready
  if (!app.rootEl || !saved.length) return
  void flushAutosave(app)
  const { state } = app
  const [workflow, ...others] = saved
  const ids = new Set(saved.map(item => item.id))
  state.workflows = state.workflows.filter(item => !ids.has(item.id))
  state.workflows.unshift(...others.map(viewWorkflow))
  openNewWorkflow(app, workflow)
  const problems = state.draft.nodes.flatMap(node => {
    const [warning] = nodeWarnings(state, node)
    return warning ? [`「${nodeDisplayTitle(state, node)}」${warning.message}`] : []
  })
  const incompleteReason = workflow.check?.incompleteReason
  const trigger = workflow.triggersEnabled ? '' : '，自动触发已关闭'
  const result = problems.length ? `${problems.length} 个节点需处理。${truncate(problems[0], 160)}`
    : incompleteReason ? `画布未完成，请检查步骤和连线（${truncate(incompleteReason, 120)}）` : '本机配置检查通过'
  const message = saved.length > 1 ? '已导入 ' + saved.length + ' 个工作流，已打开「' + workflow.title + '」' : '已导入工作流'
  showToast(app, `${message}${trigger}。${result}`, problems.length || incompleteReason ? 'error' : 'success')
}

export async function saveDraftCopy(app) {
  const { state } = app
  const source = state.workflow
  if (state.busy || !source?.edit?.error?.conflict) return
  state.busy = 'copy-draft'
  app.rootEl.inert = true
  try {
    const { workflow } = await apiRequest('/workflows/import', {
      method: 'POST', body: {
        id: source.id, title: source.title + '（副本）', description: source.description, graph: source.edit.draft,
      },
    })
    if (!app.rootEl) return
    source.edit = null
    openNewWorkflow(app, workflow)
    showToast(app, '已另存为副本，刷新页面可查看原工作流的最新版本', 'success')
  } catch (error) {
    showToast(app, `另存失败：${error.message}`, 'error')
  } finally {
    state.busy = null
    if (app.rootEl) app.rootEl.inert = false
  }
}

export async function deleteWorkflow(app, id) {
  const { state } = app
  const workflow = state.workflows.find((item) => item.id === id)
  if (!workflow || state.busy || state.loading) return
  if (!await confirmModal(app.rootEl, {
    title: '删除工作流', action: '确认删除', danger: true,
    message: `确定删除工作流「${workflow.title}」？\nID：${id}\n\n将永久删除画布文件。执行历史会保留，已启动的运行将继续。`,
  })) return
  // Polling can prepend newly discovered workflows while the dialog is open.
  const index = state.workflows.indexOf(workflow)
  if (index < 0 || state.busy || state.loading) return
  const active = workflow === state.workflow
  state.busy = 'delete'
  if (active) app.rootEl.inert = true
  renderWorkflowTree(app)
  try {
    await apiRequest(`/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { 'If-Match': `"${workflow.revision}"` },
    })
    discardDraft(app, workflow)
    state.workflows.splice(index, 1)
    state.overview.delete(id)
  } catch (error) {
    showToast(app, `删除失败：${error.message}`, 'error')
    return
  } finally {
    state.busy = null
    if (active && app.rootEl) app.rootEl.inert = false
    renderWorkflowTree(app)
  }
  if (active) {
    closeHistory(app)
    applyWorkflow(state, state.workflows[index] ?? state.workflows.at(-1))
    renderEditor(app)
    void refreshRuns(app, { silent: true })
  }
  showToast(app, '已删除工作流', 'success')
}

export async function createNewWorkflow(app) {
  const { state } = app
  if (state.busy || state.loading) return
  void flushAutosave(app)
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
    if (app.rootEl) openNewWorkflow(app, body.workflow)
  } catch (error) {
    state.busy = null
    renderEditor(app)
    showToast(app, `创建失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}
