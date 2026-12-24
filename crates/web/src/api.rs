use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
use webauthn_rs::prelude::{PublicKeyCredential, RegisterPublicKeyCredential};

use crate::app::App;
use crate::store::{Device, format_code};

const SESSION_COOKIE: &str = "hop_session";
const DEVICE_COOKIE: &str = "hop_device";
const PAIRING_COOKIE: &str = "hop_pairing";
const MAX_BODY_BYTES: usize = 1024 * 1024;
const USER_ID: Uuid = Uuid::from_u128(0x686f702d757365722d30303030303031);

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/me", get(me))
        .route("/api/pair/start", post(pair_start))
        .route("/api/pair/status", get(pair_status))
        .route("/api/pair/complete", post(pair_complete))
        .route("/api/pair/passkey", post(pair_passkey))
        .route("/api/pair/finish", post(pair_finish))
        .route("/api/pair/login", post(pair_login))
        .route("/api/pair/login/finish", post(pair_login_finish))
        .route("/api/login", post(login_start))
        .route("/api/login/finish", post(login_finish))
        .route("/api/devices", get(list_devices))
        .route("/api/devices/approve", post(approve_device))
        .route("/api/devices/{id}", delete(delete_device))
        .route("/api/events", get(proxy_events))
        .route("/api/tasks", get(proxy_api).post(proxy_api))
        .route(
            "/api/tasks/{id}",
            get(proxy_api).patch(proxy_api).delete(proxy_api),
        )
        .route("/api/tasks/{id}/done", post(proxy_api))
        .route("/api/tasks/{id}/reopen", post(proxy_api))
        .route("/api/tasks/{id}/dependencies", post(proxy_api))
        .route(
            "/api/tasks/{id}/dependencies/{blocker_id}",
            delete(proxy_api),
        )
        .route("/api/projects", get(proxy_api).post(proxy_api))
        .route("/api/projects/{id}", axum::routing::patch(proxy_api))
        .route("/api/mirrors", get(proxy_api).patch(proxy_api))
        .route(
            "/api/mirrors/dependencies",
            post(proxy_api).delete(proxy_api),
        )
        .with_state(app)
}

async fn health(State(app): State<Arc<App>>) -> Result<Json<Value>, (StatusCode, String)> {
    app.store
        .lock()
        .unwrap()
        .health()
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

async fn me(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Some(device) = current_session(&app, &headers)? {
        return Ok(Json(json!({
            "device": { "id": device.id, "name": device.name, "acts": device.acts }
        }))
        .into_response());
    }
    let next = match known_device(&app, &headers)? {
        Some(_) => "login",
        None => "pair",
    };
    Ok((StatusCode::UNAUTHORIZED, Json(json!({ "next": next }))).into_response())
}

#[derive(Deserialize)]
struct PairStartBody {
    #[serde(default)]
    hint: String,
}

async fn pair_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<PairStartBody>,
) -> Result<Response, ApiError> {
    let hint = if body.hint.trim().is_empty() {
        "Browser".to_string()
    } else {
        body.hint.trim().to_string()
    };
    let (pairing, has_passkey) = {
        let store = app.store.lock().unwrap();
        let existing = cookie(&headers, PAIRING_COOKIE)
            .and_then(|raw| raw.parse::<Uuid>().ok())
            .and_then(|id| store.get_pairing(id).ok().flatten());
        let pairing = match existing {
            Some(p) => p,
            None => store.create_pairing(&hint)?,
        };
        let has_passkey = store.has_passkeys()?;
        (pairing, has_passkey)
    };
    let mut resp = Json(json!({
        "code": format_code(&pairing.code),
        "approved": pairing.approved,
        "has_passkey": has_passkey,
    }))
    .into_response();
    resp.headers_mut().append(
        header::SET_COOKIE,
        cookie_header(
            PAIRING_COOKIE,
            &pairing.id.to_string(),
            600,
            app.secure_cookies(),
        ),
    );
    Ok(resp)
}

async fn pair_status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let pairing_id = pairing_cookie_id(&headers)?;
    let store = app.store.lock().unwrap();
    let pairing = store
        .get_pairing(pairing_id)?
        .ok_or_else(|| ApiError::unauthorized("pairing expired"))?;
    let has_passkey = store.has_passkeys()?;
    Ok(Json(json!({
        "approved": pairing.approved,
        "has_passkey": has_passkey,
    })))
}

