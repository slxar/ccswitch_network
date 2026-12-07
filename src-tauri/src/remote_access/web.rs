mod commands;
mod events;

use super::{bad_request, ApiError};
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use tauri::{
    ipc::{CallbackFn, InvokeBody, InvokeResponse, InvokeResponseBody},
    webview::InvokeRequest,
    AppHandle, Manager, Runtime,
};

#[derive(Clone)]
struct WebState {
    app: AppHandle,
    events: events::EventFeed,
}

pub(super) fn routes(app: AppHandle) -> (Router, Router) {
    let state = WebState {
        events: events::EventFeed::attach(&app),
        app,
    };
    let pages = Router::new()
        .route("/", get(index))
        .route("/assets/:name", get(asset))
        .with_state(state.app.clone());
    let api = Router::new()
        .route("/info", get(info))
        .route("/events", get(read_events))
        .route("/invoke/:command", post(invoke))
        .route("/transcript", post(transcript))
        .route(
            "/config",
            get(export_config)
                .post(import_config)
                .layer(DefaultBodyLimit::max(
                    crate::services::sync_protocol::MAX_SYNC_ARTIFACT_BYTES as usize,
                )),
        )
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
        .with_state(state);
    (pages, api)
}

async fn index(State(app): State<AppHandle>) -> Response {
    embedded(&app, "lan.html".into())
}

async fn asset(State(app): State<AppHandle>, Path(name): Path<String>) -> Response {
    if !valid_asset_name(&name) {
        return StatusCode::NOT_FOUND.into_response();
    }
    embedded(&app, format!("assets/{name}"))
}

fn valid_asset_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

fn embedded(app: &AppHandle, path: String) -> Response {
    match app.asset_resolver().get(path.clone()) {
        Some(asset) if path == "lan.html" || !asset.mime_type.starts_with("text/html") => {
            ([(header::CONTENT_TYPE, asset.mime_type)], asset.bytes).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn info(State(state): State<WebState>) -> Json<Value> {
    Json(serde_json::json!({
        "version": state.app.package_info().version.to_string(),
        "cursor": state.events.cursor(),
        "homeDir": crate::config::get_home_dir(),
    }))
}

#[derive(Deserialize)]
struct EventQuery {
    after: u64,
}

async fn read_events(
    State(state): State<WebState>,
    Query(query): Query<EventQuery>,
) -> Json<events::EventBatch> {
    Json(state.events.after(query.after))
}

async fn invoke(
    State(state): State<WebState>,
    Path(command): Path<String>,
    Json(mut args): Json<Map<String, Value>>,
) -> Result<Response, ApiError> {
    if command == "start_mcp_connectivity_checks" {
        return check_mcp(state, args).await;
    }
    match command.as_str() {
        "save_settings" => keep_host_directories(&mut args)?,
        "get_tool_versions" => {
            // Desktop-only WSL shell selection can point at a custom executable.
            args.remove("wslShellByTool");
        }
        _ => {}
    }
    invoke_on_host(&state.app, command, args).await
}

fn keep_host_directories(args: &mut Map<String, Value>) -> Result<(), ApiError> {
    let incoming = args
        .get_mut("settings")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| bad_request("Settings must be a JSON object."))?;
    let Value::Object(saved) =
        serde_json::to_value(crate::settings::get_settings_for_frontend()).map_err(bad_request)?
    else {
        return Err(unavailable());
    };
    incoming.retain(|key, _| !key.ends_with("ConfigDir"));
    incoming.extend(
        saved
            .into_iter()
            .filter(|(key, _)| key.ends_with("ConfigDir")),
    );
    Ok(())
}

async fn invoke_on_host<R: Runtime>(
    app: &AppHandle<R>,
    command: String,
    args: Map<String, Value>,
) -> Result<Response, ApiError> {
    if !commands::is_allowed(&command) {
        return Err((
            StatusCode::FORBIDDEN,
            "This action is available in the CC Switch desktop app.".into(),
        ));
    }
    let window = app.get_webview_window("main").ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "The CC Switch host window is unavailable.".into(),
    ))?;
    // Reuse the typed desktop command handlers. Request headers, URL, and invoke
    // key are supplied by the host after the LAN allowlist check.
    let request = InvokeRequest {
        cmd: command,
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: window.url().map_err(|_| unavailable())?,
        body: InvokeBody::Json(Value::Object(args)),
        headers: Default::default(),
        invoke_key: app.invoke_key().into(),
    };
    let (sender, receiver) = tokio::sync::oneshot::channel();
    // Synchronous Tauri commands run on the main thread in the native app.
    app.run_on_main_thread(move || {
        window.on_message(
            request,
            Box::new(move |_, _, response, _, _| {
                let _ = sender.send(response);
            }),
        );
    })
    .map_err(|_| unavailable())?;
    match receiver.await.map_err(|_| unavailable())? {
        InvokeResponse::Ok(InvokeResponseBody::Json(body)) => {
            Ok(([(header::CONTENT_TYPE, "application/json")], body).into_response())
        }
        InvokeResponse::Ok(InvokeResponseBody::Raw(body)) => {
            Ok(([(header::CONTENT_TYPE, "application/octet-stream")], body).into_response())
        }
        InvokeResponse::Err(error) => {
            let text = match error.0 {
                Value::String(message) => message,
                other => other.to_string(),
            };
            Err(bad_request(text))
        }
    }
}

