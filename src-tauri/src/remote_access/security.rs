use super::{ApiError, ApiResult};
use axum::{
    extract::{Request, State},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use ring::{
    pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{
    io::ErrorKind,
    net::Ipv4Addr,
    num::NonZeroU32,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;
use uuid::Uuid;

const ITERATIONS: NonZeroU32 = NonZeroU32::new(600_000).unwrap();

#[derive(Deserialize, Serialize)]
pub(super) struct PasswordHash {
    salt: [u8; 32],
    derived: [u8; 32],
}

fn path() -> PathBuf {
    crate::config::get_app_config_dir().join("remote-access-password.json")
}

impl PasswordHash {
    pub(super) fn load() -> Result<Option<Self>, String> {
        match std::fs::read(path()) {
            Ok(data) => serde_json::from_slice(&data).map(Some).map_err(|_| {
                "Remote access password settings are invalid. Set a new password.".into()
            }),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!(
                "Could not read remote access password settings: {error}"
            )),
        }
    }

    pub(super) fn exists() -> bool {
        path().is_file()
    }

    pub(super) fn save(password: &str) -> Result<(), String> {
        if password.chars().count() < 12 || password.len() > 256 || password.trim().is_empty() {
            return Err("Enter a password of at least 12 characters and at most 256 bytes.".into());
        }
        let hash = Self::derive(password)?;
        crate::config::write_json_file_private(&path(), &hash).map_err(|error| error.to_string())
    }

    fn derive(password: &str) -> Result<Self, String> {
        let mut salt = [0; 32];
        SystemRandom::new()
            .fill(&mut salt)
            .map_err(|_| "Could not generate a password salt.")?;
        let mut derived = [0; 32];
        pbkdf2::derive(
            pbkdf2::PBKDF2_HMAC_SHA256,
            ITERATIONS,
            &salt,
            password.as_bytes(),
            &mut derived,
        );
        Ok(Self { salt, derived })
    }

    fn verify(&self, password: &str) -> bool {
        pbkdf2::verify(
            pbkdf2::PBKDF2_HMAC_SHA256,
            ITERATIONS,
            &self.salt,
            password.as_bytes(),
            &self.derived,
        )
        .is_ok()
    }
}

pub(super) struct AccessAuth {
    password: PasswordHash,
    token: String,
    last_attempt: Arc<Mutex<Option<Instant>>>,
}

impl AccessAuth {
    pub(super) fn new(password: PasswordHash) -> Arc<Self> {
        Arc::new(Self {
            password,
            token: format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()),
            last_attempt: Arc::new(Mutex::new(None)),
        })
    }
}

fn try_later() -> ApiError {
    (
        StatusCode::TOO_MANY_REQUESTS,
        "Wait a moment, then try again.".into(),
    )
}

#[derive(Deserialize)]
pub(super) struct Login {
    password: String,
}

#[derive(Serialize)]
pub(super) struct Session {
    token: String,
}

pub(super) async fn login(
    State(auth): State<Arc<AccessAuth>>,
    Json(login): Json<Login>,
) -> ApiResult<Session> {
    let mut attempt = auth
        .last_attempt
        .clone()
        .try_lock_owned()
        .map_err(|_| try_later())?;
    if attempt.is_some_and(|last| last.elapsed() < Duration::from_secs(1)) {
        return Err(try_later());
    }
    if login.password.len() > 256 {
        return Err((StatusCode::UNAUTHORIZED, "Incorrect password.".into()));
    }
    super::blocking(move || {
        let verified = auth.password.verify(&login.password);
        *attempt = Some(Instant::now());
        if verified {
            return Ok(Session {
                token: auth.token.clone(),
            });
        }
        Err((StatusCode::UNAUTHORIZED, "Incorrect password.".into()))
    })
    .await
}

pub(super) async fn authorize(
    State(auth): State<Arc<AccessAuth>>,
    request: Request,
    next: Next,
) -> Response {
    let bearer = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.as_bytes().strip_prefix(b"Bearer "));
    if !bearer.is_some_and(|value| bool::from(value.ct_eq(auth.token.as_bytes()))) {
        return (
            StatusCode::UNAUTHORIZED,
            "Sign in with the password set in CC Switch.",
        )
            .into_response();
    }
    next.run(request).await
}

