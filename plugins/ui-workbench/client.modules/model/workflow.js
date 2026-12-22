import { clone } from './values.js'

export function viewWorkflow(workflow) {
  return {
    id: workflow.id,
    revision: workflow.revision,
    triggers: workflow.triggers || [],
    triggersEnabled: workflow.triggersEnabled !== false,
    hasExternalTrigger: workflow.hasExternalTrigger,
    title: workflow.title || workflow.id,
    description: workflow.description || '',
    graph: {
      nodes: workflow.graph.nodes.map((node) => ({
        ...node,
        position: node.position || { x: 120, y: 220 },
      })),
      edges: workflow.graph.edges,
    },
  }
}

export function applyWorkflow(state, workflow = null) {
  state.selectedWorkflowId = workflow?.id ?? null
  state.workflow = workflow
  state.draft = workflow ? workflow.edit?.draft ?? clone(workflow.graph) : null
  // Preserve existing interactive sends as cards in the editable draft. History remains untouched.
  for (const node of state.draft?.nodes || []) {
    if (node.type !== 'tmm.send' || !Array.isArray(node.config?.actions)) continue
    if (!node.config.actions.length) { delete node.config.actions; continue }
    node.type = 'tmm.card'
    if (node.title === 'TMM · 发送消息') node.title = 'TMM · 发送卡片'
    const { text, ...fields } = node.config
    const html = String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/\r?\n/g, '<br>')
    node.config = { ...fields, title: 'Flowx', html }
  }
  state.paletteQuery = ''
  state.fitOnPanelClose = false
  state.paletteOpen = false
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.runs = []
  state.dismissedRunIds.clear()
  state.latestRun = null
  state.latestEvents = []
  state.latestEventsRunId = null
  state.lastRunPanelSignature = null
  state.runPanelOpen = false
  state.resumeWaitId = null
  state.resumeText = 'true'
  state.fitPending = true
}

export function hasAutomaticTrigger(workflow) {
  return workflow?.hasExternalTrigger || workflow?.triggers?.some((trigger) => trigger.type !== 'manual')
}
