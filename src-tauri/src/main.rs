mod decoration;
mod host;
#[cfg(target_os = "macos")]
mod tapd;
mod update;

use host::Host;
use serde::Deserialize;
use std::sync::Mutex;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, RunEvent, State, TitleBarStyle, Url,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::CapabilityBuilder,
};

struct Desktop {
    base: Url,
    host: Mutex<Option<Host>>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    FirstFrame,
    SetDecoration {
        view: Option<String>,
    },
    DismissDecoration,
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

fn size(width: u32, height: u32) -> Result<LogicalSize<u32>, String> {
    if !(360..=8192).contains(&width) || !(300..=8192).contains(&height) {
        return Err("Window size must be between 360×300 and 8192×8192".into());
    }
    Ok(LogicalSize::new(width, height))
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
        .replace("__FLOWX_LABEL__", label)
        .replace("__FLOWX_PLUGINS__", &update::plugins(app));
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("Flowx")
        .visible(false)
        .background_color(tauri::window::Color(4, 6, 13, 255))
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(16., 20.))
        .inner_size(size.width as f64, size.height as f64)
        .min_inner_size(360., 300.)
        .center()
        .initialization_script(script)
        .on_navigation(move |url| url.origin() == origin && url.path() == "/")
        .build()
        .map_err(|e| e.to_string())?;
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
    let (host, base) = Host::launch(app)?;
    let mut capability = CapabilityBuilder::new("workbench")
        .local(false)
        .remote(base.to_string())
        .window("*")
        .permission("allow-workbench-windows");
    if update::setup(app) {
        capability = capability.permission("allow-workbench-updates");
    }
    app.add_capability(capability)?;
    app.manage(Desktop {
        base: base.clone(),
        host: Mutex::new(Some(host)),
    });
    open(app, &base, "main", None, 1320, 860)?;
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
            RunEvent::WindowEvent {
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if update::blocked(app) || (workbench_count(app) == 1 && update::defer_exit(app)) => {
                api.prevent_close();
            }
            RunEvent::WindowEvent { label, event, .. } if valid_id(&label, false) => {
                decoration::track(app, &label, &event);
                if matches!(event, tauri::WindowEvent::Destroyed)
                    && workbench_count(app) == 0
                    && !app.webview_windows().is_empty()
                {
                    app.exit(0);
                }
            }
            RunEvent::Exit => {
                if let Some(desktop) = app.try_state::<Desktop>() {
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
