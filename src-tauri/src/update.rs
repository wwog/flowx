use crate::host::AppDirectory;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::Path,
    sync::{Arc, Mutex, Once},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, async_runtime::block_on};
use tauri_plugin_updater::{Update, UpdaterExt};

const MARKER: &str = include_str!("../../releases/force-marker.txt");
const MANIFEST: &str = "https://github.com/wwog/flowx/releases/latest/download/latest.json";
const INTERVAL: Duration = Duration::from_secs(6 * 3600);
const RETRIES: u32 = 3;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Current,
    Manual,
    CheckFailed,
    Available,
    Downloading,
    DownloadFailed,
    Ready,
    Installing,
    InstallFailed,
}

#[derive(Clone, PartialEq, Serialize)]
struct Latest {
    version: String,
    notes: String,
}

#[derive(Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    revision: u64,
    current: String,
    manual: bool,
    latest: Option<Latest>,
    phase: Phase,
    checking: bool,
    check_failed: bool,
    forced: bool,
    version: Option<String>,
    notes: String,
    downloaded: u64,
    total: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Start,
    Status,
    Check,
    Download,
    Restart,
}

#[derive(Default)]
struct Session {
    view: Snapshot,
    update: Option<Update>,
    package: Option<Arc<Vec<u8>>>,
}

struct Installation {
    update: Update,
    bytes: Arc<Vec<u8>>,
    restart: bool,
}

#[derive(Default)]
struct Updates {
    session: Mutex<Session>,
    started: Once,
}

impl Session {
    fn begin_check(&mut self) -> bool {
        if self.view.checking || matches!(self.view.phase, Phase::Downloading | Phase::Installing) {
            return false;
        }
        self.view.checking = true;
        self.view.check_failed = false;
        true
    }

    fn finish_check(&mut self, result: Result<Checked>) {
        if !self.view.checking {
            return;
        }
        self.view.checking = false;
        self.view.check_failed = result.is_err();
        let downloading = self.view.phase == Phase::Downloading;
        let result = result.map(|checked| {
            self.view.latest = Some(checked.latest);
            checked.offer
        });
        match result {
            Ok(Some(offer)) => {
                let same = self.view.version.as_ref() == Some(&offer.update.version);
                // Keep a verified download paired with its own signed manifest.
                if (downloading || self.package.is_some()) && (same || !offer.forced) {
                    if same {
                        self.view.forced |= offer.forced;
                    }
                    return;
                }
                if !same {
                    self.package = None;
                    self.view.phase = Phase::Available;
                    self.view.downloaded = 0;
                    self.view.total = None;
                }
                self.view.forced |= offer.forced;
                self.view.version = Some(offer.update.version.clone());
                self.view.notes = offer.notes;
                self.update = Some(offer.update);
            }
            Ok(None) if !downloading && !self.view.forced && self.package.is_none() => {
                self.update = None;
                self.view.version = None;
                self.view.notes.clear();
                self.view.phase = if self.view.manual {
                    Phase::Manual
                } else {
                    Phase::Current
                };
            }
            _ if self.update.is_none() => self.view.phase = Phase::CheckFailed,
            _ => {}
        }
    }

    fn begin_download(&mut self, version: &str) -> Option<Update> {
        if self.view.version.as_deref() != Some(version)
            || !matches!(self.view.phase, Phase::Available | Phase::DownloadFailed)
        {
            return None;
        }
        let update = self.update.clone()?;
        self.view.phase = Phase::Downloading;
        self.view.downloaded = 0;
        self.view.total = None;
        Some(update)
    }

    fn downloading(&self, version: &str) -> bool {
        self.view.phase == Phase::Downloading && self.view.version.as_deref() == Some(version)
    }

    fn finish_download(&mut self, version: &str, result: Result<Vec<u8>>) -> Option<Installation> {
        if !self.downloading(version) {
            return None;
        }
        match result {
            Ok(bytes) => {
                self.package = Some(Arc::new(bytes));
                self.view.phase = Phase::Ready;
                self.auto_install()
            }
            Err(e) => {
                eprintln!("Update download failed: {e}");
                self.view.phase = Phase::DownloadFailed;
                None
            }
        }
    }

    fn auto_install(&mut self) -> Option<Installation> {
        if self.view.forced && self.view.phase == Phase::Ready {
            return self.begin_install(true);
        }
        None
    }

