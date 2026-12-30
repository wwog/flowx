import {
  connectOutput,
  edgeFrom,
  isLoopNodeType,
  nodeById,
  nodeMetaFor,
  triggerMetaFor,
  uniqueNodeId,
  validateNewEdge,
} from './graph.js'
import { defaultConfigFromSchema } from './values.js'

export function createNode(state, type) {
  const trigger = triggerMetaFor(state, type)
  const nodeMeta = nodeMetaFor(state, type)
  const info = trigger?.original || trigger || nodeMeta?.original || nodeMeta
  if (!info || info.unavailable) return null
  const schema = trigger ? trigger.configSchema : nodeMeta.inputSchema
  const config = defaultConfigFromSchema(schema)
  if (type === 'flow.loop' && config.count === undefined) {
    config.count = 3
  }
  if (type === 'flow.foreach' && (config.items === undefined || config.items === '')) {
    config.items = []
  }
  if (type === 'flow.if' && config.operator === undefined) config.operator = 'truthy'
  return {
    id: uniqueNodeId(state, type),
    type,
    title: info.title || type,
    description: info.description || '',
    config,
  }
}

// Layout may shift existing nodes. Only ask for a position once validation succeeds.
export function insertNode(state, node, next, placeNode) {
  const previous = next && edgeFrom(state, next.fromId, next.fromPort)
  const downstream = previous && nodeById(state, previous.to)
  const sharedEntry = downstream && nodeById(state, next.fromId)?.type.startsWith('trigger.')
  if (next && !sharedEntry) {
    const problem = validateNewEdge(state, next.fromId, node, next.fromPort)
    if (problem) return { problem }
  }
  node.position = placeNode(downstream)
  state.draft.nodes.push(node)
  if (sharedEntry) {
    // All connected triggers must still agree on the entry. Keep step back-edges intact.
    for (const edge of state.draft.edges) {
      if (nodeById(state, edge.from)?.type.startsWith('trigger.')) edge.to = node.id
    }
  } else if (next) {
    connectOutput(state, next.fromId, node.id, next.fromPort)
  }
  if (downstream) {
    const ports = node.type === 'flow.if' ? ['true', 'false'] : isLoopNodeType(node.type) ? ['done'] : [undefined]
    for (const port of ports) connectOutput(state, node.id, downstream.id, port)
  }
  return { downstream }
}
