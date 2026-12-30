use serde::Serialize;
use serde_json::Value;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, Weak},
};
use tauri::{AppHandle, EventId, Listener};

const EVENTS: &[&str] = &[
    "provider-switched",
    "grokbuild-desktop-sync",
    "official-account-cards-updated",
    "universal-provider-synced",
    "profile-applied",
    "proxy-flags-changed",
    "proxy-takeover-lost",
    "proxy-loopback-hijacked",
    "usage-cache-updated",
    "usage-log-recorded",
    "session-index-status",
    "codex-unify-migration-finished",
    "webdav-sync-status-updated",
    "s3-sync-status-updated",
    "app-update-ready",
    "remote-mcp-connectivity",
];

#[derive(Clone, Serialize)]
pub(super) struct RemoteEvent {
    id: u64,
    event: &'static str,
    payload: Value,
}

#[derive(Serialize)]
pub(super) struct EventBatch {
    cursor: u64,
    events: Vec<RemoteEvent>,
    missed: bool,
}

#[derive(Default)]
struct Buffer {
    cursor: u64,
    entries: VecDeque<RemoteEvent>,
}

struct Feed {
    app: AppHandle,
    ids: Vec<EventId>,
    buffer: Arc<Mutex<Buffer>>,
}

impl Drop for Feed {
    fn drop(&mut self) {
        for id in self.ids.drain(..) {
            self.app.unlisten(id);
        }
    }
}

#[derive(Clone)]
pub(super) struct EventFeed(Arc<Feed>);

impl EventFeed {
    pub(super) fn attach(app: &AppHandle) -> Self {
        let buffer = Arc::new(Mutex::new(Buffer::default()));
        let ids = EVENTS
            .iter()
            .map(|&name| {
                let weak = Arc::downgrade(&buffer);
                app.listen(name, move |event| {
                    push(&weak, name, event.payload());
                })
            })
            .collect();
        Self(Arc::new(Feed {
            app: app.clone(),
            ids,
            buffer,
        }))
    }

    pub(super) fn cursor(&self) -> u64 {
        self.0.buffer.lock().unwrap().cursor
    }

    pub(super) fn after(&self, after: u64) -> EventBatch {
        let buffer = self.0.buffer.lock().unwrap();
        EventBatch {
            cursor: buffer.cursor,
            events: buffer
                .entries
                .iter()
                .filter(|event| event.id > after)
                .cloned()
                .collect(),
            missed: buffer
                .entries
                .front()
                .is_some_and(|event| after.saturating_add(1) < event.id)
                || after > buffer.cursor,
        }
    }
}

fn push(buffer: &Weak<Mutex<Buffer>>, event: &'static str, payload: &str) {
    let Some(buffer) = buffer.upgrade() else {
        return;
    };
    if payload.len() > 64 * 1024 {
        return;
    }
    let Ok(payload) = serde_json::from_str(payload) else {
        return;
    };
    let mut buffer = buffer.lock().unwrap();
    buffer.cursor += 1;
    let id = buffer.cursor;
    if buffer.entries.len() == 128 {
        buffer.entries.pop_front();
    }
    buffer.entries.push_back(RemoteEvent { id, event, payload });
}
