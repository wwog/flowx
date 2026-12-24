import { h } from '@flowx/client-modules/ui'

// All glyphs share a 24-unit grid. The solid accent stays visible at canvas scale.
const NODE_ICONS = {
  'trigger.manual': {
    color: 'var(--fx-amber)',
    line: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z',
    accent: 'M9.5 8.6Q9.5 7.6 10.4 8.1L16 11.5Q16.8 12 16 12.5L10.4 15.9Q9.5 16.4 9.5 15.4Z',
  },
  'trigger.schedule': {
    color: 'var(--fx-amber)',
    line: 'M12 21a8 8 0 1 1 0-16 8 8 0 0 1 0 16ZM3 6l3-3m12 0 3 3M12 9v4l3 1.8',
    accent: 'M12 14.6a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2',
  },
  'human.confirm': {
    color: 'var(--fx-red)',
    line: 'M9 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8ZM2.5 20v-1a5 5 0 0 1 5-5h3',
    accent: 'M12.1 17.2l1.7-1.7 2.6 2.6 4.9-5 1.7 1.7-6.6 6.7Z',
  },
  'workflow.call': {
    color: 'var(--fx-purple)',
    line: 'M11 12H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h5a3 3 0 0 1 3 3v2M10 12h8a3 3 0 0 1 3 3v3a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3v-6',
    accent: 'M6.8 5.4v4.2l3.8-2.1ZM14 14.2v4.6l4-2.3Z',
  },
  'flow.if': {
    color: 'var(--fx-amber)',
    line: 'M3 12h3q3 0 5-3l1-1.5Q13.7 5 16 5h5m-3-3 3 3-3 3M8 12q1.5.3 3 3l1 1.5Q13.7 19 16 19h5m-3-3 3 3-3 3',
    accent: 'M4 14.2a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4',
  },
  'flow.foreach': {
    color: 'var(--fx-edge-positive)',
    line: 'M9 5h10M9 12h5M9 19h5M18 9l3 3-3 3',
    accent: 'M2.5 3h4v4h-4ZM2.5 10h4v4h-4ZM2.5 17h4v4h-4Z',
  },
  'flow.loop': {
    color: 'var(--fx-blue)',
    line: 'M3 12v-1a5 5 0 0 1 5-5h12m-3.5-3.5L20 6l-3.5 3.5M21 12v1a5 5 0 0 1-5 5H4m3.5 3.5L4 18l3.5-3.5',
    accent: 'M12 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4',
  },
  js: {
    color: 'var(--fx-amber)',
    line: 'M7 6l-5 6 5 6M17 6l5 6-5 6',
    accent: 'M13.3 3h2.1l-4.7 18H8.6Z',
  },
  bash: {
    color: 'light-dark(#41751f, #a9dc84)',
    line: 'M5.5 4h13a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM7 9l3 3-3 3',
    accent: 'M12 14h5v2h-5Z',
  },
}
const PLUGIN_ICON = {
  color: 'var(--fx-label)',
  line: 'M12 2.5 20.5 7v10L12 21.5 3.5 17V7ZM3.5 7 12 11.5 20.5 7M12 11.5v10',
  accent: 'M12 2.5 20.5 7 12 11.5 3.5 7Z',
}

export function renderNodeIcon(type, className) {
  const { color, line, accent } = Object.hasOwn(NODE_ICONS, type) ? NODE_ICONS[type] : PLUGIN_ICON
  return h('div', {
    class: className,
    style: {
      color,
      background: 'color-mix(in srgb, currentColor 10%, transparent)',
      boxShadow: 'inset 0 0 0 1px color-mix(in srgb, currentColor 16%, transparent)',
    },
    'aria-hidden': 'true',
  }, h(
    'svg',
    {
      width: '64%', height: '64%', viewBox: '0 0 24 24', fill: 'none',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none',
    },
    h('path', { d: line, stroke: 'currentColor', 'stroke-width': 1.9 }),
    h('path', { d: accent, fill: 'currentColor' }),
  ))
}

const ACTION_ICONS = {
  copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
  save: 'M4 3h12l5 5v13H3V3h1ZM8 3v6h8V3M7 21v-8h10v8',
  clone: 'M9 9h12v12H9zM15 6V3H3v12h3M12 15h6m-3-3v6',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  edit: 'M4 16 16.5 3.5a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14.5 5.5l4 4',
  plus: 'M5 12h14M12 5v14',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  fit: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5',
  view: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  play: 'M6 4v16l14-8Z',
  up: 'M6 15l6-6 6 6',
  check: 'M5 12l5 5L19 7',
  pause: 'M8 5v14M16 5v14',
  history: 'M3 5v5h5M3.4 10a9 9 0 1 1 1 6M12 7v5l3 2',
  close: 'M6 6l12 12M18 6 6 18',
  graph: 'M3 3h7v6H3zM14 15h7v6h-7zM6.5 9v6a3 3 0 0 0 3 3H14',
  warning: 'M10.3 4.1a2 2 0 0 1 3.4 0l8 14A2 2 0 0 1 20 21H4a2 2 0 0 1-1.7-2.9zM12 9v4.5M12 17v.1',
  next: 'M9 6l6 6-6 6',
  prev: 'M15 6l-6 6 6 6',
  back: 'M20 12H4m7-7-7 7 7 7',
}

export function icon(name, size = 16) {
  return h('svg', {
    width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true',
    fill: name === 'play' ? 'currentColor' : 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'pointer-events': 'none',
  }, h('path', { d: ACTION_ICONS[name] }))
}
