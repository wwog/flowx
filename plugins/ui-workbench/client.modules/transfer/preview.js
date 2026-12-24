import { h } from '@flowx/client-modules/ui'

function fileContent(file) {
  const binary = atob(file.contentBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  try {
    if (!bytes.includes(0)) return new TextDecoder('utf-8', { fatal: true }).decode(bytes) || '空文件'
  } catch { /* Non-UTF-8 resources are shown as bytes. */ }
  const hex = [...bytes.slice(0, 256)].map(value => value.toString(16).padStart(2, '0'))
  return '二进制文件 · ' + bytes.length + ' 字节（最多显示前 256 字节）\n\n' + hex.join(' ')
}

function pluginPreview({ files, preview, source }, summary) {
  const { plugin, currentVersion } = preview
  const code = h('pre', { class: 'fx-scroll', tabIndex: 0 })
  const select = h('select', { 'aria-label': '查看插件文件', onChange: show },
    files.map(({ path }, index) => h('option', { value: index, text: path })))
  function show() {
    code.textContent = fileContent(files[select.selectedIndex])
    code.scrollTop = code.scrollLeft = 0
  }
  select.selectedIndex = Math.max(0, files.findIndex(file => file.path === 'plugin.json'))
  show()
  return [
    currentVersion && h('p', { class: 'fx-transfer-warning', text: '将替换本机已安装的 ' + plugin.name + ' v' + currentVersion }),
    summary ? summary({ ...preview, origin: source }) : [
      h('h3', { text: plugin.name + ' v' + plugin.version }),
      h('p', { text: source + ' · ' + (plugin.enabled ? plugin.hotReloadable ? '安装后立即加载' : '重启后生效' : '保持停用') }),
      h('p', { text: plugin.description }),
    ],
    h('h4', { text: '审核文件 · ' + files.length }),
    select, code,
  ]
}

export function problems(item) {
  const messages = (item.check?.issues || []).map(issue => '「' + issue.nodeId + '」' + issue.message)
  if (item.check?.incompleteReason && !item.check.issues.some(issue => issue.kind === 'graph')) messages.push('请添加执行步骤')
  return messages
}

function workflowPreview(item) {
  const { spec, source, saved } = item
  const { nodes, edges } = spec.graph
  const issues = problems(item)
  return [
    h('h3', { text: saved?.title || item.name }),
    h('div', { class: 'fx-transfer-note', text: source + ' · ' + nodes.length + ' 个节点 · ' + edges.length + ' 条连线' }),
    spec.description && h('p', { text: spec.description }),
    h('p', { text: '导入为新工作流，自动触发默认关闭。' }),
    issues.length ? h('div', { role: 'alert' }, issues.map(message => h('div', { text: message })))
      : h('p', { class: 'fx-transfer-ok', text: '本机配置检查通过' }),
    h('h4', { text: '节点与配置' }),
    nodes.map(node => h('details', {},
      h('summary', { text: (node.title || node.id) + ' · ' + node.type }),
      h('pre', { class: 'fx-scroll', text: JSON.stringify(node.config || {}, null, 2) }))),
    h('details', {}, h('summary', { text: '查看完整工作流 JSON' }),
      h('pre', { class: 'fx-scroll', tabIndex: 0, text: JSON.stringify(spec, null, 2) })),
  ]
}

export function previewItem(item, summary) {
  return h('section', { class: 'fx-transfer-preview fx-scroll' },
    item.error && h('div', { role: 'alert', text: item.error }),
    item.invalid ? [h('h3', { text: item.source }), h('div', { role: 'alert', text: item.invalid })]
      : item.kind === 'plugin' ? pluginPreview(item, summary) : workflowPreview(item))
}