async fn pair_complete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let pairing_id = pairing_cookie_id(&headers)?;
    let (device, device_token, session_token) = {
        let store = app.store.lock().unwrap();
        let pairing = store
            .get_pairing(pairing_id)?
            .ok_or_else(|| ApiError::unauthorized("pairing expired"))?;
        if !pairing.approved {
            return Err(ApiError::forbidden("pairing not approved yet"));
        }
        let name = pairing.approved_name.unwrap_or(pairing.hint);
        let (device, device_token) = store.create_device(&name, pairing.approved_acts)?;
        let session_token = store.open_session(device.id, app.settings.session_secs)?;
        store.consume_pairing(pairing.id)?;
        (device, device_token, session_token)
    };

    let body = json!({
        "device": { "id": device.id, "name": device.name, "acts": device.acts },
        "device_token": device_token,
        "session_token": session_token,
        "session_secs": app.settings.session_secs,
    });
    Ok(auth_cookies_response_with_body(
        &app,
        &device_token,
        &session_token,
        body,
    ))
}

async fn pair_passkey(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let pairing_id = pairing_cookie_id(&headers)?;
    let exclude = {
        let store = app.store.lock().unwrap();
        let pairing = store
            .get_pairing(pairing_id)?
            .ok_or_else(|| ApiError::unauthorized("pairing expired"))?;
        if !pairing.approved {
            return Err(ApiError::forbidden("pairing not approved yet"));
        }
        let existing = store.list_passkeys()?;
        if existing.is_empty() {
            None
        } else {
            Some(
                existing
                    .into_iter()
                    .map(|pk| pk.cred_id().clone())
                    .collect(),
            )
        }
    };
    let (ccr, reg_state) = app
        .webauthn
        .start_passkey_registration(USER_ID, "hop", "hop", exclude)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    app.registrations
        .lock()
        .unwrap()
        .insert(pairing_id, reg_state);
    Ok(Json(serde_json::to_value(ccr)?))
}

#[derive(Deserialize)]
struct RegisterFinishBody {
    credential: RegisterPublicKeyCredential,
}

async fn pair_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<RegisterFinishBody>,
) -> Result<Response, ApiError> {
    let pairing_id = pairing_cookie_id(&headers)?;
    let reg_state = app
        .registrations
        .lock()
        .unwrap()
        .remove(&pairing_id)
        .ok_or_else(|| ApiError::bad_request("no registration in progress"))?;
    let passkey = app
        .webauthn
        .finish_passkey_registration(&body.credential, &reg_state)
        .map_err(|e| ApiError::unauthorized(e.to_string()))?;

    let (device_token, session_token) = {
        let store = app.store.lock().unwrap();
        let pairing = store
            .get_pairing(pairing_id)?
            .ok_or_else(|| ApiError::unauthorized("pairing expired"))?;
        if !pairing.approved {
            return Err(ApiError::forbidden("pairing not approved yet"));
        }
        store.add_passkey(&passkey)?;
        let name = pairing.approved_name.unwrap_or(pairing.hint);
        let (device, device_token) = store.create_device(&name, pairing.approved_acts)?;
        let session_token = store.open_session(device.id, app.settings.session_secs)?;
        store.consume_pairing(pairing.id)?;
        (device_token, session_token)
    };

    Ok(auth_cookies_response(&app, &device_token, &session_token))
}

async fn pair_login(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let pairing_id = pairing_cookie_id(&headers)?;
    let passkeys = {
        let store = app.store.lock().unwrap();
        let pairing = store
            .get_pairing(pairing_id)?
            .ok_or_else(|| ApiError::unauthorized("pairing expired"))?;
        if !pairing.approved {
            return Err(ApiError::forbidden("pairing not approved yet"));
        }
        store.list_passkeys()?
    };
    if passkeys.is_empty() {
        return Err(ApiError::bad_request("no passkeys registered yet"));
    }
    let (rcr, auth_state) = app
        .webauthn
        .start_passkey_authentication(&passkeys)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    app.authentications
        .lock()
        .unwrap()
        .insert(pairing_id, auth_state);
    Ok(Json(serde_json::to_value(rcr)?))
}

#[derive(Deserialize)]
struct AuthFinishBody {
    credential: PublicKeyCredential,
}

