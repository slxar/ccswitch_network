use crate::provider::UsageResult;

#[tauri::command]
pub async fn get_balance(
    proxy_target: Option<crate::proxy::proxy_scope::ProxyTarget>,
    base_url: String,
    api_key: String,
) -> Result<UsageResult, String> {
    crate::proxy::proxy_scope::target(proxy_target, "")
        .run(async { crate::services::balance::get_balance(&base_url, &api_key).await })
        .await
}
