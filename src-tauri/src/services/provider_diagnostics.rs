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
use crate::proxy::sse::{split_sse_lines, strip_sse_field, SseBuffer};

const PROMPT: &str = "Reply with OK.";
const MAX_RESPONSE_BYTES: usize = 128 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelTestResult {
    success: bool,
    pub(crate) message: String,
    elapsed_ms: u64,
    pub(crate) http_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) output: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) partial: bool,
}

pub(crate) type ChatGptTestAuth = (String, Option<String>);

#[derive(Clone, Copy)]
pub(crate) enum ModelTestPrompt<'a> {
    Quick,
    Custom(&'a str),
    Fingerprint(&'a str),
}

impl ModelTestPrompt<'_> {
    fn detailed(self) -> bool {
        !matches!(self, Self::Quick)
    }

    fn text(&self) -> &str {
        match self {
            Self::Quick => PROMPT,
            Self::Custom(text) | Self::Fingerprint(text) => text,
        }
    }

    fn output_limit(self, quick_limit: u32) -> u32 {
        match self {
            Self::Quick => quick_limit,
            Self::Custom(_) => 1024,
            Self::Fingerprint(_) => 8192,
        }
    }
}

#[derive(Default)]
struct ModelOutput {
    text: String,
    partial: bool,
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