async fn pair_login_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<AuthFinishBody>,
) -> Result<Response, ApiError> {
    let pairing_id = pairing_cookie_id(&headers)?;
    let auth_state = app
        .authentications
        .lock()
        .unwrap()
        .remove(&pairing_id)
        .ok_or_else(|| ApiError::bad_request("no login in progress"))?;
    let auth_result = app
        .webauthn
        .finish_passkey_authentication(&body.credential, &auth_state)
        .map_err(|e| ApiError::unauthorized(e.to_string()))?;

    let (device_token, session_token) = {
        let store = app.store.lock().unwrap();
        for mut pk in store.list_passkeys()? {
            if pk.update_credential(&auth_result) == Some(true) {
                store.add_passkey(&pk)?;
            }
        }
        let pairing = store
            .get_pairing(pairing_id)?
            .ok_or_else(|| ApiError::unauthorized("pairing expired"))?;
        if !pairing.approved {
            return Err(ApiError::forbidden("pairing not approved yet"));
        }
        let name = pairing.approved_name.unwrap_or(pairing.hint);
        let (device, device_token) = store.create_device(&name, pairing.approved_acts)?;
        let session_token = store.open_session(device.id, app.settings.session_secs)?;
        store.consume_pairing(pairing.id)?;
        (device_token, session_token)
    };

    Ok(auth_cookies_response(&app, &device_token, &session_token))
}

async fn login_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let device =
        known_device(&app, &headers)?.ok_or_else(|| ApiError::unauthorized("unknown device"))?;
    let passkeys = app.store.lock().unwrap().list_passkeys()?;
    if passkeys.is_empty() {
        return Err(ApiError::bad_request("no passkeys registered"));
    }
    let (rcr, auth_state) = app
        .webauthn
        .start_passkey_authentication(&passkeys)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    app.authentications
        .lock()
        .unwrap()
        .insert(device.id, auth_state);
    Ok(Json(serde_json::to_value(rcr)?))
}

async fn login_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<AuthFinishBody>,
) -> Result<Response, ApiError> {
    let device =
        known_device(&app, &headers)?.ok_or_else(|| ApiError::unauthorized("unknown device"))?;
    let auth_state = app
        .authentications
        .lock()
        .unwrap()
        .remove(&device.id)
        .ok_or_else(|| ApiError::bad_request("no login in progress"))?;
    let auth_result = app
        .webauthn
        .finish_passkey_authentication(&body.credential, &auth_state)
        .map_err(|e| ApiError::unauthorized(e.to_string()))?;

    let session_token = {
        let store = app.store.lock().unwrap();
        for mut pk in store.list_passkeys()? {
            if pk.update_credential(&auth_result) == Some(true) {
                store.add_passkey(&pk)?;
            }
        }
        store.open_session(device.id, app.settings.session_secs)?
    };
    let mut resp = Json(json!({})).into_response();
    resp.headers_mut().append(
        header::SET_COOKIE,
        cookie_header(
            SESSION_COOKIE,
            &session_token,
            app.settings.session_secs,
            app.secure_cookies(),
        ),
    );
    Ok(resp)
}

async fn list_devices(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Vec<Device>>, ApiError> {
    require_session(&app, &headers)?;
    let devices = app.store.lock().unwrap().list_devices()?;
    Ok(Json(devices))
}

#[derive(Deserialize)]
struct ApproveDeviceBody {
    code: String,
    name: Option<String>,
    acts: Option<bool>,
}

async fn approve_device(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<ApproveDeviceBody>,
) -> Result<Json<Value>, ApiError> {
    let device = require_session(&app, &headers)?;
    if !device.acts {
        return Err(ApiError::forbidden(
            "read-only device cannot approve others",
        ));
    }
    let store = app.store.lock().unwrap();
    let Some(waiting) = store.waiting_pairing(&body.code)? else {
        return Err(ApiError::bad_request("no waiting browser with that code"));
    };
    let name = body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&waiting.hint);
    let acts = body.acts.unwrap_or(true);
    store.approve_pairing(&body.code, name, acts)?;
    Ok(Json(json!({ "approved": name })))
}