    fn prepare_restart(&mut self) -> std::result::Result<Option<Installation>, String> {
        if self.view.forced || self.view.phase == Phase::Installing {
            return Err("Flowx 正在更新，请稍后重试".into());
        }
        Ok(match self.view.phase {
            Phase::Ready => self.begin_install(true),
            _ => None,
        })
    }

    fn begin_install(&mut self, restart: bool) -> Option<Installation> {
        if !matches!(self.view.phase, Phase::Ready | Phase::InstallFailed) {
            return None;
        }
        let installation = Installation {
            update: self.update.clone()?,
            bytes: self.package.clone()?,
            restart,
        };
        self.view.checking = false;
        self.view.phase = Phase::Installing;
        Some(installation)
    }
}

pub fn blocked(app: &AppHandle) -> bool {
    app.try_state::<Updates>().is_some_and(|updates| {
        let session = updates.session.lock().unwrap();
        session.view.forced || session.view.phase == Phase::Installing
    })
}

fn enable_installation(app: &AppHandle) -> bool {
    if cfg!(dev) || !app.config().plugins.0.contains_key("updater") {
        return false;
    }
    if let Err(error) = app.plugin(tauri_plugin_updater::Builder::new().build()) {
        eprintln!("Could not enable desktop updates: {error}");
        return false;
    }
    true
}

pub fn setup(app: &AppHandle) {
    let updates = Updates::default();
    let view = Snapshot {
        current: app.package_info().version.to_string(),
        manual: !enable_installation(app),
        ..Default::default()
    };
    updates.session.lock().unwrap().view = view;
    app.manage(updates);
}

pub fn plugins() -> String {
    let plugin: serde_json::Value =
        serde_json::from_str(include_str!("../plugins/ui-update/plugin.json")).unwrap();
    serde_json::json!([{
        "name": plugin["name"],
        "source": include_str!("../plugins/ui-update/client.js"),
    }])
    .to_string()
}

fn change<T>(app: &AppHandle, apply: impl FnOnce(&mut Session) -> T) -> T {
    let updates = app.state::<Updates>();
    let mut session = updates.session.lock().unwrap();
    let before = session.view.clone();
    let result = apply(&mut session);
    if before == session.view {
        return result;
    }
    session.view.revision += 1;
    drop(session);
    for window in app
        .webview_windows()
        .values()
        .filter(|w| crate::valid_id(w.label(), false))
    {
        let _ = window.eval("window.dispatchEvent(new Event('flowx-update'))");
    }
    result
}

fn required(notes: &str) -> bool {
    notes.lines().any(|line| line.trim() == MARKER.trim())
}

