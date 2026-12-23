use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Url};

pub struct Host {
    child: Child,
    _lock: File,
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

impl Host {
    pub fn launch(app: &AppHandle) -> Result<(Self, Url), Box<dyn std::error::Error>> {
        #[cfg(dev)]
        let cli = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist/cli");
        #[cfg(not(dev))]
        let cli = app.path().resource_dir()?.join("cli");
        let data = match std::env::var_os("FLOWX_APP_DATA_DIR") {
            Some(path) => PathBuf::from(path),
            None => app.path().app_data_dir()?,
        };
        if !data.is_absolute() {
            return Err("FLOWX_APP_DATA_DIR must be an absolute path".into());
        }
        fs::create_dir_all(&data)?;
        let lock = File::create(data.join("host.lock"))?;
        lock.try_lock()
            .map_err(|_| "Flowx is already running in this data directory")?;
        let child = Command::new(cli.join("flowx"))
            .arg("start")
            .arg("--managed")
            .arg(cli.join("flowx.config.json"))
            .current_dir(&data)
            .env("FLOWX_APP_DATA_DIR", &data)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut host = Self { child, _lock: lock };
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