async fn delete_device(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let device = require_session(&app, &headers)?;
    if !device.acts {
        return Err(ApiError::forbidden("read-only device"));
    }
    let deleted = app.store.lock().unwrap().delete_device(id)?;
    if !deleted {
        return Err(ApiError::not_found("device not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn proxy_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    require_session(&app, &headers)?;
    app.upstream
        .forward_sse()
        .await
        .map_err(ApiError::unreachable)
}

async fn proxy_api(State(app): State<Arc<App>>, req: Request<Body>) -> Result<Response, ApiError> {
    let device = require_session(&app, req.headers())?;
    let method = req.method().clone();
    let is_mutation = matches!(
        method,
        Method::POST | Method::PATCH | Method::PUT | Method::DELETE
    );
    if is_mutation && !device.acts {
        return Err(ApiError::forbidden("read-only device"));
    }
    let pq = req
        .uri()
        .path_and_query()
        .map(|p| p.as_str().to_string())
        .unwrap_or_else(|| req.uri().path().to_string());
    let upstream_path = pq
        .strip_prefix("/api")
        .map(|rest| format!("/v1{rest}"))
        .ok_or_else(|| ApiError::bad_request("invalid api path"))?;
    let (parts, body) = req.into_parts();
    let bytes = to_bytes(body, MAX_BODY_BYTES)
        .await
        .map_err(|_| ApiError::bad_request("body too large"))?;
    app.upstream
        .forward(method, &upstream_path, &parts.headers, bytes.to_vec())
        .await
        .map_err(ApiError::unreachable)
}

fn current_session(app: &App, headers: &HeaderMap) -> Result<Option<Device>, ApiError> {
    let Some(token) = cookie(headers, SESSION_COOKIE).or_else(|| bearer_token(headers)) else {
        return Ok(None);
    };
    Ok(app
        .store
        .lock()
        .unwrap()
        .session_device(token, app.settings.session_secs)?)
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

fn require_session(app: &App, headers: &HeaderMap) -> Result<Device, ApiError> {
    current_session(app, headers)?.ok_or_else(|| ApiError::unauthorized("login required"))
}

fn known_device(app: &App, headers: &HeaderMap) -> Result<Option<Device>, ApiError> {
    let Some(token) = cookie(headers, DEVICE_COOKIE) else {
        return Ok(None);
    };
    Ok(app.store.lock().unwrap().device_by_token(token)?)
}

fn pairing_cookie_id(headers: &HeaderMap) -> Result<Uuid, ApiError> {
    cookie(headers, PAIRING_COOKIE)
        .and_then(|v| v.parse::<Uuid>().ok())
        .ok_or_else(|| ApiError::unauthorized("no pairing session"))
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    for value in headers.get_all(header::COOKIE) {
        let Ok(raw) = value.to_str() else { continue };
        for part in raw.split(';') {
            let trimmed = part.trim();
            if let Some((k, v)) = trimmed.split_once('=')
                && k == name
            {
                return Some(v);
            }
        }
    }
    None
}

fn cookie_header(name: &str, value: &str, max_age: u64, secure: bool) -> HeaderValue {
    let secure_part = if secure { "; Secure" } else { "" };
    let text =
        format!("{name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure_part}");
    HeaderValue::from_str(&text).expect("valid cookie header")
}

fn auth_cookies_response(app: &App, device_token: &str, session_token: &str) -> Response {
    auth_cookies_response_with_body(app, device_token, session_token, json!({}))
}

fn auth_cookies_response_with_body(
    app: &App,
    device_token: &str,
    session_token: &str,
    body: Value,
) -> Response {
    let secure = app.secure_cookies();
    let mut resp = Json(body).into_response();
    let headers = resp.headers_mut();
    headers.append(
        header::SET_COOKIE,
        cookie_header(DEVICE_COOKIE, device_token, 60 * 60 * 24 * 365 * 5, secure),
    );
    headers.append(
        header::SET_COOKIE,
        cookie_header(
            SESSION_COOKIE,
            session_token,
            app.settings.session_secs,
            secure,
        ),
    );
    headers.append(
        header::SET_COOKIE,
        cookie_header(PAIRING_COOKIE, "", 0, secure),
    );
    resp
}

struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }

    fn unauthorized(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: msg.into(),
        }
    }

    fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            message: msg.into(),
        }
    }

    fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: msg.into(),
        }
    }

    fn unreachable(err: anyhow::Error) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            message: err.to_string(),
        }
    }

    fn internal(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: msg.into(),
        }
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        Self::internal(err.to_string())
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(err: serde_json::Error) -> Self {
        Self::internal(err.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, self.message).into_response()
    }
}
