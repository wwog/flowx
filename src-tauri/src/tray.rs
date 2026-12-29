use serde::Deserialize;
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{
    AppHandle, Manager, PhysicalPosition, Rect, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    utils::config::BackgroundThrottlingPolicy,
};

const PANEL: &str = "__status";
const ICON: &str = "flowx";
const WIDTH: f64 = 332.;
const HEIGHT: f64 = 128.;
const MAX_HEIGHT: f64 = 316.;

// 22 pt canvas at 2× with transparent margins around the 16 pt bird.
#[cfg(target_os = "macos")]
const MENU_ICON: tauri::image::Image<'static> = tauri::include_image!("icons/trayTemplate.png");

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    Status {
        workflows: u32,
        running: u32,
        waiting: u32,
        interrupted: u32,
    },
    Offline,
    Resize {
        height: u32,
    },
    OpenInterrupted,
    OpenDeviceLink {
        id: String,
    },
    Hide,
}

fn title(running: u32) -> Option<String> {
    (running > 0).then(|| format!(" {running} 运行中"))
}

pub fn restore(app: &AppHandle) -> tauri::Result<()> {
    if let Some(main) = app.get_webview_window("main") {
        main.unminimize()?;
        main.show()?;
        main.set_focus()?;
    }
    Ok(())
}

fn hide(panel: &WebviewWindow) -> tauri::Result<()> {
    let _ = panel.eval(
        "window.__flowxPanelOpen = false; window.dispatchEvent(new Event('flowx-panel-close'))",
    );
    panel.hide()
}

#[tauri::command]
pub fn status_action(window: WebviewWindow, action: Action) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("Not the status panel".into());
    }
    let app = window.app_handle();
    let (title, tooltip) = match action {
        Action::Hide => return hide(&window).map_err(|e| e.to_string()),
        Action::Resize { height } => {
            let height = f64::from(height).clamp(HEIGHT, MAX_HEIGHT);
            return resize(&window, height).map_err(|e| e.to_string());
        }
        Action::OpenInterrupted | Action::OpenDeviceLink { .. } => {
            hide(&window).map_err(|e| e.to_string())?;
            restore(app).map_err(|e| e.to_string())?;
            let main = app
                .get_webview_window("main")
                .ok_or("Missing main window")?;
            let script = if let Action::OpenDeviceLink { id } = action {
                let id = serde_json::to_string(&id).map_err(|e| e.to_string())?;
                format!(
                    "window.__flowxOpenDeviceLink = {id}; window.dispatchEvent(new Event('flowx-open-device-link'))"
                )
            } else {
                "window.__flowxOpenInterrupted = true; window.dispatchEvent(new Event('flowx-open-interrupted'))".into()
            };
            main.eval(script).map_err(|e| e.to_string())?;
            return Ok(());
        }
        Action::Offline => (Some(" 离线".into()), "Flowx · 暂时无法连接主机".into()),
        Action::Status {
            workflows,
            running,
            waiting,
            interrupted,
        } => (
            title(running),
            format!(
                "Flowx · {workflows} 条工作流 · {running} 运行中 · {waiting} 等待中 · {interrupted} 已中断"
            ),
        ),
    };
    let icon = app.tray_by_id(ICON).ok_or("Missing status icon")?;
    icon.set_title(title).map_err(|e| e.to_string())?;
    icon.set_tooltip(Some(tooltip)).map_err(|e| e.to_string())
}

// On desktops with a bottom taskbar, keep the bottom edge attached to the icon.
#[cfg(not(target_os = "macos"))]
#[derive(Default)]
struct BottomAnchor(std::sync::Mutex<Option<f64>>);

fn resize(panel: &WebviewWindow, height: f64) -> tauri::Result<()> {
    #[cfg(not(target_os = "macos"))]
    if let Some(bottom) = *panel.state::<BottomAnchor>().0.lock().unwrap() {
        let x = panel
            .outer_position()?
            .to_logical::<f64>(panel.scale_factor()?)
            .x;
        panel.set_position(tauri::LogicalPosition::new(x, bottom - height))?;
    }
    panel.set_size(tauri::LogicalSize::new(WIDTH, height))
}

