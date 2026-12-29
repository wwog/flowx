//! A page gets its own WebKit configuration, with no Tauri scripts, IPC or workbench cookies.
use block2::RcBlock;
use objc2::{MainThreadOnly, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSImage, NSPasteboard, NSPasteboardTypeTIFF, NSPrintInfo};
use objc2_foundation::{NSError, NSPoint, NSRect, NSSize, NSString, NSURL, NSURLRequest};
use objc2_web_kit::{
    WKContentWorld, WKFindConfiguration, WKFindResult, WKWebView, WKWebViewConfiguration,
    WKWebsiteDataStore,
};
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
    Favicon,
    Find {
        query: String,
        backwards: bool,
    },
    Screenshot,
    Print,
    Layout {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        zoom: f64,
    },
    Hide,
    Close,
}

impl Action {
    fn allowed(&self, blocked: bool) -> bool {
        !blocked || matches!(self, Self::Hide | Self::Close)
    }
}

// Native child views are drawn above the workbench, including its update dialog.
pub fn hide_all() {
    PAGES.with_borrow(|pages| {
        for page in pages.values() {
            page.setHidden(true);
        }
    });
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
                zoom,
            } => {
                if !zoom.is_finite() || zoom <= 0. {
                    return Err("缩放比例无效");
                }
                if (page.pageZoom() - zoom).abs() > 0.0001 {
                    page.setPageZoom(zoom);
                }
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
    if !super::valid_id(window.label(), false) || !super::valid_id(&id, false) {
        return Err("无法访问此窗口");
    }
    let app = window.app_handle().clone();
    let key = (window.label().to_owned(), id);
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |platform| {
            // A layout queued before a mandatory update must not show the page again.
            if !action.allowed(super::update::blocked(&app)) {
                let _ = tx.try_send(Err("无法访问此窗口"));
                return;
            }
            // SAFETY: Tauri provides a live WKWebView on the UI thread.
            let parent = unsafe { &*platform.inner().cast::<WKWebView>() };
            // Do not keep a borrow of the page registry across native callbacks or the print dialog.
            let page = PAGES.with_borrow(|pages| pages.get(&key).cloned());
            let Some(page) = page else {
                let _ = tx.try_send(update(parent, key, action));
                return;
            };
            // SAFETY: the WebKit view and these completion callbacks are main-thread only.
            // WebKit retains each supplied block until its request finishes.
            unsafe {
                match action {
                    Action::Favicon => {
                        // Only this fixed script runs in the isolated world. The page gets no IPC.
                        let world = WKContentWorld::defaultClientWorld(page.mtm());
                        let done = RcBlock::new(move |result: *mut AnyObject, _: *mut NSError| {
                            let icon = result
                                .as_ref()
                                .and_then(|obj| obj.downcast_ref::<NSString>())
                                .and_then(|text| serde_json::from_str(&text.to_string()).ok())
                                .unwrap_or(Value::Null);
                            let _ = tx.try_send(Ok(icon));
                        });
                        let script = concat!("return (", include_str!("resource-icon.js"), ")()");
                        page.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                            &NSString::from_str(script),
                            None,
                            None,
                            &world,
                            Some(&done),
                        );
                    }
                    Action::Find { query, backwards } if query.len() <= 4096 => {
                        let config = WKFindConfiguration::new(page.mtm());
                        config.setBackwards(backwards);
                        config.setWraps(true);
                        let done = RcBlock::new(move |result: std::ptr::NonNull<WKFindResult>| {
                            let _ =
                                tx.try_send(Ok(json!({ "found": result.as_ref().matchFound() })));
                        });
                        page.findString_withConfiguration_completionHandler(
                            &NSString::from_str(&query),
                            Some(&config),
                            &done,
                        );
                    }
                    Action::Find { .. } => {
                        let _ = tx.try_send(Err("查找内容过长"));
                    }
                    Action::Screenshot => {
                        let done = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
                            let result = image
                                .as_ref()
                                .and_then(|img| img.TIFFRepresentation())
                                .filter(|data| {
                                    let board = NSPasteboard::generalPasteboard();
                                    board.clearContents();
                                    board.setData_forType(Some(data), NSPasteboardTypeTIFF)
                                });
                            let _ =
                                tx.try_send(result.map(|_| Value::Null).ok_or("无法截取屏幕截图"));
                        });
                        page.takeSnapshotWithConfiguration_completionHandler(None, &done);
                    }
                    Action::Print => {
                        let operation =
                            page.printOperationWithPrintInfo(&NSPrintInfo::sharedPrintInfo());
                        operation.runOperation();
                        let _ = tx.try_send(Ok(Value::Null));
                    }
                    _ => {
                        let _ = tx.try_send(update(parent, key, action));
                    }
                }
            }
        })
        .map_err(|_| "无法创建网页")?;
    rx.recv().await.ok_or("窗口已关闭")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_lock_allows_hiding_and_closing_but_never_reshowing_a_page() {
        let layout = Action::Layout {
            x: 0.,
            y: 0.,
            width: 800.,
            height: 600.,
            zoom: 1.,
        };
        assert!(layout.allowed(false));
        assert!(!layout.allowed(true));
        assert!(!Action::Reload.allowed(true));
        assert!(!Action::Screenshot.allowed(true));
        assert!(Action::Hide.allowed(true));
        assert!(Action::Close.allowed(true));
    }
}
