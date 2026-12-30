// A catalog belongs to the importing plugin's module graph. No global keys or
// registrations survive unloading or interfere with another plugin's revision.
export function defineMessages({ zh, en }) {
  function lookup(language, key) {
    const table = language === 'en' ? en : zh
    return table && Object.hasOwn(table, key) && typeof table[key] === 'string' ? table[key] : undefined
  }
  function resolve(language, key) {
    return lookup(language, key) ?? lookup('zh', key) ?? (zh && lookup('en', key)) ?? key
  }
  function translate(key, values) {
    const text = resolve(translate.language, key)
    if (!values || typeof text !== 'string') return text
    // Leave workflow templates ({{node.path}}) and replacement values intact.
    return text.replace(/(?<!\{)\{([A-Za-z_]\w*)\}(?!\})/g, (token, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : token)
  }
  Object.defineProperties(translate, {
    language: { get: () => globalThis.window?.__FLOWX_CLIENT__?.get?.('locale')?.current ?? 'zh' },
    tag: { get: () => translate.language === 'en' ? 'en-US' : 'zh-CN' },
  })
  translate.subscribe = listener => globalThis.window?.__FLOWX_CLIENT__?.on?.('locale/change', listener) ?? (() => {})
  translate.snapshot = () => translate.language
  // Defer creating Intl objects until the first use in each language.
  translate.formatter = (Formatter, options) => {
    let tag, formatter
    return { format(value) {
      if (tag !== translate.tag) {
        tag = translate.tag
        formatter = new Formatter(tag, options)
      }
      return formatter.format(value)
    } }
  }
  translate.label = key => ({ zh: resolve('zh', key), en: resolve('en', key) })
  return translate
}
