import { builtinText, catalogText } from '@flowx/client-modules/catalog'
import { t } from './locale.js'
import { h, apiRequest, renderPluginOwner } from '@flowx/client-modules/ui'

export function pluginDescription(plugin) {
  const value = catalogText(plugin.name, plugin.description, plugin.source === 'system')
  return value === plugin.description && plugin.owner?.toLowerCase() === 'wwog' ? builtinText(value) : value
}

export function status(plugin) {
  if (plugin.platformError) return ['disabled', t('不兼容')]
  if (plugin.host?.state === 'pending') return ['pending', t('等待依赖')]
  if (plugin.enabled && plugin.loadError || plugin.host?.state === 'failed') return ['pending', t('启动失败')]
  if (plugin.active) return plugin.enabled ? ['running', t('运行中')] : ['pending', t('重启后停用')]
  return plugin.enabled ? ['pending', t('待重启生效')] : ['disabled', t('未启用')]
}

function fact(label, value) {
  if (!value) return null
  return h('div', { class: 'fx-plugin-fact' }, h('dt', { text: label }), h('dd', {}, value))
}

function names(values) {
  return values?.length ? values.join('、') : ''
}

export const policyLabels = { get pinned() { return t('常驻') }, get default() { return t('普通缓存（LRU）') }, get disposable() { return t('离开即释放') } }

export function viewFacts(views) {
  if (!views?.length) return null
  return fact(t('注册视图'), h('ul', { class: 'fx-plugin-listing' }, views.map(({ slot, declared, requested, cache }) => {
    const notes = []
    if (requested !== declared) notes.push(t('声明为') + policyLabels[declared] + t('，已动态调整'))
    if (requested !== cache) notes.push(t('申请常驻，名额已满，已降级为 LRU'))
    return h('li', { 'data-view-slot': slot, 'data-view-cache': cache },
      h('code', { text: slot }), ' · ', policyLabels[cache] || t('不参与页面缓存'),
      notes.length > 0 && h('small', { text: notes.join('。') }))
  })))
}

function transitions(plugin) {
  if (plugin.source === 'system') return t('系统插件随 Flowx 提供，只能在此查看。')
  const removal = plugin.source === 'installed' ? t('删除会永久清除安装副本。') : t('移除会保留原目录中的文件。')
  if (plugin.platformError) return plugin.platformError + '。' + removal
  const timing = plugin.hotReloadable ? t('启用或停用时可热加载。') : t('启用或停用后需重启 Flowx。')
  if (plugin.allowed === false) return t('启用前需将插件加入 enabledPlugins 并重启 Flowx。') + removal
  if (plugin.hotReloadable && plugin.hasHostEntry) {
    const source = plugin.source === 'installed' ? t('从安装副本重新加载。开发目录有修改时，请从该目录重新安装。') : t('从原目录重新加载。')
    return source + t('停用或移除前会确认需要停止的关联工作流。重新加载前需结束所有任务。有在途请求或服务依赖时暂不切换。') + removal
  }
  return timing + removal
}

// Restrict the count to direct references in the current graph, never historical runs.
async function showUsage(plugin, features, impact, signal) {
  const effects = { pure: t('纯计算'), idempotent: t('可幂等重试'), external: t('外部操作') }
  const nodes = h('div', {}, fact(t('工作流节点'), t('正在读取…')))
  features.append(nodes)
  try {
    const catalog = await apiRequest('/nodes', { signal })
    const types = [...catalog.nodes, ...(catalog.triggers || [])].filter(node => node.plugin === plugin.name)
    if (!types.length) {
      nodes.remove()
      return
    }
    nodes.replaceChildren(fact(t('节点与触发器'), h('ul', { class: 'fx-plugin-listing' }, types.map(node =>
      h('li', {}, catalogText(node.plugin, node.title, node.builtin), ' ', h('code', { text: node.name || node.type }),
        h('small', { text: [catalogText(node.plugin, node.description, node.builtin), effects[node.effect] || node.effect].filter(Boolean).join(' · ') }))))))

    const used = new Set(types.map(node => node.name || node.type))
    const usage = h('div', {}, fact(t('引用工作流'), t('正在统计…')))
    impact.append(usage)
    try {
      const { workflows } = await apiRequest('/workflows', { signal })
      const hits = []
      for (const workflow of workflows) {
        const count = workflow.graph.nodes.filter(node => used.has(node.type)).length
        if (count) hits.push(h('li', {}, workflow.title || workflow.id, ' · ' + count + t(' 个节点'),
          workflow.title && h('small', { text: workflow.id })))
      }
      usage.replaceChildren(fact(t('引用工作流（') + hits.length + '）',
        hits.length ? h('ul', { class: 'fx-plugin-listing' }, hits) : t('当前工作流没有直接使用这些节点。')))
      if (hits.length) usage.append(h('p', { text: t('插件不可用时，上述工作流使用的节点或触发器可能无法执行。') }))
    } catch {
      usage.replaceChildren(fact(t('引用工作流'), t('暂时无法统计，请刷新后重试。')))
    }
  } catch {
    nodes.replaceChildren(fact(t('工作流节点'), t('无法读取节点目录，暂时无法确认工作流引用。')))
  }
}

