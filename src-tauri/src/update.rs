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
const INTERVAL: Duration = Duration::from_secs(2 * 3600);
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
    ignored_version: Option<String>,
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
    Ignore,
    Download,
    Restart,
}

#[derive(Default)]
struct Session {
    view: Snapshot,
    newest: Option<Version>,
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
    fn observe(&mut self, version: &Version) {
        if !self.view.checking || self.newest.as_ref().is_some_and(|v| v >= version) {
            return;
        }
        self.newest = Some(version.clone());
        // A stale package must not install on quit, even if the new manifest fails.
        if self.update.is_some() {
            self.update = None;
            self.package = None;
            self.view.version = None;
            self.view.notes.clear();
            self.view.downloaded = 0;
            self.view.total = None;
            self.view.phase = Phase::Idle;
        }
    }

    fn ignore(&mut self, version: &str, path: &Path) -> Result<()> {
        if self.view.forced
            || self.view.version.as_deref() != Some(version)
            || !matches!(
                self.view.phase,
                Phase::Available | Phase::DownloadFailed | Phase::Ready | Phase::InstallFailed
            )
        {
            return Ok(());
        }
        record_version(path, &Version::parse(version)?)?;
        self.view.ignored_version = Some(version.into());
        self.package = None;
        self.view.downloaded = 0;
        self.view.total = None;
        self.view.phase = Phase::Available;
        Ok(())
    }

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
                self.view.forced |= offer.forced;
                let same = self.view.version.as_ref() == Some(&offer.update.version);
                // Keep verified bytes paired with their own signed manifest.
                if same && (downloading || self.package.is_some()) {
                    return;
                }
                if !same {
                    self.package = None;
                    self.view.phase = Phase::Available;
                    self.view.downloaded = 0;
                    self.view.total = None;
                }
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

impl Snapshot {
    fn blocked(&self) -> bool {
        self.forced || self.phase == Phase::Installing
    }
}

pub fn blocked(app: &AppHandle) -> bool {
    app.try_state::<Updates>()
        .is_some_and(|updates| updates.session.lock().unwrap().view.blocked())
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
        ignored_version: read_version(&app.state::<AppDirectory>().path.join("ignored-version"))
            .ok()
            .flatten()
            .map(|v| v.to_string()),
        ..Default::default()
    };
    updates.session.lock().unwrap().view = view;
    app.manage(updates);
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
    let hide_pages = !before.blocked() && session.view.blocked();
    drop(session);
    if hide_pages {
        let _ = app.run_on_main_thread(crate::resource::hide_all);
    }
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

#[derive(Default)]
struct Releases {
    latest: Option<(Version, Option<String>)>,
    minimum: Option<Version>,
}

impl Releases {
    fn include(&mut self, release: Release) {
        if release.draft || release.prerelease {
            return;
        }
        let Some(version) = release
            .tag_name
            .strip_prefix('v')
            .and_then(|v| Version::parse(v).ok())
            .filter(|v| v.pre.is_empty() && v.build.is_empty())
        else {
            return;
        };
        if release.body.as_deref().is_some_and(required) {
            self.minimum = self.minimum.take().max(Some(version.clone()));
        }
        if self.latest.as_ref().is_none_or(|(v, _)| v < &version) {
            self.latest = Some((version, release.body));
        }
    }

