(() => {
  const wecom = ['https://login.work.weixin.qq.com', 'https://work.weixin.qq.com']
  if (window === top && location.origin === 'https://www.tapd.cn') {
    if (!location.pathname.startsWith('/cloud_logins/login')) return
    const state = { status: 0 }
    Object.defineProperty(window, '__flowxScan', { value: state })
    window.addEventListener('message', event => {
      if (!wecom.includes(event.origin) || event.source !== document.querySelector('#ww-login-container iframe')?.contentWindow) return
      const data = event.data?.flowxScan
      if (!data || state.status < 0) return
      if (data.expired) state.status = -1
      if (data.scanned) state.status = 1
      if (typeof data.image === 'string' && data.image.startsWith('data:image/png;base64,') && data.image.length < 524288) {
        if (state.image && state.image !== data.image) state.status = -1
        else state.image = data.image
      }
    })
    const activate = () => {
      if (!document.querySelector('#ww-login-container iframe')) document.querySelector('.login-tab-qy')?.click()
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', activate, { once: true })
    else activate()
    setInterval(activate, 2000)
    return
  }
  if (window === top || !wecom.includes(location.origin)) return
  const send = flowxScan => top.postMessage({ flowxScan }, 'https://www.tapd.cn')
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  let qr, scanned = false, lastClick = 0
  function check() {
    const image = document.querySelector('.wwLogin_qrcode_img')
    const tip = document.querySelector('.wwLogin_qrcode_tips_cnt h4')?.textContent || ''
    if (qr && /过期|取消|失效/.test(tip)) return send({ expired: true })
    if (qr && !scanned && /成功|确认/.test(tip)) {
      scanned = true
      send({ scanned: true })
    }
    const quick = document.querySelector('.wwLogin_quick_confirm')
    if (visible(quick)) {
      const link = quick.querySelector(scanned ? 'a.wwLogin_quick_open_wecom' : '.wwLogin_quick_switch')
      if (link && (!scanned || /浏览器/.test(link.textContent)) && Date.now() - lastClick > 2000) {
        lastClick = Date.now()
        link.click()
      }
      return
    }
    if (!scanned && visible(image) && image.complete && image.naturalWidth && image.src !== qr) {
      if (qr) return send({ expired: true })
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d').drawImage(image, 0, 0)
      send({ image: canvas.toDataURL() })
      qr = image.src
    }
  }
  // The confirmation prompt can disappear between timer ticks on a fast scan.
  new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true })
  setInterval(check, 500)
  check()
})()
