mod security;
mod web;

use self::security::{AccessAuth, LanIdentity, PasswordHash};
use axum::{
    extract::{DefaultBodyLimit, Request},
    http::{HeaderValue, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::post,
    Json, Router,
};
use serde::Serialize;
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    sync::Arc,
    time::Duration,
};
use tauri::AppHandle;
use tokio::{sync::Mutex, task::JoinHandle};

const PORT: u16 = 17777;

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
    let (pages, api) = web::routes(app);
    pages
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
        ("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        ("x-content-type-options", "nosniff"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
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
