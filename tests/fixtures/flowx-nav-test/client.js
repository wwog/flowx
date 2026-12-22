import { createElement as h, useState } from 'react'
import { createRoot } from 'react-dom/client'

export const inject = ['slots', 'shell']

function Counter() {
  const [count, setCount] = useState(0)
  return h('section', { 'data-nav-test-page': '' },
    h('h1', null, '导航测试页'),
    h('p', null, 'flowx-nav-test'),
    h('button', { onClick: () => setCount(value => value + 1) }, `点击次数：${count}`),
  )
}

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'nav-test', label: '导航测试', icon: '✦', order: 20 }, () => {
    const node = document.createElement('div')
    const root = createRoot(node)
    root.render(h(Counter))
    return { node, dispose: () => root.unmount() }
  })
}
