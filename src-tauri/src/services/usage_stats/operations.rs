use super::*;
use crate::app_config::AppType;
use crate::services::provider::official_account_cards::{
    app_for_auth_provider, bound_official_account_id,
};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OperationScope {
    Dashboard {
        app_type: Option<String>,
        provider_name: Option<String>,
        model: Option<String>,
    },
    Provider {
        app_type: String,
        provider_id: String,
    },
    Account {
        target: String,
        id: String,
    },
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OperationStats {
    start: i64,
    end: i64,
    requests: u64,
    errors: u64,
    throttled: u64,
    server_errors: u64,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    usd: f64,
    adjusted_usd: f64,
    zero_cost_requests: u64,
    latency: Option<Distribution>,
    first_token: Option<Distribution>,
    output_speed: Option<Distribution>,
    buckets: Vec<Bucket>,
}

#[derive(Serialize, Clone, Default)]
struct Bucket {
    requests: u64,
    errors: u64,
    tokens: u64,
}

#[derive(Serialize)]
struct Distribution {
    samples: usize,
    avg: f64,
    p50: f64,
    p90: f64,
    p95: f64,
    p99: f64,
    max: f64,
}

fn distribution(mut values: Vec<f64>) -> Option<Distribution> {
    let samples = values.len();
    if samples == 0 {
        return None;
    }
    values.sort_unstable_by(f64::total_cmp);
    let percentile = |p: usize| values[(samples * p).div_ceil(100) - 1];
    Some(Distribution {
        samples,
        avg: values.iter().sum::<f64>() / samples as f64,
        p50: percentile(50),
        p90: percentile(90),
        p95: percentile(95),
        p99: percentile(99),
        max: values[samples - 1],
    })
}

impl Database {
    fn account_operation_scope(
        &self,
        target: &str,
        id: &str,
    ) -> Result<(AppType, Vec<String>), AppError> {
        if id.trim().is_empty() {
            return Err(AppError::InvalidInput("Missing account".into()));
        }
        match target {
            "kimi_oauth" => Ok((AppType::Kimi, vec![id.to_owned()])),
            "qoder_oauth" => Ok((
                AppType::Qoder,
                vec![crate::services::provider::qoder::official_card_id(id)],
            )),
            _ => {
                let app = app_for_auth_provider(target)
                    .ok_or_else(|| AppError::InvalidInput("Unsupported account".into()))?;
                let ids = self
                    .get_provider_rows(&app)?
                    .readable
                    .into_iter()
                    .filter(|(_, p)| bound_official_account_id(&app, p).as_deref() == Some(id))
                    .map(|(id, _)| id)
                    .collect();
                Ok((app, ids))
            }
        }
    }

    pub(crate) fn operation_stats(
        &self,
        scope: OperationScope,
        start: i64,
        end: i64,
    ) -> Result<OperationStats, AppError> {
        if start < 0 || end < start || end > 253402300799 {
            return Err(AppError::InvalidInput(
                "Invalid operation time range".into(),
            ));
        }
        let (app, provider_name, model, ids) = match scope {
            OperationScope::Dashboard {
                app_type,
                provider_name,
                model,
            } => (app_type, provider_name, model, None),
            OperationScope::Provider {
                app_type,
                provider_id,
            } => (Some(app_type), None, None, Some(vec![provider_id])),
            OperationScope::Account { target, id } => {
                let (app, ids) = self.account_operation_scope(&target, &id)?;
                (Some(app.as_str().to_owned()), None, None, Some(ids))
            }
        };
        let conn = lock_conn!(self.conn);
        let mut conditions = SqlWhere::default();
        // Only routed requests have observed timings and a stable provider ID.
        conditions.push_condition("l.data_source = 'proxy'");
        conditions.push("l.created_at >= ?", start);
        conditions.push("l.created_at <= ?", end);
        let join = if let Some(ids) = ids {
            conditions.push("l.app_type = ?", app.unwrap_or_default());
            conditions.push(
                "l.provider_id IN (SELECT value FROM json_each(?))",
                serde_json::to_string(&ids).map_err(|source| AppError::JsonSerialize { source })?,
            );
            String::new()
        } else {
            let filter = UsageFilter {
                app_type: app.as_deref(),
                provider_name: provider_name.as_deref(),
                model: model.as_deref(),
                provider_id: None,
                pricing: OnceCell::new(),
            };
            filter.push_to(&conn, &mut conditions, "l", "p")?;
            filter.join("l", "p")
        };
        let (clause, params) = conditions.into_where();
        let query = format!(
            "SELECT l.created_at, l.status_code, {}, l.output_tokens, l.cache_read_tokens, l.cache_creation_tokens,
            CAST(l.input_cost_usd AS REAL)+CAST(l.output_cost_usd AS REAL)+CAST(l.cache_read_cost_usd AS REAL)+CAST(l.cache_creation_cost_usd AS REAL),
            CAST(l.total_cost_usd AS REAL),l.latency_ms,
            CASE WHEN {} THEN l.first_token_ms END,
            CASE WHEN {} THEN 1000.0*l.output_tokens/(l.latency_ms-l.first_token_ms) END
            FROM proxy_request_logs l {join} {clause} ORDER BY l.created_at",
            fresh_input_sql("l"), first_token_eligible_sql("l"), speed_eligible_sql("l")
        );
        let mut stats = OperationStats {
            start,
            end,
            ..Default::default()
        };
        let (mut latency, mut first, mut speed) = (vec![], vec![], vec![]);
        {
            let mut stmt = conn.prepare(&query)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(params.iter()))?;
            while let Some(row) = rows.next()? {
                let timestamp: i64 = row.get(0)?;
                if stats.requests == 0 {
                    if start == 0 {
                        stats.start = timestamp;
                    }
                    stats.buckets =
                        vec![Bucket::default(); (end - stats.start + 1).min(48) as usize];
                }
                let code: i64 = row.get(1)?;
                let failed = !(200..300).contains(&code);
                let input: u64 = row.get(2)?;
                let output: u64 = row.get(3)?;
                let read: u64 = row.get(4)?;
                let write: u64 = row.get(5)?;
                let tokens = input + output + read + write;
                stats.requests += 1;
                stats.errors += u64::from(failed);
                stats.throttled += u64::from(matches!(code, 429 | 529));
                stats.server_errors += u64::from((500..600).contains(&code) && code != 529);
                stats.input += input;
                stats.output += output;
                stats.cache_read += read;
                stats.cache_write += write;
                let base: f64 = row.get(6)?;
                stats.usd += base;
                stats.adjusted_usd += row.get::<_, f64>(7)?;
                stats.zero_cost_requests += u64::from(tokens > 0 && base == 0.0);
                let index = (timestamp - stats.start) * stats.buckets.len() as i64
                    / (end - stats.start + 1);
                let bucket = &mut stats.buckets[index as usize];
                bucket.requests += 1;
                bucket.errors += u64::from(failed);
                bucket.tokens += tokens;
                let elapsed: i64 = row.get(8)?;
                if elapsed >= 0 {
                    latency.push(elapsed as f64);
                }
                if let Some(ms) = row
                    .get::<_, Option<i64>>(9)?
                    .filter(|ms| *ms >= 0 && *ms <= elapsed)
                {
                    first.push(ms as f64);
                }
                if let Some(tps) = row.get::<_, Option<f64>>(10)? {
                    speed.push(tps);
                }
            }
        }
        drop(conn);
        stats.latency = distribution(latency);
        stats.first_token = distribution(first);
        stats.output_speed = distribution(speed);
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operation_account_matches_only_its_own_official_card() -> Result<(), AppError> {
        use crate::services::provider::official_account_cards::{
            official_account_card_id, sync_app_cards, OfficialAccountEntry,
        };
        let db = Database::memory()?;
        for id in ["one", "two"] {
            sync_app_cards(
                &db,
                &AppType::Codex,
                &[OfficialAccountEntry {
                    id: id.into(),
                    login: id.into(),
                }],
            )?;
            let card = official_account_card_id(&AppType::Codex, id);
            db.conn.lock().unwrap().execute(
                "INSERT INTO proxy_request_logs(request_id,provider_id,app_type,model,created_at,latency_ms,status_code,input_tokens,input_cost_usd)
                VALUES (?1,?2,'codex','test',100,30,200,30,?3)",params![id,card,if id=="one" {"0.025"} else {"3.0"}])?;
        }
        let scope: OperationScope =
            serde_json::from_str(r#"{"kind":"account","target":"codex_oauth","id":"one"}"#)
                .unwrap();
        let stats = db.operation_stats(scope, 100, 100)?;
        assert_eq!(stats.requests, 1);
        assert_eq!(stats.usd, 0.025);
        Ok(())
    }

    #[test]
    fn operations_filter_by_window_identity_and_source_before_aggregation() -> Result<(), AppError>
    {
        let db = Database::memory()?;
        db.conn.lock().unwrap().execute_batch("
        INSERT INTO proxy_request_logs(request_id,app_type,provider_id,model,data_source,created_at,status_code,latency_ms,first_token_ms,input_tokens,cache_read_tokens,output_tokens,input_cost_usd,output_cost_usd,total_cost_usd)
        VALUES
        ('a','codex','same','m','proxy',100,200,1500,500,140,40,200,'0.01','0.20','0.42'),
        ('b','codex','same','m','proxy',110,429,90,NULL,0,0,0,'0','0','0'),
        ('c','codex','same','m','proxy',111,503,200,NULL,0,0,0,'0','0','0'),
        ('d','codex','same','m','proxy',99,200,1,1,1,0,0,'1','0','1'),
        ('e','codex','same','m','session_log',101,200,1,1,1,0,0,'1','0','1'),
        ('f','claude','same','m','proxy',101,200,1,1,1,0,0,'1','0','1'),
        ('g','codex','other','m','proxy',101,200,1,1,1,0,0,'0','0','0');")?;
        let stats = db.operation_stats(
            OperationScope::Provider {
                app_type: "codex".into(),
                provider_id: "same".into(),
            },
            100,
            110,
        )?;
        assert_eq!(
            (
                stats.requests,
                stats.errors,
                stats.throttled,
                stats.server_errors
            ),
            (2, 1, 1, 0)
        );
        assert_eq!(
            (stats.input, stats.output, stats.cache_read),
            (100, 200, 40)
        );
        assert!((stats.usd - 0.21).abs() < 1e-9);
        assert_eq!(stats.adjusted_usd, 0.42);
        assert_eq!(stats.latency.unwrap().p95, 1500.);
        assert_eq!(stats.first_token.unwrap().samples, 1);
        assert_eq!(stats.output_speed.unwrap().p50, 200.);
        assert_eq!(stats.buckets[0].tokens, 340);
        assert_eq!(stats.buckets.last().unwrap().errors, 1);
        let all = db.operation_stats(
            OperationScope::Dashboard {
                app_type: Some("codex".into()),
                provider_name: None,
                model: Some("m".into()),
            },
            100,
            111,
        )?;
        assert_eq!(
            (all.requests, all.zero_cost_requests, all.server_errors),
            (4, 1, 1)
        );
        let missing = db.operation_stats(
            OperationScope::Account {
                target: "codex_oauth".into(),
                id: "missing".into(),
            },
            100,
            110,
        )?;
        assert_eq!(missing.requests, 0);
        assert!(missing.latency.is_none());
        Ok(())
    }
}
