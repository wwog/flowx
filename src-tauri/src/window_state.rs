use crate::{size, valid_id};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow, WindowEvent};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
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

struct Cache {
    path: PathBuf,
    frames: Frames,
    dirty: bool,
    scheduled: bool,
}

impl Cache {
    fn flush(&mut self) {
        self.scheduled = false;
        if self.dirty {
            match write(&self.path, &self.frames) {
                Ok(()) => self.dirty = false,
                Err(error) => eprintln!("Could not save window positions: {error}"),
            }
        }
    }
}

#[derive(Clone)]
pub struct WindowState(Arc<Mutex<Cache>>);

impl WindowState {
    pub fn new(directory: &Path) -> Self {
        let path = directory.join("window-state.json");
        Self(Arc::new(Mutex::new(Cache {
            frames: read(&path),
            path,
            dirty: false,
            scheduled: false,
        })))
    }

    pub fn load(&self, label: &str) -> Option<Frame> {
        self.0
            .lock()
            .unwrap()
            .frames
            .get(label)
            .cloned()
            .filter(|frame| size(frame.size.width, frame.size.height).is_ok())
    }

    fn remember(&self, label: &str, frame: Frame) {
        let mut cache = self.0.lock().unwrap();
        if size(frame.size.width, frame.size.height).is_err()
            || cache.frames.get(label) == Some(&frame)
        {
            return;
        }
        cache.frames.insert(label.to_owned(), frame);
        cache.dirty = true;
        if cache.scheduled {
            return;
        }
        // Dev restarts can skip Exit. Batch drag events without postponing the
        // write indefinitely, and always flush the latest frame for each label.
        cache.scheduled = true;
        let state = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            std::thread::sleep(Duration::from_millis(80));
            let mut cache = state.0.lock().unwrap();
            if cache.scheduled {
                cache.flush();
            }
        });
    }

    fn capture(&self, window: &WebviewWindow) {
        if valid_id(window.label(), false)
            && matches!(window.is_fullscreen(), Ok(false))
            && matches!(window.is_minimized(), Ok(false))
            && let Ok(frame) = Frame::capture(window)
        {
            self.remember(window.label(), frame);
        }
    }

    pub fn track(&self, app: &AppHandle, label: &str, event: &WindowEvent) {
        if matches!(
            event,
            WindowEvent::Resized(_)
                | WindowEvent::Moved(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::CloseRequested { .. }
        ) && let Some(window) = app.get_webview_window(label)
        {
            self.capture(&window);
        }
        if matches!(event, WindowEvent::CloseRequested { .. }) {
            self.flush();
        }
    }

    pub fn save_all(&self, app: &AppHandle) {
        for window in app.webview_windows().values() {
            self.capture(window);
        }
        self.flush();
    }

    fn flush(&self) {
        self.0.lock().unwrap().flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dragging_persists_the_latest_valid_frames_without_close_or_exit() {
        let dir = tempfile::tempdir().unwrap();
        let state = WindowState::new(dir.path());
        let frame = |width| Frame {
            position: LogicalPosition::new(1200 - width as i32, 60),
            size: LogicalSize::new(width, 720),
        };
        state.remember("main", frame(800));
        state.remember("settings", frame(640));
        state.remember("main", frame(980));
        state.remember("main", frame(0));
        assert_eq!(state.load("main"), Some(frame(980)));

        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            let restarted = WindowState::new(dir.path());
            if restarted.load("main") == Some(frame(980)) {
                assert_eq!(restarted.load("settings"), Some(frame(640)));
                break;
            }
            assert!(std::time::Instant::now() < deadline, "resize was not saved");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn immediate_flush_does_not_leave_a_stale_write_after_restart() {
        let dir = tempfile::tempdir().unwrap();
        let state = WindowState::new(dir.path());
        let mut frame = Frame {
            position: LogicalPosition::new(60, 60),
            size: LogicalSize::new(980, 720),
        };
        state.remember("main", frame.clone());
        state.flush();
        let restarted = WindowState::new(dir.path());
        assert_eq!(restarted.load("main"), Some(frame.clone()));
        frame.size.height = 800;
        restarted.remember("main", frame.clone());
        restarted.flush();
        state.flush();
        assert_eq!(WindowState::new(dir.path()).load("main"), Some(frame));
    }

    #[test]
    fn a_failed_write_is_retried_at_close_even_without_another_resize() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("unavailable");
        let state = WindowState::new(&path);
        let frame = Frame {
            position: LogicalPosition::new(60, 60),
            size: LogicalSize::new(980, 720),
        };
        state.remember("main", frame.clone());
        state.flush();
        fs::create_dir(&path).unwrap();
        state.flush();
        assert_eq!(WindowState::new(&path).load("main"), Some(frame));
    }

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
