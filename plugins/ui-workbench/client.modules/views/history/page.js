import { h } from '@flowx/client-modules/ui'
import { renderHistoryCanvasArea, renderHistoryTopbar } from './canvas.js'
import { renderHistorySidebar } from './inspector.js'

export function renderHistoryPage(state) {
  return [
    renderHistoryTopbar(state),
    h(
      'div',
      { class: 'fx-main' },
      renderHistoryCanvasArea(state),
      h(
        'aside',
        { class: 'fx-sidebar fx-history-sidebar' },
        h(
          'div',
          {
            'data-sidebar': '',
            class: 'fx-sidebar-inner',
            style: { display: 'flex', flexDirection: 'column', minHeight: '0', height: '100%' },
          },
          renderHistorySidebar(state),
        ),
      ),
    ),
  ]
}
