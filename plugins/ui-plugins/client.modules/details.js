import { h, apiRequest } from '@flowx/client-modules/ui'

export function status(plugin) {
  if (plugin.host?.state === 'pending') return ['pending', '等待依赖']
  if (plugin.enabled && plugin.loadError || plugin.host?.state === 'failed') return ['pending', '启动失败']
  if (plugin.active) return plugin.enabled ? ['running', '运行中'] : ['pending', '重启后停用']
  return plugin.enabled ? ['pending', '待重启生效'] : ['disabled', '未启用']
}

function fact(label, value) {
  if (!value) return null
  return h('div', { class: 'fx-plugin-fact' }, h('dt', { text: label }), h('dd', {}, value))
}

function names(values) {
  return values?.length ? values.join('、') : ''
}

function transitions(plugin) {
  if (plugin.source === 'system') return '系统插件随 Flowx 提供，只能在此查看。'
  const removal = plugin.source === 'installed' ? '删除会永久清除安装副本。' : '移除会保留原目录中的文件。'
  const timing = plugin.hotReloadable ? '启用或停用时可热加载。' : '启用或停用后需重启 Flowx。'
  if (plugin.allowed === false) return '启用前需将插件加入 enabledPlugins 并重启 Flowx。' + removal
  if (plugin.hotReloadable && plugin.hasHostEntry) {
    const source = plugin.source === 'installed' ? '从安装副本重新加载。开发目录有修改时，请从该目录重新安装。' : '从原目录重新加载。'
    return source + '停用或移除前会确认需要停止的关联工作流。重新加载前需结束所有任务。有在途请求或服务依赖时暂不切换。' + removal
  }
  return timing + removal
}

// Restrict the count to direct references in the current graph, never historical runs.
async function showUsage(plugin, features, impact, signal) {
  const effects = { pure: '纯计算', idempotent: '可幂等重试', external: '外部操作' }
  const nodes = h('div', {}, fact('工作流节点', '正在读取…'))
  features.append(nodes)
  try {
    const catalog = await apiRequest('/nodes', { signal })
    const types = [...catalog.nodes, ...(catalog.triggers || [])].filter(node => node.plugin === plugin.name)
    if (!types.length) {
      nodes.remove()
      return
    }
    nodes.replaceChildren(fact('节点与触发器', h('ul', { class: 'fx-plugin-listing' }, types.map(node =>
      h('li', {}, node.title, ' ', h('code', { text: node.name || node.type }),
        h('small', { text: [node.description, effects[node.effect] || node.effect].filter(Boolean).join(' · ') }))))))

    const used = new Set(types.map(node => node.name || node.type))
    const usage = h('div', {}, fact('引用工作流', '正在统计…'))
    impact.append(usage)
    try {
      const { workflows } = await apiRequest('/workflows', { signal })
      const hits = []
      for (const workflow of workflows) {
        const count = workflow.graph.nodes.filter(node => used.has(node.type)).length
        if (count) hits.push(h('li', {}, workflow.title || workflow.id, ' · ' + count + ' 个节点',
          workflow.title && h('small', { text: workflow.id })))
      }
      usage.replaceChildren(fact('引用工作流（' + hits.length + '）',
        hits.length ? h('ul', { class: 'fx-plugin-listing' }, hits) : '当前工作流没有直接使用这些节点。'))
      if (hits.length) usage.append(h('p', { text: '插件不可用时，上述工作流使用的节点或触发器可能无法执行。' }))
    } catch {
      usage.replaceChildren(fact('引用工作流', '暂时无法统计，请刷新后重试。'))
    }
  } catch {
    nodes.replaceChildren(fact('工作流节点', '无法读取节点目录，暂时无法确认工作流引用。'))
  }
}

export function details(plugin, client, busy, signal) {
  const [kind, label] = status(plugin)
  const { host } = plugin
  const system = plugin.source === 'system'
  const installed = plugin.source === 'installed'
  const source = system ? '系统' : installed ? '数据目录' : '外部'
  const features = h('dl', { class: 'fx-plugin-facts' },
    fact('运行位置', [plugin.hasHostEntry && '主机', plugin.hasClient && '浏览器'].filter(Boolean).join('、')),
    fact('提供服务', names(host?.provides)),
    fact('依赖服务', names(host?.requires)),
    fact('客户端服务', names(client?.provides)),
    fact('客户端依赖', names(client?.requires)),
    fact('注册视图', names(client?.views)),
    fact('定义插槽', names(client?.slots)),
    plugin.hasClient && !client && fact('浏览器', '此页面尚未加载该插件。'))
  const dependents = [...new Set([...(host?.dependents || []), ...(client?.dependents || [])])]
  const impact = h('dl', { class: 'fx-plugin-facts' },
    fact('直接依赖方', names(dependents) || (host || client ? '未发现依赖此插件的其他插件。' : '运行时信息不可用，无法确认直接依赖关系。')))
  if (plugin.active && plugin.hasHostEntry) void showUsage(plugin, features, impact, signal)

  return h('article', { class: 'fx-plugin-details', 'data-plugin-name': plugin.name },
    h('header', { class: 'fx-plugin-heading' },
      h('h1', { text: plugin.name }),
      !system && h('div', { class: 'fx-plugin-actions' },
        h('a', { class: 'fx-btn', href: '/api/plugins/' + encodeURIComponent(plugin.name) + '/export',
          download: plugin.name + '.flowx-plugin.json', text: '导出插件' }),
        (plugin.active || plugin.loadError) && plugin.enabled && plugin.hasHostEntry && plugin.hotReloadable &&
          h('button', { class: 'fx-btn', 'data-action': 'reload-plugin', disabled: busy, text: '重新加载' }),
        plugin.allowed !== false && h('button', {
          class: 'fx-btn', 'data-action': 'toggle-plugin', disabled: busy, text: plugin.enabled ? '停用' : '启用',
        }),
        h('button', {
          class: 'fx-btn fx-btn-danger', 'data-action': 'remove-plugin', disabled: busy, text: installed ? '删除' : '移除',
        }))),
    h('div', { class: 'fx-plugin-meta' },
      h('span', { class: 'fx-plugin-status ' + kind, text: label }),
      h('span', { text: 'v' + plugin.version }),
      h('span', { 'data-plugin-source': plugin.source, text: source }),
      h('span', { 'data-plugin-hot': String(plugin.hotReloadable), text: plugin.hotReloadable ? '热重载' : '需重启' })),
    plugin.loadError && plugin.enabled && h('p', { role: 'alert', text: plugin.loadError }),
    h('p', { text: plugin.description || '插件未提供说明。' }),
    h('h2', { text: '功能与依赖' }), features,
    h('section', { class: 'fx-plugin-impact' },
      h('h2', { text: '影响范围' }), h('p', { text: transitions(plugin) }), impact),
    h('h2', { text: '安装信息' }),
    h('dl', { class: 'fx-plugin-facts' },
      fact('来源', system ? '系统内置' : installed ? '自行安装 · 数据目录' : '外部目录 · 原地加载'),
      fact('启用设置', plugin.allowed === false ? '未列入 enabledPlugins' : plugin.enabled ? '已启用' : '已停用'),
      fact('主机入口', plugin.hostEntry && h('code', { text: plugin.hostEntry })),
      fact('浏览器入口', plugin.clientEntry && h('code', { text: plugin.clientEntry })),
      fact('插件目录', h('code', { text: plugin.dir })),
      fact('目录修改时间', plugin.updatedAt && new Date(plugin.updatedAt).toLocaleString('zh-CN'))))
}
