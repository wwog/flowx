import { catalogText } from '@flowx/client-modules/catalog'
import { t } from '../locale.js'
import { apiRequest } from '@flowx/client-modules/ui'
import { confirmModal, copyModal } from '@flowx/client-modules/modal'
import { discardDraft, flushAutosave, restoreDraft, workflowRequest } from './autosave.js'
import { showPendingReminders } from './reminders.js'
import { renderWorkflowTree, updateWorkflowStatuses } from '../views/workflow-tree.js'
import { closeHistory, openHistory } from './history.js'
import { refreshRuns, trackManualRun } from './runs.js'
import { editTitle } from './title.js'
import { updateRunControls } from '../views/workflow-actions.js'
import { nodeDisplayTitle } from '../model/graph.js'
import { createNode } from '../model/nodes.js'
import { applyWorkflow, isPendingEnable, viewWorkflow } from '../model/workflow.js'
import { showToast } from '../ui/toast.js'
import { renderEditor, replaceRunPanel } from '../views/editor.js'
import { showRunPicker } from '../views/history/run-picker.js'
import { renderPaletteListOnly } from '../views/palette.js'
import { refreshCatalogCards } from '../views/node-card.js'
import { nodeWarnings } from '../model/diagnostics.js'
import { truncate } from '../shared/format.js'
import { selectNode } from './selection.js'

// Localize only schema annotations. Values, property keys, enums, rules and defaults
// are part of the workflow contract and may contain arbitrary user data.
function displayNode(meta) {
  const text = value => catalogText(meta.plugin, value, meta.builtin)
  function schema(input) {
    if (!input || typeof input !== 'object') return input
    const result = { ...input }
    for (const field of ['title', 'description']) if (input[field]) result[field] = text(input[field])
    if (input.items) result.items = schema(input.items)
    if (input.properties) result.properties = Object.fromEntries(
      Object.entries(input.properties).map(([key, value]) => [key, schema(value)]))
    if (input.enumLabels) result.enumLabels = Object.fromEntries(
      Object.entries(input.enumLabels).map(([key, value]) => [key, text(value)]))
    return result
  }
  const result = { ...meta, original: meta, title: text(meta.title), description: text(meta.description), help: text(meta.help) }
  for (const key of ['inputSchema', 'outputSchema', 'configSchema']) if (meta[key]) result[key] = schema(meta[key])
  return result
}

export function displayCatalog(state, catalog) {
  state.nodeMeta = (catalog.nodes || []).map(displayNode)
  state.unavailableNodes = new Map((catalog.unavailableNodes || []).map(node => [node.name, displayNode(node)]))
  state.triggerMeta = (catalog.triggers || []).map(displayNode)
}

