import { t } from '../locale.js'
import { h } from '@flowx/client-modules/ui'
import { renderToast } from '../ui/toast.js'
import { icon } from '../ui/icons.js'
import { renderWorld, renderZoomBar } from './world.js'

export function renderCanvasArea(state) {
  const workflow = state.workflow
  const draft = state.draft
  const canvasChildren = [h('div', { class: 'fx-grid' })]
  if (state.loading) {
    canvasChildren.push(
      h('div', { class: 'fx-empty-canvas' }, h('div', { class: 'fx-empty-title', text: t('加载工作流…') })),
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
          text: t('重新加载'),
        })),
      ),
    )
  } else if (!workflow) {
    canvasChildren.push(
      h(
        'div',
        { class: 'fx-empty-canvas' },
        h('div', { class: 'fx-empty-icon' }, icon('graph', 30)),
        h('div', { class: 'fx-empty-title', text: t('还没有工作流') }),
        h('div', { class: 'fx-empty-text', text: t('点击左侧「添加工作流」新建画布，或点「导入」打开工作流文件。') }),
      ),
    )
  } else {
    canvasChildren.push(renderWorld(state, draft))
  }

  const canvas = h('div', { class: 'fx-canvas', 'data-canvas': '' }, canvasChildren)
  const overlays = []
  overlays.push(h('span', { class: 'fx-move-status', role: 'status' }))
  if (draft) overlays.push(renderZoomBar(state))
  overlays.push(renderToast(state))

  const wrap = h('section', { class: 'fx-canvas-wrap' }, canvas, overlays)
  return wrap
}
