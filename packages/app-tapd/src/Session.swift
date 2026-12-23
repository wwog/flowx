// One private WebKit process per login attempt or bound session. The only
// control channel is the host's stdin/stdout pair.
import AppKit
import WebKit

typealias Object = [String: Any]
let origin = URL(string: "https://www.tapd.cn")!
let world = WKContentWorld.defaultClient

let loginScript = #"""
(() => {
  const send = data => window.webkit.messageHandlers.scan.postMessage(data)
  if (location.origin === 'https://www.tapd.cn' && window === top) {
    const activate = () => {
      if (!document.querySelector('#ww-login-container iframe')) document.querySelector('.login-tab-qy')?.click()
    }
    activate()
    setInterval(activate, 2000)
    return
  }
  if (!['https://login.work.weixin.qq.com', 'https://work.weixin.qq.com'].includes(location.origin)) return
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
  new MutationObserver(check).observe(document.body, { subtree: true, childList: true, characterData: true })
  setInterval(check, 500)
  check()
})()
"""#

let requestScript = #"""
if (location.origin !== 'https://www.tapd.cn' || !path.startsWith('/api/')) return {error:'expired'}
const response = await fetch(path, {
  method: payload ? 'POST' : 'GET', credentials:'same-origin', mode:'same-origin', redirect:'manual',
  headers:{'Content-Type':'application/json', Accept:'application/json'},
  body: payload ? JSON.stringify(payload) : undefined, signal:AbortSignal.timeout(15000)
})
const text = await response.text()
if (response.status === 0 || response.status === 401 || (/^\s*</.test(text) && /cloud_logins|wwlogin|<title>登录/i.test(text))) return {error:'expired'}
if (response.status === 403) return {error:'denied'}
if (response.status >= 500 || [408,429].includes(response.status) || text.length > 5242880) return {error:'network'}
if (!response.ok) return {error:'failed'}
const result = JSON.parse(text)
if (result?.meta?.code == null) return {error:'network'}
if (String(result.meta.code) !== '0') return {error:'failed'}
if (write) return {result:null}
// Omit attachments, comments, unrelated workspace settings and rich user profiles from host IPC.
const data = result.data
const pick = (row, keys) => Object.fromEntries(keys.filter(key => row?.[key] != null).map(key => [key, row[key]]))
if (path.includes('/get_user_and_workspace_basic_info?')) {
  const user = pick(data?.get_current_user_ret?.data, ['user_id', 'user_nick'])
  const projects = data?.my_workspaces?.data?.map(row => pick(row, ['id', 'project_name']))
  return {result:{get_current_user_ret:{data:user}, my_workspaces:{data:projects ?? null}}}
}
if (path.endsWith('/common_get_info')) {
  const item = data?.get_info_ret?.data
  const bug = pick(item?.Bug, ['id', 'project_id', 'workspace_id', 'title', 'status', 'current_owner', 'modified'])
  bug.description = String(item?.Bug?.description || '').slice(0, 32000)
  const status_map = item?.workspace?.workflow_infos?.bug?.status_map || {}
  return {result:{get_info_ret:{data:{Bug:bug, workspace:{workflow_infos:{bug:{status_map}}}}}}}
}
if (path.endsWith('/get_bugs_list')) {
  const page = data?.bugs_list_ret?.data
  const list = pick(page, ['page', 'perpage', 'total_count', 'bugs_list'])
  list.status_map = page?.workspace_configs?.workflow_infos?.bug?.status_map || page?.status_map || {}
  return {result:{bugs_list_ret:{data:list}}}
}
return {result:data ?? null}
"""#

func reply(_ id: Int, _ response: Object) {
    var message = response
    message["id"] = id
    guard var bytes = try? JSONSerialization.data(withJSONObject: message) else { exit(1) }
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}

func allowed(_ cookie: HTTPCookie) -> Bool {
    ["www.tapd.cn", ".www.tapd.cn", ".tapd.cn", "tapd.cn"].contains(cookie.domain)
}

@MainActor
final class Session: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let store = WKWebsiteDataStore.nonPersistent()
    var pending: Int?
    var status = 0
    var snapshot = ""
    var workspace: WKNavigation?
    var onReady: (() -> Void)?
    lazy var page: WKWebView = {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        // Detached views suspend JavaScript shortly after loading. WeCom needs
        // its own timers and network callbacks to finish a phone confirmation.
        if #available(macOS 14.0, *) {
            config.preferences.inactiveSchedulingPolicy = .none
        }
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let controller = config.userContentController
        controller.add(self, contentWorld: world, name: "scan")
        controller.addUserScript(WKUserScript(source: loginScript, injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: false, in: world))
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 850), configuration: config)
        view.navigationDelegate = self
        return view
    }()

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let source = message.frameInfo.securityOrigin
        guard source.protocol == "https", ["work.weixin.qq.com", "login.work.weixin.qq.com"].contains(source.host),
              let data = message.body as? Object, (0...1).contains(status) else { return }
        if let id = pending, let image = data["image"] as? String,
           image.hasPrefix("data:image/png;base64,"), image.utf8.count < 524288 {
            pending = nil
            reply(id, ["result": image])
        } else if data["expired"] as? Bool == true {
            status = -1
        } else if data["scanned"] as? Bool == true {
            status = 1
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true, let url = action.request.url else {
            decisionHandler(.allow)
            return
        }
        let host = url.host ?? ""
        let trusted = host == "tapd.cn" || host.hasSuffix(".tapd.cn") || host == "work.weixin.qq.com" || host.hasSuffix(".work.weixin.qq.com")
        decisionHandler(url.scheme == "https" && trusted ? .allow : .cancel)
    }

    // A server redirect can reach the workspace without a new navigation
    // action. Wait until the response (including the session) is committed.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        checkWorkspace()
    }

    func checkWorkspace() {
        guard pending == nil, onReady == nil, (0...1).contains(status),
              let url = page.url, url.scheme == "https", url.host == origin.host,
              url.path.range(of: #"^/(tapd_fe|my_work|company|dashboard|[0-9]+)(/|$)"#, options: .regularExpression) != nil
        else { return }
        prepare { self.status = 2 }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { exit(1) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { exit(1) }

    // Keep the TAPD origin and session without running the dashboard, subframes or timers.
    func prepare(_ done: @escaping () -> Void) {
        onReady = done
        page.configuration.userContentController.removeAllUserScripts()
        workspace = page.loadHTMLString("<!doctype html><title>TAPD</title>", baseURL: origin)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if status == 1, webView.url?.path == "/cloud_logins/login" { status = -1 }
        guard let ready = onReady, navigation === workspace else { return }
        onReady = nil
        ready()
    }

    func restore(_ value: String, done: @escaping () -> Void) async {
        guard let data = Data(base64Encoded: value),
              let entries = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [Object]
        else { exit(1) }
        snapshot = value
        for entry in entries {
            let properties = Dictionary(uniqueKeysWithValues: entry.map { (HTTPCookiePropertyKey($0.key), $0.value) })
            if let cookie = HTTPCookie(properties: properties), allowed(cookie) {
                await store.httpCookieStore.setCookie(cookie)
            }
        }
        prepare { self.status = 2; done() }
    }

    func request(_ id: Int, _ input: Object) async {
        guard status == 2, let path = input["path"] as? String else { reply(id, ["error": "expired"]); return }
        let write = input["write"] as? Bool == true
        var body = input["body"] as? Object
        if write {
            let cookies = await store.httpCookieStore.allCookies()
            body?["dsc_token"] = cookies.first(where: { allowed($0) && $0.name == "dsc-token" })?.value
        }
        let args: Object = ["path": path, "payload": (body as Any?) ?? NSNull(), "write": write]
        do {
            let value = try await page.callAsyncJavaScript(requestScript, arguments: args, in: nil, contentWorld: world)
            guard var result = value as? Object else { throw URLError(.badServerResponse) }
            if result["error"] == nil {
                let cookies = await store.httpCookieStore.allCookies().filter(allowed)
                let entries = cookies.map { cookie -> Object in
                    var item: Object = ["Name": cookie.name, "Value": cookie.value, "Domain": cookie.domain, "Path": cookie.path]
                    if cookie.isSecure { item["Secure"] = "TRUE" }
                    if cookie.isHTTPOnly { item["HttpOnly"] = "TRUE" }
                    item["Expires"] = cookie.expiresDate
                    item["SameSite"] = cookie.sameSitePolicy?.rawValue
                    return item
                }
                if !entries.isEmpty, let bytes = try? PropertyListSerialization.data(fromPropertyList: entries, format: .binary, options: 0) {
                    let next = bytes.base64EncodedString()
                    if next != snapshot { result["cookies"] = next; snapshot = next }
                }
            }
            reply(id, result)
        } catch { reply(id, ["error": "network"]) }
    }

    func receive(_ input: Object) async {
        guard let id = input["id"] as? Int else { return }
        switch input["op"] as? String {
        case "scan":
            pending = id
            page.load(URLRequest(url: URL(string: "https://www.tapd.cn/cloud_logins/login?")!))
        case "poll":
            if !page.isLoading { checkWorkspace() }
            reply(id, status < 0 ? ["error": "expired"] : ["result": status])
        case "request":
            if let value = input["cookies"] as? String {
                await restore(value) { Task { await self.request(id, input) } }
            } else { await request(id, input) }
        default: exit(1)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let session = MainActor.assumeIsolated { Session() }
DispatchQueue.global().async {
    while let line = readLine() {
        guard let input = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object else { exit(1) }
        Task { @MainActor in await session.receive(input) }
    }
    exit(0)
}
app.run()
