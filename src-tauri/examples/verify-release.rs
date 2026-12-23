use std::{env, fs, process::Command};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::UpdaterExt;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config_path = env::args_os().nth(1).ok_or("Pass the release config")?;
    let config: serde_json::Value = serde_json::from_slice(&fs::read(config_path)?)?;
    let mut context = mock_context(noop_assets());
    context.package_info_mut().version = "0.0.0-0".parse()?;
    context.config_mut().plugins = serde_json::from_value(config["plugins"].clone())?;
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    let temp = tempfile::tempdir()?;
    let bundle = temp.path().join("Flowx.app");
    fs::create_dir_all(bundle.join("Contents/MacOS"))?;
    let updater = app
        .updater_builder()
        .executable_path(bundle.join("Contents/MacOS/flowx"))
        .build()?;
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read("dist/release/latest.json")?)?;
    let mut mismatch = manifest.clone();
    mismatch["version"] = "0.0.0-test.1".into();
    let bytes = fs::read("dist/release/Flowx.app.tar.gz")?;
    let wrong = updater
        .restore_update(mismatch)?
        .ok_or("Missing version test")?;
    if wrong.verify(&bytes).is_ok() {
        return Err("Accepted a mismatched signed version".into());
    }
    let update = updater.restore_update(manifest)?.ok_or("Missing update")?;
    if !cfg!(target_os = "macos") {
        return Err("Run the release check on macOS".into());
    }
    update.install(&bytes)?;
    let signature = Command::new("codesign")
        .args(["--verify", "--strict", "--deep"])
        .arg(&bundle)
        .status()?;
    if !signature.success() || !bundle.join("Contents/Resources/cli/flowx").is_file() {
        return Err("Invalid installed bundle".into());
    }
    println!("Verified Flowx {} ({} bytes)", update.version, bytes.len());
    Ok(())
}
