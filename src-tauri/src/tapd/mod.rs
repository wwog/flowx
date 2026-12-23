mod webkit;

use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Write},
    os::{
        fd::AsRawFd,
        unix::{net::UnixStream, process::CommandExt},
    },
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry,
    plugin::{Builder, TauriPlugin},
    utils::config::BackgroundThrottlingPolicy,
    webview::NewWindowResponse,
};

const ORIGIN: &str = "https://www.tapd.cn";
const LOGIN: &str = "https://www.tapd.cn/cloud_logins/login?";
type Result<T> = std::result::Result<T, &'static str>;

struct Channel(Mutex<Option<UnixStream>>);

// Only the managed host has the other end. No webview command, listener port
// or log stream carries session data.
pub fn init() -> TauriPlugin<Wry> {
    Builder::new("tapd")
        .setup(|app, _| {
            let (desktop, host) = UnixStream::pair()?;
            app.manage(Channel(Mutex::new(Some(host))));
            let handle = app.clone();
            thread::spawn(move || serve(handle, desktop));
            Ok(())
        })
        .build()
}

pub fn connect(app: &AppHandle, command: &mut Command) -> Option<UnixStream> {
    let pipe = app.try_state::<Channel>()?.0.lock().ok()?.take()?;
    let fd = pipe.as_raw_fd();
    command.env("FLOWX_DESKTOP_TAPD_FD", fd.to_string());
    // SAFETY: this descriptor is kept alive through spawn. Only async-signal-safe
    // fcntl runs after fork, and only the child's copy becomes inheritable.
    unsafe {
        command.pre_exec(move || {
            if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Some(pipe)
}

#[derive(Deserialize)]
struct Message {
    session: String,
    #[serde(default)]
    id: u64,
    #[serde(flatten)]
    op: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Operation {
    Scan,
    Poll,
    Request {
        path: String,
        body: Option<Value>,
        #[serde(default)]
        write: bool,
        cookies: Option<String>,
    },
    Close,
}

struct Worker {
    sender: mpsc::SyncSender<Message>,
    cancelled: Arc<AtomicBool>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

type Output = Arc<Mutex<UnixStream>>;

fn reply(output: &Output, session: &str, id: u64, result: Result<Value>) {
    let mut value = result.unwrap_or_else(|error| json!({"error":error}));
    value["session"] = json!(session);
    value["id"] = json!(id);
    let mut line = value.to_string();
    line.push('\n');
    let _ = output.lock().unwrap().write_all(line.as_bytes());
}

fn serve(app: AppHandle, pipe: UnixStream) {
    let Ok(writer) = pipe.try_clone() else { return };
    let output = Arc::new(Mutex::new(writer));
    let mut sessions: HashMap<String, Worker> = HashMap::new();
    for line in BufReader::new(pipe)
        .lines()
        .map_while(std::result::Result::ok)
    {
        let Ok(msg) = serde_json::from_str::<Message>(&line) else {
            break;
        };
        let session = msg.session.clone();
        let id = msg.id;
        if matches!(msg.op, Operation::Close) {
            sessions.remove(&session);
            continue;
        }
        if session.len() == 36
            && session.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
            && matches!(
                msg.op,
                Operation::Scan
                    | Operation::Request {
                        cookies: Some(_),
                        ..
                    }
            )
            && sessions.len() < 2
            && !sessions.contains_key(&session)
        {
            let worker = start(app.clone(), session.clone(), output.clone());
            sessions.insert(session.clone(), worker);
        }
        if !sessions
            .get(&session)
            .is_some_and(|s| s.sender.try_send(msg).is_ok())
        {
            reply(&output, &session, id, Err("network"));
        }
    }
}

fn start(app: AppHandle, session: String, output: Output) -> Worker {
    let (sender, receiver) = mpsc::sync_channel::<Message>(32);
    let cancelled = Arc::new(AtomicBool::new(false));
    let stop = cancelled.clone();
    thread::spawn(move || {
        let mut view = None;
        for msg in receiver {
            if stop.load(Ordering::Acquire) {
                break;
            }
            let result = (|| {
                if view.is_none() {
                    view = Some(Session::open(
                        &app,
                        &session,
                        matches!(msg.op, Operation::Scan),
                    )?);
                }
                view.as_mut().unwrap().run(msg.op, &stop)
            })();
            reply(&output, &session, msg.id, result);
        }
    });
    Worker { sender, cancelled }
}

fn trusted(url: &tauri::Url) -> bool {
    url.as_str() == "about:blank"
        || (url.scheme() == "https"
            && url.port().is_none()
            && url.host_str().is_some_and(|host| {
                host == "tapd.cn"
                    || host.ends_with(".tapd.cn")
                    || host == "work.weixin.qq.com"
                    || host.ends_with(".work.weixin.qq.com")
            }))
}

fn allowed(path: &str, write: bool) -> bool {
    let path = path.split('?').next().unwrap_or_default();
    if write {
        matches!(
            path,
            "/api/entity/comments/add_comment"
                | "/api/entity/bugs/inline_update"
                | "/api/entity/workflow/change_bug_status"
        )
    } else {
        matches!(
            path,
            "/api/aggregation/user_and_workspace_aggregation/get_user_and_workspace_basic_info"
                | "/api/aggregation/bug_aggregation/get_bugs_list"
                | "/api/aggregation/workitem_aggregation/common_get_info"
                | "/api/basic/user/get_workspace_members"
                | "/api/aggregation/bug_aggregation/get_bug_transition_info"
                | "/api/entity/workflow/get_transition_fields"
        )
    }
}

struct Session {
    window: WebviewWindow,
    ready: bool,
    scanned: bool,
    snapshot: String,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.window.destroy();
    }
}

impl Session {
    fn open(app: &AppHandle, session: &str, scan: bool) -> Result<Self> {
        let url = if scan { LOGIN } else { "about:blank" };
        let window = WebviewWindowBuilder::new(
            app,
            format!("__tapd-{session}"),
            WebviewUrl::External(url.parse().unwrap()),
        )
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .inner_size(1100., 850.)
        .incognito(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .initialization_script_for_all_frames(include_str!("login.js"))
        .on_navigation(trusted)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|_| "network")?;
        Ok(Self {
            window,
            ready: false,
            scanned: false,
            snapshot: String::new(),
        })
    }

    fn run(&mut self, op: Operation, stop: &AtomicBool) -> Result<Value> {
        match op {
            Operation::Scan => {
                let until = Instant::now() + Duration::from_secs(32);
                while Instant::now() < until && !stop.load(Ordering::Acquire) {
                    if let Ok(Value::String(image)) = self.read("window.__flowxScan?.image ?? null")
                        && image.starts_with("data:image/png;base64,")
                        && image.len() < 524288
                    {
                        return Ok(json!({"result":image}));
                    }
                    thread::sleep(Duration::from_millis(180));
                }
                Err("network")
            }
            Operation::Poll => {
                if !self.ready {
                    let state = self.read(r#"(() => {
                        if (location.origin !== 'https://www.tapd.cn') return 0
                        if (/^\/(tapd_fe|my_work|company|dashboard|[0-9]+)(\/|$)/.test(location.pathname)) return 2
                        return window.__flowxScan?.status ?? 0
                    })()"#).unwrap_or(Value::Null);
                    match state.as_i64() {
                        Some(-1) => return Err("expired"),
                        Some(1) => self.scanned = true,
                        Some(2) => self.prepare(stop)?,
                        _ => {}
                    }
                }
                Ok(json!({"result": if self.ready { 2 } else { self.scanned as u8 }}))
            }
            Operation::Request {
                path,
                body,
                write,
                cookies,
            } => {
                if !allowed(&path, write) || write && !body.as_ref().is_some_and(Value::is_object) {
                    return Err("denied");
                }
                if let Some(snapshot) = cookies {
                    if self.ready || write {
                        return Err("denied");
                    }
                    webkit::restore(&self.window, &snapshot)?;
                    self.snapshot = snapshot;
                    self.prepare(stop)?;
                }
                if !self.ready || stop.load(Ordering::Acquire) {
                    return Err("expired");
                }
                let mut args = json!({"path":path, "payload":body, "write":write});
                if write {
                    let (_, token) = webkit::cookies(&self.window)?;
                    args["payload"]["dsc_token"] = json!(token.ok_or("denied")?);
                }
                if stop.load(Ordering::Acquire) {
                    return Err("network");
                }
                let mut response = webkit::request(&self.window, args)?;
                if response.get("error").is_none()
                    && let Ok((snapshot, _)) = webkit::cookies(&self.window)
                    && snapshot != self.snapshot
                {
                    response["cookies"] = json!(snapshot);
                    self.snapshot = snapshot;
                }
                Ok(response)
            }
            Operation::Close => unreachable!(),
        }
    }

    fn read(&self, js: &str) -> Result<Value> {
        let (tx, rx) = mpsc::channel();
        self.window
            .eval_with_callback(js, move |s| {
                let _ = tx.send(s);
            })
            .map_err(|_| "network")?;
        let raw = rx
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "network")?;
        serde_json::from_str(&raw).map_err(|_| "network")
    }

    fn prepare(&mut self, stop: &AtomicBool) -> Result<()> {
        webkit::blank(&self.window, ORIGIN)?;
        for _ in 0..50 {
            if stop.load(Ordering::Acquire) {
                break;
            }
            if self
                .read(
                    "location.origin === 'https://www.tapd.cn' && document.title === 'Flowx TAPD'",
                )
                .ok()
                == Some(Value::Bool(true))
            {
                self.ready = true;
                return Ok(());
            }
            thread::sleep(Duration::from_millis(60));
        }
        Err("network")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_navigation_and_api_operations() {
        for url in [
            LOGIN,
            "https://login.work.weixin.qq.com/wwlogin/",
            "about:blank",
        ] {
            assert!(trusted(&url.parse().unwrap()));
        }
        for url in [
            "http://www.tapd.cn/",
            "https://www.tapd.cn.attacker.invalid/",
            "https://tapd.cn@attacker.invalid/",
            "https://www.tapd.cn:3000/",
            "http://127.0.0.1:8787/",
        ] {
            assert!(!trusted(&url.parse().unwrap()));
        }
        assert!(allowed("/api/entity/comments/add_comment", true));
        assert!(!allowed("/api/entity/comments/add_comment", false));
        assert!(allowed(
            "/api/basic/user/get_workspace_members?workspace_id=1",
            false
        ));
        assert!(!allowed("/api/basic/user/get_workspace_members", true));
        assert!(!allowed("/api/entity/bugs/delete", true));
        assert!(serde_json::from_str::<Message>(r#"{"session":"example","op":"eval"}"#).is_err());
    }
}
