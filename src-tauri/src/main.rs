mod decoration;
#[cfg(target_os = "macos")]
mod file_input;
mod host;
mod open_with;
mod resource;
#[cfg(target_os = "macos")]
mod tapd;
mod tray;
mod update;
mod welcome;
mod window_state;

use host::Host;
use serde::Deserialize;
use std::sync::Mutex;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, RunEvent, State, TitleBarStyle, Url,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::CapabilityBuilder,
};

struct Desktop {
    base: Url,
    server_key: String,
    host: Mutex<Option<Host>>,
    windows: window_state::WindowState,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    FirstFrame,
    Restart,
    SetDecoration {
        view: Option<String>,
    },
    DismissDecoration,
    OpenExternal {
        url: Url,
    },
    Open {
        label: String,
        page: Option<String>,
        width: Option<u32>,
        height: Option<u32>,
    },
    Resize {
        label: Option<String>,
        width: u32,
        height: u32,
    },
    Focus {
        label: Option<String>,
    },
    Minimize {
        label: Option<String>,
    },
    ToggleMaximize {
        label: Option<String>,
    },
    Close {
        label: Option<String>,
    },
    StartDragging,
}

fn valid_id(value: &str, page: bool) -> bool {
    (1..=80).contains(&value.len())
        && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b) || (page && b == b'.'))
}

fn external_link(base: &Url, url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => url.origin() != base.origin(),
        "mailto" | "tel" => true,
        _ => false,
    }
}

fn size(width: u32, height: u32) -> Result<LogicalSize<u32>, String> {
    if !(360..=8192).contains(&width) || !(300..=8192).contains(&height) {
        return Err("Window size must be between 360×300 and 8192×8192".into());
    }
    Ok(LogicalSize::new(width, height))
}

fn desktop_plugins(label: &str, directory: &std::path::Path) -> String {
    let mut plugins = Vec::new();
    let mut add = |manifest: &str, source: &str| {
        let plugin: serde_json::Value = serde_json::from_str(manifest).unwrap();
        plugins.push(serde_json::json!({ "name": plugin["name"], "source": source }));
    };
    add(
        include_str!("../plugins/ui-update/plugin.json"),
        include_str!("../plugins/ui-update/client.js"),
    );
    add(
        include_str!("../plugins/ui-open-with/plugin.json"),
        include_str!("../plugins/ui-open-with/client.js"),
    );
    if welcome::pending(label, directory) {
        add(
            include_str!("../plugins/ui-welcome/plugin.json"),
            include_str!("../plugins/ui-welcome/client.js"),
        );
    }
    serde_json::to_string(&plugins).unwrap()
}

fn open(
    app: &AppHandle,
    base: &Url,
    label: &str,
    page: Option<&str>,
    width: u32,
    height: u32,
) -> Result<(), String> {
    if !valid_id(label, false) || page.is_some_and(|id| !valid_id(id, true)) {
        return Err("Invalid window label or page id".into());
    }
    let size = size(width, height)?;
    if let Some(existing) = app.get_webview_window(label) {
        return focus(&existing).map_err(|e| e.to_string());
    }
    let mut url = base.clone();
    if let Some(id) = page {
        url.query_pairs_mut().append_pair("page", id);
    }
    let origin = base.origin();
    let script = include_str!("desktop.js")
        .replace("__FLOWX_ORIGIN__", &origin.ascii_serialization())
        .replace("__FLOWX_SERVER_KEY__", &app.state::<Desktop>().server_key)
        .replace("__FLOWX_LABEL__", label)
        .replace(
            "__FLOWX_PLUGINS__",
            &desktop_plugins(label, &app.state::<host::AppDirectory>().path),
        );
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .disable_drag_drop_handler()
        .title("Flowx")
        .visible(false)
        .background_color(tauri::window::Color(4, 6, 13, 255))
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        // Align the traffic lights with the center of the 44pt workbench title bar.
        .traffic_light_position(LogicalPosition::new(13., 24.))
        .min_inner_size(360., 300.);
    let builder = match app.state::<Desktop>().windows.load(label) {
        Some(frame) => {
            let builder = builder.inner_size(frame.size.width as f64, frame.size.height as f64);
            if frame.reachable(app) {
                builder.position(frame.position.x as f64, frame.position.y as f64)
            } else {
                builder.prevent_overflow().center()
            }
        }
        None => builder
            .inner_size(size.width as f64, size.height as f64)
            .center(),
    };
    let window = builder
        .initialization_script(script)
        .on_navigation(move |url| url.origin() == origin && url.path() == "/")
        .on_page_load(|window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                resource::clear(window.label());
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    file_input::install(&window);
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let _ = show_initial_frame(&window);
    });
    Ok(())
}

