// A preview of the URL only fetches this page. Clear the fragment before
// talking to the listener, including when the browser already has access.
export const page = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>配对 · Flowx</title>
<style>
  :root { color-scheme:light dark; font:16px/1.6 system-ui,sans-serif }
  body { min-height:100svh; margin:0; display:grid; place-items:center; text-align:center }
  main { padding:24px; max-width:26em } h1 { font-size:24px; margin:0 } p { margin:8px 0; opacity:.8 }
  button { font:inherit; padding:5px 18px; border:0; border-radius:8px }
  button:focus:not(:focus-visible) { outline:none }
</style>
<main><h1>Flowx</h1><p role="status">正在连接工作台…</p><button hidden>重试</button></main>
<script>
  const message = document.querySelector('p')
  const retry = document.querySelector('button')
  let code = '', busy = false
  function fail(text) {
    message.textContent = text
    retry.hidden = false
    busy = false
  }
  async function pair() {
    if (document.prerendering || busy) return
    busy = true
    retry.hidden = true
    if (location.hash) {
      code = location.pathname === '/pair' ? location.hash.slice(1) : ''
      history.replaceState(null, '', '/pair')
    }
    message.textContent = '正在连接工作台…'
    try {
      const headers = code ? { 'x-flowx-pair': /^[\\w-]{32}$/.test(code) ? code : 'invalid' } : {}
      const result = await fetch('/pair', { method: 'POST', headers, redirect: 'error' })
      if (result.status === 204) {
        // Check that the browser actually accepted the cookie before navigating.
        const session = await fetch('/session', { redirect: 'error' })
        if (session.status === 204) return location.replace('/')
        if (session.status === 401) return fail('无法保存配对。请允许此网站使用 Cookie，再打开最新配对链接。')
      } else if (result.status === 401) {
        return fail('请在 Flowx 桌面端「互联协议」中扫码或打开最新配对链接。')
      } else if (result.status === 410) {
        return fail(code ? '配对链接已使用或失效，请重新扫码或复制最新配对链接。' : '配对已过期或已解除，请重新扫码配对。')
      } else if (result.status === 403) {
        return fail('访问地址不匹配，请从 Flowx 桌面端打开正确的地址。')
      }
      fail('工作台暂时不可用，请稍后重试。')
    } catch { fail('连接失败，请检查网络和桌面端的访问开关后重试。') }
  }
  retry.onclick = pair
  window.addEventListener('hashchange', pair)
  document.addEventListener('prerenderingchange', pair)
  pair()
</script></html>`
