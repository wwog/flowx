use crate::{host::AppDirectory, size, valid_id};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io, path::Path};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow};

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub position: LogicalPosition<i32>,
    pub size: LogicalSize<u32>,
}

impl Frame {
    fn capture(window: &WebviewWindow) -> tauri::Result<Self> {
        let scale = window.scale_factor()?;
        Ok(Self {
            position: window.outer_position()?.to_logical(scale),
            size: window.inner_size()?.to_logical(scale),
        })
    }

    fn title_bar_visible(&self, origin: LogicalPosition<i32>, screen: LogicalSize<u32>) -> bool {
        let x = i64::from(self.position.x) - i64::from(origin.x);
        let y = i64::from(self.position.y) - i64::from(origin.y);
        let visible = (x + i64::from(self.size.width)).min(i64::from(screen.width)) - x.max(0);
        visible >= 96 && y >= 0 && y + 32 <= i64::from(screen.height)
    }

    pub fn reachable(&self, app: &AppHandle) -> bool {
        app.available_monitors().is_ok_and(|monitors| {
            monitors.iter().any(|monitor| {
                let area = monitor.work_area();
                let scale = monitor.scale_factor();
                self.title_bar_visible(area.position.to_logical(scale), area.size.to_logical(scale))
            })
        })
    }
}

type Frames = BTreeMap<String, Frame>;

fn read(path: &Path) -> Frames {
    fs::read(path)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

fn write(path: &Path, frames: &Frames) -> io::Result<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec(frames)?)?;
    fs::rename(temp, path)
}

pub fn load(app: &AppHandle, label: &str) -> Option<Frame> {
    let path = app.state::<AppDirectory>().path.join("window-state.json");
    read(&path)
        .remove(label)
        .filter(|frame| size(frame.size.width, frame.size.height).is_ok())
}

pub fn save(app: &AppHandle, closing: Option<&str>) {
    let path = app.state::<AppDirectory>().path.join("window-state.json");
    let mut frames = read(&path);
    let mut changed = false;
    for (label, window) in app.webview_windows() {
        if !valid_id(&label, false) || closing.is_some_and(|id| id != label) {
            continue;
        }
        if window.is_fullscreen().unwrap_or(false) {
            continue;
        }
        if let Ok(frame) = Frame::capture(&window)
            && size(frame.size.width, frame.size.height).is_ok()
            && frames.get(&label) != Some(&frame)
        {
            frames.insert(label, frame);
            changed = true;
        }
    }
    if changed && let Err(error) = write(&path, &frames) {
        eprintln!("Could not save window positions: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separate_windows_survive_close_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window-state.json");
        assert!(read(&path).is_empty());
        fs::write(&path, b"{").unwrap();
        let mut frames = read(&path);
        assert!(frames.is_empty());
        frames.insert(
            "main".into(),
            Frame {
                position: LogicalPosition::new(-1020, 60),
                size: LogicalSize::new(980, 720),
            },
        );
        write(&path, &frames).unwrap();
        let mut reopened = read(&path);
        reopened.insert(
            "settings".into(),
            Frame {
                position: LogicalPosition::new(200, 100),
                size: LogicalSize::new(800, 600),
            },
        );
        write(&path, &reopened).unwrap();
        let restored = read(&path);
        assert_eq!(restored["main"], frames["main"]);
        assert_eq!(restored["settings"], reopened["settings"]);
    }

    #[test]
    fn missing_monitor_requires_recentering_but_straddling_screens_does_not() {
        let mut frame = Frame {
            position: LogicalPosition::new(-1020, 60),
            size: LogicalSize::new(980, 720),
        };
        let screen = LogicalSize::new(1440, 900);
        let primary = LogicalPosition::new(0, 30);
        assert!(frame.title_bar_visible(LogicalPosition::new(-1440, 30), screen));
        assert!(!frame.title_bar_visible(primary, screen));
        frame.position.x = -200;
        assert!(frame.title_bar_visible(primary, screen));
        frame.position.y = -100;
        assert!(!frame.title_bar_visible(primary, screen));
    }
}
