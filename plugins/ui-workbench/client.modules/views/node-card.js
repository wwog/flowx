import { h } from '@flowx/client-modules/ui'
import { messageField, sameValue } from '../model/values.js'
import { drawEdges, edgeColor } from '../canvas/edges.js'
import {
  activeGraph,
  configSummary,
  isLoopNodeType,
  nodeCardWidth,
  nodeDisplayDescription,
  nodeDisplayTitle,
  nodeMetaFor,
  triggerMetaFor,
} from '../model/graph.js'
import { historyNodeInfo, historyStepOutcomeText, summarizeValue } from '../model/history.js'
import { EFFECT_LABELS, formatDuration, historyStateLabel } from '../shared/format.js'
import { renderNodeIcon } from '../ui/icons.js'
import { originBadge } from './origin.js'
import { renderTerminal } from './terminal.js'

export function nodeWarnings(state, node) {
  const meta = nodeMetaFor(state, node.type)
  const schema = triggerMetaFor(state, node.type)?.configSchema || meta?.inputSchema
  const warnings = []
  const missingKeys = new Set()
  if (typeof node.title === 'string' && !node.title.trim()) warnings.push({ message: '请填写「节点标题」' })
  const required = new Set(schema?.required || [])
  for (const key of Object.keys(schema?.properties || {})) {
    if (messageField(node, key) === 'required') required.add(key)
  }
  for (const key of required) {
    const value = node.config?.[key]
    if (value == null || (Array.isArray(value) && !value.length && messageField(node, key) === 'required') || (typeof value === 'string' && !value.trim())) {
      warnings.push({ message: `请填写「${schema.properties?.[key]?.title || key}」` })
      missingKeys.add(key)
    }
  }
  if (!node.type.startsWith('trigger.') && !meta) {
    const message = state.disabledNodes.has(node.type) ? '缺少运行插件，请启用' : '缺少运行插件'
    warnings.push({ message, className: 'fx-missing-plugin' })
    return warnings
  }
  // A saved diagnostic is stale as soon as its config changes, even during a pending PUT.
  for (const issue of state.workflow?.check?.issues || []) {
    if (issue.nodeId !== node.id || issue.kind === 'plugin' || missingKeys.has(issue.field)) continue
    const saved = state.workflow.graph.nodes.find(n => n.id === node.id)
    if (saved?.type === node.type && sameValue(saved.config, node.config)) {
      warnings.push({ message: issue.message, className: 'fx-local-issue' })
    }
  }
  return warnings
}

