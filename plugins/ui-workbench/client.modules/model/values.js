export function sameValue(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
}

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

export function defaultConfigFromSchema(schema) {
  if (!schema || typeof schema !== 'object' || !schema.properties) return {}
  const result = {}
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  for (const [key, rawProperty] of Object.entries(schema.properties)) {
    const property = rawProperty || {}
    if (property.default !== undefined) {
      result[key] = clone(property.default)
      continue
    }
    if (!required.has(key)) continue
    if (property.type === 'number' || property.type === 'integer') result[key] = 0
    else if (property.type === 'boolean') result[key] = false
    else if (property.type === 'object') result[key] = {}
    else if (property.type === 'array') result[key] = []
    else result[key] = ''
  }
  return result
}

function looksLikeWholeTemplate(value) {
  return typeof value === 'string' && /^\s*\{\{[\s\S]*\}\}\s*$/.test(value)
}

export function formatSmartValue(value) {
  if (value === undefined) return ''
  if (looksLikeWholeTemplate(value)) return value
  return JSON.stringify(value, null, 2) ?? ''
}

export function parseSmartValue(raw) {
  const text = raw.trim()
  if (text === '') return { remove: true }
  if (looksLikeWholeTemplate(text)) return { value: text }
  try {
    return { value: JSON.parse(text) }
  } catch (error) {
    return { error }
  }
}

export function fieldMode(meta, config, key) {
  const rule = meta?.fieldRules?.[key]
  if (!rule) return
  const value = config?.[rule.selector] ?? meta.inputSchema?.properties?.[rule.selector]?.default
  return rule.cases[value] || 'hidden'
}
