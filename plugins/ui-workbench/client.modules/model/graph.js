import { truncate } from '../shared/format.js'
import { scheduleSummary } from './schedule.js'

const RESERVED_NODE_IDS = new Set([
  'input', 'prev', 'loop', '__proto__', 'prototype', 'constructor', 'toString', 'valueOf',
  'toLocaleString', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
])

export function isLoopNodeType(type) {
  return type === 'flow.loop' || type === 'flow.foreach'
}

export function nodeCardWidth(type) {
  if (type === 'bash') return 343
  return type.startsWith('trigger.') ? 226 : 264
}

export function selectedNode(state) {
  return state.draft?.nodes.find((node) => node.id === state.selectedNodeId) || null
}

export function selectedEdge(state) {
  return state.draft?.edges.find((edge) => edge.id === state.selectedEdgeId) || null
}

export function activeGraph(state) {
  return state.history.open ? state.history.workflow?.graph || null : state.draft
}

export function activeSelectedNodeId(state) {
  return state.history.open ? state.history.selectedNodeId : state.selectedNodeId
}

export function nodeMetaFor(state, type) {
  return state.nodeMeta.find((node) => node.name === type) || null
}

export function triggerMetaFor(state, type) {
  return state.triggerMeta.find((trigger) => trigger.type === type) || null
}

export function originFor(state, type) {
  const meta = nodeMetaFor(state, type) || triggerMetaFor(state, type)
  return {
    builtin: meta?.builtin === true,
    plugin: typeof meta?.plugin === 'string' ? meta.plugin : '',
  }
}

export function nodeDisplayTitle(state, node) {
  return node.title || nodeMetaFor(state, node.type)?.title || node.type
}

export function nodeDisplayDescription(state, node) {
  return node.description || nodeMetaFor(state, node.type)?.description || ''
}

export function configSummary(node) {
  const config = node.config || {}
  if (node.type.startsWith('trigger.')) {
    if (typeof config.cron === 'string' && config.cron) {
      return node.type === 'trigger.schedule' ? scheduleSummary(config.cron) : `cron  ${config.cron}`
    }
    if (node.type === 'trigger.manual') return '点击「手动运行」时跳过此入口'
    return node.type.replace('trigger.', '')
  }
  if (node.type === 'flow.if') {
    const operator = typeof config.operator === 'string' ? config.operator : 'truthy'
    if (operator === 'truthy' || operator === 'falsy') return `${operator} ${String(config.left ?? '')}`.trim()
    return `${String(config.left ?? '')} ${operator} ${String(config.right ?? '')}`.trim()
  }
  if (node.type === 'flow.foreach') {
    const items = typeof config.items === 'string' ? config.items : JSON.stringify(config.items)
    return `遍历 items  ${truncate(items ?? '', 44)}`
  }
  if (node.type === 'flow.loop') {
    return `循环 ${String(config.count ?? 1)} 次`
  }
  if (node.type === 'weixin.receive') {
    const kind = { text: '文字', image: '图片' }[config.messageType] || '新消息'
    return truncate('等待' + kind + (config.filter ? ' · ' + config.filter : ''), 50)
  }
  if (node.type.startsWith('tmm.') || node.type === 'weixin.send') {
    const chat = node.fieldLabels?.chatId?.label !== config.chatId && node.fieldLabels?.chatId?.label
    const content = node.type === 'tmm.card' ? config.title : node.type === 'tmm.receive'
      ? (config.replyTo ? '等待关联回复' : config.filter || '等待新消息') : config.messageType === 'image' ? '图片' : config.text
    return truncate([chat, content].filter(Boolean).join(' · '), 50)
  }
  if (node.type === 'bash') return `$ ${truncate(config.command || '(command 为空)', 512)}`
  if (typeof config.question === 'string') return config.question || '(question 为空)'
  if (typeof config.definitionId === 'string') return `→ ${config.definitionId || '(未选择工作流)'}`
  const keys = Object.keys(config)
  if (keys.length === 0) return '尚未配置'
  return keys.slice(0, 2).join(', ')
}

export function uniqueNodeId(state, type) {
  const baseRaw = type === 'flow.loop'
    ? 'repeat'
    : type === 'flow.foreach'
      ? 'each'
      : type === 'flow.if'
        ? 'check'
        : type === 'bash'
          ? 'bash'
          : type.startsWith('trigger.')
    ? type.slice('trigger.'.length)
    : type.split('.').pop() || 'node'
  let base = baseRaw.replace(/[^A-Za-z0-9_-]/g, '') || 'node'
  if (!/^[A-Za-z_]/.test(base)) base = `n${base}`
  if (RESERVED_NODE_IDS.has(base)) base = `${base}-node`
  const existing = new Set((state.draft?.nodes || []).map((node) => node.id))
  if (!existing.has(base)) return base
  let index = 2
  while (existing.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

function uniqueEdgeId(state) {
  const existing = new Set((state.draft?.edges || []).map((edge) => edge.id))
  let index = 1
  while (existing.has(`edge-${index}`)) index += 1
  return `edge-${index}`
}

export function nodeById(state, id) {
  return state.draft?.nodes.find((node) => node.id === id) || null
}

export function otherTriggerEntry(state, fromId) {
  return state.draft.edges.find((edge) =>
    edge.from !== fromId && nodeById(state, edge.from)?.type.startsWith('trigger.'))?.to
}

export function validateNewEdge(state, fromId, to, fromPort) {
  const from = nodeById(state, fromId)
  if (!from || !to) return '节点不存在'
  if (fromId === to.id) return '不能连接到节点自身'
  if (to.type.startsWith('trigger.')) return '触发器节点没有输入端口'

  if (from.type.startsWith('trigger.')) {
    const entry = otherTriggerEntry(state, fromId)
    if (entry && entry !== to.id) {
      return '所有触发器的连线必须指向同一个第一个步骤节点'
    }
    // 入口由触发器的目标决定；循环/迭代入口本身会有 body 回边，
    // 所以这里不要求目标没有步骤入边，交给服务端做完整的可达性校验。
    return null
  }

  if (from.type === 'flow.if') {
    return fromPort === 'true' || fromPort === 'false' ? null : '请从「是」或「否」端口连线'
  }
  if (isLoopNodeType(from.type)) {
    return fromPort === 'body' || fromPort === 'done' ? null : '请从「循环体」或「完成」端口连线'
  }
  return fromPort === undefined ? null : '普通节点只有一个输出端口'
}

export function edgeFrom(state, fromId, fromPort) {
  return state.draft.edges.find((edge) => edge.from === fromId && edge.fromPort === fromPort)
}

export function connectOutput(state, fromId, toId, fromPort) {
  const previous = edgeFrom(state, fromId, fromPort)
  if (previous) {
    previous.to = toId
    return previous
  }
  const edge = { id: uniqueEdgeId(state), from: fromId, to: toId }
  if (fromPort !== undefined) edge.fromPort = fromPort
  state.draft.edges.push(edge)
  return edge
}