function updateNodeErrors(state, card, node) {
  const warnings = nodeWarnings(state, node)
  const invalid = warnings.length > 0
  card.classList.toggle('invalid', invalid)
  const summary = card.querySelector('.fx-node-config')
  summary.hidden = invalid
  card.querySelector('.fx-node-errors')?.remove()
  if (!invalid) return
  const errors = h('div', { class: 'fx-node-errors', role: 'alert' })
  for (const { message, className } of warnings) {
    errors.appendChild(h('div', { class: className },
      h('svg', { width: 15, height: 15, viewBox: '0 0 20 20', 'aria-hidden': 'true' },
        h('path', { d: 'M10 18a8 8 0 1 1 0-16 8 8 0 1 1 0 16ZM10 6v4.5M10 14v.1',
          stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', fill: 'none' })),
      message,
    ))
  }
  summary.after(errors)
}

function nodeHeading(state, node, history) {
  const isTrigger = node.type.startsWith('trigger.')
  const effect = isTrigger ? '触发器' : EFFECT_LABELS[nodeMetaFor(state, node.type)?.effect]
  const description = !history && nodeDisplayDescription(state, node)
  return [
    h('div', { class: 'fx-node-head' },
      renderNodeIcon(node.type, 'fx-node-icon'),
      h('div', { class: 'fx-node-heading' },
        h('div', { class: 'fx-node-title', text: nodeDisplayTitle(state, node) }),
        h('div', { class: 'fx-node-type', text: node.type })),
      effect && h('span', { class: `fx-node-tag${isTrigger ? ' trigger' : ''}`, text: effect })),
    originBadge(state, node.type, 'fx-node-origin'),
    description && h('div', { class: 'fx-node-desc', text: description }),
  ].filter(Boolean)
}

export function renderNodeCard(state, node, options = {}) {
  const historyMode = options.history === true
  const historyInfo = historyMode ? options.historyInfo || historyNodeInfo(state, node) : null
  const isTrigger = node.type.startsWith('trigger.')
  const outputPorts =
    node.type === 'flow.if'
      ? [
          { port: 'out:true', edgePort: 'true', label: '是', title: '条件为真 (true) 时走这里' },
          { port: 'out:false', edgePort: 'false', label: '否', title: '条件为假 (false) 时走这里' },
        ]
      : isLoopNodeType(node.type)
        ? [
            { port: 'out:body', edgePort: 'body', label: '循环体', title: '每次迭代执行的 body 分支' },
            { port: 'out:done', edgePort: 'done', label: '完成', title: '循环结束后的 done 分支' },
          ]
        : [{ port: 'out', edgePort: undefined, label: '', title: '拖到目标节点左侧的输入端口' }]
  const isControl = node.type === 'flow.if' || isLoopNodeType(node.type)
  const selectedId = historyMode ? state.history.selectedNodeId : state.selectedNodeId
  const cardClasses = [
    'fx-node',
    isTrigger ? 'trigger-node' : '',
    node.type === 'bash' ? 'bash-node' : '',
    isControl ? 'control-node' : '',
    node.id === selectedId ? 'selected' : '',
    historyMode ? 'fx-history-node' : '',
    historyMode ? `fx-hstate-${historyInfo.state}` : '',
    historyMode && historyInfo.current ? 'current' : '',
  ].filter(Boolean).join(' ')
  const card = h(
    'div',
    {
      class: cardClasses,
      'data-node-id': node.id,
      ...(historyMode ? { 'data-action': 'history-select-node', 'data-history-node': '' } : {}),
      style: {
        left: `${node.position?.x ?? 120}px`, top: `${node.position?.y ?? 220}px`,
        width: `${nodeCardWidth(node.type)}px`,
      },
    },
    nodeHeading(state, node, historyMode),
    historyMode ? null : h('div', { class: 'fx-node-config', text: configSummary(node) }),
  )
  if (historyMode) {
    card.appendChild(
      h(
        'div',
        { class: 'fx-history-node-foot' },
        h('span', {
          class: `fx-history-node-state fx-hstate-${historyInfo.state}`,
          text: historyStateLabel(historyInfo),
        }),
        h('span', {
          class: 'fx-history-node-meta',
          text:
            !historyInfo.isTrigger &&
            !historyInfo.isLoop &&
            historyInfo.latest?.durationMs != null
              ? formatDuration(historyInfo.latest.durationMs)
              : '',
        }),
      ),
    )
    if (node.type === 'bash' && historyInfo.latest) {
      const current = !state.history.live && state.history.steps[state.history.currentStepIndex]
      card.appendChild(renderTerminal(current?.graphNodeId === node.id ? current : historyInfo.latest, state.history.run))
    } else if (!historyInfo.isTrigger && !historyInfo.isLoop && historyInfo.latest) {
      const step = historyInfo.latest
      const outcomeLabel = { failed: '错误', interrupted: '中断', waiting: '等待', retry_wait: '重试' }[step.status] || '输出'
      const outcomeText = historyStepOutcomeText(step) || '—'
      card.appendChild(
        h(
          'div',
          { class: 'fx-history-node-io' },
          h(
            'div',
            { class: 'fx-history-io-row' },
            h('span', { class: 'fx-history-io-key', text: '输入' }),
            h('span', {
              class: 'fx-history-io-val',
              text: summarizeValue(step.input, 76) || '—',
              title: summarizeValue(step.input, 400),
            }),
          ),
          h(
            'div',
            { class: 'fx-history-io-row' },
            h('span', { class: 'fx-history-io-key', text: outcomeLabel }),
            h('span', {
              class: 'fx-history-io-val',
              text: outcomeText,
              title: summarizeValue(step.status === 'failed' ? step.error : step.output, 400),
            }),
          ),
        ),
      )
    }
  }
  if (!historyMode) updateNodeErrors(state, card, node)
  const edges = activeGraph(state)?.edges || []
  if (!isTrigger) {
    const incoming = edges.filter((edge) => edge.to === node.id)
    const colors = new Set(incoming.map((edge) => edgeColor(edge.fromPort)))
    card.appendChild(h('div', {
      class: `fx-port in${incoming.length ? ' connected' : ''}`,
      'data-port': 'in', title: '输入端口',
      style: { color: colors.size === 1 ? [...colors][0] : edgeColor() },
    }))
  }
  outputPorts.forEach((output, index) => {
    const connected = edges.some((edge) =>
      edge.from === node.id && edge.fromPort === output.edgePort)
    const top = outputPorts.length > 1 ? (index === 0 ? '36%' : '68%') : '50%'
    card.appendChild(
      h('div', {
        class: `fx-port out${connected ? ' connected' : ''}`,
        'data-port': output.port,
        title: output.title,
        style: { top, color: edgeColor(output.edgePort) },
      }),
    )
    if (!historyMode && !connected) {
      const title = `${nodeDisplayTitle(state, node)} · ${output.label || '出口'} · 添加下一步`
      card.appendChild(h('button', {
        class: 'fx-next-step', type: 'button',
        'data-action': 'next-step', 'data-from-port': output.edgePort,
        'aria-label': title, title, text: '＋', style: { top },
      }))
    }
    if (output.label) {
      card.appendChild(
        h('span', {
          class: 'fx-port-label',
          text: output.label,
          style: { top, color: edgeColor(output.edgePort) },
        }),
      )
    }
  })
  return card
}

export function refreshNodeCard(app, nodeId) {
  const { state } = app
  const node = state.draft?.nodes.find((item) => item.id === nodeId)
  if (!node || !app.rootEl) return
  const el = [...app.rootEl.querySelectorAll('.fx-node')].find((item) => item.dataset.nodeId === nodeId)
  if (!el) return
  const title = el.querySelector('.fx-node-title')
  if (title) title.textContent = nodeDisplayTitle(state, node)
  const desc = el.querySelector('.fx-node-desc')
  if (desc) desc.textContent = nodeDisplayDescription(state, node)
  const config = el.querySelector('.fx-node-config')
  if (config) {
    el.querySelector('.fx-terminal')?.remove()
    config.textContent = configSummary(node)
    updateNodeErrors(state, el, node)
    drawEdges(app)
  }
}

// Keep the card and its ports mounted during drag, and leave inspector inputs alone.
export function refreshCatalogCards(app, { checksOnly = false } = {}) {
  const { state } = app
  if (state.history.open || !state.draft) return
  const nodes = new Map(state.draft.nodes.map(node => [node.id, node]))
  for (const card of app.rootEl.querySelectorAll('.fx-node')) {
    const node = nodes.get(card.dataset.nodeId)
    if (!node) continue
    if (!checksOnly && !node.type.startsWith('trigger.')) {
      card.querySelector('.fx-node-origin')?.remove()
      card.querySelector('.fx-node-desc')?.remove()
      card.querySelector('.fx-node-head').replaceWith(...nodeHeading(state, node, false))
    }
    updateNodeErrors(state, card, node)
  }
  drawEdges(app)
}
