use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos::position;

const PREFIX: &str = "__decoration-";
const PATH: &str = "/api/festivals/decoration/";

fn pieces(id: &str) -> Result<&'static [&'static str], String> {
    match id {
        "spring" => Ok(&["spring-left", "spring-right", "spring-top"]),
        "christmas" => Ok(&["christmas"]),
        "national" => Ok(&["national"]),
        "labour" => Ok(&["labour"]),
        "new-year" => Ok(&["new-year"]),
        _ => Err("Unknown decoration view".into()),
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl Rect {
    fn right(self) -> i32 {
        self.x + self.w
    }
    fn bottom(self) -> i32 {
        self.y + self.h
    }
}

// Logical coordinates on the parent monitor. Keep interactive edges unobstructed.
fn placement(piece: &str, owner: Rect, screen: Rect) -> Option<Rect> {
    let above = owner.y - screen.y;
    let left = owner.x - screen.x;
    let right = screen.right() - owner.right();
    let middle = owner.x + owner.w / 2;
    let rect = match piece {
        "spring-left" | "spring-right" => {
            let w = (left.min(right) + 4).min(owner.h / 9).min(52);
            if w < 30 {
                return None;
            }
            let h = w * 280 / 48;
            let x = if piece == "spring-left" {
                owner.x - w + 4
            } else {
                owner.right() - 4
            };
            Rect {
                x,
                y: owner.y + (owner.h - h) / 3,
                w,
                h,
            }
        }
        "spring-top" => {
            let h = (above + 12).min(72);
            if h < 36 {
                return None;
            }
            let w = h * 240 / 72;
            Rect {
                x: middle - w / 2,
                y: owner.y - h + 12,
                w,
                h,
            }
        }
        "christmas" => {
            if above.max(right) < 20 {
                return None;
            }
            // Keep the brim at the same point on the corner, including on first show.
            let inset = above.clamp(32, 80);
            let side = (inset * 3 + 1) / 2;
            Rect {
                // At minimum size, let the brim slide onto the side instead of covering controls.
                x: owner.right() - above.clamp(4, inset),
                y: owner.y - inset,
                w: side,
                h: side,
            }
        }
        "national" | "labour" | "new-year" if above >= 30 => {
            let (max_width, band) = match piece {
                "national" => (472, 324),
                "labour" => (326, 372),
                _ => (360, 299),
            };
            let w = max_width.min(owner.w - 24).min((above + 3) * 1536 / band);
            let h = w * band / 1536;
            let x = match piece {
                "national" => middle - w / 2,
                "labour" => owner.x + 6,
                _ => owner.right() - w - 18,
            };
            Rect {
                x,
                y: owner.y - h + 3,
                w,
                h,
            }
        }
        "national" | "labour" | "new-year" => {
            let side = (right.max(left) + 6).min(76);
            if side < 40 {
                return None;
            }
            let x = if right >= left {
                owner.right() - 6
            } else {
                owner.x - side + 6
            };
            Rect {
                x,
                y: owner.y + 8,
                w: side,
                h: side,
            }
        }
        _ => return None,
    };
    if rect.w > screen.w || rect.h > screen.h {
        return None;
    }
    let x = rect.x.clamp(screen.x, screen.right() - rect.w);
    let y = rect.y.clamp(screen.y, screen.bottom() - rect.h);
    if (x - rect.x).abs() > rect.w / 2 || (y - rect.y).abs() > rect.h * 2 / 3 {
        return None;
    }
    Some(Rect { x, y, ..rect })
}

#[cfg(not(target_os = "macos"))]
fn position(owner: &WebviewWindow, child: &WebviewWindow, piece: &str) -> tauri::Result<()> {
    use tauri::{PhysicalPosition, PhysicalSize};
    if !owner.is_visible()? || owner.is_minimized()? || owner.is_fullscreen()? {
        return child.hide();
    }
    let Some(screen) = owner.current_monitor()? else {
        return child.hide();
    };
    let scale = owner.scale_factor()?;
    let logical = |pos: PhysicalPosition<i32>, size: PhysicalSize<u32>| {
        let pos = pos.to_logical::<i32>(scale);
        let size = size.to_logical::<i32>(scale);
        Rect {
            x: pos.x,
            y: pos.y,
            w: size.width,
            h: size.height,
        }
    };
    let work = screen.work_area();
    let parent = logical(owner.outer_position()?, owner.outer_size()?);
    let Some(rect) = placement(piece, parent, logical(work.position, work.size)) else {
        return child.hide();
    };
    let size = tauri::LogicalSize::new(rect.w, rect.h).to_physical::<u32>(scale);
    if child.outer_size()? != size {
        child.set_size(size)?;
    }
    let point = tauri::LogicalPosition::new(rect.x, rect.y).to_physical::<i32>(scale);
    if child.outer_position()? != point {
        child.set_position(point)?;
    }
    if !child.is_visible()? {
        child.show()?;
    }
    Ok(())
}

fn parts(label: &str) -> Option<(&str, &str)> {
    label.strip_prefix(PREFIX)?.rsplit_once("--")
}

pub fn track(app: &AppHandle, label: &str, event: &WindowEvent) {
    if !matches!(
        event,
        WindowEvent::Moved(_)
            | WindowEvent::Resized(_)
            | WindowEvent::ScaleFactorChanged { .. }
            | WindowEvent::Focused(true)
            | WindowEvent::Destroyed
    ) {
        return;
    }
    #[cfg(target_os = "macos")]
    if matches!(event, WindowEvent::Moved(_)) {
        return macos::schedule(app, label);
    }
    sync(app, label, matches!(event, WindowEvent::Destroyed));
}

fn sync(app: &AppHandle, label: &str, destroyed: bool) {
    let windows = app.webview_windows();
    for (id, child) in &windows {
        let Some((parent, piece)) = parts(id) else {
            continue;
        };
        if parent != label {
            continue;
        }
        if destroyed {
            let _ = child.destroy();
        } else if let Some(owner) = windows.get(label) {
            let _ = position(owner, child, piece);
        }
    }
}

pub fn set(owner: &WebviewWindow, base: &Url, view: Option<String>) -> Result<(), String> {
    let requested = view.as_deref().map(pieces).transpose()?.unwrap_or_default();
    let windows = owner.app_handle().webview_windows();
    for (id, child) in &windows {
        if let Some((label, piece)) = parts(id)
            && label == owner.label()
            && !requested.contains(&piece)
        {
            child.destroy().map_err(|e| e.to_string())?;
        }
    }
    for &piece in requested {
        let label = format!("{PREFIX}{}--{piece}", owner.label());
        let child = match windows.get(&label) {
            Some(existing) => existing.clone(),
            None => create(owner, label, base, piece).map_err(|e| e.to_string())?,
        };
        position(owner, &child, piece).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn create(
    owner: &WebviewWindow,
    label: String,
    base: &Url,
    piece: &str,
) -> tauri::Result<WebviewWindow> {
    let mut url = base.clone();
    url.set_path(&format!("{PATH}{piece}"));
    let builder =
        WebviewWindowBuilder::new(owner.app_handle(), label, WebviewUrl::External(url.clone()));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.parent(owner)?;
    #[cfg(target_os = "macos")]
    let builder = builder.on_page_load(|window, load| {
        if load.event() == tauri::webview::PageLoadEvent::Finished {
            macos::track_hover(&window);
        }
    });
    builder
        .visible(false)
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .inner_size(96., 96.)
        .initialization_script(r#"
            if (window === window.top) document.addEventListener('click', event => {
                if (event.target.closest('button')) {
                    window.__TAURI_INTERNALS__.invoke('window_action', { action: { type: 'dismissDecoration' } })
                }
            })
        "#)
        .on_navigation(move |u| u == &url)
        .build()
}

pub fn dismiss(child: &WebviewWindow) -> Result<(), String> {
    let (label, piece) = parts(child.label()).ok_or("Not a decoration")?;
    let owner = child
        .app_handle()
        .get_webview_window(label)
        .ok_or("No owner")?;
    let view = if piece.starts_with("spring-") {
        "spring"
    } else {
        piece
    };
    if !pieces(view)?.contains(&piece) {
        return Err("Invalid view".into());
    }
    owner
        .eval(format!(
            "window.dispatchEvent(new CustomEvent('flowx-decoration-close', {{detail:'{view}'}}))"
        ))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    const PARENT: Rect = Rect {
        x: 150,
        y: 155,
        w: 1120,
        h: 740,
    };
    const SCREEN: Rect = Rect {
        x: 0,
        y: 30,
        w: 1440,
        h: 940,
    };

    #[test]
    fn accepts_only_the_five_local_views() {
        for id in ["labour", "new-year", "national", "christmas", "spring"] {
            assert!(pieces(id).is_ok());
        }
        for id in ["qixi", "https://example.com", "../spring", "spring?a", ""] {
            assert!(pieces(id).is_err());
        }
        assert_eq!(
            parts("__decoration-main--dev--spring-left"),
            Some(("main--dev", "spring-left"))
        );
        assert_eq!(parts("main"), None);
    }

    #[test]
    fn couplets_frame_both_sides_with_a_centered_lintel() {
        let [a, b, c] = pieces("spring").unwrap() else {
            panic!()
        };
        let left = placement(a, PARENT, SCREEN).unwrap();
        let right = placement(b, PARENT, SCREEN).unwrap();
        let top = placement(c, PARENT, SCREEN).unwrap();
        assert_eq!(left.right(), PARENT.x + 4);
        assert_eq!(right.x, PARENT.right() - 4);
        assert_eq!(left.y, right.y);
        assert_eq!(top.x + top.w / 2, PARENT.x + PARENT.w / 2);
        for piece in [a, b, c] {
            assert!(placement(piece, SCREEN, SCREEN).is_none());
        }
    }

    #[test]
    fn hat_keeps_its_anchor_from_the_centered_window_to_full_size() {
        let mut previous: Option<i32> = None;
        for gap in 0..=125 {
            let owner = Rect {
                y: SCREEN.y + gap,
                ..PARENT
            };
            let hat = placement("christmas", owner, SCREEN).unwrap();
            let offset = owner.right() - hat.x;
            if gap >= 32 {
                assert_eq!(offset, owner.y - hat.y);
                assert_eq!(offset, hat.w * 2 / 3);
            } else {
                assert_eq!(hat.y, SCREEN.y);
                assert_eq!(hat.w, 48);
            }
            assert_eq!(hat.w, hat.h);
            assert!(hat.y >= SCREEN.y);
            if let Some(last) = previous {
                assert!((offset - last).abs() <= 1);
            }
            previous = Some(offset);
        }
        let hat = placement("christmas", PARENT, SCREEN).unwrap();
        assert_eq!(
            (hat.x, hat.y, hat.w),
            (PARENT.right() - 80, PARENT.y - 80, 120)
        );
        let moved = Rect {
            x: PARENT.x - 100,
            y: PARENT.y + 20,
            ..PARENT
        };
        assert_eq!(
            placement("christmas", moved, SCREEN),
            Some(Rect {
                x: hat.x - 100,
                y: hat.y + 20,
                ..hat
            })
        );
        assert_eq!(placement("christmas", SCREEN, SCREEN), None);
    }

    #[test]
    fn ledges_preserve_proportions_and_collapse_beside_the_window() {
        for piece in ["national", "labour", "new-year"] {
            let ledge = placement(piece, PARENT, SCREEN).unwrap();
            assert_eq!(ledge.bottom(), PARENT.y + 3);
            assert!(ledge.w >= 4 * ledge.h);
            let moved = Rect { y: 30, ..PARENT };
            let badge = placement(piece, moved, SCREEN).unwrap();
            assert_eq!(badge.w, badge.h);
            assert!(badge.x > moved.right() - 10);
        }
        let hat = placement("christmas", PARENT, SCREEN).unwrap();
        assert!(hat.y < PARENT.y && hat.right() > PARENT.right());
        let other = Rect { x: -1440, ..SCREEN };
        let window = Rect {
            x: -1160,
            y: 32,
            ..PARENT
        };
        assert_eq!(placement("christmas", window, other).unwrap().right(), 0);
    }
}