fn fit(center: f64, width: f64, start: f64, available: f64) -> f64 {
    (center - width / 2.).clamp(start, start.max(start + available - width))
}

fn toggle(app: &AppHandle, position: PhysicalPosition<f64>, rect: Rect) -> tauri::Result<()> {
    let Some(panel) = app.get_webview_window(PANEL) else {
        return Ok(());
    };
    if panel.is_visible()? {
        return hide(&panel);
    }
    present(&panel, position, rect)?;
    panel
        .eval("window.__flowxPanelOpen = true; window.dispatchEvent(new Event('flowx-panel-open'))")
}

#[cfg(target_os = "macos")]
fn anchor(
    rect: Rect,
    scale: f64,
    frame: objc2_foundation::NSRect,
    area: objc2_foundation::NSRect,
) -> objc2_foundation::NSPoint {
    let icon = rect.position.to_logical::<f64>(scale);
    let bounds = rect.size.to_logical::<f64>(scale);
    let center = icon.x + bounds.width / 2.;
    let x = fit(center, WIDTH, area.origin.x + 6., area.size.width - 12.);
    let top = (frame.origin.y + frame.size.height - bounds.height)
        .min(area.origin.y + area.size.height)
        - 6.;
    objc2_foundation::NSPoint::new(x.round(), top)
}

