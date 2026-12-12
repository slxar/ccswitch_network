use reqwest::Response;
use serde_json::Value;

use super::{text_parts, ModelOutput, Protocol, MAX_RESPONSE_BYTES};
use crate::proxy::sse::{split_sse_lines, strip_sse_field, SseBuffer};

pub(super) async fn read_stream(
    protocol: Protocol,
    mut response: Response,
    first: &[u8],
) -> Result<ModelOutput, reqwest::Error> {
    let mut events = SseBuffer::new();
    let mut reply = StreamReply::default();
    let mut bytes = first.len();
    events.push_bytes(first.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(first));
    loop {
        while let Some(block) = events.next_block() {
            if let Some(output) = reply.read(protocol, block) {
                return Ok(output);
            }
        }
        if bytes >= MAX_RESPONSE_BYTES {
            break;
        }
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let size = chunk.len().min(MAX_RESPONSE_BYTES - bytes);
                events.push_bytes(&chunk[..size]);
                bytes += size;
            }
            Ok(None) => {
                if let Some(output) = reply.read(protocol, events.pending()) {
                    return Ok(output);
                }
                break;
            }
            Err(error) if reply.text.trim().is_empty() => return Err(error),
            Err(_) => break,
        }
    }
    Ok(reply.finish(true))
}

#[derive(Default)]
struct StreamReply {
    text: String,
    message_stop_reason: Option<String>,
}

impl StreamReply {
    fn finish(&mut self, partial: bool) -> ModelOutput {
        ModelOutput {
            text: std::mem::take(&mut self.text),
            partial,
        }
    }

    fn read(&mut self, protocol: Protocol, block: &str) -> Option<ModelOutput> {
        let lines = split_sse_lines(block);
        let data = lines
            .iter()
            .filter_map(|line| strip_sse_field(line, "data"))
            .collect::<Vec<_>>()
            .join("\n");
        if data.trim() == "[DONE]" {
            return Some(self.finish(!matches!(protocol, Protocol::Chat)));
        }
        let event: Value = serde_json::from_str(&data).ok()?;
        let kind = event["type"]
            .as_str()
            .or_else(|| lines.iter().find_map(|line| strip_sse_field(line, "event")));
        if kind == Some("error") || event.get("error").is_some_and(|error| !error.is_null()) {
            return Some(self.finish(true));
        }
        match protocol {
            Protocol::Chat => {
                let choice = event["choices"]
                    .as_array()?
                    .iter()
                    .find(|choice| choice["index"].as_u64().unwrap_or(0) == 0)?;
                if let Some(text) = choice.pointer("/delta/content").and_then(Value::as_str) {
                    self.text.push_str(text);
                }
                let reason = choice["finish_reason"].as_str()?;
                Some(self.finish(!protocol.is_natural_finish(reason)))
            }
            Protocol::Responses | Protocol::ChatGpt => match kind? {
                "response.output_text.delta" => {
                    self.text.push_str(event["delta"].as_str()?);
                    None
                }
                "response.completed" | "response.incomplete" => {
                    let final_output = protocol.output(&event["response"]);
                    if !final_output.text.trim().is_empty() {
                        self.text = final_output.text;
                    }
                    Some(self.finish(final_output.partial || kind == Some("response.incomplete")))
                }
                "response.failed" => Some(self.finish(true)),
                _ => None,
            },
            Protocol::Messages => match kind? {
                "content_block_start" if event["content_block"]["type"] == "text" => {
                    self.text.push_str(event["content_block"]["text"].as_str()?);
                    None
                }
                "content_block_delta" if event["delta"]["type"] == "text_delta" => {
                    self.text.push_str(event["delta"]["text"].as_str()?);
                    None
                }
                "message_delta" => {
                    if let Some(reason) = event["delta"]["stop_reason"].as_str() {
                        self.message_stop_reason = Some(reason.into());
                    }
                    None
                }
                "message_stop" => {
                    let complete = self
                        .message_stop_reason
                        .as_deref()
                        .is_some_and(|reason| protocol.is_natural_finish(reason));
                    Some(self.finish(!complete))
                }
                _ => None,
            },
            Protocol::Gemini => {
                if event.pointer("/promptFeedback/blockReason").is_some() {
                    return Some(self.finish(true));
                }
                self.text
                    .extend(text_parts(&event, "/candidates/0/content/parts"));
                let reason = event.pointer("/candidates/0/finishReason")?.as_str()?;
                Some(self.finish(!protocol.is_natural_finish(reason)))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn responses_requires_a_completed_event_and_keeps_final_text() {
        let mut reply = StreamReply::default();
        assert!(reply
            .read(
                Protocol::Responses,
                r#"data: {"type":"response.output_text.delta","delta":"First "}"#
            )
            .is_none());
        assert!(reply
            .read(
                Protocol::Responses,
                r#"data: {"type":"response.output_text.done","text":"First second"}"#
            )
            .is_none());
        let output = reply.read(Protocol::Responses, r#"data: {"type":"response.completed","response":{"status":"completed","output":[{"content":[{"type":"output_text","text":"First second"}]}]}}"#).unwrap();
        assert!(!output.partial);
        assert_eq!(output.text, "First second");

        assert!(reply
            .read(
                Protocol::ChatGpt,
                r#"data: {"type":"response.output_text.delta","delta":"First "}"#
            )
            .is_none());
        let output = reply
            .read(
                Protocol::ChatGpt,
                r#"data: {"type":"response.incomplete","response":{"status":"incomplete"}}"#,
            )
            .unwrap();
        assert!(output.partial);
        assert_eq!(output.text, "First ");
    }

    #[test]
    fn messages_and_gemini_collect_text_until_protocol_completion() {
        let mut reply = StreamReply::default();
        assert!(reply.read(Protocol::Messages, r#"data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"First "}}"#).is_none());
        assert!(reply.read(Protocol::Messages, r#"data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"second"}}"#).is_none());
        assert!(reply
            .read(
                Protocol::Messages,
                r#"data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}"#
            )
            .is_none());
        let output = reply
            .read(Protocol::Messages, r#"data: {"type":"message_stop"}"#)
            .unwrap();
        assert!(!output.partial);
        assert_eq!(output.text, "First second");

        assert!(reply.read(Protocol::Gemini, r#"data: {"candidates":[{"content":{"parts":[{"text":"thinking","thought":true},{"text":"First "}]}}]}"#).is_none());
        let output = reply.read(Protocol::Gemini, r#"data: {"candidates":[{"content":{"parts":[{"text":"second"}]},"finishReason":"STOP"}]}"#).unwrap();
        assert!(!output.partial);
        assert_eq!(output.text, "First second");
    }
}