    fn request(
        self,
        base: &str,
        full_url: bool,
        model: &str,
        prompt: ModelTestPrompt<'_>,
    ) -> Result<(Url, Value), String> {
        let text = prompt.text();
        let (path, body) = match self {
            Self::Chat => (
                "chat/completions",
                json!({"model": model, "messages": [{"role": "user", "content": text}], "max_tokens": prompt.output_limit(48), "stream": false}),
            ),
            Self::Responses => (
                "responses",
                json!({"model": model, "input": text, "max_output_tokens": prompt.output_limit(256), "store": false, "stream": false}),
            ),
            Self::Messages => (
                "messages",
                json!({"model": model, "messages": [{"role": "user", "content": text}], "max_tokens": prompt.output_limit(48), "stream": false}),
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
                    json!({"contents": [{"role": "user", "parts": [{"text": text}]}], "generationConfig": {"maxOutputTokens": prompt.output_limit(64)}}),
                ));
            }
            Self::ChatGpt => (
                "responses",
                json!({"model": model, "input": [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": text}]}], "instructions": if prompt.detailed() { "Answer the user's request." } else { "Answer briefly." }, "store": false, "stream": true}),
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

    fn output(self, body: &Value) -> ModelOutput {
        if body.get("error").is_some_and(|error| !error.is_null()) {
            return ModelOutput::default();
        }
        let (text, finish_path, partial_reason) = match self {
            Self::Chat => (
                body.pointer("/choices/0/message/content")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| text_parts(body, "/choices/0/message/content").collect()),
                "/choices/0/finish_reason",
                "length",
            ),
            Self::Responses | Self::ChatGpt => (
                array_at(body, "/output")
                    .flat_map(|item| array_at(item, "/content"))
                    .filter(|part| part["type"] == "output_text")
                    .filter_map(|part| part["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
                "/status",
                "incomplete",
            ),
            Self::Messages => (
                text_parts(body, "/content").collect::<Vec<_>>().join("\n"),
                "/stop_reason",
                "max_tokens",
            ),
            Self::Gemini => (
                text_parts(body, "/candidates/0/content/parts").collect(),
                "/candidates/0/finishReason",
                "MAX_TOKENS",
            ),
        };
        ModelOutput {
            text,
            partial: body.pointer(finish_path).and_then(Value::as_str) == Some(partial_reason),
        }
    }
}

fn array_at<'a>(body: &'a Value, path: &str) -> impl Iterator<Item = &'a Value> {
    body.pointer(path)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

fn text_parts<'a>(body: &'a Value, path: &str) -> impl Iterator<Item = &'a str> {
    array_at(body, path)
        .filter(|part| part["thought"] != true && part["type"] != "thinking")
        .filter_map(|part| part["text"].as_str())
}

fn http_url(raw: &str) -> Result<Url, String> {
    Url::parse(raw)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host_str().is_some())
        .ok_or_else(|| "Set a valid HTTP or HTTPS endpoint on the provider.".into())
}

fn model_request(
    url: Url,
    body: Value,
    prompt: ModelTestPrompt<'_>,
) -> Result<RequestBuilder, String> {
    let client = crate::proxy::http_client::no_redirect_for_url(url.as_str())
        .map_err(|_| "Could not initialize the network client.".to_string())?;
    Ok(client
        .post(url)
        .json(&body)
        .timeout(Duration::from_secs(if prompt.detailed() {
            120
        } else {
            40
        })))
}

pub(crate) async fn test_model(
    app: &AppType,
    provider: &Provider,
    model: &str,
    chatgpt_auth: Option<&ChatGptTestAuth>,
    prompt: ModelTestPrompt<'_>,
) -> Result<ProviderModelTestResult, String> {
    let user_agent = provider
        .meta
        .as_ref()
        .and_then(|meta| meta.custom_user_agent_header().ok().flatten());
    if let Some((token, account)) = chatgpt_auth {
        return test_chatgpt_model(model, token, account.as_deref(), user_agent, prompt).await;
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
    let (url, body) = protocol.request(&base, full_url, model, prompt)?;
    let mut request = model_request(url, body, prompt)?;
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
    run_test(protocol, request, prompt).await
}

pub(crate) async fn test_chatgpt_model(
    model: &str,
    token: &str,
    account: Option<&str>,
    user_agent: Option<HeaderValue>,
    prompt: ModelTestPrompt<'_>,
) -> Result<ProviderModelTestResult, String> {
    let protocol = Protocol::ChatGpt;
    let (url, body) = protocol.request(CHATGPT_CODEX_BASE_URL, false, model, prompt)?;
    let mut request = model_request(url, body, prompt)?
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
    run_test(protocol, request, prompt).await
}

async fn run_test(
    protocol: Protocol,
    request: RequestBuilder,
    prompt: ModelTestPrompt<'_>,
) -> Result<ProviderModelTestResult, String> {
    let start = Instant::now();
    let (output, message, status) = match request.send().await {
        Ok(response) if response.status().is_success() => {
            let status = response.status().as_u16();
            let result = match read_output(protocol, response, prompt).await {
                Ok(output) if !output.text.trim().is_empty() => {
                    (Some(output), "The model generated a response.".into())
                }
                Ok(_) => (None, "The endpoint returned no model output.".into()),
                Err(error) => (None, network_error(&error)),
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
            (None, message.into(), Some(status))
        }
        Err(error) => (None, network_error(&error), None),
    };
    Ok(ProviderModelTestResult {
        success: output.is_some(),
        message,
        elapsed_ms: start.elapsed().as_millis() as u64,
        http_status: status,
        partial: prompt.detailed() && output.as_ref().is_some_and(|output| output.partial),
        output: output
            .filter(|_| prompt.detailed())
            .map(|output| output.text),
    })
}

fn network_error(error: &reqwest::Error) -> String {
    let kind = crate::proxy::error::classify_reqwest_error(error);
    format!("Could not complete the model request ({kind:?}).")
}

async fn read_output(
    protocol: Protocol,
    mut response: Response,
    prompt: ModelTestPrompt<'_>,
) -> Result<ModelOutput, reqwest::Error> {
    if matches!(protocol, Protocol::ChatGpt) {
        return read_chatgpt_stream(response, prompt).await;
    }
    let mut pending = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if pending.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Ok(ModelOutput::default());
        }
        pending.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&pending)
        .map(|body| protocol.output(&body))
        .unwrap_or_default())
}

async fn read_chatgpt_stream(
    mut response: Response,
    prompt: ModelTestPrompt<'_>,
) -> Result<ModelOutput, reqwest::Error> {
    let mut events = SseBuffer::new();
    let mut text = String::new();
    let mut remaining = MAX_RESPONSE_BYTES;
    loop {
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(_) if !text.trim().is_empty() => break,
            Err(error) => return Err(error),
        };
        let size = remaining.min(chunk.len());
        events.push_bytes(&chunk[..size]);
        remaining -= size;
        while let Some(block) = events.next_block() {
            if let Some(output) = read_chatgpt_event(block, &mut text, prompt) {
                return Ok(output);
            }
        }
        if remaining == 0 {
            break;
        }
    }
    if let Some(output) = read_chatgpt_event(events.pending(), &mut text, prompt) {
        return Ok(output);
    }
    if text.is_empty() {
        if let Ok(body) = serde_json::from_str(events.pending()) {
            return Ok(Protocol::ChatGpt.output(&body));
        }
    }
    Ok(ModelOutput {
        text,
        partial: true,
    })
}

