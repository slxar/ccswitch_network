use super::{misc::tool_discovery::locate_cli_for_terminal, CodexOAuthState};
use crate::sync_utils::MutexExt;
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs, io,
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    net::UnixStream,
    process::Child,
    time::{sleep, timeout},
};
use tokio_tungstenite::{client_async, tungstenite::Message, WebSocketStream};

type Result<T> = std::result::Result<T, &'static str>;
#[derive(PartialEq)]
pub(crate) struct Identity {
    pub user: String,
    pub workspace: String,
    pub email: String,
}
type Slot = Arc<tokio::sync::Mutex<Option<Server>>>;
static SERVERS: LazyLock<Mutex<HashMap<String, Slot>>> = LazyLock::new(Default::default);

pub(crate) fn stop_all() {
    SERVERS.lock_recover().clear();
}

pub(crate) fn stop(id: &str) {
    SERVERS.lock_recover().remove(id);
}

fn private_dir(path: &Path) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err("profile"),
    }
    let info = path.symlink_metadata().map_err(|_| "profile")?;
    if !info.is_dir() || info.mode() & 0o077 != 0 || info.uid() != unsafe { libc::geteuid() } {
        return Err("profile");
    }
    Ok(())
}

fn profile_path(root: &Path, identity: &Identity) -> Result<PathBuf> {
    if !root.is_absolute()
        || identity.workspace.trim().is_empty()
        || identity.email.trim().is_empty()
    {
        return Err("profile");
    }
    let base = root.join(".cc-switch-codex-profiles");
    private_dir(&base)?;
    let digest = Sha256::digest(format!("{}\0{}", identity.user, identity.workspace));
    let home = base.join(format!("{digest:x}"));
    private_dir(&home)?;
    for file in ["auth.json", "config.toml"] {
        let path = home.join(file);
        match path.symlink_metadata() {
            Ok(m) if m.is_file() && m.nlink() == 1 => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            _ => return Err("profile"),
        }
    }
    Ok(home)
}

fn matches_login(auth: &Value, id: &Identity) -> bool {
    auth.get("auth_mode").and_then(Value::as_str) == Some("chatgpt")
        && auth.get("OPENAI_API_KEY").is_none_or(Value::is_null)
        && auth.pointer("/tokens/account_id").and_then(Value::as_str) == Some(&id.workspace)
        && crate::codex_config::extract_codex_auth_user_identity(auth).as_ref() == Some(&id.user)
}

fn verify_file(home: &Path, id: &Identity) -> Result<()> {
    let bytes = fs::read(home.join("auth.json")).map_err(|_| "login")?;
    let auth = serde_json::from_slice(&bytes).map_err(|_| "mismatch")?;
    matches_login(&auth, id).then_some(()).ok_or("mismatch")
}

struct Server {
    child: Child,
    directory: tempfile::TempDir,
    cli: PathBuf,
    home: PathBuf,
}

impl Server {
    fn socket(&self) -> PathBuf {
        self.directory.path().join("server.sock")
    }

    fn start(cli: PathBuf, home: PathBuf, workspace: &str) -> Result<Self> {
        // macOS TMPDIR can exceed the Unix socket path limit.
        let directory = tempfile::Builder::new()
            .prefix("ccs-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in("/tmp")
            .map_err(|_| "profile")?;
        let mut cmd = tokio::process::Command::new(&cli);
        cmd.current_dir(&home)
            .env("CODEX_HOME", &home)
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY")
            .env_remove("OPENAI_BASE_URL")
            .args([
                "-c",
                "cli_auth_credentials_store=\"file\"",
                "-c",
                "forced_login_method=\"chatgpt\"",
                "-c",
                "model_provider=\"openai\"",
                "-c",
            ])
            .arg(format!(
                "forced_chatgpt_workspace_id={}",
                toml_edit::Value::from(workspace)
            ))
            .args(["app-server", "--listen"])
            .arg(format!(
                "unix://{}",
                directory.path().join("server.sock").display()
            ))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        crate::proxy::proxy_scope::for_agent("codex").sync(|| {
            crate::services::claude_account::login::apply_global_proxy_env(cmd.as_std_mut())
        });
        let child = cmd.spawn().map_err(|_| "cli")?;
        Ok(Self {
            child,
            directory,
            cli,
            home,
        })
    }

    async fn connect(&mut self) -> Result<Rpc> {
        let socket = self.socket();
        let stream = loop {
            if self.child.try_wait().map_err(|_| "cli")?.is_some() {
                return Err("cli");
            }
            if let Ok(stream) = UnixStream::connect(&socket).await {
                break stream;
            }
            sleep(Duration::from_millis(50)).await;
        };
        let (ws, _) = client_async("ws://localhost/", stream)
            .await
            .map_err(|_| "cli")?;
        let mut rpc = Rpc { ws, seq: 0 };
        rpc.call("initialize", json!({"clientInfo":{"name":"cc_switch_network","title":"CC Switch Network","version":env!("CARGO_PKG_VERSION")}})).await?;
        rpc.send(json!({"method":"initialized"})).await?;
        Ok(rpc)
    }
}

struct Rpc {
    ws: WebSocketStream<UnixStream>,
    seq: u64,
}

impl Rpc {
    async fn send(&mut self, body: Value) -> Result<()> {
        self.ws
            .send(Message::text(body.to_string()))
            .await
            .map_err(|_| "cli")
    }

