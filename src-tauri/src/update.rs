use crate::{host::AppDirectory, start_workbench};
use semver::Version;
use serde::Deserialize;
use std::{
    fs, io,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, async_runtime::block_on,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const LABEL: &str = "flowx-update";
const MARKER: &str = include_str!("../../releases/force-marker.txt");
const INTERVAL: Duration = Duration::from_secs(6 * 3600);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Default)]
struct Gate {
    blocked: AtomicBool,
    installing: AtomicBool,
}

pub fn blocked(app: &AppHandle) -> bool {
    app.try_state::<Gate>()
        .is_some_and(|g| g.blocked.load(Ordering::Acquire))
}

pub fn installing(app: &AppHandle) -> bool {
    app.try_state::<Gate>()
        .is_some_and(|g| g.installing.load(Ordering::Acquire))
}

fn required(notes: &str) -> bool {
    notes.lines().any(|line| line.trim() == MARKER.trim())
}

fn display_notes(notes: &str) -> String {
    notes
        .replace(MARKER.trim(), "")
        .trim()
        .chars()
        .take(600)
        .collect()
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
}

// Read the exact tag corresponding to the manifest even if another release went live.
async fn release_notes(version: &str) -> Option<String> {
    let tag = format!("v{version}");
    let release = reqwest::Client::new()
        .get(format!(
            "https://api.github.com/repos/wwog/flowx/releases/tags/{tag}"
        ))
        .header("User-Agent", "Flowx-Desktop")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json::<Release>()
        .await
        .ok()?;
    if release.draft || release.prerelease || release.tag_name != tag {
        return None;
    }
    release.body
}

fn minimum(version: &Version, notes: &str, inherited: Option<&str>) -> Result<Option<Version>> {
    let prior = inherited.map(Version::parse).transpose()?;
    if prior.as_ref().is_some_and(|v| v > version) {
        return Err("Minimum version exceeds the available version".into());
    }
    Ok(if required(notes) {
        Some(version.clone())
    } else {
        prior
    })
}

fn read_minimum(path: &Path) -> Result<Option<Version>> {
    match fs::read_to_string(path) {
        Ok(value) => Ok(Some(Version::parse(value.trim())?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn record_minimum(path: &Path, version: &Version) -> io::Result<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, version.to_string())?;
    fs::rename(temp, path)
}

struct Offer {
    update: Update,
    notes: String,
    forced: bool,
}

async fn check(app: &AppHandle, path: &Path, known: Option<&Version>) -> Result<Option<Offer>> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(5))
        .build()?;
    let Some(mut update) = updater.check().await? else {
        return Ok(None);
    };
    let version = Version::parse(&update.version)?;
    if !version.pre.is_empty()
        || !version.build.is_empty()
        || update.download_url.as_str()
            != format!(
                "https://github.com/wwog/flowx/releases/download/v{version}/Flowx.app.tar.gz"
            )
    {
        return Err("Unexpected release or asset URL".into());
    }
    if known.is_some_and(|v| v > &version) {
        return Err("A newer required update was previously announced".into());
    }
    let published = update.body.as_deref().unwrap_or_default();
    let live = release_notes(&update.version).await;
    let notes = live.as_deref().unwrap_or(published);
    let floor = minimum(
        &version,
        if required(published) {
            published
        } else {
            notes
        },
        update
            .raw_json
            .get("minimumVersion")
            .and_then(|v| v.as_str()),
    )?;
    let current = &app.package_info().version;
    let mut forced = known.is_some_and(|v| v > current);
    if let Some(v) = floor.filter(|v| v > current) {
        forced = true;
        if known.is_none_or(|previous| &v > previous)
            && let Err(e) = record_minimum(path, &v)
        {
            eprintln!("Cannot persist required version: {e}");
        }
    }
    let notes = display_notes(notes);
    update.timeout = Some(Duration::from_secs(600));
    Ok(Some(Offer {
        update,
        notes,
        forced,
    }))
}

fn status_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Flowx")
        .inner_size(370., 142.)
        .center()
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .closable(false)
        .build()
}

fn confirm(app: &AppHandle, title: &str, message: &str, action: &str, forced: bool) -> bool {
    let cancel = if forced {
        "退出 Flowx"
    } else {
        "稍后提醒"
    };
    app.dialog()
        .message(message)
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            action.into(),
            cancel.into(),
        ))
        .blocking_show()
}

