use std::time::{Duration, Instant};

use reqwest::{header::HeaderValue, RequestBuilder, Response, Url};
use serde::Serialize;
use serde_json::{json, Value};

use crate::app_config::AppType;
use crate::provider::Provider;
use crate::proxy::gemini_url::{normalize_gemini_model_id, resolve_gemini_native_url};
use crate::proxy::providers::codex_oauth_auth::{
    CODEX_OAUTH_CLIENT_VERSION, CODEX_OAUTH_ORIGINATOR,
};
use crate::proxy::providers::{
    codex_provider_uses_anthropic, codex_provider_uses_chat_completions, get_adapter,
    get_claude_api_format, CHATGPT_CODEX_BASE_URL,
};

const PROMPT: &str = "Reply with OK.";
const MAX_RESPONSE_BYTES: usize = 128 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelTestResult {
    success: bool,
    message: String,
    elapsed_ms: u64,
    http_status: Option<u16>,
}

#[derive(Clone, Copy)]
enum Protocol {
    Chat,
    Responses,
    Messages,
    Gemini,
    ChatGpt,
}

impl Protocol {
    fn from_config(app: &AppType, provider: &Provider) -> Result<Self, String> {
        let settings = &provider.settings_config;
        let string = |path| settings.pointer(path).and_then(Value::as_str);
        let format = match app {
            AppType::Claude | AppType::ClaudeDesktop => get_claude_api_format(provider),
            AppType::Codex | AppType::GrokBuild if codex_provider_uses_anthropic(provider) => {
                "anthropic"
            }
            AppType::Codex | AppType::GrokBuild
                if !codex_provider_uses_chat_completions(provider) =>
            {
                "openai_responses"
            }
            AppType::Gemini | AppType::Agy => "gemini_native",
            AppType::OpenClaw | AppType::Pi | AppType::Omp => {
                string("/api").unwrap_or("openai_chat")
            }
            AppType::Hermes => string("/api_mode").unwrap_or("openai_chat"),
            AppType::OpenCode | AppType::Mcode | AppType::ZCode | AppType::Dsh => {
                string("/npm").unwrap_or("openai_chat")
            }
            AppType::Copilot => string("/provider/wireApi").unwrap_or("openai_chat"),
            _ => "openai_chat",
        };
        match format {
            "anthropic" | "anthropic-messages" | "@ai-sdk/anthropic" | "messages" => {
                Ok(Self::Messages)
            }
            "gemini_native" | "google-generative-ai" | "@ai-sdk/google" => Ok(Self::Gemini),
            "openai_responses"
            | "openai-responses"
            | "openai-codex-responses"
            | "responses"
            | "codex_responses"
            | "@ai-sdk/openai" => Ok(Self::Responses),
            "openai_chat"
            | "openai-chat"
            | "openai-completions"
            | "chat_completions"
            | "chat"
            | "@ai-sdk/openai-compatible" => Ok(Self::Chat),
            _ => Err("This provider API format does not support model tests.".into()),
        }
    }

