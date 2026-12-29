//! Workbench files only. Resolve application identifiers again at launch time:
//! a webview cannot supply a program, command line or save destination.
use block2::RcBlock;
use objc2::{AnyThread, MainThreadOnly, rc::autoreleasepool};
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSModalResponseOK, NSSavePanel, NSWorkspace,
};
use objc2_foundation::{
    NSBundle, NSDataBase64EncodingOptions, NSDictionary, NSFileManager, NSPoint, NSRect, NSSize,
    NSString, NSURL,
};
use objc2_web_kit::WKWebView;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::{self, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{Manager, WebviewWindow, async_runtime};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Targets,
    Open { target: String },
    Reveal,
    SaveAs { content: Option<String> },
}

#[derive(Serialize)]
pub struct Target {
    id: String,
    label: String,
    editor: bool,
    icon: Option<String>,
    #[serde(skip)]
    app: Option<PathBuf>,
    #[serde(skip)]
    terminal: bool,
}

impl Target {
    fn default_app() -> Self {
        Self {
            id: "systemDefault".into(),
            label: "Default app".into(),
            editor: false,
            icon: None,
            app: None,
            terminal: false,
        }
    }
}

const EDITORS: &[(&str, &str)] = &[
    ("com.microsoft.VSCode", "VS Code"),
    ("com.microsoft.VSCodeInsiders", "VS Code Insiders"),
    ("com.todesktop.230313mzl4w4u92", "Cursor"),
    ("devin", "Devin Desktop"),
    ("com.barebones.bbedit", "BBEdit"),
    ("org.gnu.Emacs", "Emacs"),
    ("com.sublimetext.4", "Sublime Text"),
    ("com.sublimetext.3", "Sublime Text"),
    ("dev.zed.Zed", "Zed"),
    ("dev.zed.Zed-Preview", "Zed Preview"),
    ("com.exafunction.windsurf", "Windsurf"),
    ("com.google.antigravity", "Antigravity"),
];
const TERMINALS: &[(&str, &str)] = &[
    ("com.apple.Terminal", "Terminal"),
    ("com.googlecode.iterm2", "iTerm2"),
    ("net.kovidgoyal.kitty", "kitty"),
    ("com.mitchellh.ghostty", "Ghostty"),
    ("dev.warp.Warp-Stable", "Warp"),
];
const IDES: &[(&str, &str)] = &[
    ("com.apple.dt.Xcode", "Xcode"),
    ("com.google.android.studio", "Android Studio"),
    ("com.jetbrains.intellij", "IntelliJ IDEA"),
    ("com.jetbrains.intellij.ce", "IntelliJ IDEA CE"),
    ("com.jetbrains.rider", "Rider"),
    ("com.jetbrains.goland", "GoLand"),
    ("com.jetbrains.rustrover", "RustRover"),
    ("com.jetbrains.pycharm", "PyCharm"),
    ("com.jetbrains.pycharm.ce", "PyCharm CE"),
    ("com.jetbrains.WebStorm", "WebStorm"),
    ("com.jetbrains.PhpStorm", "PhpStorm"),
    ("com.macromates.TextMate", "TextMate"),
];

// Several Electron apps ship the same bundle ID. Check the actual app and
// launcher in both Applications folders before offering one of these editors.
fn resolve_app(workspace: &NSWorkspace, id: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    let (names, launcher): (&[&str], _) = match id {
        "com.microsoft.VSCode" => (&["Visual Studio Code", "Code"], "bin/code"),
        "com.microsoft.VSCodeInsiders" => (
            &["Visual Studio Code - Insiders", "Code - Insiders"],
            "bin/code-insiders",
        ),
        "com.todesktop.230313mzl4w4u92" => (
            &["Cursor", "Cursor Preview", "Cursor Nightly"],
            "out/cli.js",
        ),
        "devin" => (&["Devin"], "bin/devin-desktop"),
        "com.exafunction.windsurf" => (&["Windsurf"], "bin/windsurf"),
        "com.google.antigravity" => (&["Antigravity"], "bin/antigravity"),
        _ => {
            return workspace
                .URLForApplicationWithBundleIdentifier(&NSString::from_str(id))?
                .to_file_path();
        }
    };
    names
        .iter()
        .flat_map(|name| {
            roots
                .iter()
                .map(move |root| root.join(format!("{name}.app")))
        })
        .find(|app| {
            app.join("Contents/Resources/app").join(launcher).is_file()
                && (launcher != "out/cli.js" || app.join("Contents/MacOS/Cursor").is_file())
        })
}