#[cfg(target_os = "macos")]
fn present(panel: &WebviewWindow, _: PhysicalPosition<f64>, rect: Rect) -> tauri::Result<()> {
    use objc2::rc::Retained;
    use objc2_app_kit::{
        NSAnimatablePropertyContainer, NSAnimationContext, NSEvent, NSScreen, NSWindow, NSWorkspace,
    };
    use objc2_foundation::MainThreadMarker;

    let mtm = MainThreadMarker::new().expect("tray click runs on the main thread");
    // Tray events use backing pixels. AppKit uses points with the origin at bottom left.
    // Pick the clicked display before converting, even on mixed-scale desktops.
    let cursor = NSEvent::mouseLocation();
    let screen = NSScreen::screens(mtm)
        .iter()
        .find(|screen| {
            let frame = screen.frame();
            cursor.x >= frame.origin.x
                && cursor.x < frame.origin.x + frame.size.width
                && cursor.y >= frame.origin.y
                && cursor.y < frame.origin.y + frame.size.height
        })
        .or_else(|| NSScreen::mainScreen(mtm))
        .ok_or(tauri::Error::InvalidWindowHandle)?;
    let point = anchor(
        rect,
        screen.backingScaleFactor(),
        screen.frame(),
        screen.visibleFrame(),
    );
    // Retain the live panel only while positioning and presenting it on the main thread.
    let window = unsafe { Retained::retain(panel.ns_window()?.cast::<NSWindow>()) }
        .ok_or(tauri::Error::InvalidWindowHandle)?;
    window.setFrameTopLeftPoint(point);
    let animate = !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion();
    window.setAlphaValue(if animate { 0. } else { 1. });
    panel.show()?;
    panel.set_focus()?;
    if animate {
        NSAnimationContext::beginGrouping();
        NSAnimationContext::currentContext().setDuration(0.16);
        window.animator().setAlphaValue(1.);
        NSAnimationContext::endGrouping();
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn present(
    panel: &WebviewWindow,
    position: PhysicalPosition<f64>,
    rect: Rect,
) -> tauri::Result<()> {
    if let Some(screen) = panel.monitor_from_point(position.x, position.y)? {
        let scale = screen.scale_factor();
        let area = screen.work_area();
        let origin = area.position.to_logical::<f64>(scale);
        let size = area.size.to_logical::<f64>(scale);
        let icon = rect.position.to_logical::<f64>(scale);
        let bounds = rect.size.to_logical::<f64>(scale);
        let x = fit(
            icon.x + bounds.width / 2.,
            WIDTH,
            origin.x + 6.,
            size.width - 12.,
        );
        let below = icon.y + bounds.height + 6.;
        let bottom = (below + MAX_HEIGHT > origin.y + size.height).then_some(icon.y - 6.);
        *panel.state::<BottomAnchor>().0.lock().unwrap() = bottom;
        let y = bottom.map_or(below, |edge| edge - HEIGHT);
        panel.set_position(tauri::LogicalPosition::new(x, y.max(origin.y + 4.)))?;
    }
    panel.show()?;
    panel.set_focus()
}

pub fn setup(app: &AppHandle, base: &Url) -> tauri::Result<()> {
    #[cfg(not(target_os = "macos"))]
    app.manage(BottomAnchor::default());
    let url = base.join("flowx/status").unwrap();
    let menu = MenuBuilder::new(app)
        .text("tray-open", "打开 Flowx")
        .text("tray-check", "检查更新…")
        .separator()
        .text("tray-quit", "退出 Flowx")
        .build()?;
    let tray = TrayIconBuilder::with_id(ICON);
    #[cfg(target_os = "macos")]
    let tray = tray.icon_templated(MENU_ICON);
    #[cfg(not(target_os = "macos"))]
    let tray = tray.icon(
        app.default_window_icon()
            .expect("bundled Flowx icon")
            .clone(),
    );
    tray.tooltip("Flowx")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-open" => {
                let _ = restore(app);
            }
            "tray-check" => {
                let _ = restore(app);
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.eval("window.dispatchEvent(new Event('flowx-check-update'))");
                }
            }
            "tray-quit" => {
                if !crate::update::defer_exit(app) {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                rect,
                ..
            } = event
            {
                if let Err(error) = toggle(icon.app_handle(), position, rect) {
                    eprintln!("Could not show Flowx status: {error}");
                }
            }
        })
        .build(app)?;
    let panel = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::External(url.clone()))
        .title("Flowx 状态")
        .inner_size(WIDTH, HEIGHT)
        .visible(false)
        .focused(false)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .effects(
            EffectsBuilder::new()
                .effect(Effect::Popover)
                .state(EffectState::Active)
                .radius(18.)
                .build(),
        )
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .on_navigation(move |target| target == &url)
        .initialization_script(
            include_str!("status.js")
                .replace("__FLOWX_ORIGIN__", &base.origin().ascii_serialization())
                .replace(
                    "__FLOWX_SERVER_KEY__",
                    &app.state::<crate::Desktop>().server_key,
                )
                .replace("__FLOWX_VERSION__", &app.package_info().version.to_string()),
        )
        .build()?;
    let window = panel.clone();
    panel.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            let _ = hide(&window);
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = hide(&window);
        }
        _ => {}
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn menu_icon_is_a_padded_monochrome_template() {
        assert_eq!((MENU_ICON.width(), MENU_ICON.height()), (44, 44));
        let mut opaque = 0;
        for (i, pixel) in MENU_ICON.rgba().chunks_exact(4).enumerate() {
            if pixel[3] > 0 {
                assert_eq!(&pixel[..3], &[0, 0, 0]);
                assert!((5..39).contains(&(i % 44)) && (6..38).contains(&(i / 44)));
                if pixel[3] == 255 {
                    opaque += 1;
                }
            }
        }
        assert!(opaque > 0);
    }

    #[test]
    fn compact_title_prioritizes_live_runs() {
        assert_eq!(title(0), None);
        assert_eq!(title(2).as_deref(), Some(" 2 运行中"));
        assert!(!crate::valid_id(PANEL, false));
    }

    #[test]
    fn panel_fits_both_edges_and_negative_display_origins() {
        assert_eq!(fit(800., WIDTH, 6., 1400.), 634.);
        assert_eq!(fit(10., WIDTH, 6., 1400.), 6.);
        assert_eq!(fit(-20., WIDTH, -1500., 1494.), -338.);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn retina_panel_is_centered_six_points_below_the_menu_item() {
        use objc2_foundation::{NSPoint, NSRect, NSSize};
        let rect = Rect {
            position: PhysicalPosition::new(2366, 0).into(),
            size: tauri::PhysicalSize::new(76, 60).into(),
        };
        let frame = NSRect::new(NSPoint::new(0., 0.), NSSize::new(1920., 1080.));
        let area = NSRect::new(NSPoint::new(0., 0.), NSSize::new(1920., 1050.));
        let point = anchor(rect, 2., frame, area);
        assert_eq!(point.x + WIDTH / 2., 1202.);
        assert_eq!(point.y, 1044.);
    }
}
