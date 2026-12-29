use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
#[cfg(not(dev))]
use tauri::Manager;
use tauri::{AppHandle, Url};

pub struct Host {
    child: Child,
}

pub struct AppDirectory {
    pub path: PathBuf,
    lock: File,
}

fn ready_url(line: &str) -> Option<Url> {
    let port = line
        .strip_prefix("FLOWX_READY http://127.0.0.1:")?
        .parse::<u16>()
        .ok()?;
    if port == 0 {
        return None;
    }
    Url::parse(&format!("http://127.0.0.1:{port}/")).ok()
}

#[cfg(dev)]
fn workspace() -> &'static std::path::Path {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
}

#[cfg(any(test, not(dev)))]
fn packaged_directory(data: PathBuf) -> PathBuf {
    data.join("Flowx-App")
}

impl AppDirectory {
    pub fn lock(_app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let data = match std::env::var_os("FLOWX_APP_DATA_DIR") {
            Some(path) => PathBuf::from(path),
            #[cfg(dev)]
            None => workspace().join("data"),
            #[cfg(not(dev))]
            None => packaged_directory(_app.path().data_dir()?),
        };
        if !data.is_absolute() {
            return Err("FLOWX_APP_DATA_DIR must be an absolute path".into());
        }
        fs::create_dir_all(&data)?;
        let lock = File::create(data.join("host.lock"))?;
        lock.try_lock()
            .map_err(|_| "Flowx is already running in this data directory")?;
        Ok(Self { path: data, lock })
    }

    pub fn unlock(&self) {
        let _ = self.lock.unlock();
    }
}

impl Host {
    pub fn launch(
        app: &AppHandle,
        server_key: &str,
    ) -> Result<(Self, Url), Box<dyn std::error::Error>> {
        #[cfg(dev)]
        let mut command = dev_command();
        #[cfg(not(dev))]
        let mut command = {
            let directory = app.state::<AppDirectory>();
            let data = &directory.path;
            let mut command = Command::new(app.path().resource_dir()?.join("cli/flowx"));
            command
                .args(["start", "--managed"])
                .current_dir(data)
                .env("FLOWX_APP_DATA_DIR", data);
            command
        };
        #[cfg(target_os = "macos")]
        let channel = crate::tapd::connect(app, &mut command);
        let child = command
            .env("FLOWX_DESKTOP_SERVER_KEY", server_key)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        #[cfg(target_os = "macos")]
        drop(channel);
        let mut host = Self { child };
        let stdout = host.child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        thread::spawn(move || {
            let mut lines = BufReader::new(stdout).lines().map_while(Result::ok);
            for line in lines.by_ref() {
                if let Some(url) = ready_url(&line) {
                    if tx.send(url).is_ok() {
                        // Keep draining plugin output until the host exits.
                        for line in lines {
                            println!("{line}");
                        }
                        handle.exit(1);
                    }
                    return;
                }
                println!("{line}");
            }
        });
        let url = rx
            .recv_timeout(Duration::from_secs(30))
            .map_err(|error| io::Error::other(format!("Flowx host failed to start: {error}")))?;
        Ok((host, url))
    }
}

#[cfg(dev)]
fn dev_command() -> Command {
    let mut command = Command::new("node");
    command
        .current_dir(workspace())
        .args([
            "packages/host/src/cli.ts",
            "start",
            "--managed",
            "flowx.config.json",
        ])
        .env("FLOWX_DESKTOP_DEV", "1");
    command
}

impl Drop for Host {
    fn drop(&mut self) {
        // EOF requests an orderly stop, including if the parent process crashes.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(dev)]
    #[test]
    fn development_launches_the_source_host_from_the_workspace() {
        let command = dev_command();
        let cwd = command.get_current_dir().unwrap();
        assert_eq!(command.get_program(), "node");
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [
                "packages/host/src/cli.ts",
                "start",
                "--managed",
                "flowx.config.json",
            ]
        );
        assert!(cwd.join("packages/host/src/cli.ts").is_file());
        assert!(cwd.join("flowx.config.json").is_file());
        assert_eq!(cwd, workspace());
        assert!(!command.get_envs().any(|(k, _)| k == "FLOWX_APP_DATA_DIR"));
    }

    #[test]
    fn packaged_data_uses_the_cli_application_directory() {
        let base = PathBuf::from("/Users/demo/Library/Application Support");
        assert_eq!(packaged_directory(base.clone()), base.join("Flowx-App"));
    }

    #[test]
    fn only_uses_the_childs_loopback_listener() {
        assert_eq!(
            ready_url("FLOWX_READY http://127.0.0.1:43210")
                .unwrap()
                .port(),
            Some(43210)
        );
        for line in [
            "http://127.0.0.1:1",
            "FLOWX_READY http://127.0.0.1:0",
            "FLOWX_READY http://127.0.0.1:80@example.com",
            "FLOWX_READY http://127.0.0.1:99999",
        ] {
            assert!(ready_url(line).is_none());
        }
    }
}
