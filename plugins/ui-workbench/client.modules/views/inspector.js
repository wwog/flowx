import { h } from '@flowx/client-modules/ui'
import { fieldMode } from '../model/values.js'
import { nodeWarnings } from '../model/diagnostics.js'
import { renderWarnings, reserveWarningSpace } from './node-card.js'
import { fitView } from '../canvas/viewport.js'
import {
  nodeDisplayDescription,
  nodeDisplayTitle,
  nodeMetaFor,
  selectedEdge,
  selectedNode,
  triggerMetaFor,
} from '../model/graph.js'
import { pretty } from '../shared/format.js'
import { renderNodeIcon } from '../ui/icons.js'
import { fieldElement } from './fields.js'
import { originBadge } from './origin.js'
import { renderPaletteSidebar } from './palette.js'
import { renderLatestRunContext } from './run-context.js'
import { syncTerminals } from './terminal.js'
import { renderNodeTools } from './world.js'
import { retryFields } from './retry.js'
import { restoreJsonErrors } from './field-errors.js'
import { nodeControls } from './node-controls.js'

function nodeHelp(state, node) {
  const trigger = triggerMetaFor(state, node.type)
  const meta = nodeMetaFor(state, node.type)
  const helpDescription = trigger
    ? node.description || trigger.description || ''
    : nodeDisplayDescription(state, node) || meta?.description || ''
  const helpText = trigger?.help || meta?.help || ''
  return h('div', { class: 'fx-help-popover', role: 'note', 'data-help-popover': '' },
    h('div', { class: 'fx-help-desc', text: helpDescription || '该节点暂无说明。' }),
    helpText && h('div', { class: 'fx-help-text', text: helpText }),
    h('div', { class: 'fx-help-text', text: '聚焦画板上的节点标题后，按方向键移动，按回车编辑。也可展开「连线与位置」移动或改接节点。' }))
}

export function toggleNodeHelp(state, button) {
  const node = selectedNode(state)
  if (!node) return
  const inspector = button.closest('.fx-inspector')
  const open = state.helpNodeId !== node.id
  state.helpNodeId = open ? node.id : null
  button.classList.toggle('active', open)
  button.setAttribute('aria-expanded', String(open))
  if (open) inspector.querySelector('[data-node-warnings]').after(nodeHelp(state, node))
  else inspector.querySelector('[data-help-popover]')?.remove()
}

function renderNodeInspector(state, node) {
  const meta = nodeMetaFor(state, node.type)
  const trigger = triggerMetaFor(state, node.type)
  const schema = trigger?.configSchema || meta?.inputSchema || null
  const properties = schema && typeof schema === 'object' && schema.properties ? schema.properties : null
  const required = new Set(schema && Array.isArray(schema.required) ? schema.required : [])
  const helpOpen = state.helpNodeId === node.id
  const fields = []
  const warnings = nodeWarnings(state, node)
  for (const [key, property] of Object.entries(properties || {})) {
    const mode = fieldMode(meta, node.config, key)
    if (mode === 'hidden' || property?.editor === 'hidden') continue
    fields.push(fieldElement(node, key, property || {}, mode === 'required' || required.has(key), node.config ? node.config[key] : undefined, state))
  }
  if (!properties) {
    fields.push(
      h(
        'label',
        { class: 'fx-field' },
        h('span', { class: 'fx-field-label', text: 'config（JSON）' }),
        h('textarea', {
          class: 'fx-textarea',
          'data-config-json': '',
          'aria-label': 'config（JSON）',
          text: pretty(node.config || {}),
        }),
        h('span', { class: 'fx-field-error', 'data-field-error': '' }),
      ),
    )
  }
  const panel = h(
    'div',
    { class: 'fx-side-scroll' },
    h(
      'div',
      { class: 'fx-inspector' },
      h(
        'div',
        { class: 'fx-inspector-head' },
        renderNodeIcon(node.type, 'fx-inspector-icon'),
        h(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          h(
            'div',
            { class: 'fx-inspector-title-row' },
            h('div', { class: 'fx-inspector-title', 'data-inspector-title': '', text: nodeDisplayTitle(state, node) }),
            h('button', {
              class: `fx-help-btn${helpOpen ? ' active' : ''}`,
              type: 'button',
              'data-action': 'toggle-help',
              'data-tooltip': '',
              'aria-label': '查看节点说明',
              'aria-expanded': helpOpen ? 'true' : 'false',
              text: '?',
            }),
          ),
          h('div', { class: 'fx-inspector-type', text: `${node.type} · ${node.id}` }),
          originBadge(state, node.type, 'fx-inspector-origin'),
        ),
        h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-panel-close', 'data-action': 'back', text: '关闭' }),
      ),
      h('div', { 'data-node-warnings': '' }, warnings.length ? renderWarnings(warnings) : null),
      helpOpen && nodeHelp(state, node),
      nodeControls(state, node),
      h(
        'div',
        { class: 'fx-fields' },
        h(
          'label',
          { class: 'fx-field' },
          h('span', { class: 'fx-field-label' }, '节点标题', h('span', { class: 'fx-field-req', 'aria-hidden': 'true', text: '*' })),
          h('input', {
            class: 'fx-input',
            type: 'text',
            value: node.title || nodeDisplayTitle(state, node),
            'data-node-title': '',
            required: true,
            'aria-label': '节点标题',
            placeholder: nodeDisplayTitle(state, node),
          }),
        ),
        fields,
        retryFields(state.retrySchema, node, meta),
      ),
      h('div', { 'data-node-run-context-slot': '' }, renderLatestRunContext(state, node)),
    ),
  )
  restoreJsonErrors(state.workflow, node.id, panel)
  return panel
}