fn show_initial_frame(window: &WebviewWindow) -> tauri::Result<()> {
    if !window.is_visible()? && !window.is_minimized()? {
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

fn focus(window: &WebviewWindow) -> tauri::Result<()> {
    if !window.is_visible()? && !window.is_minimized()? {
        return Ok(());
    }
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

#[tauri::command]
async fn window_action(
    window: WebviewWindow,
    state: State<'_, Desktop>,
    action: Action,
) -> Result<(), String> {
    let app = window.app_handle();
    if matches!(action, Action::DismissDecoration) {
        return decoration::dismiss(&window);
    }
    if !valid_id(window.label(), false) {
        return Err("Not a workbench window".into());
    }
    if !matches!(action, Action::FirstFrame) && update::blocked(app) {
        return Err("Flowx is updating".into());
    }
    let target = |label: Option<String>| match label {
        None => Ok(window.clone()),
        Some(id) if !valid_id(&id, false) => Err("Invalid window label".into()),
        Some(id) => app
            .get_webview_window(&id)
            .ok_or_else(|| format!("Unknown window {id}")),
    };
    match action {
        Action::SetDecoration { view } => return decoration::set(&window, &state.base, view),
        Action::DismissDecoration => unreachable!(),
        Action::FirstFrame => show_initial_frame(&window),
        Action::Restart => return update::restart(app).await,
        Action::OpenExternal { url } => {
            if !external_link(&state.base, &url) {
                return Err("Unsupported external link".into());
            }
            return open::that_detached(url.as_str()).map_err(|e| e.to_string());
        }
        Action::Open {
            label,
            page,
            width,
            height,
        } => {
            return open(
                app,
                &state.base,
                &label,
                page.as_deref(),
                width.unwrap_or(1040),
                height.unwrap_or(760),
            );
        }
        Action::Resize {
            label,
            width,
            height,
        } => target(label)?.set_size(size(width, height)?),
        Action::Focus { label } => focus(&target(label)?),
        Action::Minimize { label } => target(label)?.minimize(),
        Action::ToggleMaximize { label } => {
            let win = target(label)?;
            if win.is_maximized().map_err(|e| e.to_string())? {
                win.unmaximize()
            } else {
                win.maximize()
            }
        }
        Action::Close { label } => target(label)?.close(),
        Action::StartDragging => window.start_dragging(),
    }
    .map_err(|e| e.to_string())
}

fn start_workbench(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let server_key = uuid::Uuid::new_v4().to_string();
    let (host, base) = Host::launch(app, &server_key)?;
    update::setup(app);
    let capability = CapabilityBuilder::new("workbench")
        .local(false)
        .remote(base.to_string())
        .window("*")
        .permission("allow-workbench-windows")
        .permission("allow-open-with")
        .permission("allow-workbench-updates");
    app.add_capability(capability)?;
    app.add_capability(
        CapabilityBuilder::new("welcome")
            .local(false)
            .remote(base.to_string())
            .window("main")
            .permission("allow-welcome"),
    )?;
    app.add_capability(
        CapabilityBuilder::new("status-panel")
            .local(false)
            .remote(base.to_string())
            .window("__status")
            .permission("allow-status-panel"),
    )?;
    app.manage(Desktop {
        base: base.clone(),
        server_key,
        host: Mutex::new(Some(host)),
        windows: window_state::WindowState::new(&app.state::<host::AppDirectory>().path),
    });
    open(app, &base, "main", None, 1320, 860)?;
    tray::setup(app, &base)?;
    Ok(())
}

fn workbench_count(app: &AppHandle) -> usize {
    app.webview_windows()
        .keys()
        .filter(|label| valid_id(label, false))
        .count()
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tapd::init());
    builder
        .invoke_handler(tauri::generate_handler![
            window_action,
            open_with::file_action,
            resource::resource_page,
            welcome::welcome_action,
            tray::status_action,
            update::update_action
        ])
        .setup(|app| {
            app.manage(host::AppDirectory::lock(app.handle())?);
            start_workbench(app.handle())
        })
        .build(tauri::generate_context!())
        .expect("Could not launch Flowx")
        .run(|app, event| match event {
            RunEvent::ExitRequested {
                api, code: None, ..
            } if update::defer_exit(app) => {
                api.prevent_exit();
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                let _ = tray::restore(app);
            }
            RunEvent::WindowEvent { label, event, .. } if valid_id(&label, false) => {
                app.state::<Desktop>().windows.track(app, &label, &event);
                if let tauri::WindowEvent::CloseRequested { api, .. } = &event {
                    if update::blocked(app) {
                        api.prevent_close();
                        return;
                    }
                    if label == "main" {
                        api.prevent_close();
                        if let Some(main) = app.get_webview_window(&label) {
                            let _ = main.minimize();
                        }
                    }
                }
                decoration::track(app, &label, &event);
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    resource::clear(&label);
                }
                if matches!(event, tauri::WindowEvent::Destroyed)
                    && workbench_count(app) == 0
                    && !app.webview_windows().is_empty()
                {
                    app.exit(0);
                }
            }
            RunEvent::Exit => {
                if let Some(desktop) = app.try_state::<Desktop>() {
                    desktop.windows.save_all(app);
                    desktop.host.lock().unwrap().take();
                }
                if let Some(directory) = app.try_state::<host::AppDirectory>() {
                    directory.unlock();
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_external_web_mail_and_phone_links_reach_the_system_opener() {
        let base = Url::parse("http://127.0.0.1:4567/").unwrap();
        for href in [
            "https://open-meteo.com/",
            "http://example.com/",
            "mailto:me@example.org",
            "tel:+123456",
        ] {
            let Action::OpenExternal { url } = serde_json::from_value(serde_json::json!({
                "type": "openExternal", "url": href
            }))
            .unwrap() else {
                panic!("wrong action")
            };
            assert!(external_link(&base, &url));
        }
        for href in [
            "/?page=settings",
            "/api/nodes",
            "file:///tmp/file",
            "javascript:alert(1)",
            "data:text/html,test",
            "custom:action",
        ] {
            assert!(!external_link(&base, &base.join(href).unwrap()));
        }
    }

    #[test]
    fn window_arguments_are_bounded_and_do_not_accept_urls() {
        assert!(valid_id("chat_2", false));
        assert!(!valid_id("__tapd-private", false));
        assert!(!valid_id("my-plugin.chat_2", false));
        assert!(valid_id("my-plugin.chat_2", true));
        for value in ["", "https://example.com", "../other", "a'b", "a?b"] {
            assert!(!valid_id(value, true));
        }
        assert!(size(800, 600).is_ok());
        assert!(size(0, 600).is_err());
        assert!(size(800, u32::MAX).is_err());
    }
}