fn unavailable() -> ApiError {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        "CC Switch could not complete the operation.".into(),
    )
}

async fn export_config(State(state): State<WebState>) -> Result<Response, ApiError> {
    let db = state.app.state::<crate::store::AppState>().db.clone();
    let sql = db
        .run_blocking(|db| db.export_sql_string())
        .await
        .map_err(bad_request)?;
    Ok(([(header::CONTENT_TYPE, "application/sql")], sql).into_response())
}

async fn import_config(
    State(state): State<WebState>,
    body: String,
) -> Result<Json<Value>, ApiError> {
    let app_state = state.app.state::<crate::store::AppState>().inner().clone();
    crate::commands::import_export::import_config(app_state, move |db| db.import_sql_string(&body))
        .await
        .map(Json)
        .map_err(bad_request)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptRequest {
    provider_id: String,
    source_path: String,
}

async fn transcript(Json(request): Json<TranscriptRequest>) -> Response {
    use futures::stream::unfold;
    use tauri::ipc::Channel;
    let (sender, receiver) = tokio::sync::mpsc::channel::<String>(4);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(mut line) = body {
            line.push('\n');
            sender
                .blocking_send(line)
                .map_err(|_| tauri::Error::Io(std::io::Error::other("Browser disconnected")))?;
        }
        Ok(())
    });
    tokio::spawn(async move {
        // The desktop stream already emits an error chunk for transcript validation failures.
        let _ = crate::commands::stream_session_messages(
            request.provider_id,
            request.source_path,
            channel,
        )
        .await;
    });
    let stream = unfold(receiver, |mut receiver| async {
        receiver
            .recv()
            .await
            .map(|line| (Ok::<_, std::convert::Infallible>(line), receiver))
    });
    (
        [(header::CONTENT_TYPE, "application/x-ndjson")],
        axum::body::Body::from_stream(stream),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpCheckRequest {
    server_ids: Vec<String>,
    subscription: String,
}

async fn check_mcp(state: WebState, args: Map<String, Value>) -> Result<Response, ApiError> {
    use crate::services::{mcp_connectivity, McpService};
    use tauri::Emitter;
    let request: McpCheckRequest =
        serde_json::from_value(Value::Object(args)).map_err(bad_request)?;
    let subscription = uuid::Uuid::parse_str(&request.subscription).map_err(bad_request)?;
    let app_state = state.app.state::<crate::store::AppState>().inner().clone();
    let result = super::blocking(move || {
        let servers = McpService::get_all_servers(&app_state).map_err(bad_request)?;
        let app = state.app;
        let picked = servers
            .into_iter()
            .filter(|(id, _)| request.server_ids.contains(id))
            .filter_map(|(_, server)| {
                let transport = server.server.get("type").and_then(Value::as_str);
                if matches!(transport, Some("http" | "sse" | "streamable-http"))
                    || (transport.is_none()
                        && server.server.get("url").is_some()
                        && server.server.get("command").is_none())
                {
                    return Some(server);
                }
                // Do not launch subprocesses from a LAN connectivity check.
                let _ = app.emit(
                    "remote-mcp-connectivity",
                    serde_json::json!({
                        "subscription": subscription,
                        "result": mcp_connectivity::ConnectivityResult {
                            server_id: server.id,
                            status: mcp_connectivity::ConnectivityStatus::Failed,
                        },
                    }),
                );
                None
            })
            .collect();
        Ok(mcp_connectivity::start_checks(picked, move |result| {
            app.emit(
                "remote-mcp-connectivity",
                serde_json::json!({
                    "subscription": subscription,
                    "result": result,
                }),
            )
            .is_ok()
        }))
    })
    .await?;
    Ok(result.into_response())
}
