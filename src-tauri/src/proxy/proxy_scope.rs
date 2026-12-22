use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, future::Future};

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Route {
    #[default]
    Global,
    Direct,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentRoutes {
    default: Route,
    providers: BTreeMap<String, Route>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTarget {
    app: String,
    provider_id: Option<String>,
}

pub(crate) fn target(target: Option<ProxyTarget>, fallback: &str) -> Route {
    match target {
        Some(t) => crate::settings::proxy_route(&t.app, t.provider_id.as_deref()),
        None => for_agent(fallback),
    }
}

impl AgentRoutes {
    pub(crate) fn rename(&mut self, old: &str, new: &str) -> bool {
        let route = self.providers.remove(old);
        self.providers.remove(new);
        if let Some(route) = route {
            self.providers.insert(new.to_owned(), route);
        }
        self.providers.is_empty() && self.default == Route::Global
    }

    pub(crate) fn remove(&mut self, id: &str) -> bool {
        self.providers.remove(id);
        self.providers.is_empty() && self.default == Route::Global
    }

    pub(crate) fn contains(&self, id: &str) -> bool {
        self.providers.contains_key(id)
    }

    pub(crate) fn resolve(&self, provider: Option<&str>) -> Route {
        provider
            .and_then(|id| self.providers.get(id))
            .copied()
            .unwrap_or(self.default)
    }
}

// Every failover attempt owns its route, including nested token refreshes.
// Tokio does not carry this context across spawn or spawn_blocking.
tokio::task_local! {
    static ROUTE: Route;
}

pub(crate) fn current() -> Route {
    ROUTE.try_with(|route| *route).unwrap_or_default()
}

pub(crate) fn for_agent(app: &str) -> Route {
    ROUTE
        .try_with(|route| *route)
        .unwrap_or_else(|_| crate::settings::proxy_route(app, None))
}

pub(crate) fn for_provider(app: &str, id: &str) -> Route {
    crate::settings::proxy_route(app, Some(id))
}

impl Route {
    pub(crate) fn clear_inherited_proxy(self, cmd: &mut std::process::Command) {
        if self == Route::Direct {
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            ] {
                cmd.env_remove(key);
            }
        }
    }

    pub(crate) fn run<F: Future>(self, future: F) -> impl Future<Output = F::Output> {
        ROUTE.scope(self, future)
    }

    pub(crate) fn sync<T>(self, op: impl FnOnce() -> T) -> T {
        ROUTE.sync_scope(self, op)
    }

    pub(crate) fn client(self) -> reqwest::Client {
        self.sync(super::http_client::get)
    }

    pub(crate) fn url(self) -> Option<String> {
        self.sync(super::http_client::get_current_proxy_url)
    }
}

pub(crate) fn direct() -> bool {
    current() == Route::Direct
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::http_client::{self, test_support::*};
    use crate::settings::AppSettings;

    #[test]
    fn proxy_scope_defaults_and_provider_overrides_round_trip() {
        let mut old = serde_json::to_value(AppSettings::default()).unwrap();
        assert!(old.get("proxyRoutes").is_none());
        old["proxyRoutes"] = serde_json::json!({
            "codex": {"default":"direct", "providers":{"shared":"global"}},
            "claude": {"providers":{"shared":"direct"}}
        });
        let settings: AppSettings = serde_json::from_value(old).unwrap();
        let settings: AppSettings =
            serde_json::from_str(&serde_json::to_string(&settings).unwrap()).unwrap();
        let codex = &settings.proxy_routes["codex"];
        assert_eq!(codex.resolve(None), Route::Direct);
        assert_eq!(codex.resolve(Some("new")), Route::Direct);
        assert_eq!(codex.resolve(Some("shared")), Route::Global);
        assert_eq!(
            settings.proxy_routes["claude"].resolve(Some("shared")),
            Route::Direct
        );
        assert_eq!(settings.proxy_routes["claude"].resolve(None), Route::Global);
    }

    #[test]
    fn direct_clears_inherited_process_proxy_and_global_leaves_it_alone() {
        let mut command = std::process::Command::new("codex");
        Route::Global.clear_inherited_proxy(&mut command);
        assert_eq!(command.get_envs().count(), 0);
        Route::Direct.clear_inherited_proxy(&mut command);
        let removed = command
            .get_envs()
            .filter_map(|(k, v)| v.is_none().then_some(k))
            .collect::<Vec<_>>();
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
            assert!(removed
                .iter()
                .any(|k| k.to_string_lossy().eq_ignore_ascii_case(key)));
        }
    }

    #[test]
    fn deleting_last_override_preserves_non_global_default() {
        let mut agent = AgentRoutes::default();
        agent.providers.insert("gone".into(), Route::Direct);
        assert!(agent.remove("gone"));
        agent.default = Route::Direct;
        agent.providers.insert("gone".into(), Route::Global);
        assert!(!agent.remove("gone"));
        assert_eq!(agent.resolve(Some("gone")), Route::Direct);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn proxy_scope_concurrent_requests_keep_distinct_routes() {
        let _env = SystemProxyEnv::enter();
        let proxy = spawn_ok_server();
        http_client::apply_proxy(Some(&proxy)).unwrap();
        let target = "http://127.0.0.1:1";
        let (direct, global) = tokio::join!(
            Route::Direct.run(async {
                tokio::task::yield_now().await;
                assert!(for_agent("codex").url().is_none());
                assert!(http_client::upstream_for_url("https://example.org")
                    .0
                    .is_none());
                assert!(http_client::system_proxy_candidate().is_none());
                for_agent("codex").client().get(target).send().await
            }),
            Route::Global.run(async {
                tokio::task::yield_now().await;
                assert_eq!(
                    http_client::upstream_for_url("https://example.org")
                        .0
                        .as_deref(),
                    Some(proxy.as_str())
                );
                assert!(http_client::upstream_for_url(target).0.is_none());
                http_client::no_redirect().unwrap().get(target).send().await
            })
        );
        assert!(direct.unwrap_err().is_connect());
        assert_eq!(global.unwrap().status(), 200);
        assert_eq!(http_client::get_current_proxy_url(), Some(proxy));
    }
}
