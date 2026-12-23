import { h } from '@flowx/client-modules/ui'
import { originFor } from '../model/graph.js'

export function originBadge(state, type, className = '') {
  const { builtin, plugin } = originFor(state, type)
  if (!builtin && !plugin) return null
  return h(
    'span',
    { class: `fx-origin${className ? ` ${className}` : ''}` },
    h('span', {
      class: `fx-origin-kind${builtin ? ' builtin' : ' plugin'}`,
      text: builtin ? '[built-in]' : '[plugin]',
    }),
    plugin ? h('span', { class: 'fx-origin-plugin', text: plugin }) : null,
  )
}
