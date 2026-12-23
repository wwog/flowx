import { editNode, scheduleAutosave } from './autosave.js'
import { defaultPosition, insertionPosition } from '../canvas/layout.js'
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
import { renderEditor } from '../views/editor.js'
import { showStepPicker } from '../views/next-step.js'

export function addNode(app, type, next) {
  const { state } = app
  if (!state.draft) return
  const node = createNode(state, type)
  if (!node) return showToast(app, `未知节点类型：${type}`, 'error')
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
  if (result.downstream && isLoopNodeType(node.type)) showToast(app, '已接回原下游，请连接循环体。')
  if (!next) showToast(app, `已添加「${node.title}」，可拖右侧端口连接下一步`)
}

export function deleteNode(app, id) {
  const { state } = app
  if (state.history.open || !nodeById(state, id)) return
  state.draft.nodes = state.draft.nodes.filter((node) => node.id !== id)
  state.draft.edges = state.draft.edges.filter((edge) => edge.from !== id && edge.to !== id)
  if (state.selectedNodeId === id) {
    state.selectedNodeId = null
    state.helpNodeId = null
  }
  if (!selectedEdge(state)) state.selectedEdgeId = null
  scheduleAutosave(app)
  renderEditor(app)
  showToast(app, '已删除节点及相连的连线')
}

export function deleteEdge(app, edge) {
  const { state } = app
  if (!edge || !state.draft) return
  state.draft.edges = state.draft.edges.filter((item) => item.id !== edge.id)
  state.selectedEdgeId = null
  state.helpNodeId = null
  scheduleAutosave(app)
  renderEditor(app)
  showToast(app, '已删除连线')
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
