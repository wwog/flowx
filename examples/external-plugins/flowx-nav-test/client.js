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
  border: '1px solid #2b2e3a',
  borderRadius: '16px',
  background: 'linear-gradient(180deg, #171920 0%, #12141a 100%)',
  boxShadow: '0 18px 42px rgba(0, 0, 0, 0.24)',
}

const eyebrowStyle = {
  marginBottom: '8px',
  color: '#a58bff',
  fontFamily: 'var(--fx-mono, monospace)',
  fontSize: '10px',
  letterSpacing: '0.18em',
}

const buttonStyle = {
  marginTop: '18px',
  padding: '8px 13px',
  border: '1px solid #4b4f62',
  borderRadius: '9px',
  background: '#222533',
  color: '#f0f2f8',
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
      h('h1', { style: { margin: 0, fontSize: '25px', color: '#f2f4f9' } }, '导航测试页'),
      h(
        'p',
        { style: { margin: '12px 0 0', color: '#9aa1b3', fontSize: '12.5px', lineHeight: 1.75 } },
        '这个页面由外部视图插件 flowx-nav-test 通过 ctx.shell.registerPage 注册，使用宿主提供的共享 React 运行时渲染。',
      ),
      h(
        'p',
        { style: { margin: '6px 0 0', color: '#747b8d', fontSize: '11px', lineHeight: 1.7 } },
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
