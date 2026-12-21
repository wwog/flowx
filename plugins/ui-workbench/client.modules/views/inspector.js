import { fitView } from '../canvas/viewport.js'
import {
  nodeDisplayDescription,
  nodeDisplayTitle,
  nodeMetaFor,
  selectedEdge,
  selectedNode,
  triggerMetaFor,
} from '../model/graph.js'
import { pretty, shortRev } from '../shared/format.js'
import { h } from '../ui/dom.js'
import { renderNodeIcon } from '../ui/icons.js'
import { fieldElement } from './fields.js'
import { originBadge } from './origin.js'
import { renderPaletteSidebar } from './palette.js'
import { renderLatestRunContext } from './run-context.js'

function renderNodeInspector(state, node) {
  const meta = nodeMetaFor(state, node.type)
  const trigger = triggerMetaFor(state, node.type)
  const schema = trigger?.configSchema || meta?.inputSchema || null
  const properties = schema && typeof schema === 'object' && schema.properties ? schema.properties : null
  const required = new Set(schema && Array.isArray(schema.required) ? schema.required : [])
  const helpOpen = state.helpNodeId === node.id
  const helpDescription = trigger
    ? node.description || trigger.description || ''
    : nodeDisplayDescription(state, node) || meta?.description || ''
  const helpText = trigger?.help || meta?.help || ''
  const fields = []
  for (const [key, property] of Object.entries(properties || {})) {
    fields.push(fieldElement(node, key, property || {}, required.has(key), node.config ? node.config[key] : undefined))
  }
  if (!properties) {
    fields.push(
      h(
        'div',
        { class: 'fx-field' },
        h('div', { class: 'fx-field-label' }, h('span', { text: 'config（JSON）' })),
        h('textarea', {
          class: 'fx-textarea',
          'data-config-json': '',
          text: pretty(node.config || {}),
        }),
        h('div', { class: 'fx-field-error', 'data-field-error': '' }),
      ),
    )
  }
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
              title: '查看节点说明',
              'aria-label': '查看节点说明',
              'aria-expanded': helpOpen ? 'true' : 'false',
              text: '?',
            }),
          ),
          h('div', { class: 'fx-inspector-type', text: `${node.type} · ${node.id}` }),
          originBadge(state, node.type, 'fx-inspector-origin'),
        ),
      ),
      helpOpen
        ? h(
            'div',
            { class: 'fx-help-popover', role: 'note', 'data-help-popover': '' },
            h('div', { class: 'fx-help-desc', text: helpDescription || '该节点暂无说明。' }),
            helpText ? h('div', { class: 'fx-help-text', text: helpText }) : null,
          )
        : null,
      h(
        'div',
        { class: 'fx-fields' },
        h(
          'div',
          { class: 'fx-field' },
          h('div', { class: 'fx-field-label' }, h('span', { text: '节点标题' }), h('span', { class: 'fx-field-req', text: '*' })),
          h('input', {
            class: 'fx-input',
            type: 'text',
            value: node.title || nodeDisplayTitle(state, node),
            'data-node-title': '',
            placeholder: nodeDisplayTitle(state, node),
          }),
        ),
        fields,
      ),
      h('div', { 'data-node-run-context-slot': '' }, renderLatestRunContext(state, node)),
      h(
        'div',
        { class: 'fx-inspector-actions' },
        h('button', {
          class: 'fx-btn fx-btn-danger',
          'data-action': 'delete-node',
          'data-node': node.id,
          text: '删除节点',
        }),
        h('button', { class: 'fx-btn', 'data-action': 'back', text: '完成' }),
      ),
    ),
  )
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
        h('div', { class: 'fx-inspector-icon', text: '⇢', style: { color: '#f3bd61', background: 'rgba(245,166,35,.14)' } }),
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
  if (state.loading) {
    return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-palette-empty', text: '加载中…' }))
  }
  if (!state.workflow) {
    return h('div', { class: 'fx-side-scroll' }, h('div', { class: 'fx-palette-empty', text: '选择一个工作流。' }))
  }
  if (!state.draft) {
    return [
      h(
        'div',
        { class: 'fx-side-head' },
        h('div', { class: 'fx-side-title-row' }, h('h2', { class: 'fx-side-title', text: 'TS 脚本工作流' })),
        h('div', { class: 'fx-side-hint', text: '这个工作流没有 graph 定义，不能在这里编辑节点。你可以点顶栏「手动运行」直接执行（跳过触发器），或用 IDE 修改 workflows/*.ts 后重启 host。' }),
      ),
      h(
        'div',
        { class: 'fx-side-scroll' },
        h('div', { class: 'fx-inspector-note', text: state.workflow.description || '暂无描述。' }),
        h(
          'dl',
          { class: 'fx-kv', style: { marginTop: '14px' } },
          h('dt', { text: 'id' }),
          h('dd', { text: state.workflow.id }),
          h('dt', { text: 'revision' }),
          h('dd', { text: shortRev(state.workflow.revision) }),
          h('dt', { text: '触发器' }),
          h('dd', { text: (state.workflow.triggers || []).map((trigger) => trigger.type).join(', ') || '无' }),
        ),
      ),
    ]
  }
  const node = selectedNode(state)
  if (node) return renderNodeInspector(state, node)
  const edge = selectedEdge(state)
  if (edge) return renderEdgeInspector(state, edge)
  return renderPaletteSidebar(state)
}

export function renderEditorPanel(state) {
  if (state.draft && !state.paletteOpen && !selectedNode(state) && !selectedEdge(state)) return null
  return h('aside', { class: 'fx-sidebar fx-editor-panel' },
    h('div', { 'data-sidebar': '', class: 'fx-sidebar-inner' }, renderSidebar(state)))
}

export function renderSidebarOnly(app) {
  const { state } = app
  const main = app.rootEl?.querySelector('.fx-main')
  if (!main || state.history.open) return
  main.querySelector('.fx-editor-panel')?.remove()
  const panel = renderEditorPanel(state)
  if (panel) main.appendChild(panel)
  else if (state.fitOnPanelClose) {
    state.fitOnPanelClose = false
    fitView(app)
  }
}
