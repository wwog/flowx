import { t } from '../locale.js'
import { truncate } from '../shared/format.js'
import { scheduleSummary } from './schedule.js'

const RESERVED_NODE_IDS = new Set(['input', 'prev', 'loop', 'prototype', ...Object.getOwnPropertyNames(Object.prototype)])
const controlIds = new Map([['flow.loop', 'repeat'], ['flow.foreach', 'each'], ['flow.if', 'check']])

export function isLoopNodeType(type) {
  return type === 'flow.loop' || type === 'flow.foreach'
}

export function nodeOutputs(type) {
  return type === 'flow.if'
    ? [
        { port: 'out:true', edgePort: 'true', label: t('是'), title: t('条件为真 (true) 时走这里') },
        { port: 'out:false', edgePort: 'false', label: t('否'), title: t('条件为假 (false) 时走这里') },
      ]
    : isLoopNodeType(type)
      ? [
          { port: 'out:body', edgePort: 'body', label: t('循环体'), title: t('每次迭代执行的 body 分支') },
          { port: 'out:done', edgePort: 'done', label: t('完成'), title: t('循环结束后的 done 分支') },
        ]
      : [{ port: 'out', edgePort: undefined, label: '', title: t('拖到目标节点左侧的输入端口') }]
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
  return state.nodeMeta?.find((node) => node.name === type) || state.unavailableNodes?.get(type) || null
}

export function triggerMetaFor(state, type) {
  return state.triggerMeta?.find((trigger) => trigger.type === type) || null
}

export function originFor(state, type) {
  const meta = nodeMetaFor(state, type) || triggerMetaFor(state, type)
  return {
    builtin: meta?.builtin === true,
    plugin: meta?.plugin || state.disabledNodes?.get(type) || '',
  }
}

export function nodeDisplayTitle(state, node) {
  const meta = nodeMetaFor(state, node.type) || triggerMetaFor(state, node.type)
  return node.title && node.title !== meta?.original?.title ? node.title : meta?.title || node.type
}

export function nodeDisplayDescription(state, node) {
  const meta = nodeMetaFor(state, node.type) || triggerMetaFor(state, node.type)
  return node.description && node.description !== meta?.original?.description ? node.description : meta?.description || ''
}

export function nodeView(state, type) {
  if (!state?.nodeView) return
  const owner = nodeMetaFor(state, type)?.plugin
  if (owner) return state.nodeView(owner)
}

export function configSummary(node, state) {
  const summary = nodeView(state, node.type)?.summary?.(node)
  if (typeof summary === 'string') return truncate(summary, 50)
  const config = node.config || {}
  if (node.type.startsWith('trigger.')) {
    if (typeof config.cron === 'string' && config.cron) {
      return node.type === 'trigger.schedule' ? scheduleSummary(config.cron) : `cron  ${config.cron}`
    }
    if (node.type === 'trigger.manual') return t('点击「触发」时跳过此入口')
    return node.type.replace('trigger.', '')
  }
  if (node.type === 'flow.if') {
    const operator = typeof config.operator === 'string' ? config.operator : 'truthy'
    if (operator === 'truthy' || operator === 'falsy') return `${operator} ${String(config.left ?? '')}`.trim()
    return `${String(config.left ?? '')} ${operator} ${String(config.right ?? '')}`.trim()
  }
  if (node.type === 'flow.foreach') {
    const items = typeof config.items === 'string' ? config.items : JSON.stringify(config.items)
    return t('遍历 items  {items}', { items: truncate(items ?? '', 44) })
  }
  if (node.type === 'flow.loop') {
    return t('循环 {count} 次', { count: String(config.count ?? 1) })
  }
  if (node.type === 'workflow.disableTriggers') return t('无需配置 · 本次运行继续')
  if (node.type === 'agent.call') {
    const label = key => node.fieldLabels?.[key]?.value === config[key] && node.fieldLabels?.[key]?.label
    const mode = label('mode') || config.mode || (config.provider && config.provider !== 'codex' ? t('默认权限') : t('帮我批准'))
    const route = config.approvalChat && (label('approvalChat') || t('同步到私聊'))
    return truncate([mode, route].filter(Boolean).join(' · '), 50)
  }
  if (node.type === 'weixin.receive') {
    const kind = { text: t('文字'), image: t('图片') }[config.messageType] || t('新消息')
    return truncate(t('等待') + kind + (config.filter ? ' · ' + config.filter : ''), 50)
  }
  if (node.type === 'weixin.send') {
    const chat = node.fieldLabels?.chatId?.label !== config.chatId && node.fieldLabels?.chatId?.label
    const content = config.messageType === 'image' ? t('图片') : config.text
    return truncate([chat, content].filter(Boolean).join(' · '), 50)
  }
  if (node.type === 'bash') return `$ ${truncate(config.command || t('(command 为空)'), 512)}`
  if (typeof config.question === 'string') return config.question || t('(question 为空)')
  if (typeof config.definitionId === 'string') return `→ ${config.definitionId || t('(未选择工作流)')}`
  const keys = Object.keys(config)
  if (keys.length === 0) return t('尚未配置')
  return keys.slice(0, 2).join(', ')
}

export function uniqueNodeId(state, type) {
  const baseRaw = controlIds.get(type) ?? (type.startsWith('trigger.') ? type.slice('trigger.'.length) : type.split('.').pop())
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
  if (!from || !to) return t('节点不存在')
  if (fromId === to.id) return t('不能连接到节点自身')
  if (to.type.startsWith('trigger.')) return t('触发器节点没有输入端口')

  if (from.type.startsWith('trigger.')) {
    if (fromPort !== undefined) return t('触发器只有一个输出端口')
    const entry = otherTriggerEntry(state, fromId)
    if (entry && entry !== to.id) {
      return t('所有触发器的连线必须指向同一个第一个步骤节点')
    }
    // 入口由触发器的目标决定；循环/迭代入口本身会有 body 回边，
    // 所以这里不要求目标没有步骤入边，交给服务端做完整的可达性校验。
    return null
  }

  if (from.type === 'flow.if') {
    return fromPort === 'true' || fromPort === 'false' ? null : t('请从「是」或「否」端口连线')
  }
  if (isLoopNodeType(from.type)) {
    return fromPort === 'body' || fromPort === 'done' ? null : t('请从「循环体」或「完成」端口连线')
  }
  return fromPort === undefined ? null : t('普通节点只有一个输出端口')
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