pub(super) fn suggested_ipv4() -> Option<Ipv4Addr> {
    let networks = sysinfo::Networks::new_with_refreshed_list();
    networks
        .iter()
        .filter(|(_, network)| !network.mac_address().is_unspecified())
        .flat_map(|(name, network)| {
            network
                .ip_networks()
                .iter()
                .filter_map(move |network| match network.addr {
                    std::net::IpAddr::V4(address)
                        if address.is_private() || address.is_link_local() =>
                    {
                        Some((address.is_link_local(), name, address))
                    }
                    _ => None,
                })
        })
        .min()
        .map(|(_, _, address)| address)
}

#[derive(Deserialize, Serialize)]
pub(super) struct LanIdentity {
    address: Ipv4Addr,
    certificate: Vec<u8>,
    private_key: Vec<u8>,
}

impl LanIdentity {
    pub(super) fn load(address: Ipv4Addr) -> Result<Self, String> {
        let path = crate::config::get_app_config_dir().join("remote-access-tls.json");
        match std::fs::read(&path) {
            Ok(data) => {
                let saved: Self = serde_json::from_slice(&data)
                    .map_err(|_| "Remote access certificate settings are invalid.")?;
                if saved.address == address {
                    return Ok(saved);
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "Could not read remote access certificate settings: {error}"
                ))
            }
        }
        let identity = Self::generate(address)?;
        crate::config::write_json_file_private(&path, &identity)
            .map_err(|error| error.to_string())?;
        Ok(identity)
    }

    fn generate(address: Ipv4Addr) -> Result<Self, String> {
        let names = vec![address.to_string()];
        let rcgen::CertifiedKey { cert, signing_key } =
            rcgen::generate_simple_self_signed(names).map_err(|error| error.to_string())?;
        Ok(Self {
            address,
            certificate: cert.der().to_vec(),
            private_key: signing_key.serialize_der(),
        })
    }

    pub(super) fn fingerprint(&self) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(&self.certificate)
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect::<Vec<_>>()
            .join(":")
    }

    pub(super) fn tls(self) -> Result<axum_server::tls_rustls::RustlsConfig, String> {
        // The application also uses rustls for outbound connections. Select a provider
        // for this listener without changing the process-wide provider.
        let cert = rustls::pki_types::CertificateDer::from(self.certificate);
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(self.private_key);
        let mut config = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .with_no_client_auth()
        .with_single_cert(vec![cert], key.into())
        .map_err(|error| error.to_string())?;
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(axum_server::tls_rustls::RustlsConfig::from_config(
            Arc::new(config),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn password_required_over_https() {
        use axum::{routing::get, Router};
        let auth = AccessAuth::new(PasswordHash::derive("test-password-01").unwrap());
        let address = suggested_ipv4().unwrap_or(Ipv4Addr::LOCALHOST);
        let identity = LanIdentity::generate(address).unwrap();
        let certificate = reqwest::Certificate::from_der(&identity.certificate).unwrap();
        let listener = std::net::TcpListener::bind((address, 0)).unwrap();
        let url = format!("https://{}/api", listener.local_addr().unwrap());
        let api = Router::new().route(
            "/providers",
            get(|| async { "private" }).put(|| async { StatusCode::NO_CONTENT }),
        );
        let app = Router::new()
            .nest("/api", super::super::authorized_api(api, auth))
            .layer(axum::middleware::from_fn(super::super::protect_response));
        let tls = identity.tls().unwrap();
        let server = tokio::spawn(
            axum_server::from_tcp_rustls(listener, tls)
                .unwrap()
                .serve(app.into_make_service()),
        );
        let client = reqwest::Client::builder()
            .use_rustls_tls()
            .timeout(Duration::from_secs(8))
            .no_proxy()
            .add_root_certificate(certificate)
            .build()
            .unwrap();
        assert_eq!(
            client
                .get(format!("{url}/providers"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            client
                .put(format!("{url}/providers"))
                .bearer_auth("old-token")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let login_url = format!("{url}/login");
        assert_eq!(
            client
                .post(&login_url)
                .json(&serde_json::json!({"password":"wrong"}))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            client
                .post(&login_url)
                .json(&serde_json::json!({"password":"test-password-01"}))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
        let session: serde_json::Value = client
            .post(&login_url)
            .json(&serde_json::json!({"password":"test-password-01"}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let response = client
            .get(format!("{url}/providers"))
            .bearer_auth(session["token"].as_str().unwrap())
            .send()
            .await
            .unwrap();
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.text().await.unwrap(), "private");
        server.abort();
    }
}