function renderEdgeInspector(state, edge) {
  const from = state.draft?.nodes.find((node) => node.id === edge.from)
  const to = state.draft?.nodes.find((node) => node.id === edge.to)
  return h(
    'div',
    { class: 'fx-side-scroll' },
    h(
      'div',
      { class: 'fx-inspector' },
      h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm fx-back-btn', 'data-action': 'back', text: '关闭' }),
      h(
        'div',
        { class: 'fx-inspector-head' },
        h('div', { class: 'fx-inspector-icon', text: '⇢', style: { color: 'var(--fx-amber)', background: 'rgba(245,166,35,.14)' } }),
        h(
          'div',
          {},
          h('div', { class: 'fx-inspector-title', text: '连线' }),
          h('div', { class: 'fx-inspector-type', text: edge.id }),
        ),
      ),
      h(
        'dl',
        { class: 'fx-kv' },
        h('dt', { text: 'from' }),
        h('dd', { text: `${nodeDisplayTitle(state, from || { type: edge.from, title: edge.from })} (${edge.from})` }),
        edge.fromPort ? h('dt', { text: '端口' }) : null,
        edge.fromPort ? h('dd', { text: edge.fromPort }) : null,
        h('dt', { text: 'to' }),
        h('dd', { text: `${nodeDisplayTitle(state, to || { type: edge.to, title: edge.to })} (${edge.to})` }),
      ),
      h('div', { class: 'fx-inspector-note', text: '双击线段可删除。悬停连线后点击中点的「＋」可插入一步，拖到其他入口可改接。' }),
      h(
        'div',
        { class: 'fx-inspector-actions' },
        h('button', { class: 'fx-btn fx-btn-danger', 'data-action': 'delete-edge', text: '删除连线' }),
        h('button', { class: 'fx-btn', 'data-action': 'back', text: '完成' }),
      ),
    ),
  )
}

function renderSidebar(state) {
  if (state.loading || !state.workflow || !state.draft) return null
  const node = selectedNode(state)
  if (node) return renderNodeInspector(state, node)
  const edge = selectedEdge(state)
  if (edge) return renderEdgeInspector(state, edge)
  return state.paletteOpen ? renderPaletteSidebar(state) : null
}

export function renderEditorPanel(state) {
  const content = renderSidebar(state)
  if (!content) return null
  return h('aside', {
    class: 'fx-sidebar fx-editor-panel' + (selectedEdge(state) ? ' fx-edge-panel' : ''),
    'data-panel-key': JSON.stringify([state.workflow.id, state.selectedNodeId, state.selectedEdgeId]),
  },
    h('div', { 'data-sidebar': '', class: 'fx-sidebar-inner' }, content))
}

export function renderSidebarOnly(app) {
  const { state } = app
  const main = app.rootEl?.querySelector('.fx-main')
  if (!main || state.history.open) return
  main.querySelector('.fx-node-tools')?.replaceWith(renderNodeTools(state))
  const previous = main.querySelector('.fx-editor-panel')
  const scroll = previous?.querySelector('.fx-side-scroll')?.scrollTop
  const active = previous?.ownerDocument.activeElement
  const key = previous?.contains(active) && active?.dataset.configKey
  const panel = renderEditorPanel(state)
  const samePanel = panel && panel.dataset.panelKey === previous?.dataset.panelKey
  if (samePanel) reserveWarningSpace(state, previous.querySelector('[data-node-warnings]'),
    panel.querySelector('[data-node-warnings]:empty'))
  previous?.remove()
  if (panel) {
    main.appendChild(panel)
    if (samePanel) {
      if (scroll) panel.querySelector('.fx-side-scroll').scrollTop = scroll
      if (key) [...panel.querySelectorAll('[data-config-key]')].find(el => el.dataset.configKey === key)
        ?.focus({ preventScroll: true })
    }
  } else if (state.fitOnPanelClose) {
    state.fitOnPanelClose = false
    fitView(app)
  }
  if (app.terminal) syncTerminals(app)
}
