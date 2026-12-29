use crate::{host::AppDirectory, update};
use serde::Deserialize;
use std::{fs, path::Path};
use tauri::{Manager, State, WebviewWindow, ipc::Response};

// Native first-run state belongs to this desktop installation, independent of
// the active host, its port and the application version.
const SEEN: &str = "welcome-seen";
const VIDEO: &[u8] = include_bytes!("../../docs/media/flowx.mp4");

pub fn pending(label: &str, directory: &Path) -> bool {
    label == "main" && matches!(directory.join(SEEN).try_exists(), Ok(false))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Video,
    Seen,
}

#[tauri::command]
pub async fn welcome_action(
    window: WebviewWindow,
    directory: State<'_, AppDirectory>,
    action: Action,
) -> Result<Response, String> {
    // A reload can reuse the initialization script from before dismissal.
    if !pending(window.label(), &directory.path) {
        return Ok(Response::new(Vec::new()));
    }
    match action {
        Action::Video if !update::blocked(window.app_handle()) => {
            return Ok(Response::new(VIDEO.to_vec()));
        }
        Action::Video => (),
        Action::Seen => fs::write(directory.path.join(SEEN), []).map_err(|e| e.to_string())?,
    }
    Ok(Response::new(Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_unseen_main_window_gets_the_introduction() {
        let dir = tempfile::tempdir().unwrap();
        let names = |label| {
            let plugins: Vec<serde_json::Value> =
                serde_json::from_str(&crate::desktop_plugins(label, dir.path())).unwrap();
            plugins
                .into_iter()
                .map(|p| p["name"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(names("settings"), ["ui-update", "ui-open-with"]);
        assert_eq!(names("main"), ["ui-update", "ui-open-with", "ui-welcome"]);
        assert_eq!(&VIDEO[4..8], b"ftyp");
        fs::write(dir.path().join(SEEN), []).unwrap();
        assert!(!pending("main", dir.path()));
        assert_eq!(names("main"), ["ui-update", "ui-open-with"]);
    }
}
