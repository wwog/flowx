import { confirmModal } from '@flowx/client-modules/modal'
import { h } from '@flowx/client-modules/ui'

const labels = {
  nodes: '工作流节点', triggers: '触发器', routes: 'HTTP 路由', services: '主机服务',
  pages: '页面', views: '视图', slots: '插槽', clientServices: '客户端服务',
  requires: '主机依赖', clientRequires: '客户端依赖',
}

function fact(label, value) {
  return value && [h('dt', { text: label }), h('dd', { text: value })]
}

export function summary({ plugin, currentVersion, registrations, origin }) {
  const version = [currentVersion, plugin.version].filter(Boolean)
    .map(value => value.startsWith('v') ? value : 'v' + value).join(' → ')
  const activation = plugin.allowed === false ? '未列入启用名单' : !plugin.enabled ? '保持停用'
    : plugin.hotReloadable ? '通过检查后立即加载' : '重启 Flowx 后生效'
  const entries = Object.entries(labels).filter(([key]) => registrations[key]?.length)
  return h('article', {},
    h('h3', { text: plugin.name + '  ' + version }),
    plugin.description && h('p', { text: plugin.description }),
    h('dl', {}, fact('来源', origin), fact('安装位置', plugin.dir), fact('主机入口', plugin.hostEntry),
      fact('浏览器入口', plugin.clientEntry), fact('生效方式', activation)),
    h('h4', { text: '注册内容与依赖' }),
    entries.length ? h('dl', {}, entries.map(([key, label]) => fact(label, registrations[key].join('\n'))))
      : h('span', { text: '未能从清单和入口文件中识别具体注册项。' }))
}

export function approveInstall(owner, source, previews, failures = []) {
  if (previews.some(item => !item.fingerprint)) throw new Error('未取得插件指纹，请重新预览')
  const update = !!previews[0].currentVersion
  const action = update ? '更新' : '安装'
  const count = previews.length > 1 ? ' ' + previews.length + ' 个' : ''
  return confirmModal(owner, {
    title: '确认' + action + count + '插件', action: '批准' + action,
    message: (update ? '将替换同名安装副本，保留插件数据和启用设置。' : '') +
      '插件可能立即运行并访问本机文件和网络。请仅批准可信来源。',
    content: h('div', { class: 'fx-plugin-review fx-scroll', tabindex: 0, role: 'region', 'aria-label': '插件信息和注册内容' },
      source && h('dl', {}, fact('来源', source)),
      failures.length > 0 && h('p', { role: 'alert', text: '以下插件将跳过：' + failures.join('；') }),
      previews.map(summary),
      h('small', { text: '注册信息来自插件清单和入口代码的静态分析，可能不完整，实际访问权限不受此列表限制。' })),
  })
}
