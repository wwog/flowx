import { createElement as h, useState } from 'react'
import { createRoot } from 'react-dom/client'

export const inject = ['slots', 'shell']

const PAGE_ID = 'nav-test'

const pageStyle = {
  height: '100%',
  width: '100%',
  overflow: 'auto',
  padding: '34px 38px',
  color: 'var(--fx-ink, #eceef4)',
  background:
    'radial-gradient(ellipse at 80% 0%, rgba(139, 108, 255, 0.16), transparent 45%), var(--fx-bg, #0a0b0e)',
}

const cardStyle = {
  maxWidth: '680px',
  padding: '26px 28px',
  border: '1px solid var(--fx-border)',
  borderRadius: '16px',
  background: 'var(--fx-card)',
  boxShadow: '0 18px 42px var(--fx-shadow)',
}

const eyebrowStyle = {
  marginBottom: '8px',
  color: 'var(--fx-purple)',
  fontFamily: 'var(--fx-mono, monospace)',
  fontSize: '10px',
  letterSpacing: '0.18em',
}

const buttonStyle = {
  marginTop: '18px',
  padding: '8px 13px',
  border: '1px solid var(--fx-border-strong)',
  borderRadius: '9px',
  background: 'var(--fx-panel-2)',
  color: 'var(--fx-ink)',
  fontSize: '12px',
  cursor: 'pointer',
}

function NavTestPage() {
  const [count, setCount] = useState(0)
  return h(
    'div',
    { style: pageStyle },
    h(
      'div',
      { style: cardStyle, 'data-nav-test-page': '' },
      h('div', { style: eyebrowStyle }, 'EXTERNAL VIEW PLUGIN'),
      h('h1', { style: { margin: 0, fontSize: '25px', color: 'var(--fx-ink)' } }, '导航测试页'),
      h(
        'p',
        { style: { margin: '12px 0 0', color: 'var(--fx-label)', fontSize: '12.5px', lineHeight: 1.75 } },
        '这个页面由外部视图插件 flowx-nav-test 通过 ctx.shell.registerPage 注册，使用宿主提供的共享 React 运行时渲染。',
      ),
      h(
        'p',
        { style: { margin: '6px 0 0', color: 'var(--fx-muted)', fontSize: '11px', lineHeight: 1.7 } },
        '修改 examples/external-plugins/flowx-nav-test/client.js 保存后，页面会通过客户端热重载自动替换本插件，不需要刷新或重启 host。',
      ),
      h(
        'button',
        { type: 'button', style: buttonStyle, onClick: () => setCount((value) => value + 1) },
        `React 状态点击次数：${count}`,
      ),
    ),
  )
}

function createView() {
  const container = document.createElement('div')
  container.className = 'fx-nav-test-host'
  container.style.width = '100%'
  const root = createRoot(container)
  root.render(h(NavTestPage))
  return {
    node: container,
    dispose: () => root.unmount(),
  }
}

export function apply(ctx) {
  ctx.shell.registerPage(
    { id: PAGE_ID, label: '导航测试', icon: '✦', order: 20 },
    createView,
  )
}
