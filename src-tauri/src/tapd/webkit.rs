use super::Result;
use block2::RcBlock;
use objc2::{AnyThread, MainThreadOnly, runtime::AnyObject};
use objc2_foundation::{
    NSArray, NSData, NSDictionary, NSError, NSHTTPCookie, NSMutableDictionary,
    NSPropertyListFormat, NSPropertyListSerialization as Plist, NSString, NSURL, ns_string,
};
use objc2_web_kit::{WKContentWorld, WKWebView};
use serde_json::Value;
use std::{ptr::NonNull, sync::mpsc, time::Duration};
use tauri::WebviewWindow;

// Keep the platform view on its UI thread. Only the per-session worker waits
// for completion, and only plain values cross the thread boundary.
fn with_view(window: &WebviewWindow, f: impl FnOnce(&WKWebView) + Send + 'static) -> Result<()> {
    window
        .with_webview(move |platform| {
            // SAFETY: the macOS platform handle is the window's live WKWebView.
            let view = unsafe { &*platform.inner().cast::<WKWebView>() };
            f(view);
        })
        .map_err(|_| "network")
}

pub fn blank(window: &WebviewWindow, origin: &str) -> Result<()> {
    let origin = origin.to_owned();
    with_view(window, move |view| unsafe {
        let base = NSURL::URLWithString(&NSString::from_str(&origin));
        view.loadHTMLString_baseURL(
            ns_string!("<!doctype html><title>Flowx TAPD</title>"),
            base.as_deref(),
        );
    })
}

pub fn request(window: &WebviewWindow, args: Value) -> Result<Value> {
    let script = format!(
        "return JSON.stringify(await ({})(JSON.parse({})))",
        include_str!("request.js"),
        Value::String(args.to_string())
    );
    let (tx, rx) = mpsc::channel();
    with_view(window, move |view| unsafe {
        let world = WKContentWorld::defaultClientWorld(view.mtm());
        let done = RcBlock::new(move |result: *mut AnyObject, _: *mut NSError| {
            let text = result
                .as_ref()
                .and_then(|obj| obj.downcast_ref::<NSString>())
                .map(|s| s.to_string());
            let _ = tx.send(text);
        });
        view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &NSString::from_str(&script),
            None,
            None,
            &world,
            Some(&done),
        );
    })?;
    let text = rx
        .recv_timeout(Duration::from_secs(17))
        .ok()
        .flatten()
        .ok_or("network")?;
    serde_json::from_str(&text).map_err(|_| "network")
}

fn allowed(cookie: &NSHTTPCookie) -> bool {
    matches!(
        cookie.domain().to_string().as_str(),
        "www.tapd.cn" | ".www.tapd.cn" | ".tapd.cn" | "tapd.cn"
    )
}

fn snapshot(cookies: &NSArray<NSHTTPCookie>) -> Result<(String, Option<String>)> {
    let mut entries = Vec::new();
    let mut csrf = None;
    for cookie in cookies.iter().filter(|cookie| allowed(cookie)) {
        if cookie.name().to_string() == "dsc-token" {
            csrf = Some(cookie.value().to_string());
        }
        let entry = NSMutableDictionary::<NSString, AnyObject>::new();
        entry.insert(ns_string!("Name"), &*cookie.name());
        entry.insert(ns_string!("Value"), &*cookie.value());
        entry.insert(ns_string!("Domain"), &*cookie.domain());
        entry.insert(ns_string!("Path"), &*cookie.path());
        if cookie.isSecure() {
            entry.insert(ns_string!("Secure"), ns_string!("TRUE"));
        }
        if cookie.isHTTPOnly() {
            entry.insert(ns_string!("HttpOnly"), ns_string!("TRUE"));
        }
        if let Some(date) = cookie.expiresDate() {
            entry.insert(ns_string!("Expires"), &*date);
        }
        if let Some(site) = cookie.sameSitePolicy() {
            entry.insert(ns_string!("SameSite"), &*site);
        }
        entries.push(entry);
    }
    if entries.is_empty() {
        return Err("expired");
    }
    let data = unsafe {
        Plist::dataWithPropertyList_format_options_error(
            &NSArray::from_retained_slice(&entries),
            NSPropertyListFormat::BinaryFormat_v1_0,
            0,
        )
    }
    .map_err(|_| "network")?;
    Ok((
        data.base64EncodedStringWithOptions(objc2_foundation::NSDataBase64EncodingOptions::empty())
            .to_string(),
        csrf,
    ))
}

pub fn cookies(window: &WebviewWindow) -> Result<(String, Option<String>)> {
    let (tx, rx) = mpsc::channel();
    with_view(window, move |view| unsafe {
        let store = view.configuration().websiteDataStore().httpCookieStore();
        store.getAllCookies(&RcBlock::new(
            move |cookies: NonNull<NSArray<NSHTTPCookie>>| {
                let _ = tx.send(snapshot(cookies.as_ref()));
            },
        ));
    })?;
    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|_| "network")?
}

pub fn restore(window: &WebviewWindow, snapshot: &str) -> Result<()> {
    let bytes = NSData::initWithBase64EncodedString_options(
        NSData::alloc(),
        &NSString::from_str(snapshot),
        objc2_foundation::NSDataBase64DecodingOptions::empty(),
    )
    .ok_or("expired")?;
    let decoded = unsafe {
        Plist::propertyListWithData_options_format_error(
            &bytes,
            objc2_foundation::NSPropertyListMutabilityOptions::Immutable,
            std::ptr::null_mut(),
        )
    }
    .map_err(|_| "expired")?;
    let entries = decoded.downcast_ref::<NSArray>().ok_or("expired")?;
    let mut cookies = Vec::new();
    for item in entries.iter() {
        let dict = item.downcast_ref::<NSDictionary>().ok_or("expired")?;
        let properties = NSMutableDictionary::<NSString, AnyObject>::new();
        for name in [
            "Name", "Value", "Domain", "Path", "Secure", "HttpOnly", "SameSite", "Expires",
        ] {
            let key = NSString::from_str(name);
            if let Some(v) = dict.objectForKey(&key) {
                if name == "Expires" {
                    if v.downcast_ref::<objc2_foundation::NSDate>().is_none() {
                        return Err("expired");
                    }
                } else if v.downcast_ref::<NSString>().is_none() {
                    return Err("expired");
                }
                properties.insert(&*key, &v);
            }
        }
        if let Some(cookie) =
            unsafe { NSHTTPCookie::cookieWithProperties(&properties) }.filter(|c| allowed(c))
        {
            cookies.push(cookie);
        }
    }
    if cookies.is_empty() {
        return Err("expired");
    }
    let count = cookies.len();
    let (tx, rx) = mpsc::channel();
    with_view(window, move |view| unsafe {
        let store = view.configuration().websiteDataStore().httpCookieStore();
        let done = RcBlock::new(move || {
            let _ = tx.send(());
        });
        for cookie in cookies {
            store.setCookie_completionHandler(&cookie, Some(&done));
        }
    })?;
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    for _ in 0..count {
        rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
            .map_err(|_| "network")?;
    }
    Ok(())
}