fn display_notes(notes: &str) -> String {
    notes
        .replace(MARKER.trim(), "")
        .trim()
        .chars()
        .take(65536)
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
async fn release_notes(client: &reqwest::Client, version: &str) -> Option<String> {
    let tag = format!("v{version}");
    let release = client
        .get(format!(
            "https://api.github.com/repos/wwog/flowx/releases/tags/{tag}"
        ))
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

struct Checked {
    latest: Latest,
    offer: Option<Offer>,
}

// Read the public metadata even when Tauri would return "no update". Only an
// updater configured by the release build may turn it into an installable offer.
async fn fetch_manifest() -> Result<(reqwest::Client, serde_json::Value)> {
    // reqwest shares the updater's rustls-no-provider feature. A manual build
    // never enters the updater's HTTP client setup, so initialize ring here.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(
            deprecated,
            reason = "Use the same ring provider as tauri-plugin-updater"
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent("Flowx-Desktop")
        .https_only(true)
        .timeout(Duration::from_secs(15))
        .build()?;
    let manifest = client
        .get(MANIFEST)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok((client, manifest))
}

fn metadata(manifest: &serde_json::Value) -> Result<Latest> {
    let value = manifest["version"]
        .as_str()
        .ok_or("Missing release version")?;
    let version = Version::parse(value)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err("Unexpected release version".into());
    }
    Ok(Latest {
        version: version.to_string(),
        notes: display_notes(manifest["notes"].as_str().unwrap_or_default()),
    })
}

async fn check(
    app: &AppHandle,
    path: &Path,
    known: Option<&Version>,
    manual: bool,
) -> Result<Checked> {
    let (client, manifest) = fetch_manifest().await?;
    let mut latest = metadata(&manifest)?;
    let candidate = if manual {
        None
    } else {
        app.updater_builder().build()?.restore_update(manifest)?
    };
    let Some(mut update) = candidate else {
        return Ok(Checked {
            latest,
            offer: None,
        });
    };
    let version = Version::parse(&update.version)?;
    if update.download_url.as_str()
        != format!("https://github.com/wwog/flowx/releases/download/v{version}/Flowx.app.tar.gz")
    {
        return Err("Unexpected release or asset URL".into());
    }
    if known.is_some_and(|v| v > &version) {
        return Err("A newer required update was previously announced".into());
    }
    let published = update.body.as_deref().unwrap_or_default();
    let live = release_notes(&client, &update.version).await;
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
    latest.notes = display_notes(notes);
    update.timeout = Some(Duration::from_secs(600));
    let notes = latest.notes.chars().take(600).collect();
    Ok(Checked {
        latest,
        offer: Some(Offer {
            update,
            notes,
            forced,
        }),
    })
}

fn retry<T>(mut operation: impl FnMut() -> Result<T>, sleep: impl Fn(Duration)) -> Result<T> {
    for attempt in 0..RETRIES {
        match operation() {
            Ok(value) => return Ok(value),
            Err(e) => eprintln!("Update check failed: {e}"),
        }
        sleep(Duration::from_secs(1 << attempt));
    }
    operation()
}

fn check_in_background(app: &AppHandle) {
    let Some(manual) = change(app, |s| s.begin_check().then_some(s.view.manual)) else {
        return;
    };
    let app = app.clone();
    thread::spawn(move || {
        let path = app.state::<AppDirectory>().path.join("minimum-version");
        let result = retry(
            || {
                let known = if manual { None } else { read_minimum(&path)? };
                let pending = known
                    .as_ref()
                    .is_some_and(|v| v > &app.package_info().version);
                if pending {
                    change(&app, |s| s.view.forced = true);
                }
                let checked = block_on(check(&app, &path, known.as_ref(), manual))?;
                if pending && checked.offer.is_none() {
                    return Err("Required release is unavailable".into());
                }
                Ok(checked)
            },
            thread::sleep,
        );
        if let Err(e) = &result {
            eprintln!("Update check failed: {e}");
        }
        let job = change(&app, |s| {
            s.finish_check(result);
            s.auto_install()
        });
        if let Some(job) = job {
            install(&app, job);
        }
    });
}

fn download(app: &AppHandle, update: Update) {
    let mut downloaded = 0;
    let mut last = None;
    let result = block_on(update.download(
        |n, total| {
            downloaded += n as u64;
            let total = total.filter(|n| *n > 0);
            let step = total.map_or(downloaded / 262144, |size| downloaded * 100 / size);
            if last != Some(step) {
                last = Some(step);
                change(app, |s| {
                    if s.downloading(&update.version) {
                        s.view.downloaded = downloaded;
                        s.view.total = total;
                    }
                });
            }
        },
        || {},
    ));
    if let Some(job) = change(app, |s| {
        s.finish_download(&update.version, result.map_err(Into::into))
    }) {
        install(app, job);
    }
}

fn install(app: &AppHandle, job: Installation) {
    let app = app.clone();
    thread::spawn(move || install_and_exit(&app, job));
}

fn install_and_exit(app: &AppHandle, job: Installation) -> std::result::Result<(), String> {
    match job.update.install(job.bytes.as_slice()) {
        Ok(()) if job.restart => app.request_restart(),
        Ok(()) => app.exit(0),
        Err(e) => {
            eprintln!("Update installation failed: {e}");
            change(app, |s| s.view.phase = Phase::InstallFailed);
            if crate::workbench_count(app) == 0 {
                app.exit(1);
            }
            return Err(format!("安装更新失败：{e}"));
        }
    }
    Ok(())
}

// A workbench restart, like a normal quit, must honor a pending verified update.
pub async fn restart(app: &AppHandle) -> std::result::Result<(), String> {
    if let Some(job) = change(app, Session::prepare_restart)? {
        let app = app.clone();
        return tauri::async_runtime::spawn_blocking(move || install_and_exit(&app, job))
            .await
            .map_err(|e| e.to_string())?;
    }
    app.request_restart();
    Ok(())
}

pub fn defer_exit(app: &AppHandle) -> bool {
    if app.try_state::<Updates>().is_none() {
        return false;
    }
    let (defer, job) = change(app, |s| {
        let job = if s.view.phase == Phase::Ready {
            s.begin_install(false)
        } else {
            None
        };
        (s.view.phase == Phase::Installing, job)
    });
    if let Some(job) = job {
        install(app, job);
    }
    defer
}

#[tauri::command]
pub fn update_action(
    app: AppHandle,
    action: Action,
    version: Option<String>,
) -> std::result::Result<Snapshot, String> {
    let updates = app.try_state::<Updates>().ok_or("Updates are disabled")?;
    let manual = updates.session.lock().unwrap().view.manual;
    match action {
        Action::Download | Action::Restart if manual => {
            return Err("Manual installation only".into());
        }
        Action::Start if manual => {}
        Action::Start => updates.started.call_once(|| {
            let app = app.clone();
            thread::spawn(move || {
                loop {
                    check_in_background(&app);
                    thread::sleep(INTERVAL);
                }
            });
        }),
        Action::Status => {}
        Action::Check => check_in_background(&app),
        Action::Download => {
            let version = version.ok_or("Missing update version")?;
            if let Some(update) = change(&app, |s| s.begin_download(&version)) {
                let app = app.clone();
                thread::spawn(move || download(&app, update));
            }
        }
        Action::Restart => {
            let job = change(&app, |s| {
                if version != s.view.version {
                    return None;
                }
                s.begin_install(true)
            });
            if let Some(job) = job {
                install(&app, job);
            }
        }
    }
    Ok(updates.session.lock().unwrap().view.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    fn checked(offer: Option<Offer>) -> Result<Checked> {
        let latest = Latest {
            version: offer
                .as_ref()
                .map_or("0.1.0".into(), |o| o.update.version.clone()),
            notes: "Release notes".into(),
        };
        Ok(Checked { latest, offer })
    }

    #[test]
    fn local_and_current_builds_keep_public_notes_without_an_installable_update() {
        let notes = format!("{}\n{}\nend", "长".repeat(650), MARKER.trim());
        for manual in [false, true] {
            let latest =
                metadata(&serde_json::json!({ "version": "0.1.5", "notes": notes })).unwrap();
            assert!(latest.notes.ends_with("end"));
            assert!(!latest.notes.contains(MARKER.trim()));
            let mut session = Session::default();
            session.view.manual = manual;
            session.view.current = if manual { "0.1.2" } else { "0.1.5" }.into();
            assert!(session.begin_check());
            session.finish_check(Ok(Checked {
                latest: latest.clone(),
                offer: None,
            }));
            assert_eq!(
                session.view.phase,
                if manual {
                    Phase::Manual
                } else {
                    Phase::Current
                }
            );
            assert!(session.begin_download("0.1.5").is_none());
            assert!(session.begin_install(true).is_none());
            assert!(session.begin_check());
            session.finish_check(Err("offline".into()));
            assert!(session.view.check_failed);
            assert!(session.view.latest.as_ref() == Some(&latest));
            assert!(!session.view.forced);
        }
        for value in ["0.2.0-rc.1", "0.1.5+test", "other"] {
            assert!(metadata(&serde_json::json!({ "version": value })).is_err());
        }
    }

    fn offered(forced: bool) -> Session {
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = Version::new(0, 1, 0);
        context.config_mut().plugins = serde_json::from_value(serde_json::json!({
            "updater": { "pubkey": "fixture", "endpoints": ["https://example.invalid/latest"] }
        }))
        .unwrap();
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let update = app
            .updater()
            .unwrap()
            .restore_update(serde_json::json!({
                "version": "0.2.0",
                "url": "https://example.invalid/Flowx.app.tar.gz",
                "signature": "fixture"
            }))
            .unwrap()
            .unwrap();
        let mut session = Session::default();
        assert!(session.begin_check());
        session.finish_check(checked(Some(Offer {
            update,
            forced,
            notes: String::new(),
        })));
        session
    }

    #[test]
    fn check_retries_three_times_and_stops_on_success() {
        let mut calls = 0;
        let delays = std::cell::RefCell::new(Vec::new());
        let result: Result<()> = retry(
            || {
                calls += 1;
                Err("offline".into())
            },
            |delay| delays.borrow_mut().push(delay.as_secs()),
        );
        assert!(result.is_err());
        assert_eq!(calls, 4);
        assert_eq!(delays.into_inner(), vec![1, 2, 4]);
        calls = 0;
        let result = retry(
            || {
                calls += 1;
                if calls == 1 {
                    Err("timeout".into())
                } else {
                    Ok(())
                }
            },
            |_| {},
        );
        assert!(result.is_ok());
        assert_eq!(calls, 2);
    }

    #[test]
    fn checks_are_shared_and_a_known_requirement_survives_offline_retries() {
        let mut s = Session::default();
        assert_eq!(s.view.phase, Phase::Idle);
        assert!(!s.view.checking);
        assert!(s.begin_check());
        assert!(!s.begin_check());
        s.finish_check(checked(None));
        assert_eq!(s.view.phase, Phase::Current);
        assert!(s.begin_check());
        s.view.forced = true;
        s.finish_check(Err("offline".into()));
        assert_eq!(s.view.phase, Phase::CheckFailed);
        assert!(s.view.forced);
        assert!(s.begin_check());
        s.finish_check(checked(None));
        assert_eq!(s.view.phase, Phase::CheckFailed);
        assert!(s.view.forced);
    }

    #[test]
    fn workbench_restart_honors_ready_updates_and_cannot_interrupt_installation() {
        assert!(Session::default().prepare_restart().unwrap().is_none());
        assert!(offered(true).prepare_restart().is_err());
        let mut s = offered(false);
        s.begin_download("0.2.0").unwrap();
        s.finish_download("0.2.0", Ok(vec![1, 2]));
        assert!(s.prepare_restart().unwrap().unwrap().restart);
        assert!(s.prepare_restart().is_err());
    }

    #[test]
    fn optional_download_waits_for_restart_or_quit_and_reuses_bytes_on_install_retry() {
        let mut s = offered(false);
        assert!(s.begin_install(true).is_none());
        assert!(s.begin_download("0.3.0").is_none());
        assert!(s.begin_download("0.2.0").is_some());
        assert!(!s.begin_check());
        assert!(s.begin_download("0.2.0").is_none());
        assert!(s.finish_download("0.2.0", Ok(vec![1, 2])).is_none());
        assert_eq!(s.view.phase, Phase::Ready);
        assert!(s.begin_check());
        s.finish_check(Err("offline".into()));
        assert_eq!(s.view.phase, Phase::Ready);
        let quit = s.begin_install(false).unwrap();
        assert!(!quit.restart);
        assert!(s.begin_install(true).is_none());
        s.view.phase = Phase::InstallFailed;
        let retry = s.begin_install(true).unwrap();
        assert!(retry.restart);
        assert!(Arc::ptr_eq(&quit.bytes, &retry.bytes));
    }

    #[test]
    fn required_download_retries_and_transitions_directly_to_install_and_restart() {
        let mut s = offered(true);
        assert!(s.begin_download("0.2.0").is_some());
        assert!(s.finish_download("0.2.0", Err("network".into())).is_none());
        assert_eq!(s.view.phase, Phase::DownloadFailed);
        assert!(s.view.forced);
        assert!(s.begin_download("0.2.0").is_some());
        let job = s.finish_download("0.2.0", Ok(vec![1])).unwrap();
        assert!(job.restart);
        assert_eq!(s.view.phase, Phase::Installing);
        assert!(s.begin_install(true).is_none());
    }

    #[test]
    fn a_new_requirement_supersedes_an_older_download_in_flight() {
        let mut s = offered(false);
        assert!(s.begin_check());
        let mut newer = s.begin_download("0.2.0").unwrap();
        newer.version = "0.3.0".into();
        s.finish_check(checked(Some(Offer {
            update: newer,
            forced: true,
            notes: String::new(),
        })));
        assert!(s.view.forced);
        assert_eq!(s.view.phase, Phase::Available);
        assert!(s.begin_download("0.3.0").is_some());
        assert!(s.finish_download("0.2.0", Ok(vec![1])).is_none());
        assert!(s.package.is_none());
        assert_eq!(s.view.phase, Phase::Downloading);
    }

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
