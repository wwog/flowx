import { t } from './locale.js'
import { themePalette } from '@flowx/client-modules/ui'
import { createElement as h } from 'react'

export const promptLabels = {
  get approval() { return t('待审批') },
  get input() { return t('需要用户输入') },
}
export const promptKind = waiting => waiting === 'asyncInput' ? 'input' : waiting

export function promptBadge(kind) {
  return h('span', { key: kind, className: 'ag-chat-prompt ' + kind }, promptLabels[kind])
}

// Issue task lists can be mounted before the Agent page.
export const promptCss = `
${themePalette({ 'agent-link': ['#0169cc', '#339cff'] })}
.ag-chat-prompt { flex:none; white-space:nowrap; max-width:150px; border-radius:999px; font-size:13px; line-height:calc(20 / 14) }
.ag-chat-prompt.approval { padding:2px 10px 2px 8px; color:#04b84c; background:color-mix(in srgb,currentColor 20%,transparent) }
.ag-chat-prompt.input { padding:2px 9px; color:var(--fx-agent-link); background:color-mix(in srgb,currentColor 15%,transparent) }
@media (prefers-contrast:more) { .ag-chat-prompt:is(.approval,.input) { color:var(--fx-ink); background:var(--fx-tint) } }
`