export function installedOwner(plugin, summary) {
  if (plugin.owner !== undefined) return plugin.owner
  if (summary?.installed?.[plugin.name] === plugin.version) return summary?.owners?.[plugin.name]
}

function ownerLine(plugin, ctx, signal) {
  const market = ctx.get('marketplaceUpdates')
  if (plugin.owner === null || (!plugin.owner && !market)) return
  const row = h('div', { class: 'fx-plugin-owner', text: t('所有者 · 暂无信息') })
  let shown
  function sync(summary) {
    const owner = installedOwner(plugin, summary)
    if (shown === owner) return
    const focused = row.contains(document.activeElement)
    shown = owner
    if (owner) {
      const link = renderPluginOwner(row, owner, plugin.name)
      if (focused) link.focus({ preventScroll: true })
    } else row.textContent = t('所有者 · 暂无信息')
  }
  sync(market)
  if (!plugin.owner) signal.addEventListener('abort', ctx.on('marketplace/updates', sync), { once: true })
  return row
}

export function details(plugin, ctx, busy, signal, onAction) {
  const client = ctx.slots.describePlugin?.(plugin.name)
  const button = (action, text) => h('button', {
    type: 'button', class: action === 'remove' ? 'fx-btn fx-btn-danger' : 'fx-btn',
    'data-action': action + '-plugin', disabled: busy, text, onClick: () => onAction(plugin, action),
  })
  const [kind, label] = status(plugin)
  const { host } = plugin
  const system = plugin.source === 'system'
  const installed = plugin.source === 'installed'
  const source = system ? t('系统') : installed ? t('数据目录') : t('外部')
  const features = h('dl', { class: 'fx-plugin-facts' },
    fact(t('运行位置'), [plugin.hasHostEntry && t('主机'), plugin.hasClient && t('浏览器')].filter(Boolean).join('、')),
    fact(t('提供服务'), names(host?.provides)),
    fact(t('依赖服务'), names(host?.requires)),
    fact(t('客户端服务'), names(client?.provides)),
    fact(t('客户端依赖'), names(client?.requires)),
    h('div', { class: 'fx-plugin-views' }, viewFacts(ctx.shell.viewPolicies().get(plugin.name))),
    fact(t('定义插槽'), names(client?.slots)),
    plugin.hasClient && !client && fact(t('浏览器'), t('此页面尚未加载该插件。')))
  const dependents = [...new Set([...(host?.dependents || []), ...(client?.dependents || [])])]
  const impact = h('dl', { class: 'fx-plugin-facts' },
    fact(t('直接依赖方'), names(dependents) || (host || client ? t('未发现依赖此插件的其他插件。') : t('运行时信息不可用，无法确认直接依赖关系。'))))
  if (plugin.active && plugin.hasHostEntry) void showUsage(plugin, features, impact, signal)

  return h('article', { class: 'fx-plugin-details', 'data-plugin-name': plugin.name },
    h('header', { class: 'fx-plugin-heading' },
      h('h1', { text: plugin.name }),
      !system && h('div', { class: 'fx-plugin-actions' },
        button('export', t('导出插件')),
        (plugin.active || plugin.loadError) && plugin.enabled && plugin.hasHostEntry && plugin.hotReloadable &&
          button('reload', t('重新加载')),
        !plugin.platformError && plugin.allowed !== false && button('toggle', plugin.enabled ? t('停用') : t('启用')),
        button('remove', installed ? t('删除') : t('移除')))),
    h('div', { class: 'fx-plugin-meta' },
      h('span', { class: 'fx-plugin-status ' + kind, text: label }),
      h('span', { text: 'v' + plugin.version }),
      h('span', { 'data-plugin-source': plugin.source, text: source }),
      h('span', { 'data-plugin-hot': String(plugin.hotReloadable), text: plugin.hotReloadable ? t('热重载') : t('需重启') })),
    installed && ownerLine(plugin, ctx, signal),
    plugin.loadError && plugin.enabled && h('p', { role: 'alert', text: plugin.loadError }),
    h('p', { text: pluginDescription(plugin) || t('插件未提供说明。') }),
    h('h2', { text: t('功能与依赖') }), features,
    h('section', { class: 'fx-plugin-impact' },
      h('h2', { text: t('影响范围') }), h('p', { text: transitions(plugin) }), impact),
    h('h2', { text: t('安装信息') }),
    h('dl', { class: 'fx-plugin-facts' },
      fact(t('来源'), system ? t('系统内置') : installed ? t('自行安装 · 数据目录') : t('外部目录 · 原地加载')),
      fact(t('支持平台'), plugin.platforms?.join('、')),
      fact(t('启用设置'), plugin.platformError ? t('不支持当前主机') : plugin.allowed === false ? t('未列入 enabledPlugins') : plugin.enabled ? t('已启用') : t('已停用')),
      fact(t('主机入口'), plugin.hostEntry && h('code', { text: plugin.hostEntry })),
      fact(t('浏览器入口'), plugin.clientEntry && h('code', { text: plugin.clientEntry })),
      fact(t('插件目录'), h('code', { text: plugin.dir })),
      fact(t('目录修改时间'), plugin.updatedAt && new Date(plugin.updatedAt).toLocaleString(t.tag))))
}