fn installed(workspace: &NSWorkspace, apps: &[(&str, &str)], terminal: bool) -> Vec<Target> {
    let mut roots = vec![PathBuf::from("/Applications")];
    if let Some(home) = env::home_dir() {
        roots.push(home.join("Applications"));
    }
    apps.iter()
        .filter_map(|&(id, label)| {
            let app = resolve_app(workspace, id, &roots)?;
            app.is_dir().then(|| Target {
                id: id.into(),
                label: label.into(),
                editor: !terminal,
                icon: None,
                app: Some(app),
                terminal,
            })
        })
        .collect()
}

// File viewers take precedence over general-purpose editors only for these types.
fn preferred_apps(ext: &str) -> Option<&'static [&'static str]> {
    Some(match ext {
        "htm" | "html" => &[],
        "pdf" | "png" | "jpg" | "jpeg" | "gif" | "bmp" | "tiff" | "ico" | "webp" => {
            &["com.apple.Preview"]
        }
        "mov" | "mp4" | "m4v" | "avi" | "mkv" | "webm" | "mpg" | "mpeg" | "mp3" | "wav" | "m4a"
        | "aac" | "aiff" | "aif" | "flac" | "caf" => &["com.apple.QuickTimePlayerX"],
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "tbz" | "xz" | "txz" | "7z" | "rar" => {
            &["com.apple.archiveutility"]
        }
        "doc" | "docx" => &["com.microsoft.Word", "com.apple.iWork.Pages"],
        "ppt" | "pptx" => &["com.microsoft.Powerpoint", "com.apple.iWork.Keynote"],
        "xls" | "xlsm" | "xlsx" | "csv" => &[
            "com.microsoft.Excel",
            "com.apple.iWork.Numbers",
            "com.apple.Numbers",
        ],
        "key" => &["com.apple.iWork.Keynote"],
        "pages" => &["com.apple.iWork.Pages"],
        "numbers" => &["com.apple.iWork.Numbers", "com.apple.Numbers"],
        "sketch" => &["com.bohemiancoding.sketch3"],
        "fig" => &["com.figma.Desktop"],
        "psd" => &["com.adobe.Photoshop"],
        "ai" => &["com.adobe.illustrator"],
        "indd" => &["com.adobe.InDesign"],
        "xd" => &["com.adobe.xd"],
        _ => return None,
    })
}

fn native_targets(
    workspace: &NSWorkspace,
    path: &Path,
    ext: &str,
    preferred: &[&str],
) -> Vec<Target> {
    let office = matches!(
        ext,
        "doc" | "docx" | "ppt" | "pptx" | "xls" | "xlsm" | "xlsx"
    );
    let browsers = matches!(ext, "htm" | "html");
    let url = if browsers {
        NSURL::URLWithString(&NSString::from_str("https://example.com/"))
    } else {
        NSURL::from_file_path(path)
    };
    let Some(url) = url else { return vec![] };
    let default = workspace.URLForApplicationToOpenURL(&url);
    let mut apps = Vec::<Target>::new();
    for url in default
        .iter()
        .cloned()
        .chain(workspace.URLsForApplicationsToOpenURL(&url).iter())
    {
        let Some(app) = url.to_file_path() else {
            continue;
        };
        let Some(id) = NSBundle::bundleWithURL(&url).and_then(|b| b.bundleIdentifier()) else {
            continue;
        };
        let id = id.to_string();
        if !app.is_dir()
            || app.extension().is_none_or(|e| e != "app")
            || matches!(
                id.as_str(),
                "app.flowx.desktop"
                    | "com.apple.finder"
                    | "com.apple.finder.Open-Computer"
                    | "com.figma.agent"
                    | "com.openai.sky.CUAService"
                    | "com.spotify.installer"
            )
            || (office || browsers) && id.starts_with("com.openai.codex")
            || apps.iter().any(|a| a.id == id)
        {
            continue;
        }
        let label = NSFileManager::defaultManager()
            .displayNameAtPath(&NSString::from_str(&app.to_string_lossy()));
        apps.push(Target {
            id,
            label: label.to_string().trim_end_matches(".app").into(),
            editor: false,
            app: Some(app),
            icon: None,
            terminal: false,
        });
    }
    let default = default.and_then(|url| url.to_file_path());
    apps.sort_by_key(|item| {
        (
            office && item.app != default,
            preferred
                .iter()
                .position(|&id| id == item.id)
                .unwrap_or(usize::MAX),
        )
    });
    apps.truncate(5);
    apps
}