fn read_chatgpt_event(
    block: &str,
    text: &mut String,
    prompt: ModelTestPrompt<'_>,
) -> Option<ModelOutput> {
    let data = split_sse_lines(block)
        .into_iter()
        .filter_map(|line| strip_sse_field(line, "data"))
        .collect::<Vec<_>>()
        .join("\n");
    if data.trim() == "[DONE]" {
        return Some(ModelOutput {
            text: std::mem::take(text),
            partial: false,
        });
    }
    let event: Value = serde_json::from_str(&data).ok()?;
    match event["type"].as_str()? {
        "response.output_text.delta" => {
            text.push_str(event["delta"].as_str()?);
            if !prompt.detailed() && !text.trim().is_empty() {
                return Some(ModelOutput {
                    text: std::mem::take(text),
                    partial: false,
                });
            }
            None
        }
        "response.completed" | "response.incomplete" => {
            let mut output = Protocol::Responses.output(&event["response"]);
            if output.text.trim().is_empty() {
                output.text = std::mem::take(text);
            }
            output.partial |= event["type"] == "response.incomplete";
            Some(output)
        }
        "response.failed" | "error" => Some(ModelOutput::default()),
        _ => None,
    }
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
                    let text = body["messages"][0]["content"].as_str().unwrap();
                    assert!(matches!(text, PROMPT | "Explain the test"));
                    Json(json!({"choices":[{"message":{"content":format!("Answer to {text}")}}]}))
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

        let result = test_model(
            &AppType::Codex,
            &make_provider(&base),
            "test-model",
            None,
            ModelTestPrompt::Quick,
        )
        .await
        .unwrap();
        assert!(result.success);
        assert_eq!(result.http_status, Some(200));
        assert!(result.output.is_none());

        let custom = test_model(
            &AppType::Codex,
            &make_provider(&base),
            "test-model",
            None,
            ModelTestPrompt::Custom("Explain the test"),
        )
        .await
        .unwrap();
        assert_eq!(custom.output.as_deref(), Some("Answer to Explain the test"));

        let mut provider = make_provider(&format!("{base}/redirect"));
        provider
            .meta
            .get_or_insert_with(Default::default)
            .is_full_url = Some(true);
        let result = test_model(
            &AppType::Codex,
            &provider,
            "test-model",
            None,
            ModelTestPrompt::Quick,
        )
        .await
        .unwrap();
        assert!(!result.success);
        assert_eq!(result.http_status, Some(307));
        server.abort();
    }

    #[test]
    fn provider_model_test_keeps_codex_path_and_rejects_gemini_path_injection() {
        let (url, body) = Protocol::ChatGpt
            .request(
                CHATGPT_CODEX_BASE_URL,
                false,
                "test-model",
                ModelTestPrompt::Quick,
            )
            .unwrap();
        assert_eq!(
            url.as_str(),
            "https://chatgpt.com/backend-api/codex/responses"
        );
        assert_eq!(body["stream"], true);
        assert_eq!(body["store"], false);
        assert!(Protocol::Gemini
            .request(
                "https://example.test",
                false,
                "../unexpected",
                ModelTestPrompt::Quick
            )
            .is_err());
        assert!(Protocol::Chat
            .output(&json!({"error":{"message":"test rejection"}}))
            .text
            .is_empty());
        assert!(Protocol::Responses
            .output(&json!({"output":[{"type":"reasoning"}]}))
            .text
            .is_empty());
    }

    #[test]
    fn custom_chatgpt_test_collects_deltas_through_terminal_event() {
        let prompt = ModelTestPrompt::Custom("Show a sample");
        let mut output = String::new();
        for delta in ["Hello", " world"] {
            let block = format!(
                "data: {}",
                json!({"type":"response.output_text.delta","delta":delta})
            );
            assert!(read_chatgpt_event(&block, &mut output, prompt).is_none());
        }
        let result = read_chatgpt_event(
            "data: {\"type\":\"response.incomplete\",\"response\":{}}",
            &mut output,
            prompt,
        )
        .unwrap();
        assert_eq!(result.text, "Hello world");
        assert!(result.partial);
    }
}
