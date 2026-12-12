use futures::future::join_all;
use lmfpd::{Analysis, AnalysisResult, Challenge, Decision, Detector, LoadOptions, Output};
use serde::Serialize;
use tokio::sync::Mutex;

use super::provider_diagnostics::{
    test_model, ChatGptTestAuth, ModelTestPrompt, ProviderModelTestResult,
};
use crate::{app_config::AppType, provider::Provider};

const SAMPLE_COUNT: usize = 3;
static DETECTOR_LOAD: Mutex<()> = Mutex::const_new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFingerprintResult {
    decision: Decision,
    reference_version: String,
    candidates: Vec<AnalysisResult>,
    samples: Vec<FingerprintSample>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FingerprintSample {
    accepted: bool,
    numbers: usize,
    expected: u64,
    http_status: Option<u16>,
    error: Option<String>,
}

async fn load_detector() -> Result<Detector, String> {
    let _load = DETECTOR_LOAD.lock().await;
    tauri::async_runtime::spawn_blocking(|| {
        let options = LoadOptions {
            sources: vec!["https://lm.ikale.io/data/".into()],
            ..LoadOptions::default()
        };
        Detector::load(&options).map_err(|_| "Could not load the Dubias reference data.".into())
    })
    .await
    .map_err(|_| "Could not start the Dubias detector.".to_string())?
}

pub(crate) async fn fingerprint_model(
    app: &AppType,
    provider: &Provider,
    model: &str,
    auth: Option<&ChatGptTestAuth>,
) -> Result<ModelFingerprintResult, String> {
    let detector = load_detector().await?;
    let challenges = lmfpd::generate_challenges(SAMPLE_COUNT)
        .map_err(|_| "Could not generate the fingerprint challenges.")?;
    let replies = join_all(challenges.iter().map(|challenge| {
        test_model(
            app,
            provider,
            model,
            auth,
            ModelTestPrompt::Fingerprint(&challenge.prompt),
        )
    }))
    .await;

    tauri::async_runtime::spawn_blocking(move || score_round(&detector, challenges, replies))
        .await
        .map_err(|_| "Could not complete fingerprint scoring.".to_string())?
}

fn score_round(
    detector: &Detector,
    challenges: Vec<Challenge>,
    replies: Vec<Result<ProviderModelTestResult, String>>,
) -> Result<ModelFingerprintResult, String> {
    let (outputs, mut samples): (Vec<_>, Vec<_>) = challenges
        .into_iter()
        .zip(replies)
        .map(|(challenge, reply)| prepare_sample(challenge.expected_count, reply))
        .unzip();
    let Analysis {
        decision,
        results,
        diagnostics,
        ..
    } = detector
        .analyze(&outputs, false)
        .map_err(|_| "Could not score the fingerprint replies.")?;
    for (sample, diagnostic) in samples.iter_mut().zip(diagnostics) {
        sample.accepted = diagnostic.accepted;
    }
    Ok(ModelFingerprintResult {
        decision,
        reference_version: detector.built_at().into(),
        candidates: results.into_iter().take(5).collect(),
        samples,
    })
}

fn prepare_sample(
    expected: u64,
    reply: Result<ProviderModelTestResult, String>,
) -> (Output, FingerprintSample) {
    let (text, http_status, error) = match reply {
        Ok(reply) => match reply.output {
            Some(text) if reply.partial => (
                text,
                reply.http_status,
                Some("The provider returned an incomplete reply.".into()),
            ),
            Some(text) => (text, reply.http_status, None),
            None => (String::new(), reply.http_status, Some(reply.message)),
        },
        Err(error) => (String::new(), None, Some(error)),
    };
    let numbers = lmfpd::parse_numbers(&text).len();
    (
        Output {
            expected_count: expected,
            text: if error.is_none() { text } else { String::new() },
        },
        FingerprintSample {
            accepted: false,
            numbers,
            expected,
            http_status,
            error,
        },
    )
}
