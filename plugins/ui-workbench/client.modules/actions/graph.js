import { t } from '../locale.js'
import { editNode, scheduleAutosave } from './autosave.js'
import { defaultPosition, insertionPosition, nodeMoves } from '../canvas/layout.js'
import { positionCard } from '../canvas/edges.js'
import {
  connectOutput,
  edgeFrom,
  isLoopNodeType,
  nodeById,
  selectedEdge,
  validateNewEdge,
} from '../model/graph.js'
import { createNode, insertNode } from '../model/nodes.js'
import { showToast } from '../ui/toast.js'
import { revealCanvasControl } from '../canvas/viewport.js'
import { renderEditor } from '../views/editor.js'
import { showStepPicker } from '../views/next-step.js'

export function addNode(app, type, next) {
  const { state } = app
  if (!state.draft) return
  const node = createNode(state, type)
  if (!node) return showToast(app, t('未知节点类型：{type}', { type }), 'error')
  return editNode(app, () => insertStep(app, node, next), { addedType: type })
}

function insertStep(app, node, next) {
  const { state } = app
  const result = insertNode(state, node, next, (downstream) =>
    next?.anchor
      ? insertionPosition(app, node.type, next.fromId, downstream, next.anchor)
      : defaultPosition(app, node.type, next?.position))
  if (result.problem) return showToast(app, result.problem, 'error')
  if (next) {
    state.fitPending = true
    state.fitOnPanelClose = true
  }
  state.paletteOpen = false
  state.selectedNodeId = node.id
  state.selectedEdgeId = null
  state.helpNodeId = null
  scheduleAutosave(app)
  renderEditor(app)
  if (result.downstream && isLoopNodeType(node.type)) showToast(app, t('已接回原下游，请连接循环体。'))
  if (!next) showToast(app, t('已添加「{title}」，可拖右侧端口连接下一步', { title: node.title }))
}

export function deleteNode(app, id) {
  const { state } = app
  if (state.history.open || !nodeById(state, id)) return
  state.workflow.invalidFields?.delete(id)
  state.draft.nodes = state.draft.nodes.filter((node) => node.id !== id)
  state.draft.edges = state.draft.edges.filter((edge) => edge.from !== id && edge.to !== id)
  if (state.selectedNodeId === id) {
    state.selectedNodeId = null
    state.helpNodeId = null
  }
  if (!selectedEdge(state)) state.selectedEdgeId = null
  scheduleAutosave(app)
  renderEditor(app)
  showToast(app, t('已删除节点及相连的连线'))
}

export function moveNode(app, id, key) {
  const { state, rootEl } = app
  const node = nodeById(state, id)
  if (!node || state.history.open || app.dragState || app.connectState || !Object.hasOwn(nodeMoves, key)) return
  const card = [...rootEl.querySelectorAll('.fx-node')].find(item => item.dataset.nodeId === id)
  if (!card) return
  const { name, dx, dy } = nodeMoves[key]
  const x = (node.position?.x ?? 120) + dx
  const y = (node.position?.y ?? 220) + dy
  node.position = { x, y }
  positionCard(app, card, node.position)
  revealCanvasControl(app, card)
  rootEl.querySelector('.fx-move-status').textContent = t('{title} 已向{direction}移动', { title: card.querySelector('.fx-node-title').textContent, direction: name })
  scheduleAutosave(app, { defer: true })
}

export function deleteEdge(app, edge) {
  const { state } = app
  if (!edge || !state.draft) return
  state.draft.edges = state.draft.edges.filter((item) => item.id !== edge.id)
  state.selectedEdgeId = null
  state.helpNodeId = null
  scheduleAutosave(app)
  renderEditor(app)
  showToast(app, t('已删除连线'))
}

export function createEdge(app, fromId, toId, fromPort) {
  const { state } = app
  const problem = validateNewEdge(state, fromId, nodeById(state, toId), fromPort)
  if (problem) {
    showToast(app, problem, 'error')
    return false
  }
  if (edgeFrom(state, fromId, fromPort)?.to === toId) return true
  const edge = connectOutput(state, fromId, toId, fromPort)
  state.paletteOpen = false
  state.selectedEdgeId = edge.id
  state.selectedNodeId = null
  state.helpNodeId = null
  scheduleAutosave(app)
  renderEditor(app)
  return true
}

export function openNextStep(app, fromId, fromPort, position, anchor) {
  showStepPicker(app, fromId, fromPort, (type) => {
    addNode(app, type, { fromId, fromPort, position, anchor })
  })
}
