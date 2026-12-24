use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use sha2::{Digest, Sha256};

pub const REVALIDATE: HeaderValue = HeaderValue::from_static("no-cache");
pub const REVALIDATE_PRIVATELY: HeaderValue = HeaderValue::from_static("private, no-cache");
pub const FOREVER: HeaderValue = HeaderValue::from_static("public, max-age=31536000, immutable");

pub fn respond(
    request: &HeaderMap,
    body: Vec<u8>,
    content_type: HeaderValue,
    policy: HeaderValue,
) -> Response {
    let tag = tag(&body);
    let known = request
        .get(header::IF_NONE_MATCH)
        .is_some_and(|value| value == tag);
    let headers = [(header::ETAG, tag), (header::CACHE_CONTROL, policy)];
    if known {
        return (StatusCode::NOT_MODIFIED, headers).into_response();
    }
    (headers, [(header::CONTENT_TYPE, content_type)], body).into_response()
}

fn tag(body: &[u8]) -> HeaderValue {
    let digest = Sha256::digest(body);
    let short = u128::from_be_bytes(digest[..16].try_into().expect("a digest has 32 bytes"));
    HeaderValue::from_str(&format!("W/\"{short:032x}\"")).expect("hexadecimal is a valid header")
}
