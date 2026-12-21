import { h } from '../ui/dom.js'
import { renderToast } from '../ui/toast.js'
import { renderRunPanel } from './run-panel.js'
import { renderWorld, renderZoomBar } from './world.js'

export function renderCanvasArea(state) {
  const workflow = state.workflow
  const draft = state.draft
  const canvasChildren = [h('div', { class: 'fx-grid' })]
  if (state.loading) {
    canvasChildren.push(
      h('div', { class: 'fx-empty-canvas' }, h('div', { class: 'fx-empty-title', text: '加载工作流…' })),
    )
  } else if (state.error) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-error-banner' },
        state.error,
        h('div', { style: { marginTop: '8px' } }, h('button', {
          class: 'fx-btn fx-btn-sm',
          'data-action': 'reload',
          text: '重新加载',
        })),
      ),
    )
  } else if (!workflow) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon', text: '◇' }),
        h('div', { class: 'fx-empty-title', text: '还没有工作流' }),
        h('div', { class: 'fx-empty-text', text: '点击顶栏「新建」创建一个画布工作流。' }),
      ),
    )
  } else if (!workflow.graph) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon', text: '⌘' }),
        h('div', { class: 'fx-empty-title', text: 'TS 脚本工作流（无画布定义）' }),
        h('div', {
          class: 'fx-empty-text',
          text: `${workflow.title} 由 TypeScript 脚本定义，没有可编辑的节点图。仍可点右上角「手动运行」直接执行（会跳过它的触发器）；要可视化编排，请选择带画布的工作流。`,
        }),
      ),
    )
  } else {
    canvasChildren.push(renderWorld(state, draft))
  }

  const canvas = h('div', { class: 'fx-canvas', 'data-canvas': '' }, canvasChildren)
  const overlays = []
  if (draft) {
    overlays.push(
      renderZoomBar(state),
      h(
        'div',
        { class: 'fx-fab' },
        h('button', { class: 'fx-btn fx-btn-ghost fx-btn-sm', 'data-action': 'fit', text: '适应画布' }),
        h('button', { class: 'fx-btn-add', 'data-action': 'add-node-focus', text: '＋ 添加节点' }),
      ),
    )
  }
  overlays.push(renderToast(state))
  overlays.push(h('div', { 'data-run-slot': '' }, renderRunPanel(state)))

  const wrap = h('section', { class: 'fx-canvas-wrap' }, canvas, overlays)
  return wrap
}