    async fn receive(&mut self) -> Result<Value> {
        while let Some(Ok(msg)) = self.ws.next().await {
            if msg.is_text() {
                return serde_json::from_slice(&msg.into_data()).map_err(|_| "cli");
            }
        }
        Err("cli")
    }

    async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.seq += 1;
        self.send(json!({"id":self.seq,"method":method,"params":params}))
            .await?;
        loop {
            let mut msg = self.receive().await?;
            if msg["id"] == self.seq && msg.get("method").is_none() {
                return msg.get_mut("result").map(Value::take).ok_or("unavailable");
            }
        }
    }

    async fn login(&mut self) -> Result<()> {
        let result = self
            .call("account/login/start", json!({"type":"chatgpt"}))
            .await?;
        let id = result["loginId"].as_str().ok_or("login")?;
        let url =
            url::Url::parse(result["authUrl"].as_str().ok_or("login")?).map_err(|_| "login")?;
        if url.scheme() != "https" || url.host_str() != Some("auth.openai.com") {
            return Err("login");
        }
        tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|_| "login")?;
        loop {
            let msg = self.receive().await?;
            if msg["method"] == "account/login/completed" && msg["params"]["loginId"] == id {
                return (msg["params"]["success"] == true)
                    .then_some(())
                    .ok_or("login");
            }
        }
    }

    async fn verify(&mut self, home: &Path, id: &Identity) -> Result<Report> {
        verify_file(home, id)?;
        let result = self
            .call("account/read", json!({"refreshToken":false}))
            .await?;
        let account = &result["account"];
        if account["type"] != "chatgpt"
            || !account["email"]
                .as_str()
                .is_some_and(|email| email.eq_ignore_ascii_case(&id.email))
        {
            return Err("mismatch");
        }
        let plan = account["planType"]
            .as_str()
            .ok_or("unavailable")?
            .to_owned();
        let quota = self.call("account/rateLimits/read", json!({})).await?;
        let limits = &quota["rateLimits"];
        if limits["planType"]
            .as_str()
            .is_some_and(|value| value != plan)
        {
            return Err("mismatch");
        }
        let windows = ["primary", "secondary"]
            .into_iter()
            .filter(|key| !limits[*key].is_null())
            .map(|key| serde_json::from_value(limits[key].clone()).map_err(|_| "unavailable"))
            .collect::<Result<Vec<Window>>>()?;
        let mut models = vec![];
        let mut cursor = Value::Null;
        loop {
            let page = self
                .call("model/list", json!({"cursor":cursor,"limit":100}))
                .await?;
            models.extend(
                serde_json::from_value::<Vec<Model>>(page["data"].clone())
                    .map_err(|_| "unavailable")?,
            );
            cursor = page["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
            if models.len() > 1000 || page["data"].as_array().is_none_or(Vec::is_empty) {
                return Err("unavailable");
            }
        }
        if models.is_empty() || !limits.is_object() || plan.is_empty() {
            return Err("unavailable");
        }
        verify_file(home, id)?;
        Ok(Report {
            plan,
            workspace: account["workspaceName"]
                .as_str()
                .unwrap_or(&id.workspace)
                .to_string(),
            windows,
            models,
        })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    used_percent: f64,
    resets_at: Option<i64>,
    window_duration_mins: Option<i64>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    model: String,
    #[serde(default)]
    input_modalities: Vec<String>,
    #[serde(default)]
    service_tiers: Vec<Tier>,
}
#[derive(Deserialize, Serialize)]
struct Tier {
    name: String,
}

#[derive(Serialize)]
pub(crate) struct Report {
    plan: String,
    workspace: String,
    windows: Vec<Window>,
    models: Vec<Model>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    SignIn,
    Verify,
    Open,
    Stop,
}

#[tauri::command]
pub(crate) async fn codex_profile_status(
    state: tauri::State<'_, CodexOAuthState>,
    account_id: String,
) -> Result<&'static str> {
    let id = state
        .0
        .profile_identity(&account_id)
        .await
        .ok_or("account")?;
    if let Some(slot) = SERVERS.lock_recover().get(&account_id) {
        let mut guard = slot.try_lock().map_err(|_| "busy")?;
        if guard
            .as_mut()
            .is_some_and(|server| matches!(server.child.try_wait(), Ok(None)))
        {
            return Ok("running");
        }
    }
    let home = profile_path(&crate::config::get_home_dir(), &id)?;
    Ok(if verify_file(&home, &id).is_ok() {
        "ready"
    } else {
        "missing"
    })
}

