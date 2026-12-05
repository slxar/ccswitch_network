mod security;

use self::security::{AccessAuth, LanIdentity, PasswordHash};
use crate::agent_shutdown::{close_instances, supports_shutdown, ShutdownResult};
use crate::app_config::AppType;
use crate::provider::Provider;
use crate::services::ProviderService;
use crate::store::AppState;
use axum::{
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{sync::Mutex, task::JoinHandle};

const PORT: u16 = 17777;
const EDIT_CONFLICT: &str = "The provider changed. Reload it before saving.";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AccessInfo {
    url: String,
    certificate_fingerprint: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccessStatus {
    running: Option<AccessInfo>,
    password_set: bool,
    suggested_lan_address: Option<Ipv4Addr>,
}

struct Server {
    info: AccessInfo,
    handle: axum_server::Handle<std::net::SocketAddr>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub(crate) struct RemoteAccess(Mutex<Option<Server>>);

fn status(server: &Option<Server>) -> AccessStatus {
    AccessStatus {
        running: server
            .as_ref()
            .filter(|server| !server.task.is_finished())
            .map(|server| server.info.clone()),
        password_set: PasswordHash::exists(),
        suggested_lan_address: security::suggested_ipv4(),
    }
}

#[tauri::command]
pub(crate) async fn remote_access_status(
    state: tauri::State<'_, RemoteAccess>,
) -> Result<AccessStatus, ()> {
    let server = state.0.lock().await;
    Ok(status(&server))
}

#[tauri::command]
pub(crate) async fn set_remote_access_password(
    state: tauri::State<'_, RemoteAccess>,
    password: String,
) -> Result<AccessStatus, String> {
    let server = state.0.lock().await;
    if server
        .as_ref()
        .is_some_and(|server| !server.task.is_finished())
    {
        return Err("Stop remote access before changing its password.".into());
    }
    tokio::task::spawn_blocking(move || PasswordHash::save(&password))
        .await
        .map_err(|_| "Could not save the remote access password.")??;
    Ok(status(&server))
}

#[tauri::command]
pub(crate) async fn start_remote_access(
    app: AppHandle,
    state: tauri::State<'_, RemoteAccess>,
    address: Option<String>,
) -> Result<AccessStatus, String> {
    let mut running = state.0.lock().await;
    if running
        .as_ref()
        .is_some_and(|server| !server.task.is_finished())
    {
        return Ok(status(&running));
    }
    let address = match address
        .as_deref()
        .map(str::trim)
        .filter(|address| !address.is_empty())
    {
        None => Ipv4Addr::LOCALHOST,
        Some(address) => address
            .parse::<Ipv4Addr>()
            .ok()
            .filter(|ip| ip.is_private() || ip.is_link_local() || ip.is_loopback())
            .ok_or("Enter a private IPv4 address assigned to this machine.")?,
    };
    let password = PasswordHash::load()?.ok_or("Set a remote access password first.")?;
    let socket = SocketAddrV4::new(address, PORT);
    let listener = std::net::TcpListener::bind(socket)
        .map_err(|error| format!("Could not start remote access at {socket}. {error}"))?;
    let identity = LanIdentity::load(address)?;
    let info = AccessInfo {
        url: format!("https://{socket}"),
        certificate_fingerprint: identity.fingerprint(),
    };
    let handle = axum_server::Handle::new();
    let server = axum_server::from_tcp_rustls(listener, identity.tls()?)
        .map_err(|error| error.to_string())?
        .handle(handle.clone());
    let router = router(app, AccessAuth::new(password));
    let task = tokio::spawn(async move {
        if let Err(error) = server.serve(router.into_make_service()).await {
            log::warn!("Remote access stopped: {error}");
        }
    });
    *running = Some(Server { info, handle, task });
    Ok(status(&running))
}

#[tauri::command]
pub(crate) async fn stop_remote_access(
    state: tauri::State<'_, RemoteAccess>,
) -> Result<AccessStatus, ()> {
    let mut running = state.0.lock().await;
    if let Some(Server {
        handle, mut task, ..
    }) = running.take()
    {
        handle.graceful_shutdown(Some(Duration::from_secs(2)));
        if tokio::time::timeout(Duration::from_secs(3), &mut task)
            .await
            .is_err()
        {
            handle.shutdown();
            task.abort();
            let _ = task.await;
        }
    }
    Ok(status(&running))
}

fn router(app: AppHandle, auth: Arc<AccessAuth>) -> Router {
    let api = Router::new()
        .route("/apps", get(list_apps))
        .route("/apps/:app/providers", get(list_providers))
        .route(
            "/apps/:app/providers/:id",
            get(read_provider).put(save_provider),
        )
        .route("/apps/:app/providers/:id/switch", put(switch_provider))
        .route("/apps/:app/close", post(close_agents))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(app);

    Router::new()
        .route(
            "/",
            get(|| async { asset("text/html; charset=utf-8", include_str!("index.html")) }),
        )
        .route(
            "/app.js",
            get(|| async { asset("text/javascript; charset=utf-8", include_str!("app.js")) }),
        )
        .route(
            "/app.css",
            get(|| async { asset("text/css; charset=utf-8", include_str!("app.css")) }),
        )
        .nest("/api", authorized_api(api, auth))
        .layer(middleware::from_fn(protect_response))
}

fn authorized_api(api: Router, auth: Arc<AccessAuth>) -> Router {
    api.route_layer(middleware::from_fn_with_state(
        auth.clone(),
        security::authorize,
    ))
    .route(
        "/login",
        post(security::login)
            .with_state(auth)
            .layer(DefaultBodyLimit::max(1024)),
    )
}

async fn protect_response(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    for (name, value) in [
        ("cache-control", "no-store"),
        ("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", "nosniff"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

fn asset(content_type: &'static str, body: &'static str) -> impl IntoResponse {
    ([(header::CONTENT_TYPE, content_type)], body)
}

type ApiError = (StatusCode, String);
type ApiResult<T> = Result<Json<T>, ApiError>;

fn bad_request(error: impl ToString) -> ApiError {
    (StatusCode::BAD_REQUEST, error.to_string())
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> ApiResult<T> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "CC Switch could not complete the operation.".into(),
            )
        })?
        .map(Json)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentApp {
    id: String,
    name: &'static str,
    can_close: bool,
    can_enable_multiple: bool,
}

async fn list_apps() -> Json<Vec<AgentApp>> {
    Json(
        AppType::all()
            .map(|app| AgentApp {
                id: app.as_str().to_owned(),
                name: app.display_name(),
                can_close: supports_shutdown(&app),
                can_enable_multiple: app.spec().additive
                    && !matches!(app, AppType::Hermes | AppType::Kimi),
            })
            .collect(),
    )
}

#[derive(Serialize)]
struct ProviderSummary {
    id: String,
    name: String,
    active: bool,
}

async fn list_providers(
    State(handle): State<AppHandle>,
    Path(app): Path<String>,
) -> ApiResult<Vec<ProviderSummary>> {
    let app = app.parse::<AppType>().map_err(bad_request)?;
    blocking(move || {
        let state = handle.state::<AppState>();
        let current = ProviderService::current(&state, app.clone()).map_err(bad_request)?;
        let providers = ProviderService::list(&state, app).map_err(bad_request)?;
        Ok(providers
            .into_values()
            .map(|provider| ProviderSummary {
                active: provider.id == current,
                id: provider.id,
                name: provider.name,
            })
            .collect())
    })
    .await
}

fn find_provider(state: &AppState, app: AppType, id: &str) -> Result<Provider, String> {
    ProviderService::list(state, app)
        .map_err(|error| error.to_string())?
        .shift_remove(id)
        .ok_or_else(|| "Provider no longer exists.".to_string())
}

fn revision(provider: &Provider) -> String {
    format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&(&provider.name, &provider.settings_config))
                .expect("provider settings serialize as JSON"),
        )
    )
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderEdit {
    revision: String,
    name: String,
    settings_config: serde_json::Value,
}

async fn read_provider(
    State(handle): State<AppHandle>,
    Path((app, id)): Path<(String, String)>,
) -> ApiResult<ProviderEdit> {
    let app = app.parse::<AppType>().map_err(bad_request)?;
    blocking(move || {
        let provider = find_provider(&handle.state::<AppState>(), app, &id).map_err(bad_request)?;
        Ok(ProviderEdit {
            revision: revision(&provider),
            name: provider.name,
            settings_config: provider.settings_config,
        })
    })
    .await
}

async fn save_provider(
    State(handle): State<AppHandle>,
    Path((app, id)): Path<(String, String)>,
    Json(edit): Json<ProviderEdit>,
) -> ApiResult<bool> {
    let app = app.parse::<AppType>().map_err(bad_request)?;
    let name = edit.name.trim().to_owned();
    if name.is_empty() || name.len() > 256 || !edit.settings_config.is_object() {
        return Err(bad_request("Enter a provider name and a JSON object."));
    }

    blocking(move || {
        let app_type = app.clone();
        let saved =
            crate::commands::update_provider_on_host(&handle, app_type, None, None, |state| {
                let mut provider = find_provider(state, app.clone(), &id)?;
                if revision(&provider) != edit.revision {
                    return Err(EDIT_CONFLICT.into());
                }
                provider.name = name;
                provider.settings_config = edit.settings_config;
                Ok(provider)
            })
            .map_err(|error| {
                if error == EDIT_CONFLICT {
                    (StatusCode::CONFLICT, error)
                } else {
                    bad_request(error)
                }
            })?;
        crate::tray::emit_switched(&handle, &app, &id);
        crate::tray::schedule_tray_refresh(&handle);
        Ok(saved)
    })
    .await
}

async fn switch_provider(
    State(handle): State<AppHandle>,
    Path((app, id)): Path<(String, String)>,
) -> ApiResult<crate::services::SwitchResult> {
    let app_type = app.parse::<AppType>().map_err(bad_request)?;
    let mut result = crate::commands::switch_provider(handle.clone(), app, id.clone())
        .await
        .map_err(bad_request)?;
    if app_type == AppType::Claude
        && crate::settings::get_settings().enable_claude_plugin_integration
    {
        let app = handle.clone();
        let provider_id = id.clone();
        let official = tokio::task::spawn_blocking(move || {
            let state = app.state::<AppState>();
            find_provider(&state, AppType::Claude, &provider_id)
                .map(|provider| provider.has_official_category())
        })
        .await;
        match official {
            Ok(Ok(official))
                if crate::commands::apply_claude_plugin_config(official)
                    .await
                    .is_ok() => {}
            _ => result.warnings.push("claude_plugin_sync_failed".into()),
        }
    }
    crate::tray::emit_switched(&handle, &app_type, &id);
    crate::tray::schedule_tray_refresh(&handle);
    Ok(Json(result))
}

async fn close_agents(Path(app): Path<String>) -> ApiResult<ShutdownResult> {
    let app = app.parse::<AppType>().map_err(bad_request)?;
    blocking(move || close_instances(&app).map_err(bad_request)).await
}