// A catalog change must not replace the graph, selection or an in-progress form.
export async function refreshNodes(app, initial) {
  const request = app.nodeRequest = Symbol()
  const catalog = await (initial ?? apiRequest('/nodes'))
  if (!app.rootEl || app.nodeRequest !== request) return
  app.catalog = catalog
  displayCatalog(app.state, catalog)
  app.state.disabledNodes = new Map((catalog.disabledNodes || []).map(node => [node.name, node.plugin]))
  app.state.retrySchema = catalog.retrySchema || null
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

export async function loadAll(app, initial) {
  const { state } = app
  state.loading = true
  state.error = null
  renderEditor(app)
  try {
    const [workflowsBody, entries] = await Promise.all([
      initial?.workflows ?? apiRequest('/workflows'),
      (initial?.drafts ?? app.storage.entries()).catch(error => {
        console.error(t('工作流草稿读取失败'), error)
        return []
      }),
      refreshNodes(app, initial?.catalog),
    ])
    state.workflows = (workflowsBody.workflows || []).filter((item) => item.graph).map(viewWorkflow)
    const drafts = new Map(entries)
    for (const workflow of state.workflows) {
      restoreDraft(app, workflow, drafts.get(`draft:${workflow.id}`))
      if (workflow.edit?.pending) void flushAutosave(app, workflow)
    }
    const preferred = state.workflows.find(item => item.id === state.workflow?.id) ?? state.workflows[0]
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
    definitionId = state.history.run?.definitionId || state.workflow?.id
    if (!definitionId) return
  }
  if (state.runPanelOpen) {
    state.runPanelOpen = false
    replaceRunPanel(app)
  }
  rootEl.querySelector('.fx-run-picker')?.remove()
  showRunPicker(app, (run, query) => {
    // Keep the editor and its draft in place until a record is chosen.
    if (run.definitionId !== state.workflow?.id && state.workflows.some(item => item.id === run.definitionId)) {
      void selectWorkflow(app, run.definitionId)
    }
    state.history.query = query
    if (run.runId !== state.history.runId) void openHistory(app, run.runId)
  }, { definitionId, interrupted, opener })
}

export async function selectWorkflow(app, id) {
  const { state } = app
  if (!id || state.busy) return
  if (id === state.workflow?.id) return closeHistory(app)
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

export function toggleTriggers(app, id) {
  const workflow = app.state.workflows.find(item => item.id === id)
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
  workflow.savingTriggers = true
  state.busy = 'triggers'
  updateWorkflowStatuses(app)
  try {
    await workflowRequest(workflow, '/triggers', {
      method: 'PUT',
      body: { enabled, expectedEnabled: workflow.triggersEnabled, ...(workflow.needsManualEnable && { expectedAutoPaused: true }) },
    })
    workflow.checkRequest = null
    workflow.triggersEnabled = enabled
    workflow.needsManualEnable = false
    if (changing) void refreshRuns(app, { silent: true, preservePanel: false })
  } catch (error) {
    showToast(app, t('{action}失败：{message}', { action: changing ? t('切换自动触发') : t('保持停用'), message: error.message }), 'error')
    void refreshCheck(app, workflow).catch(() => { app.retryNodes = true })
  } finally {
    state.busy = null
    workflow.savingTriggers = false
    updateWorkflowStatuses(app)
  }
}

function hasInvalidFields(app, workflow) {
  const invalidNode = workflow.invalidFields?.keys().next().value
  const current = workflow === app.state.workflow && !app.state.history.open
  if (current && invalidNode) selectNode(app, invalidNode)
  const invalid = current && app.rootEl.querySelector('[data-sidebar] .invalid')
  if (!invalid && !invalidNode) return false
  if (invalid) invalid.focus()
  showToast(app, t('请先修正节点配置中的格式错误'), 'error')
  return true
}

async function ensureSaved(app, workflow, action) {
  if (hasInvalidFields(app, workflow)) return false
  if (workflow.edit?.error?.retryable) workflow.edit.error = null
  while (workflow.edit && !workflow.edit.error) await flushAutosave(app, workflow)
  if (workflow.invalidFields?.size && hasInvalidFields(app, workflow)) return false
  if (workflow.edit?.error) {
    showToast(app, t('无法{action}，当前改动未保存：{message}', { action, message: workflow.edit.error.message }), 'error')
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
    if (!await ensureSaved(app, state.workflow, t('运行'))) return
    let input = {}
    try {
      input = target?.reuseRunId ? undefined : JSON.parse(state.runInputText || '{}')
    } catch {
      showToast(app, t('手动运行输入不是有效 JSON'), 'error')
      return
    }
    const result = await apiRequest('/runs', {
      method: 'POST',
      body: { definitionId: state.workflow?.id, revision: state.workflow.revision, input, target },
    })
    if (app.rootEl && !state.history.open) trackManualRun(app, result.runId)
  } catch (error) {
    const message = error.code === 'INVALID_GRAPH'
      ? t('画布已保存，请补齐步骤和连线后再运行（{reason}）', { reason: truncate(error.message, 160) })
      : t('运行失败：{message}', { message: error instanceof Error ? error.message : String(error) })
    showToast(app, message, 'error')
  } finally {
    state.busy = null
    updateRunControls(app)
  }
}

async function postRunAction(app, action, path, body, onSuccess) {
  try {
    await apiRequest(path, { method: 'POST', body })
    onSuccess?.()
    await refreshRuns(app, { forceDetail: true })
  } catch (error) {
    showToast(app, t('{action}失败：{message}', { action, message: error instanceof Error ? error.message : String(error) }), 'error')
  }
}

export function cancelRun(app, runId) {
  if (runId) return postRunAction(app, t('取消'), `/runs/${encodeURIComponent(runId)}/cancel`, { reason: 'cancelled from canvas' })
}

export async function recoverRun(app, target, confirmResult) {
  const { runId, nodeName } = target
  const body = { callIndex: Number(target.callIndex), attempt: Number(target.attempt) }
  if (confirmResult) {
    const input = document.createElement('textarea')
    input.setAttribute('aria-label', t('步骤的 JSON 输出'))
    input.placeholder = t('填写 JSON 输出')
    input.rows = 6
    input.spellcheck = false
    if (!await confirmModal(app.rootEl, {
      title: t('补录已核实的结果'), action: t('提交并继续'), input,
      message: t('仅在已核实 {nodeName} 执行成功时，填写该步骤的 JSON 输出。提交后将直接继续下游步骤。', { nodeName }),
      validate(value) {
        try { body.output = JSON.parse(value) }
        catch { return t('请填写有效的 JSON 输出') }
      },
    })) return
  } else if (!await confirmModal(app.rootEl, {
    title: t('重新执行步骤'), action: t('重新执行'), danger: true,
    message: t('确定重新执行 {nodeName}？请先核实上一次执行结果，避免重复写入。', { nodeName }),
  })) return
  return postRunAction(app, t('恢复'), `/runs/${encodeURIComponent(runId)}/${confirmResult ? 'confirm' : 'retry'}`, body)
}

export async function resumeWait(app, waitId) {
  const { state } = app
  if (!waitId) return
  let payload
  try {
    payload = JSON.parse(state.resumeWaitId === waitId ? state.resumeText || 'null' : 'true')
  } catch {
    showToast(app, t('应答内容不是有效 JSON'), 'error')
    return
  }
  return postRunAction(app, t('提交'), `/waits/${encodeURIComponent(waitId)}/resume`, { payload }, () => {
    if (state.resumeWaitId === waitId) state.resumeWaitId = null
  })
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
  editTitle(app, workflow.id)
}

export async function copyWorkflowId(app, id) {
  try {
    await window.navigator.clipboard.writeText(id)
    showToast(app, t('已复制工作流 ID'), 'success')
  } catch {
    await copyModal(app.rootEl, id, t('复制工作流 ID'))
  }
}

async function treeAction(app, action, label, perform, lockEditor = false) {
  const { state, rootEl } = app
  if (!rootEl || state.busy || state.loading) return
  state.busy = action
  if (lockEditor) rootEl.inert = true
  renderWorkflowTree(app)
  try {
    return await perform()
  } catch (error) {
    showToast(app, label + t('失败：') + error.message, 'error')
  } finally {
    if (lockEditor) rootEl.inert = false
    // Opening a new workflow already unlocked and rendered the tree for renaming.
    if (state.busy === action) {
      state.busy = null
      renderWorkflowTree(app)
    }
  }
}

function withSavedWorkflow(app, id, action, label, perform) {
  const source = app.state.workflows.find(item => item.id === id)
  if (!source) return
  return treeAction(app, action, label, async () => {
    const title = source.title
    await source.titleSave
    if (!app.rootEl || source.title !== title || !await ensureSaved(app, source, label)) return
    if (app.rootEl) return perform(source)
  })
}

export function cloneWorkflow(app, id) {
  return withSavedWorkflow(app, id, 'clone', t('克隆'), async source => {
    if (source !== app.state.workflow) void flushAutosave(app)
    const { workflow } = await workflowRequest(source, '/clone', { method: 'POST' })
    if (!app.rootEl) return
    openNewWorkflow(app, workflow)
    showToast(app, workflow.triggersEnabled ? t('已克隆工作流') : t('已克隆工作流，副本的自动触发已关闭'), 'success')
  })
}

export function exportWorkflow(app, id) {
  return withSavedWorkflow(app, id, 'export', t('导出'), async ({ revision }) => {
    const source = { id, revision }
    const spec = await workflowRequest(source, '/export')
    if (!app.rootEl) return
    const filename = (spec.title || id).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 64) + '.flowx.json'
    const pick = app.get('pickExportDirectory')
    if (pick) {
      const note = () => filename + (spec.plugins?.length
        ? t(' · 包含插件源码与资源：') + spec.plugins.map(p => p.name + ' v' + p.version).join(t.language === 'en' ? ', ' : '、') + t('。分享前请检查敏感信息。') : '')
      const choice = await pick({ caption: t.label('导出工作流'), note })
      if (!choice || !app.rootEl) return
      if (choice.directory) {
        const { path: saved } = await workflowRequest(source, '/export', {
          method: 'POST', body: { directory: choice.directory },
          headers: { 'x-flowx-export': '1' },
        })
        showToast(app, t('已导出到 ') + saved, 'success')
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
  const trigger = workflow.triggersEnabled ? '' : t('，自动触发已关闭')
  const result = problems.length ? t('{count} 个节点需处理。{reason}', { count: problems.length, reason: truncate(problems[0], 160) })
    : incompleteReason ? t('画布未完成，请检查步骤和连线（{reason}）', { reason: truncate(incompleteReason, 120) }) : t('本机配置检查通过')
  const message = saved.length > 1 ? t('已导入 ') + saved.length + t(' 个工作流，已打开「') + workflow.title + '」' : t('已导入工作流')
  showToast(app, `${message}${trigger}。${result}`, problems.length || incompleteReason ? 'error' : 'success')
}

export function saveDraftCopy(app) {
  const source = app.state.workflow
  if (!source?.edit?.error?.conflict) return
  return treeAction(app, 'copy-draft', t('另存'), async () => {
    const { workflow } = await apiRequest('/workflows/import', {
      method: 'POST', body: {
        id: source.id, title: source.title + t('（副本）'), description: source.description, graph: source.edit.draft,
      },
    })
    if (!app.rootEl) return
    source.edit = null
    openNewWorkflow(app, workflow)
    showToast(app, t('已另存为副本，刷新页面可查看原工作流的最新版本'), 'success')
  }, true)
}

export async function deleteWorkflow(app, id) {
  const { state } = app
  const workflow = state.workflows.find((item) => item.id === id)
  if (!workflow || state.busy || state.loading) return
  if (!await confirmModal(app.rootEl, {
    title: t('删除工作流'), action: t('确认删除'), danger: true,
    message: t('确定删除工作流「{title}」？\nID：{id}\n\n将永久删除画布文件。执行历史会保留，已启动的运行将继续。', { title: workflow.title, id }),
  })) return
  // Polling can prepend newly discovered workflows while the dialog is open.
  const index = state.workflows.indexOf(workflow)
  if (index < 0 || state.busy || state.loading) return
  const active = workflow === state.workflow
  const deleted = await treeAction(app, 'delete', t('删除'), async () => {
    await workflowRequest(workflow, '', { method: 'DELETE' })
    discardDraft(app, workflow)
    state.workflows.splice(index, 1)
    state.overview.delete(id)
    return true
  }, active)
  if (!deleted || !app.rootEl) return
  if (active) {
    closeHistory(app)
    applyWorkflow(state, state.workflows[index] ?? state.workflows.at(-1))
    renderEditor(app)
    void refreshRuns(app, { silent: true })
  }
  showToast(app, t('已删除工作流'), 'success')
}

export async function createNewWorkflow(app) {
  const { state } = app
  if (state.busy || state.loading) return
  void flushAutosave(app)
  const titles = new Set(state.workflows.map((item) => item.title || item.id))
  let title = t('未命名工作流')
  for (let index = 2; titles.has(title); index++) title = t('未命名工作流 {index}', { index })
  const id = `workflow-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`
  const first = state.nodeMeta.find(node => node.name === 'bash') ??
    state.nodeMeta.find(node => node.name === 'delay') ??
    state.nodeMeta.find(node => !['flow.loop', 'flow.foreach'].includes(node.name))

  const draft = { nodes: [], edges: [] }
  const initial = { ...state, draft }
  const trigger = createNode(initial, 'trigger.manual')
  if (trigger) draft.nodes.push({ ...trigger, position: { x: 100, y: 240 } })
  const step = first && createNode(initial, first.name)
  if (!step) return showToast(app, t('没有可用节点，无法创建图形工作流'), 'error')
  if (step.type === 'delay') step.config.durationMs = 0
  if (step.type === 'bash' && !step.config.command) step.config.command = 'echo "hello flowx"'
  draft.nodes.push({ ...step, position: { x: 420, y: 240 } })
  if (trigger) draft.edges.push({ id: 'edge-1', from: trigger.id, to: step.id })
  return treeAction(app, 'create', t('创建'), async () => {
    const body = await apiRequest(`/workflows/${encodeURIComponent(id)}/graph`, {
      method: 'PUT',
      body: { title, description: t('通过画布新建'), ...draft },
    })
    if (app.rootEl) openNewWorkflow(app, body.workflow)
  })
}