fn icon(workspace: &NSWorkspace, app: Option<&Path>) -> Option<String> {
    let path = app.unwrap_or(Path::new("/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericApplicationIcon.icns"));
    let image = workspace.iconForFile(&NSString::from_str(path.to_str()?));
    let mut rect = NSRect::new(NSPoint::ZERO, NSSize::new(32., 32.));
    // SAFETY: the rectangle is live for the call and the PNG options dictionary is empty.
    let png = unsafe {
        let cg = image.CGImageForProposedRect_context_hints(&mut rect, None, None)?;
        let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg);
        bitmap
            .representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())?
    };
    let data = png.base64EncodedStringWithOptions(NSDataBase64EncodingOptions::empty());
    Some(format!("data:image/png;base64,{data}"))
}

fn targets(path: &Path, icons: bool) -> Vec<Target> {
    autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mut apps = if let Some(preferred) = preferred_apps(&ext) {
            native_targets(&workspace, path, &ext, preferred)
        } else {
            let mut apps = installed(&workspace, EDITORS, false);
            apps.push(Target::default_app());
            apps.extend(installed(&workspace, TERMINALS, true));
            apps.extend(installed(&workspace, IDES, false));
            apps
        };
        if apps.is_empty() {
            apps.push(Target::default_app());
        }
        if icons {
            for item in &mut apps {
                item.icon = icon(&workspace, item.app.as_deref());
            }
        }
        apps
    })
}

fn run(command: &mut Command) -> bool {
    command.output().is_ok_and(|result| result.status.success())
}