#[tauri::command]
pub(crate) async fn native_codex_profile(
    state: tauri::State<'_, CodexOAuthState>,
    account_id: String,
    action: Action,
) -> Result<Option<Report>> {
    let id = state
        .0
        .profile_identity(&account_id)
        .await
        .ok_or("account")?;
    let slot = SERVERS
        .lock_recover()
        .entry(account_id.clone())
        .or_default()
        .clone();
    let mut guard = slot.try_lock().map_err(|_| "busy")?;
    if action == Action::Stop {
        guard.take();
        return Ok(None);
    }
    let home = profile_path(&crate::config::get_home_dir(), &id)?;
    if guard
        .as_mut()
        .is_some_and(|s| !matches!(s.child.try_wait(), Ok(None)))
    {
        guard.take();
    }
    if action == Action::SignIn {
        if guard.is_some() {
            return Err("busy");
        }
    } else {
        verify_file(&home, &id)?;
    }
    // Publish only verified servers. A failed or timed-out first login drops its child.
    let mut fresh = None;
    let server = if let Some(running) = guard.as_mut() {
        if running.home != home {
            return Err("mismatch");
        }
        running
    } else {
        let cli = locate_cli_for_terminal("codex").ok_or("cli")?;
        fresh.insert(Server::start(cli, home.clone(), &id.workspace)?)
    };
    let mut rpc = timeout(Duration::from_secs(12), server.connect())
        .await
        .map_err(|_| "cli")??;
    if action == Action::SignIn {
        timeout(Duration::from_secs(180), rpc.login())
            .await
            .map_err(|_| "login")??;
    }
    let report = timeout(Duration::from_secs(30), rpc.verify(&home, &id))
        .await
        .map_err(|_| "unavailable")??;
    if state.0.profile_identity(&account_id).await.as_ref() != Some(&id)
        || !SERVERS
            .lock_recover()
            .get(&account_id)
            .is_some_and(|current| Arc::ptr_eq(current, &slot))
    {
        return Err("account");
    }
    if action == Action::Open {
        let cli = server.cli.clone();
        let socket = server.socket();
        tauri::async_runtime::spawn_blocking(move || {
            super::terminal_launch::open_codex_profile(&cli, &home, &socket)
        })
        .await
        .map_err(|_| "terminal")?
        .map_err(|_| "terminal")?;
    }
    if fresh.is_some() {
        *guard = fresh;
    }
    Ok(Some(report))
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn restart_codex_desktop() -> Result<()> {
    let app = tauri::async_runtime::spawn_blocking(
        crate::codex_config::codex_macos_official_installation,
    )
    .await
    .map_err(|_| "desktop")?
    .ok_or("desktop")?;
    let script = r#"
ObjC.import('AppKit')
function run(argv) {
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.openai.codex')
    if (apps.count !== 1) throw Error('No unique instance')
    const app = apps.objectAtIndex(0)
    if (ObjC.unwrap(app.bundleURL.path) !== argv[0] || !app.terminate) throw Error('Not restarted')
    for (let i = 0; i < 150; ++i) {
        if ($.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.openai.codex').count === 0) return
        $.NSThread.sleepForTimeInterval(0.1)
    }
    throw Error('Still running')
}"#;
    let quit = tokio::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", script, "--"])
        .arg(&app.path)
        .output()
        .await
        .map_err(|_| "desktop")?;
    if !quit.status.success() {
        return Err("desktop");
    }
    let open = tokio::process::Command::new("/usr/bin/open")
        .arg(app.path)
        .output()
        .await
        .map_err(|_| "desktop")?;
    open.status.success().then_some(()).ok_or("desktop")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity() -> Identity {
        Identity {
            user: "sub:person".into(),
            workspace: "workspace".into(),
            email: "person@example.invalid".into(),
        }
    }

    #[test]
    fn profiles_split_users_and_workspaces_and_reject_links() {
        let tmp = tempfile::tempdir().unwrap();
        let mut id = identity();
        let home = profile_path(tmp.path(), &id).unwrap();
        assert_eq!(home, profile_path(tmp.path(), &id).unwrap());
        assert_eq!(home.metadata().unwrap().mode() & 0o777, 0o700);
        id.user = "sub:other".into();
        assert_ne!(home, profile_path(tmp.path(), &id).unwrap());
        id = identity();
        id.workspace = "../other".into();
        assert_ne!(home, profile_path(tmp.path(), &id).unwrap());
        std::os::unix::fs::symlink(tmp.path(), home.join("auth.json")).unwrap();
        assert!(profile_path(tmp.path(), &identity()).is_err());
    }

    fn sample_login() -> Value {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let jwt = format!(
            "{}.{}.test",
            URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
            URL_SAFE_NO_PAD.encode(br#"{"sub":"person"}"#)
        );
        json!({"auth_mode":"chatgpt","tokens":{"account_id":"workspace","id_token":jwt}})
    }

    #[test]
    fn same_workspace_is_insufficient() {
        let mut auth = sample_login();
        let mut other = identity();
        other.user = "sub:another".into();
        assert!(!matches_login(&auth, &other));
        assert!(matches_login(&auth, &identity()));
        auth["tokens"]["account_id"] = json!("other");
        assert!(!matches_login(&auth, &identity()));
        auth["tokens"]["account_id"] = json!("workspace");
        auth["OPENAI_API_KEY"] = json!("not-a-login");
        assert!(!matches_login(&auth, &identity()));
        auth["OPENAI_API_KEY"] = Value::Null;
        auth["tokens"]["id_token"] = Value::Null;
        assert!(!matches_login(&auth, &identity()));
    }

    async fn simulated_profile(email: &str, quota_plan: &str) -> Result<Report> {
        use tokio_tungstenite::tungstenite::protocol::Role;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("auth.json"), sample_login().to_string()).unwrap();
        let (client, server) = UnixStream::pair().unwrap();
        let mut rpc = Rpc {
            ws: WebSocketStream::from_raw_socket(client, Role::Client, None).await,
            seq: 0,
        };
        let mut provider = Rpc {
            ws: WebSocketStream::from_raw_socket(server, Role::Server, None).await,
            seq: 0,
        };
        let simulation = async {
            for (method, result) in [
                (
                    "account/read",
                    json!({"account":{"type":"chatgpt","email":email,"planType":"pro","workspaceName":"Test"}}),
                ),
                (
                    "account/rateLimits/read",
                    json!({"rateLimits":{"planType":quota_plan,"primary":{"usedPercent":0,"windowDurationMins":300,"resetsAt":1900000000}}}),
                ),
                (
                    "model/list",
                    json!({"data":[{"model":"example","inputModalities":["text"],"serviceTiers":[{"name":"fast"}]}]}),
                ),
            ] {
                let request = provider.receive().await.unwrap();
                assert_eq!(request["method"], method);
                provider
                    .send(json!({"method":"account/updated","params":{"authMode":"chatgpt"}}))
                    .await
                    .unwrap();
                provider
                    .send(json!({"id":request["id"],"result":result}))
                    .await
                    .unwrap();
            }
            std::future::pending::<()>().await;
        };
        let expected = identity();
        tokio::select! {
            _ = simulation => unreachable!(),
            result = rpc.verify(tmp.path(), &expected) => result,
            _ = sleep(Duration::from_secs(2)) => panic!("verification timed out"),
        }
    }

    #[tokio::test]
    async fn only_the_expected_native_login_can_open() {
        assert!(matches!(
            simulated_profile("other@example.invalid", "pro").await,
            Err("mismatch")
        ));
        assert!(matches!(
            simulated_profile(&identity().email, "free").await,
            Err("mismatch")
        ));
        let report = simulated_profile(&identity().email, "pro").await.unwrap();
        assert_eq!(report.workspace, "Test");
        assert_eq!(report.windows[0].resets_at, Some(1900000000));
        assert_eq!(report.models[0].service_tiers[0].name, "fast");
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("id_token") && !json.contains("example.invalid"));
    }

    #[tokio::test]
    #[ignore = "requires an installed Codex CLI"]
    async fn installed_cli_uses_private_server() {
        let tmp = tempfile::tempdir().unwrap();
        let home = profile_path(tmp.path(), &identity()).unwrap();
        let mut server = Server::start(
            locate_cli_for_terminal("codex").unwrap(),
            home.clone(),
            "workspace",
        )
        .unwrap();
        let mut rpc = timeout(Duration::from_secs(10), server.connect())
            .await
            .unwrap()
            .unwrap();
        let result = timeout(
            Duration::from_secs(5),
            rpc.call("account/read", json!({"refreshToken":false})),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(result["account"].is_null());
        assert!(rpc.verify(&home, &identity()).await.is_err());
        server.child.kill().await.unwrap();
    }
}
