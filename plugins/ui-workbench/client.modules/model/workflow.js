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
    graph: workflow.graph
      ? {
          nodes: workflow.graph.nodes.map((node) => ({
            ...node,
            position: node.position || { x: 120, y: 220 },
          })),
          edges: workflow.graph.edges.map((edge) => ({ ...edge })),
        }
      : null,
  }
}

export function applyWorkflow(state, workflow) {
  state.workflow = workflow
  state.draft = workflow.graph
    ? { nodes: clone(workflow.graph.nodes), edges: clone(workflow.graph.edges) }
    : null
  state.dirty = false
  state.fitOnPanelClose = false
  state.paletteOpen = false
  state.selectedNodeId = null
  state.selectedEdgeId = null
  state.helpNodeId = null
  state.runs = []
  state.latestRun = null
  state.latestEvents = []
  state.latestEventsRunId = null
  state.lastRunPanelSignature = null
  state.runPanelOpen = false
  state.resumeText = 'true'
  state.fitPending = true
}

export function hasAutomaticTrigger(workflow) {
  return workflow?.hasExternalTrigger || workflow?.triggers?.some((trigger) => trigger.type !== 'manual')
}
