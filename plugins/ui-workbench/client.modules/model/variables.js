import { t } from '../locale.js'
import { isLoopNodeType, nodeDisplayTitle, nodeMetaFor } from './graph.js'

// Stop at the edited node on the forward pass so back edges cannot introduce
// steps reachable only after this node. Walk the remaining ancestors nearest first.
export function ancestors(graph, current) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const incoming = new Map()
  const outgoing = new Map()
  for (const edge of graph.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, [])
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, [])
    incoming.get(edge.to).push(edge)
    outgoing.get(edge.from).push(edge)
  }
  const reachable = new Set(graph.nodes.filter(n => !incoming.has(n.id)).map(n => n.id))
  for (const id of reachable) {
    if (id !== current.id) for (const edge of outgoing.get(id) || []) reachable.add(edge.to)
  }
  const seen = new Set([current.id])
  const result = []
  for (const id of seen) {
    for (const edge of incoming.get(id) || []) {
      const node = nodes.get(edge.from)
      if (!node || seen.has(node.id) || !reachable.has(node.id) || node.type.startsWith('trigger.')) continue
      seen.add(node.id)
      result.push({ node, port: edge.fromPort })
    }
  }
  return result
}

export function variableOptions(state, current) {
  const options = new Map()
  const steps = state.latest?.steps ?? []
  const samples = new Map(steps.filter(s => s.output !== undefined).map(s => [s.graphNodeId, s.output]))
  const upstream = ancestors(state.draft, current)
  function outputSchema(node) {
    const schema = nodeMetaFor(state, node.type)?.outputSchema
    if (!isLoopNodeType(node.type) || !schema?.properties) return schema
    const properties = { ...schema.properties }
    if (node.config?.onError !== 'collect') delete properties.errors
    if (!['collect', 'skip'].includes(node.config?.onError)) delete properties.failedCount
    return { ...schema, properties }
  }
  function add(path, description, group) {
    if (!options.has(path)) options.set(path, { path, description, group })
  }
  function visit(path, schema, sample, group, depth = 0) {
    if (depth >= 6 || options.size > 1500) return
    const array = schema?.items || Array.isArray(sample)
    const keys = array ? ['0'] : new Set([...Object.keys(schema?.properties || {}),
      ...Object.keys(sample && typeof sample === 'object' ? sample : {})])
    for (const key of keys) {
      if (!key || /[.{}]/.test(key) || options.size > 1500) continue
      const child = array ? schema?.items : schema?.properties?.[key]
      const field = path + '.' + key
      add(field, child?.description || child?.title || (array ? t('数组第一项') : child?.type || t('最近运行的字段')), group)
      visit(field, child, sample?.[key], group, depth + 1)
    }
  }

  let input
  try { input = JSON.parse(state.runInputText || '{}') } catch { /* Incomplete manual input. */ }
  add('input', t('工作流启动时的输入'), t('上下文'))
  visit('input', null, input, t('工作流输入'))
  visit('input', null, state.latest?.run?.input, t('工作流输入'))
  add('prev', t('上一执行步骤的完整输出，首步为 null'), t('上下文'))
  const previous = state.draft.edges.filter(edge => edge.to === current.id)
  const direct = previous.length === 1 && upstream.find(({ node }) => node.id === previous[0].from)
  if (direct && direct.port !== 'body') {
    const { node } = direct
    visit('prev', outputSchema(node), samples.get(node.id), t('上一步'))
  }
  const active = upstream.find(({ node, port }) => isLoopNodeType(node.type) && port === 'body')
  if (active) {
    add('loop.index', t('当前轮次，从 0 开始'), t('循环'))
    add('loop.results', t('本次循环已成功各轮的结果'), t('循环'))
    if (['skip', 'collect'].includes(active.node.config?.onError)) add('loop.failedCount', t('此前失败的轮数'), t('循环'))
    if (active.node.config?.onError === 'collect') add('loop.errors', t('此前收集的失败项'), t('循环'))
    if (active.node.type === 'flow.foreach') {
      add('loop.item', t('当前迭代的元素'), t('循环'))
      const source = /^\{\{\s*([^{}\s]+)\s*\}\}$/.exec(active.node.config?.items)?.[1]
      const [id, ...keys] = source?.split('.') || []
      const from = upstream.find(item => item.node.id === id)?.node
      let schema = from && nodeMetaFor(state, from.type)?.outputSchema
      let value = id === 'input' ? input : samples.get(id)
      let recent = id === 'input' ? state.latest?.run?.input : undefined
      for (const key of keys) {
        schema = schema?.properties?.[key]
        value = value?.[key]
        recent = recent?.[key]
      }
      visit('loop.item', schema?.items, (source ? value ?? recent : active.node.config?.items)?.[0], t('循环'))
    }
  }
  for (const { node, port } of upstream) {
    if (isLoopNodeType(node.type) && port === 'body') continue
    const meta = nodeMetaFor(state, node.type)
    const group = nodeDisplayTitle(state, node)
    add(node.id, meta?.outputSchema?.description || meta?.description || t('完整输出'), group)
    for (const [key, property] of Object.entries(meta?.inputSchema?.properties || {})) {
      if (property.editor !== 'outputs') continue
      for (const [name, description] of Object.entries(node.config?.[key] || {})) {
        add(node.id + '.' + name, description || t('脚本输出变量'), group)
      }
    }
    visit(node.id, outputSchema(node), samples.get(node.id), group)
  }
  return [...options.values()]
}

export function variableText(path, javascript) {
  if (!javascript) return '{{' + path + '}}'
  return 'ctx' + path.split('.').map(key => /^[a-zA-Z_$][\w$]*$/.test(key)
    ? '.' + key : '[' + JSON.stringify(key) + ']').join('')
}
