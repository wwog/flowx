import { h } from '@flowx/client-modules/ui'

const paths = {
  market: 'M4 10v11h16V10M3 10l2-7h14l2 7M3 10a3 3 0 0 0 6 0m0 0a3 3 0 0 0 6 0m0 0a3 3 0 0 0 6 0M9 10l1-7m5 7-1-7M10 21v-5h4v5',
  add: 'M12 4v16M4 12h16',
  refresh: 'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  folder: 'M3 7V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17v-6m-3 3 3-3 3 3',
  git: 'M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 1 0 0-6Zm3 3c5 0 9-3 9-9m0 0a3 3 0 1 0 0-6 3 3 0 1 0 0 6Z',
  box: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  system: 'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',
}

export function icon(name, size = 16) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    h('path', {
      d: paths[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }))
}
