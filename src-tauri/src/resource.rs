//! A page gets its own WebKit configuration, with no Tauri scripts, IPC or workbench cookies.
use objc2::{MainThreadOnly, rc::Retained};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSURL, NSURLRequest};
use objc2_web_kit::{WKWebView, WKWebViewConfiguration, WKWebsiteDataStore};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashMap};
use tauri::{Manager, Url, WebviewWindow};

type Pages = HashMap<(String, String), Retained<WKWebView>>;
thread_local! {
    static PAGES: RefCell<Pages> = RefCell::default();
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Navigate {
        url: Url,
    },
    Back,
    Forward,
    Reload,
    Stop,
    State,
    Layout {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Hide,
    Close,
}

pub fn clear(label: &str) {
    PAGES.with_borrow_mut(|pages| {
        pages.retain(|(owner, _), page| {
            if owner != label {
                return true;
            }
            unsafe { page.stopLoading() };
            page.removeFromSuperview();
            false
        })
    });
}

fn update(
    parent: &WKWebView,
    key: (String, String),
    action: Action,
) -> Result<Value, &'static str> {
    // SAFETY: called on the main thread under with_webview. All WebKit objects
    // are retained on that thread and only serializable metadata leaves it.
    PAGES.with_borrow_mut(|pages| unsafe {
        if matches!(action, Action::Close) {
            if let Some(page) = pages.remove(&key) {
                page.stopLoading();
                page.removeFromSuperview();
            }
            return Ok(Value::Null);
        }
        if let Action::Navigate { url } = &action {
            if !matches!(url.scheme(), "http" | "https")
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("请输入 HTTP 或 HTTPS 地址");
            }
            let url = NSURL::URLWithString(&NSString::from_str(url.as_str())).ok_or("网址无效")?;
            let page = pages.entry(key.clone()).or_insert_with(|| {
                let mtm = parent.mtm();
                let config = WKWebViewConfiguration::new(mtm);
                config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
                let view = WKWebView::initWithFrame_configuration(
                    WKWebView::alloc(mtm),
                    NSRect::ZERO,
                    &config,
                );
                view.setAllowsBackForwardNavigationGestures(true);
                view.setHidden(true);
                parent.addSubview(&view);
                view
            });
            page.loadRequest(&NSURLRequest::requestWithURL(&url));
        }
        let Some(page) = pages.get(&key) else {
            return Ok(Value::Null);
        };
        match action {
            Action::Back => {
                page.goBack();
            }
            Action::Forward => {
                page.goForward();
            }
            Action::Reload => {
                page.reload();
            }
            Action::Stop => page.stopLoading(),
            Action::Hide => page.setHidden(true),
            Action::Layout {
                x,
                y,
                width,
                height,
            } => {
                let bounds = parent.bounds().size;
                let x = x.clamp(0., bounds.width);
                let y = y.clamp(0., bounds.height);
                let width = width.clamp(0., bounds.width - x);
                let height = height.clamp(0., bounds.height - y);
                let y = if parent.isFlipped() {
                    y
                } else {
                    bounds.height - y - height
                };
                page.setFrame(NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)));
                page.setHidden(width < 1. || height < 1.);
            }
            _ => {}
        }
        Ok(json!({
            "url": page.URL().and_then(|url| url.absoluteString()).map(|s| s.to_string()),
            "title": page.title().map(|s| s.to_string()),
            "back": page.canGoBack(), "forward": page.canGoForward(), "loading": page.isLoading()
        }))
    })
}

#[tauri::command]
pub async fn resource_page(
    window: WebviewWindow,
    id: String,
    action: Action,
) -> Result<Value, &'static str> {
    if !super::valid_id(window.label(), false)
        || !super::valid_id(&id, false)
        || super::update::blocked(window.app_handle())
    {
        return Err("无法访问此窗口");
    }
    let key = (window.label().to_owned(), id);
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |platform| {
            // SAFETY: Tauri provides a live WKWebView on the UI thread.
            let parent = unsafe { &*platform.inner().cast::<WKWebView>() };
            let _ = tx.try_send(update(parent, key, action));
        })
        .map_err(|_| "无法创建网页")?;
    rx.recv().await.ok_or("窗口已关闭")?
}
