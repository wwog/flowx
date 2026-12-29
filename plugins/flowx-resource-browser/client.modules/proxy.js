// Runs in the opaque-origin iframe. The only script permitted by the response CSP
// is this navigation and text-search bridge. Do not close over workbench state.
function bridge(key, origin) {
  const notify = data => parent.postMessage({ key, ...data }, origin)
  addEventListener('DOMContentLoaded', () => notify({
    title: document.title, icon: (document.querySelector('link[rel~="icon" i][href]') ||
      document.querySelector('link[rel~="apple-touch-icon" i][href]'))?.href,
  }))
  addEventListener('click', event => {
    const a = event.target.closest('a[href]')
    if (!a) return
    event.preventDefault()
    if (!event.isTrusted) return
    const url = new URL(a.getAttribute('href'), document.baseURI)
    if (url.hash && url.href.split('#')[0] === document.baseURI.split('#')[0]) {
      document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView()
    } else notify({ href: url.href, newTab: event.metaKey || event.ctrlKey || a.target === '_blank' })
  }, true)
  addEventListener('keydown', e => {
    if (!e.isTrusted || !(e.metaKey || e.ctrlKey) || !['f', 'l', 'r'].includes(e.key)) return
    e.preventDefault()
    notify({ shortcut: e.key })
  })
  let query = '', index = 0, matches = []
  addEventListener('message', event => {
    if (event.source !== parent || event.origin !== origin || event.data?.key !== key) return
    const { text, direction } = event.data
    if (typeof text !== 'string') return
    if (query !== text) {
      matches = []
      index = 0
      query = text
      const needle = text.toLowerCase()
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      let node
      while (needle && matches.length < 1000 && (node = walker.nextNode())) {
        if (node.parentElement.closest('style,script,noscript,[hidden]')) continue
        const value = node.data.toLowerCase()
        for (let i = value.indexOf(needle); i >= 0 && matches.length < 1000; i = value.indexOf(needle, i + needle.length)) {
          const range = document.createRange()
          if (i + needle.length > node.length) break
          range.setStart(node, i)
          range.setEnd(node, i + needle.length)
          if (range.getClientRects().length) matches.push(range)
        }
      }
      if (CSS.highlights) CSS.highlights.set('results', new Highlight(...matches))
    } else if (matches.length) index = (index + direction + matches.length) % matches.length
    const selection = getSelection()
    selection.removeAllRanges()
    const current = matches[index]
    if (current) {
      selection.addRange(current)
      const rect = current.getBoundingClientRect()
      if (rect.top < 0 || rect.bottom > innerHeight) scrollBy(0, rect.top - innerHeight / 2)
    }
    notify({ text, total: matches.length, index })
  })
}

export function documentFor(data, nonce) {
  const csp = "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline' http: https:; " +
    "img-src http: https: data:; font-src http: https: data:; media-src http: https:; form-action 'none'"
  const base = data.url.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const prefix = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '"><base href="' + base + '">' +
    '<style>::highlight(results){background:#ffcf5080}</style>' +
    '<script nonce="' + nonce + '">(' + bridge.toString() + ')(document.currentScript.nonce,' + JSON.stringify(window.location.origin) + ')</script>'
  return prefix + (data.plain ? '<pre>' + data.content.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</pre>' : data.content)
}
