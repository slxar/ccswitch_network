//! 供应商连通性检查命令
//!
//! 注意：本检查只探测 base_url 是否可达，不发真实大模型请求，也不触碰故障转移
//! 熔断器（熔断器由真实转发流量驱动）。详见 `services::stream_check`。

use crate::app_config::AppType;
use crate::commands::codex_oauth::CodexOAuthState;
use crate::commands::copilot::CopilotAuthState;
use crate::error::AppError;
use crate::services::provider_diagnostics::{
    test_chatgpt_model, test_model, ChatGptTestAuth, ModelTestPrompt, ProviderModelTestResult,
};
use crate::services::provider_fingerprint::{fingerprint_model, ModelFingerprintResult};
use crate::services::stream_check::{StreamCheckConfig, StreamCheckResult, StreamCheckService};
use crate::store::AppState;
use tauri::State;

/// 连通性检查（单个供应商）
#[tauri::command]
pub async fn stream_check_provider(
    state: State<'_, AppState>,
    copilot_state: State<'_, CopilotAuthState>,
    app_type: String,
    provider_id: String,
) -> Result<StreamCheckResult, AppError> {
    let app_type: AppType = app_type.parse()?;
    let providers = state.db.get_provider_rows(&app_type)?;
    let provider = providers
        .get(&provider_id)?
        .ok_or_else(|| AppError::Message(format!("供应商 {provider_id} 不存在")))?;

    // Copilot 端点是动态的（随 OAuth token 解析），需预先取出 host 再探测；
    // 其余供应商传 None，由服务层从 settings_config 提取 base_url。无需鉴权。
    let base_url_override =
        crate::proxy::proxy_scope::for_provider(app_type.as_str(), &provider_id)
            .run(resolve_copilot_base_url_override(provider, &copilot_state))
            .await?;
    StreamCheckService::check_with_retry(
        &app_type,
        provider,
        &StreamCheckConfig::default(),
        base_url_override,
    )
    .await
}

/// Copilot 供应商的 base_url 需要从 OAuth 管理器动态解析（按账号或默认端点）。
/// `is_full_url` 的供应商已是完整地址，无需解析。
async fn resolve_copilot_base_url_override(
    provider: &crate::provider::Provider,
    copilot_state: &State<'_, CopilotAuthState>,
) -> Result<Option<String>, AppError> {
    let is_copilot = provider.is_github_copilot();
    let is_full_url = provider
        .meta
        .as_ref()
        .and_then(|meta| meta.is_full_url)
        .unwrap_or(false);

    if !is_copilot || is_full_url {
        return Ok(None);
    }

    let auth_manager = copilot_state.0.read().await;
    let account_id = provider
        .meta
        .as_ref()
        .and_then(|meta| meta.managed_account_id_for("github_copilot"));

    let endpoint = match account_id.as_deref() {
        Some(id) => auth_manager.get_api_endpoint(id).await,
        None => auth_manager.get_default_api_endpoint().await,
    };

    Ok(Some(endpoint))
}

#[tauri::command]
pub async fn test_provider_model(
    state: State<'_, AppState>,
    codex_state: State<'_, CodexOAuthState>,
    app_type: String,
    provider_id: String,
    model: String,
    prompt: Option<String>,
) -> Result<ProviderModelTestResult, String> {
    let app = app_type.parse::<AppType>().map_err(|e| e.to_string())?;
    let model = diagnostic_model(&model)?;
    let prompt = match prompt.as_deref() {
        Some(text) if text.trim().is_empty() || text.chars().count() > 12_000 => {
            return Err("Enter a prompt of 1 to 12,000 characters.".into());
        }
        Some(text) => ModelTestPrompt::Custom(text),
        None => ModelTestPrompt::Quick,
    };
    crate::proxy::proxy_scope::for_provider(app.as_str(), &provider_id)
        .run(async {
            let (provider, auth) =
                model_test_provider(&state, &codex_state, &app, &provider_id).await?;
            test_model(&app, &provider, model, auth.as_ref(), prompt).await
        })
        .await
}

#[tauri::command]
pub async fn fingerprint_provider_model(
    state: State<'_, AppState>,
    codex_state: State<'_, CodexOAuthState>,
    app_type: String,
    provider_id: String,
    model: String,
) -> Result<ModelFingerprintResult, String> {
    let app = app_type.parse::<AppType>().map_err(|e| e.to_string())?;
    let model = diagnostic_model(&model)?;
    crate::proxy::proxy_scope::for_provider(app.as_str(), &provider_id)
        .run(async {
            let (provider, auth) =
                model_test_provider(&state, &codex_state, &app, &provider_id).await?;
            fingerprint_model(&app, &provider, model, auth.as_ref()).await
        })
        .await
}