    async fn collect(&mut self, fetch: impl AsyncFn(u32) -> Result<Vec<Release>>) -> Result<()> {
        // Release order is not semver order. A later page can contain a higher
        // version or a requirement added to a release after publication.
        for page in 1.. {
            let releases = fetch(page).await?;
            let last = releases.len() < 100;
            for release in releases {
                self.include(release);
            }
            if last {
                break;
            }
        }
        Ok(())
    }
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

fn read_version(path: &Path) -> Result<Option<Version>> {
    match fs::read_to_string(path) {
        Ok(value) => Ok(Some(Version::parse(value.trim())?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn record_version(path: &Path, version: &Version) -> io::Result<()> {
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
fn http_client() -> Result<reqwest::Client> {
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
    Ok(client)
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

async fn resolve_manifest(
    target: Option<&Version>,
    fetch: impl AsyncFn(&str) -> Result<serde_json::Value>,
) -> Result<(Latest, serde_json::Value)> {
    let published = fetch(MANIFEST)
        .await
        .and_then(|json| Ok((metadata(&json)?, json)));
    let Some(target) = target else {
        return published;
    };
    if let Ok((latest, _)) = &published
        && &Version::parse(&latest.version)? >= target
    {
        return published;
    }

    // Latest may still redirect to an older release after publication.
    let url = format!("https://github.com/wwog/flowx/releases/download/v{target}/latest.json");
    let json = fetch(&url).await?;
    let latest = metadata(&json)?;
    if latest.version != target.to_string() {
        return Err("Manifest does not match release tag".into());
    }
    Ok((latest, json))
}

fn remember_minimum(
    path: &Path,
    current: &Version,
    prior: Option<Version>,
    found: Option<Version>,
) -> Option<Version> {
    if found > prior
        && let Some(v) = found.as_ref().filter(|v| *v > current)
        && let Err(e) = record_version(path, v)
    {
        eprintln!("Cannot persist required version: {e}");
    }
    prior.max(found)
}

fn asset_url(version: &Version, arch: &str) -> Result<String> {
    let name = match arch {
        "aarch64" => "Flowx.app.tar.gz",
        "x86_64" => "Flowx-x64.app.tar.gz",
        _ => return Err("Unsupported update architecture".into()),
    };
    Ok(format!(
        "https://github.com/wwog/flowx/releases/download/v{version}/{name}"
    ))
}

async fn check(
    app: &AppHandle,
    path: &Path,
    known: Option<&Version>,
    manual: bool,
) -> Result<Checked> {
    let client = http_client()?;
    let mut releases = Releases::default();
    if let Err(e) = releases
        .collect(async |page| {
            Ok(client
                .get(format!(
                    "https://api.github.com/repos/wwog/flowx/releases?per_page=100&page={page}"
                ))
                .timeout(Duration::from_secs(5))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?)
        })
        .await
    {
        // The published manifest also carries the cumulative minimumVersion.
        eprintln!("Cannot list releases, using published manifest: {e}");
    }
    let current = &app.package_info().version;
    let floor = if manual {
        None
    } else {
        remember_minimum(path, current, known.cloned(), releases.minimum)
    };
    let target = change(app, |s| {
        if let Some((version, _)) = &releases.latest {
            s.observe(version);
        }
        if let Some(v) = &floor {
            s.view.forced |= v > current;
        }
        s.newest.clone()
    });

    let (mut latest, manifest) = resolve_manifest(target.as_ref(), async |url| {
        Ok(client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    })
    .await?;
    let version = Version::parse(&latest.version)?;
    change(app, |s| s.observe(&version));
    if floor.as_ref().is_some_and(|v| v > &version) {
        return Err("A newer required update was previously announced".into());
    }
    if let Some((_, Some(notes))) = releases.latest.filter(|(tag, _)| tag == &version) {
        latest.notes = display_notes(&notes);
    }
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
    if update.download_url.as_str() != asset_url(&version, std::env::consts::ARCH)? {
        return Err("Unexpected release or asset URL".into());
    }
    let published = minimum(
        &version,
        update.body.as_deref().unwrap_or_default(),
        update
            .raw_json
            .get("minimumVersion")
            .and_then(|v| v.as_str()),
    )?;
    let forced = remember_minimum(path, current, floor, published).is_some_and(|v| &v > current);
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
                let known = if manual { None } else { read_version(&path)? };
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
        Action::Ignore | Action::Download | Action::Restart if manual => {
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
        Action::Ignore => {
            let version = version.ok_or("Missing update version")?;
            let path = app.state::<AppDirectory>().path.join("ignored-version");
            change(&app, |s| s.ignore(&version, &path)).map_err(|e| e.to_string())?;
        }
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

    #[test]
    fn update_asset_is_bound_to_the_binary_architecture() {
        let version = Version::new(0, 1, 14);
        let root = "https://github.com/wwog/flowx/releases/download/v0.1.14/";
        assert_eq!(
            asset_url(&version, "aarch64").unwrap(),
            format!("{root}Flowx.app.tar.gz")
        );
        assert_eq!(
            asset_url(&version, "x86_64").unwrap(),
            format!("{root}Flowx-x64.app.tar.gz")
        );
        assert!(asset_url(&version, "other").is_err());
    }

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
        session.observe(&Version::new(0, 2, 0));
        session.finish_check(checked(Some(Offer {
            update,
            forced,
            notes: String::new(),
        })));
        session
    }

    #[test]
    fn automatic_checks_are_two_hours_apart() {
        assert_eq!(INTERVAL.as_secs(), 7200);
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
    fn cross_version_check_scans_every_page_and_skips_stale_latest_redirects() {
        fn release(tag: &str, notes: &str) -> Release {
            Release {
                tag_name: tag.into(),
                draft: false,
                prerelease: false,
                body: Some(notes.into()),
            }
        }
        let mut releases = Releases::default();
        block_on(releases.collect(async |page| match page {
            1 => {
                let mut batch = vec![
                    release("v0.1.9", "ordinary"),
                    release("v0.1.4", MARKER),
                    Release {
                        draft: true,
                        ..release("v0.2.1", MARKER)
                    },
                    Release {
                        prerelease: true,
                        ..release("v0.2.0", MARKER)
                    },
                    release("v1.0.0+test", MARKER),
                    release("v1.0.0-beta", MARKER),
                ];
                batch.resize_with(100, || release("bad-tag", MARKER));
                Ok(batch)
            }
            2 => Ok(vec![
                release("v0.1.6", MARKER),
                release("v0.1.10", "newest"),
                release("v0.1.5", MARKER),
            ]),
            _ => panic!("past the last page"),
        }))
        .unwrap();
        let (target, notes) = releases.latest.unwrap();
        assert_eq!(target, Version::new(0, 1, 10));
        assert_eq!(notes.as_deref(), Some("newest"));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minimum-version");
        let current = Version::new(0, 1, 4);
        let floor = remember_minimum(&path, &current, None, releases.minimum).unwrap();
        assert!(current < floor);
        assert_eq!(floor, Version::new(0, 1, 6));
        assert_eq!(read_version(&path).unwrap(), Some(floor));
        let (latest, _) = block_on(resolve_manifest(Some(&target), async |url| {
            Ok(serde_json::json!({"version": match url {
                MANIFEST => "0.1.5",
                "https://github.com/wwog/flowx/releases/download/v0.1.10/latest.json" => "0.1.10",
                _ => panic!("unexpected manifest {url}"),
            }}))
        }))
        .unwrap();
        assert_eq!(latest.version, "0.1.10");
        assert!(
            block_on(resolve_manifest(Some(&target), async |_| {
                Ok(serde_json::json!({"version": "0.1.5"}))
            }))
            .is_err()
        );
    }

    #[test]
    fn newer_optional_release_invalidates_ready_bytes_even_if_manifest_is_unavailable() {
        let mut s = offered(false);
        s.begin_download("0.2.0").unwrap();
        s.finish_download("0.2.0", Ok(vec![1]));
        assert!(s.begin_check());
        s.observe(&Version::new(0, 2, 0));
        assert!(s.package.is_some());
        s.observe(&Version::new(0, 3, 0));
        s.finish_check(Err("missing latest.json".into()));
        assert_eq!(s.view.phase, Phase::CheckFailed);
        assert!(s.package.is_none());
        assert!(s.begin_install(false).is_none());
        assert!(s.begin_download("0.2.0").is_none());
    }

    #[test]
    fn only_the_offered_optional_version_can_be_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ignored-version");
        let mut s = offered(true);
        s.ignore("0.2.0", &path).unwrap();
        assert!(s.view.forced);
        assert!(!path.exists());
        let mut s = offered(false);
        s.ignore("0.1.9", &path).unwrap();
        assert!(!path.exists());
        s.begin_download("0.2.0").unwrap();
        s.finish_download("0.2.0", Ok(vec![1]));
        s.ignore("0.2.0", &path).unwrap();
        assert_eq!(read_version(&path).unwrap(), Some(Version::new(0, 2, 0)));
        assert_eq!(s.view.ignored_version.as_deref(), Some("0.2.0"));
        assert_eq!(s.view.phase, Phase::Available);
        assert!(s.package.is_none());
        assert!(s.begin_install(false).is_none());
        let update = s.update.clone().unwrap();
        assert!(s.begin_check());
        s.finish_check(checked(Some(Offer {
            update,
            forced: true,
            notes: String::new(),
        })));
        s.ignore("0.2.0", &path).unwrap();
        assert!(s.view.forced);
        s.begin_download("0.2.0").unwrap();
        assert!(s.finish_download("0.2.0", Ok(vec![2])).unwrap().restart);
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
        record_version(&file, &floor).unwrap();
        assert_eq!(read_version(&file).unwrap(), Some(floor));
        record_version(&file, &latest).unwrap();
        assert_eq!(read_version(&file).unwrap(), Some(latest));
    }
}