    fn request(self, base: &str, full_url: bool, model: &str) -> Result<(Url, Value), String> {
        let (path, body) = match self {
            Self::Chat => (
                "chat/completions",
                json!({"model": model, "messages": [{"role": "user", "content": PROMPT}], "max_tokens": 48, "stream": false}),
            ),
            Self::Responses => (
                "responses",
                json!({"model": model, "input": PROMPT, "max_output_tokens": 256, "store": false, "stream": false}),
            ),
            Self::Messages => (
                "messages",
                json!({"model": model, "messages": [{"role": "user", "content": PROMPT}], "max_tokens": 48, "stream": false}),
            ),
            Self::Gemini => {
                let model = normalize_gemini_model_id(model);
                if model.is_empty()
                    || !model
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                    || matches!(model, "." | "..")
                {
                    return Err("Enter a Gemini model ID, such as gemini-2.5-flash.".into());
                }
                let endpoint = format!("/v1beta/models/{model}:generateContent");
                return Ok((
                    http_url(&resolve_gemini_native_url(base, &endpoint, full_url))?,
                    json!({"contents": [{"role": "user", "parts": [{"text": PROMPT}]}], "generationConfig": {"maxOutputTokens": 64}}),
                ));
            }
            Self::ChatGpt => (
                "responses",
                json!({"model": model, "input": [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": PROMPT}]}], "instructions": "Answer briefly.", "store": false, "stream": true}),
            ),
        };
        let mut url = http_url(base)?;
        if !full_url
            && !url
                .path()
                .trim_end_matches('/')
                .ends_with(&format!("/{path}"))
        {
            let prefix = url.path().trim_end_matches('/');
            let prefix = if prefix.is_empty() { "/v1" } else { prefix };
            url.set_path(&format!("{prefix}/{path}"));
        }
        Ok((url, body))
    }

    fn has_output(self, body: &Value) -> bool {
        if body.get("error").is_some_and(|error| !error.is_null()) {
            return false;
        }
        let path = match self {
            Self::Chat => "/choices/0/message/content",
            Self::Responses => "/output",
            Self::Messages => "/content",
            Self::Gemini => "/candidates/0/content/parts",
            Self::ChatGpt => "/delta",
        };
        match body.pointer(path) {
            Some(Value::String(text)) => !text.trim().is_empty(),
            Some(Value::Array(parts)) => parts.iter().any(|part| {
                part.get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty())
                    || part
                        .get("content")
                        .and_then(Value::as_array)
                        .is_some_and(|content| {
                            content.iter().any(|item| {
                                item.get("type").and_then(Value::as_str) == Some("output_text")
                                    && item
                                        .get("text")
                                        .and_then(Value::as_str)
                                        .is_some_and(|text| !text.trim().is_empty())
                            })
                        })
            }),
            _ => false,
        }
    }
}

fn http_url(raw: &str) -> Result<Url, String> {
    Url::parse(raw)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host_str().is_some())
        .ok_or_else(|| "Set a valid HTTP or HTTPS endpoint on the provider.".into())
}

fn model_request(url: Url, body: Value) -> Result<RequestBuilder, String> {
    let client = crate::proxy::http_client::no_redirect_for_url(url.as_str())
        .map_err(|_| "Could not initialize the network client.".to_string())?;
    Ok(client
        .post(url)
        .json(&body)
        .timeout(Duration::from_secs(40)))
}

pub async fn test_model(
    app: &AppType,
    provider: &Provider,
    model: &str,
    chatgpt_auth: Option<(String, Option<String>)>,
) -> Result<ProviderModelTestResult, String> {
    let user_agent = provider
        .meta
        .as_ref()
        .and_then(|meta| meta.custom_user_agent_header().ok().flatten());
    if let Some((token, account)) = chatgpt_auth {
        return test_chatgpt_model(model, token, account, user_agent).await;
    }
    let protocol = Protocol::from_config(app, provider)?;
    let (mut base, key) = provider.resolve_usage_credentials(app);
    let is_codex_api_key =
        app == &AppType::Codex && provider.has_official_category() && !key.is_empty();
    if base.is_empty() {
        if is_codex_api_key {
            base = "https://api.openai.com/v1".into();
        } else {
            base = super::stream_check::StreamCheckService::resolve_base_url(app, provider)
                .map_err(|_| {
                    "This provider does not have an endpoint available for model tests.".to_string()
                })?;
        }
    }
    let full_url = provider
        .meta
        .as_ref()
        .and_then(|meta| meta.is_full_url)
        .unwrap_or(false);
    let (url, body) = protocol.request(&base, full_url, model)?;
    let mut request = model_request(url, body)?;
    let adapter = get_adapter(app)
        .filter(|_| !matches!(app, AppType::OpenCode | AppType::OpenClaw | AppType::Hermes));
    if let Some((adapter, auth)) = adapter
        .as_ref()
        .and_then(|adapter| adapter.extract_auth(provider).map(|auth| (adapter, auth)))
    {
        if !auth.api_key.is_empty() {
            if matches!(protocol, Protocol::Gemini)
                && matches!(app, AppType::Claude | AppType::ClaudeDesktop)
            {
                request = request.header("x-goog-api-key", auth.api_key);
            } else {
                for (name, value) in adapter
                    .get_auth_headers(&auth)
                    .map_err(|_| "The provider credential is invalid.")?
                {
                    request = request.header(name, value);
                }
            }
        }
    } else if !key.is_empty() {
        request = match protocol {
            Protocol::Gemini => request.header("x-goog-api-key", key),
            Protocol::Messages => request.header("x-api-key", key),
            _ => request.bearer_auth(key),
        };
    }
    if matches!(protocol, Protocol::Messages) {
        request = request.header("anthropic-version", "2023-06-01");
    }
    if let Some(agent) = user_agent {
        request = request.header("User-Agent", agent);
    }
    run_test(protocol, request).await
}

pub(crate) async fn test_chatgpt_model(
    model: &str,
    token: String,
    account: Option<String>,
    user_agent: Option<HeaderValue>,
) -> Result<ProviderModelTestResult, String> {
    let protocol = Protocol::ChatGpt;
    let (url, body) = protocol.request(CHATGPT_CODEX_BASE_URL, false, model)?;
    let mut request = model_request(url, body)?
        .bearer_auth(token)
        .header("Accept", "text/event-stream")
        .header("originator", CODEX_OAUTH_ORIGINATOR)
        .header("version", CODEX_OAUTH_CLIENT_VERSION)
        .header(
            "User-Agent",
            user_agent.unwrap_or(HeaderValue::from_static(CODEX_OAUTH_ORIGINATOR)),
        );
    if let Some(account) = account {
        request = request.header("ChatGPT-Account-Id", account);
    }
    run_test(protocol, request).await
}

async fn run_test(
    protocol: Protocol,
    request: RequestBuilder,
) -> Result<ProviderModelTestResult, String> {
    let start = Instant::now();
    let (success, message, status) = match request.send().await {
        Ok(response) if response.status().is_success() => {
            let status = response.status().as_u16();
            let result = match check_output(protocol, response).await {
                Ok(true) => (true, "The model generated a response.".into()),
                Ok(false) => (false, "The endpoint returned no model output.".into()),
                Err(error) => (false, network_error(&error)),
            };
            (result.0, result.1, Some(status))
        }
        Ok(response) => {
            let status = response.status().as_u16();
            let message = match status {
                400 | 422 => "The provider rejected the model or request format.",
                401 | 403 => "The provider rejected the credentials or model access.",
                404 => "The provider could not find the endpoint or model.",
                429 => "The provider reported a rate limit or exhausted quota.",
                500..=599 => "The provider returned a server error.",
                _ if response.status().is_redirection() => "The provider returned a redirect.",
                _ => "The provider rejected the model request.",
            };
            (false, message.into(), Some(status))
        }
        Err(error) => (false, network_error(&error), None),
    };
    Ok(ProviderModelTestResult {
        success,
        message,
        elapsed_ms: start.elapsed().as_millis() as u64,
        http_status: status,
    })
}

fn network_error(error: &reqwest::Error) -> String {
    let kind = crate::proxy::error::classify_reqwest_error(error);
    format!("Could not complete the model request ({kind:?}).")
}

async fn check_output(protocol: Protocol, mut response: Response) -> Result<bool, reqwest::Error> {
    let mut pending = Vec::new();
    let mut inspected = 0;
    while let Some(chunk) = response.chunk().await? {
        inspected += chunk.len();
        if inspected > MAX_RESPONSE_BYTES {
            return Ok(false);
        }
        pending.extend_from_slice(&chunk);
        if matches!(protocol, Protocol::ChatGpt) {
            let prefix = pending
                .iter()
                .rposition(|byte| *byte == b'\n')
                .map_or(0, |end| end + 1);
            if pending[..prefix].split(|byte| *byte == b'\n').any(|line| {
                line.strip_prefix(b"data:")
                    .and_then(|json| serde_json::from_slice::<Value>(json).ok())
                    .is_some_and(|event| {
                        event.get("type").and_then(Value::as_str)
                            == Some("response.output_text.delta")
                            && protocol.has_output(&event)
                    })
            }) {
                return Ok(true);
            }
            pending.drain(..prefix);
        }
    }
    Ok(serde_json::from_slice(&pending).is_ok_and(|body| protocol.has_output(&body)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Json, http::HeaderMap, response::Redirect, routing::post, Router};

    #[tokio::test]
    async fn provider_model_test_authenticates_and_checks_model_output() {
        let router = Router::new()
            .route(
                "/v1/chat/completions",
                post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer example-test-credential");
                    assert_eq!(body["model"], "test-model");
                    assert_eq!(body["messages"][0]["content"], PROMPT);
                    Json(json!({"choices":[{"message":{"content":"OK"}}]}))
                }),
            )
            .route(
                "/redirect",
                post(|| async { Redirect::temporary("/v1/chat/completions") }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let make_provider = |base: &str| {
            Provider::with_id(
                "mock".into(),
                "Mock".into(),
                json!({"base_url": base, "api_format":"openai_chat", "auth":{"OPENAI_API_KEY":"example-test-credential"}}),
                None,
            )
        };

        let result = test_model(&AppType::Codex, &make_provider(&base), "test-model", None)
            .await
            .unwrap();
        assert!(result.success);
        assert_eq!(result.http_status, Some(200));

        let mut provider = make_provider(&format!("{base}/redirect"));
        provider
            .meta
            .get_or_insert_with(Default::default)
            .is_full_url = Some(true);
        let result = test_model(&AppType::Codex, &provider, "test-model", None)
            .await
            .unwrap();
        assert!(!result.success);
        assert_eq!(result.http_status, Some(307));
        server.abort();
    }

    #[test]
    fn provider_model_test_keeps_codex_path_and_rejects_gemini_path_injection() {
        let (url, body) = Protocol::ChatGpt
            .request(CHATGPT_CODEX_BASE_URL, false, "test-model")
            .unwrap();
        assert_eq!(
            url.as_str(),
            "https://chatgpt.com/backend-api/codex/responses"
        );
        assert_eq!(body["stream"], true);
        assert_eq!(body["store"], false);
        assert!(Protocol::Gemini
            .request("https://example.test", false, "../unexpected")
            .is_err());
        assert!(!Protocol::Chat.has_output(&json!({"error":{"message":"test rejection"}})));
        assert!(!Protocol::Responses.has_output(&json!({"output":[{"type":"reasoning"}]})));
    }
}