fn install(app: &AppHandle, window: &WebviewWindow, update: &Update) -> Result<()> {
    let mut total = 0u64;
    let mut last = 0;
    window.eval("document.querySelector('#status').textContent = '正在下载更新…'")?;
    let bytes = block_on(update.download(|n, size| {
        total += n as u64;
        if let Some(size) = size.filter(|n| *n > 0) {
            let progress = (total * 100 / size).min(100);
            if progress != last {
                last = progress;
                let _ = window.eval(format!("document.querySelector('progress').value={progress};document.querySelector('#status').textContent='正在下载更新… {progress}%'"));
            }
        }
    }, || {}))?;
    let _ = window.eval("document.querySelector('#status').textContent='正在安装，即将重启…'");
    let gate = app.state::<Gate>();
    gate.installing.store(true, Ordering::Release);
    if let Err(e) = update.install(bytes) {
        gate.installing.store(false, Ordering::Release);
        return Err(e.into());
    }
    app.request_restart();
    Ok(())
}

fn run(app: &AppHandle, initial: WebviewWindow) -> Result<()> {
    let path = app.state::<AppDirectory>().path.join("minimum-version");
    let gate = app.state::<Gate>();
    let mut progress = Some(initial);
    let mut started = false;
    loop {
        let known = read_minimum(&path)?;
        let pending = known
            .as_ref()
            .is_some_and(|v| v > &app.package_info().version);
        let offer = match block_on(check(app, &path, known.as_ref())) {
            Ok(offer) => offer,
            Err(e) => {
                eprintln!("Update check failed: {e}");
                None
            }
        };
        if let Some(offer) = offer {
            if offer.forced {
                gate.blocked.store(true, Ordering::Release);
                for (label, window) in app.webview_windows() {
                    if label != LABEL {
                        window.hide()?;
                    }
                }
            }
            let title = if offer.forced {
                "必须更新才能继续使用 Flowx"
            } else {
                "发现 Flowx 新版本"
            };
            let message = format!(
                "Flowx {} → {}\n\n{}",
                offer.update.current_version, offer.update.version, offer.notes
            );
            if confirm(app, title, &message, "更新并重启", offer.forced) {
                gate.blocked.store(true, Ordering::Release);
                if progress.is_none() {
                    progress = Some(status_window(app)?);
                }
                let window = progress.as_ref().unwrap();
                loop {
                    match install(app, window, &offer.update) {
                        Ok(()) => return Ok(()),
                        Err(e) => {
                            eprintln!("Update failed: {e}");
                            if !confirm(
                                app,
                                "更新失败",
                                "请检查网络和应用安装权限。若问题持续，请从官方发布页重新下载。",
                                "重试",
                                offer.forced,
                            ) {
                                break;
                            }
                        }
                    }
                }
            }
            if offer.forced {
                app.exit(0);
                return Ok(());
            }
        } else if pending {
            if confirm(
                app,
                "需要更新 Flowx",
                "未能获取必需的更新，请检查网络后重试。",
                "重新检查",
                true,
            ) {
                continue;
            }
            app.exit(0);
            return Ok(());
        }
        gate.blocked.store(false, Ordering::Release);
        if !started {
            start_workbench(app)?;
            started = true;
        }
        if let Some(window) = progress.take() {
            window.destroy()?;
        }
        thread::sleep(INTERVAL);
    }
}

pub fn start(app: &AppHandle) -> Result<()> {
    if cfg!(dev) || !app.config().plugins.0.contains_key("updater") {
        return start_workbench(app);
    }
    app.plugin(tauri_plugin_updater::Builder::new().build())?;
    app.plugin(tauri_plugin_dialog::init())?;
    app.manage(Gate::default());
    let initial = status_window(app)?;
    let handle = app.clone();
    thread::spawn(move || {
        if let Err(e) = run(&handle, initial) {
            handle
                .dialog()
                .message(e.to_string())
                .title("Flowx 启动或更新失败")
                .blocking_show();
            handle.exit(1);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn force_directive_is_hidden_and_requires_its_own_line() {
        let marker = MARKER.trim();
        let notes = format!("新版本\r\n\r\n{marker}\r\n");
        assert!(required(&notes));
        assert_eq!(display_notes(&notes), "新版本");
        assert!(!required(&format!("示例 `{marker}`")));
        assert!(!required("<!-- force-update -->"));
        assert!(!required("强制更新"));
    }

    #[test]
    fn required_floor_survives_intermediate_releases_and_restarts() {
        let latest = Version::new(1, 11, 0);
        let floor = minimum(&latest, "修复", Some("1.10.0")).unwrap().unwrap();
        assert!(floor > Version::new(1, 9, 0));
        assert!(floor < latest);
        assert_eq!(
            minimum(&latest, MARKER, Some("1.10.0")).unwrap(),
            Some(latest.clone())
        );
        assert_eq!(minimum(&latest, "修复", None).unwrap(), None);
        assert!(minimum(&latest, "", Some("2.0.0")).is_err());
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("minimum-version");
        record_minimum(&file, &floor).unwrap();
        assert_eq!(read_minimum(&file).unwrap(), Some(floor));
        record_minimum(&file, &latest).unwrap();
        assert_eq!(read_minimum(&file).unwrap(), Some(latest));
    }
}