fn terminal_command(path: &Path) -> Option<String> {
    let editor = ["VISUAL", "EDITOR"]
        .iter()
        .filter_map(env::var_os)
        .find(|value| !value.is_empty())
        .or_else(|| {
            let paths = env::var_os("PATH")?;
            ["nvim", "vim", "nano", "less"]
                .into_iter()
                .find(|name| env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
                .map(Into::into)
        })?;
    editor_command(path, editor.to_str()?)
}

fn editor_command(path: &Path, editor: &str) -> Option<String> {
    let args = shlex::split(editor)?;
    let dir = shlex::try_quote(path.parent()?.to_str()?).ok()?;
    let command = shlex::try_join(args.iter().map(String::as_str).chain([path.to_str()?])).ok()?;
    // These bytes would be interpreted by the interactive terminal before the shell parses quotes.
    if args.is_empty() || command.contains(char::is_control) {
        return None;
    }
    Some(format!("cd {dir} && {command}"))
}

fn open_in_terminal(target: &Target, app: &Path, path: &Path) -> bool {
    let Some(command) = terminal_command(path) else {
        return false;
    };
    let script = match target.id.as_str() {
        "com.apple.Terminal" => {
            r#"on run argv
            tell application "Terminal"
                activate
                do script (item 1 of argv)
            end tell
        end run"#
        }
        "com.googlecode.iterm2" => {
            r#"on run argv
            tell application "iTerm"
                activate
                set win to (create window with default profile)
                tell current session of win to write text (item 1 of argv)
            end tell
        end run"#
        }
        "net.kovidgoyal.kitty" | "com.mitchellh.ghostty" => {
            let mut open = Command::new("/usr/bin/open");
            open.arg("-na").arg(app).arg("--args");
            if target.id == "com.mitchellh.ghostty" {
                open.arg("-e");
            }
            return run(open.args(["/bin/zsh", "-lc", &command]));
        }
        _ => return false,
    };
    run(Command::new("/usr/bin/osascript").args(["-e", script, &command]))
}

fn launch(path: &Path, id: &str) -> Result<()> {
    let target = targets(path, false)
        .into_iter()
        .find(|app| app.id == id)
        .ok_or("该应用已不可用")?;
    let mut command = Command::new("/usr/bin/open");
    let mut file = path;
    if let Some(app) = &target.app {
        if target.terminal {
            if open_in_terminal(&target, app, path) {
                return Ok(());
            }
            file = path.parent().ok_or("找不到所在文件夹")?;
        }
        command.arg("-a").arg(app);
    }
    run(command.arg(file))
        .then_some(())
        .ok_or("无法使用此应用打开文件")
}

async fn choose_destination(window: &WebviewWindow, path: PathBuf) -> Result<Option<PathBuf>> {
    let (tx, mut rx) = async_runtime::channel(1);
    window
        .with_webview(move |platform| {
            // SAFETY: with_webview supplies the live WKWebView on the main thread.
            let view = unsafe { &*platform.inner().cast::<WKWebView>() };
            let Some(parent) = view.window() else { return };
            let panel = NSSavePanel::savePanel(view.mtm());
            panel.setCanCreateDirectories(true);
            if let Some(name) = path.file_name() {
                panel.setNameFieldStringValue(&NSString::from_str(&name.to_string_lossy()));
            }
            let dir = path.parent().and_then(NSURL::from_directory_path);
            panel.setDirectoryURL(dir.as_deref());
            let sheet = panel.clone();
            let done = RcBlock::new(move |response| {
                let destination = if response == NSModalResponseOK {
                    sheet.URL().and_then(|url| url.to_file_path())
                } else {
                    None
                };
                let _ = tx.try_send(destination);
            });
            panel.beginSheetModalForWindow_completionHandler(&parent, &done);
        })
        .map_err(|_| "无法打开保存对话框")?;
    rx.recv().await.ok_or("窗口已关闭")
}

fn save_copy(source: &Path, destination: &Path, content: Option<String>) -> Result<()> {
    let mut file = fs::File::options()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(source)
        .map_err(|_| "无法读取原文件")?;
    let original = file.metadata().map_err(|_| "无法读取原文件")?;
    if !original.is_file() {
        return Err("请选择普通文件");
    }
    if fs::metadata(destination)
        .is_ok_and(|dest| (dest.dev(), dest.ino()) == (original.dev(), original.ino()))
    {
        return Err("请为副本选择不同的文件名或位置");
    }
    // Replace only after all bytes are written. Never truncate an existing file on a failed copy.
    let mut copy = tempfile::NamedTempFile::new_in(destination.parent().ok_or("无效的保存位置")?)
        .map_err(|_| "无法在此处创建文件")?;
    match content {
        Some(text) => copy.write_all(text.as_bytes()),
        None => io::copy(&mut file, &mut copy).map(|_| ()),
    }
    .map_err(|_| "无法写入副本")?;
    copy.persist(destination).map_err(|_| "无法保存副本")?;
    Ok(())
}

#[tauri::command]
pub async fn file_action(
    window: WebviewWindow,
    path: PathBuf,
    action: Action,
) -> Result<Vec<Target>> {
    if !super::valid_id(window.label(), false) || super::update::blocked(window.app_handle()) {
        return Err("无法访问此窗口");
    }
    if !path.is_absolute() || !path.is_file() {
        return Err("找不到文件或不是普通文件");
    }
    let task = match action {
        Action::Targets => {
            return async_runtime::spawn_blocking(move || targets(&path, true))
                .await
                .map_err(|_| "无法获取可用应用");
        }
        Action::Open { target } => async_runtime::spawn_blocking(move || launch(&path, &target)),
        Action::Reveal => async_runtime::spawn_blocking(move || {
            run(Command::new("/usr/bin/open").arg("-R").arg(path))
                .then_some(())
                .ok_or("无法打开所在文件夹")
        }),
        Action::SaveAs { content } => {
            let Some(dest) = choose_destination(&window, path.clone()).await? else {
                return Ok(vec![]);
            };
            async_runtime::spawn_blocking(move || save_copy(&path, &dest, content))
        }
    };
    task.await.map_err(|_| "文件操作失败")??;
    Ok(vec![])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handler_rules_follow_file_type() {
        for ext in ["ts", "py", "md", "txt", "svg", "json", ""] {
            assert!(preferred_apps(ext).is_none());
        }
        assert_eq!(preferred_apps("png").unwrap(), ["com.apple.Preview"]);
        assert_eq!(preferred_apps("pdf"), preferred_apps("png"));
        assert_eq!(preferred_apps("zip").unwrap(), ["com.apple.archiveutility"]);
        assert_eq!(
            preferred_apps("mp4").unwrap(),
            ["com.apple.QuickTimePlayerX"]
        );
        assert_eq!(preferred_apps("csv").unwrap()[0], "com.microsoft.Excel");
        assert_eq!(preferred_apps("html"), preferred_apps("htm"));
        assert!(preferred_apps("htm").unwrap().is_empty());
    }

    #[test]
    fn a_shared_bundle_identifier_is_not_enough_to_offer_cursor() {
        let dir = tempfile::tempdir().unwrap();
        let roots = [dir.path().to_path_buf()];
        let workspace = NSWorkspace::sharedWorkspace();
        let resolve = || resolve_app(&workspace, "com.todesktop.230313mzl4w4u92", &roots);
        let other = dir.path().join("Other.app");
        for part in ["Contents/MacOS/Cursor", "Contents/Resources/app/out/cli.js"] {
            let file = other.join(part);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, []).unwrap();
        }
        assert!(resolve().is_none());
        let cursor = dir.path().join("Cursor.app");
        fs::rename(&other, &cursor).unwrap();
        assert_eq!(resolve(), Some(cursor));
    }

    #[test]
    fn desktop_targets_have_icons_and_no_executable_paths() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["example.ts", "image.PNG", "sample.HTML", "report.xlsx"] {
            let path = dir.path().join(name);
            fs::write(&path, []).unwrap();
            let list = targets(&path, true);
            let ids = list.iter().map(|item| item.id.as_str()).collect::<Vec<_>>();
            if name == "example.ts" {
                let default = ids.iter().position(|&id| id == "systemDefault").unwrap();
                assert!(list[..default].iter().all(|item| item.editor));
                assert!(!list[default].editor);
                assert!(launch(&path, "/usr/bin/false").is_err());
            } else {
                assert!((1..=5).contains(&list.len()));
                assert!(list.iter().all(|item| !item.editor && !item.terminal));
            }
            for item in list {
                let data = serde_json::to_value(&item).unwrap();
                assert!(data.get("app").is_none());
                let icon = item.icon.unwrap();
                assert!(icon.starts_with("data:image/png;base64,iVBOR"));
                assert!(icon.len() < 64 * 1024, "oversized icon for {}", item.id);
            }
        }
    }

    #[test]
    fn save_as_copies_bytes_or_draft_and_never_changes_the_original() {
        let dir = tempfile::tempdir().unwrap();
        let name = dir.path().join("原文件");
        let dest = dir.path().join("副本");
        fs::write(&name, [0, 127, 255]).unwrap();
        save_copy(&name, &dest, None).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), [0, 127, 255]);
        save_copy(&name, &dest, Some("草稿\r\n".into())).unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "草稿\r\n");
        let alias = dir.path().join("alias");
        fs::hard_link(&name, &alias).unwrap();
        for dest in [alias, name.clone()] {
            assert!(save_copy(&name, &dest, Some("overwrite".into())).is_err());
        }
        assert_eq!(fs::read(&name).unwrap(), [0, 127, 255]);
        assert!(
            serde_json::from_str::<Action>(r#"{"type":"saveAs","destination":"/tmp/other"}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<Action>(r#"{"type":"open","target":"x","app":"/bin/sh"}"#)
                .is_err()
        );
    }

    #[test]
    fn terminal_treats_the_path_as_one_literal_argument() {
        let path = Path::new("/tmp/x'y/$(ignored); $test & space.txt");
        let command = editor_command(path, "vim -R").unwrap();
        let args = shlex::split(&command).unwrap();
        assert_eq!(args[1], "/tmp/x'y");
        assert_eq!(args.last().unwrap(), path.to_str().unwrap());
        assert_eq!(&args[3..5], ["vim", "-R"]);
        assert!(editor_command(Path::new("/tmp/new\nline"), "vim").is_none());
    }
}