async fn model_test_provider(
    state: &AppState,
    codex_state: &CodexOAuthState,
    app: &AppType,
    provider_id: &str,
) -> Result<(crate::provider::Provider, Option<ChatGptTestAuth>), String> {
    let rows = state.db.get_provider_rows(app).map_err(|e| e.to_string())?;
    let provider = rows
        .get(provider_id)
        .map_err(|_| "Could not read the provider configuration.")?
        .ok_or("This provider no longer exists.")?;
    let bound_account =
        crate::services::provider::ProviderService::managed_codex_oauth_account_id(provider);
    let official_codex =
        *app == AppType::Codex && crate::services::provider::codex_direct::is_official(provider);
    let chatgpt_auth = if provider.is_codex_oauth() || (official_codex && bound_account.is_some()) {
        let id = match bound_account {
            Some(id) => id,
            None => codex_state
                .0
                .default_account_id()
                .await
                .ok_or("Sign in with ChatGPT in the Authorization Center first.")?,
        };
        let (token, account) = chatgpt_test_credentials(codex_state, &id).await?;
        Some((token, Some(account)))
    } else if official_codex && provider.resolve_usage_credentials(app).1.is_empty() {
        if crate::mode::current::provider_for(&state.db, app, crate::mode::current::Purpose::InUse)
            .map_err(|_| "Could not identify the active Codex provider.")?
            .as_deref()
            != Some(provider_id)
        {
            return Err("Switch to this Codex card before testing its native login.".into());
        }
        let (token, account, _, _) = tauri::async_runtime::spawn_blocking(
            crate::services::subscription::read_codex_credentials,
        )
        .await
        .map_err(|_| "Could not read the Codex login.")?;
        Some((
            token.ok_or("Sign in to Codex with ChatGPT first.")?,
            account,
        ))
    } else if provider.uses_managed_account_auth() {
        return Err("Model tests are unavailable for this managed authentication type.".into());
    } else {
        None
    };
    Ok((provider.clone(), chatgpt_auth))
}

#[tauri::command]
pub async fn test_chatgpt_account_model(
    state: State<'_, CodexOAuthState>,
    account_id: String,
    model: String,
) -> Result<ProviderModelTestResult, String> {
    let model = diagnostic_model(&model)?;
    crate::proxy::proxy_scope::for_agent("codex")
        .run(async {
            let (token, account) = chatgpt_test_credentials(&state, account_id.trim()).await?;
            test_chatgpt_model(model, &token, Some(&account), None, ModelTestPrompt::Quick).await
        })
        .await
}

async fn chatgpt_test_credentials(
    state: &CodexOAuthState,
    id: &str,
) -> Result<(String, String), String> {
    let token = state
        .0
        .get_valid_token_for_account(id)
        .await
        .map_err(|_| "Could not authenticate this ChatGPT account.")?;
    let account = state
        .0
        .chatgpt_account_id_for_account(id)
        .await
        .map_err(|_| "Could not identify this ChatGPT account.")?;
    Ok((token, account))
}

fn diagnostic_model(model: &str) -> Result<&str, String> {
    let model = model.trim();
    if model.is_empty() || model.len() > 256 || model.chars().any(char::is_control) {
        return Err("Enter a valid model ID.".into());
    }
    Ok(model)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use super::CopilotAuthState;
    use crate::app_config::AppType;
    use crate::database::Database;
    use crate::provider::Provider;
    use crate::proxy::providers::copilot_auth::CopilotAuthManager;
    use crate::store::AppState;

    /// The frontend reaches this command over IPC with `appType`, so it must
    /// accept the same app ids (aliases, any case) as the other commands.
    #[test]
    fn app_type_arg_accepts_the_same_ids_as_other_commands() {
        let db = Arc::new(Database::memory().unwrap());
        // Official providers fail before any network probe, which shows the
        // lookup found the provider under the right app.
        for app in [
            AppType::Claude,
            AppType::Kimi,
            AppType::Omp,
            AppType::Copilot,
            AppType::WorkBuddy,
            AppType::Codebuddy,
            AppType::StepCode,
        ] {
            let mut provider = Provider::with_id(
                format!("official-{app}"),
                "Official".into(),
                json!({}),
                None,
            );
            provider.category = Some("official".into());
            db.save_provider(&app, &provider).unwrap();
        }
        let home = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_builder()
            .manage(AppState::new(db))
            .manage(CopilotAuthState(Arc::new(tokio::sync::RwLock::new(
                CopilotAuthManager::new(home.path().to_path_buf()),
            ))))
            .invoke_handler(tauri::generate_handler![super::stream_check_provider])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let check = |app_type: &str, provider_id: &str| {
            tauri::test::get_ipc_response(
                &webview,
                tauri::webview::InvokeRequest {
                    cmd: "stream_check_provider".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "http://tauri.localhost".parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(
                        json!({"appType": app_type, "providerId": provider_id}),
                    ),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.to_string(),
                },
            )
            .unwrap_err()
        };

        let official = json!("Official providers do not expose a reachability-check target");
        for (app_type, provider_id) in [
            ("claude", "official-claude"),
            ("Claude", "official-claude"),
            (" CLAUDE ", "official-claude"),
            ("kimi-code", "official-kimi"),
            ("oh-my-pi", "official-omp"),
            ("github-copilot", "official-copilot"),
            ("work_buddy", "official-workbuddy"),
            ("codebuddy-code", "official-codebuddy"),
            ("step-code", "official-stepcode"),
        ] {
            assert_eq!(check(app_type, provider_id), official, "{app_type}");
        }

        let unknown = check("open-code", "official-claude");
        let unknown = unknown.as_str().unwrap();
        assert!(
            unknown.contains("Unsupported app id: 'open-code'"),
            "{unknown}"
        );
    }
}
