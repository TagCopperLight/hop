use axum::{
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use rust_embed::RustEmbed;

use crate::cache;

#[derive(RustEmbed)]
#[folder = "ui/dist/"]
struct Assets;

const HASHED: &str = "assets/";
const POLICY: &str = "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'";

pub async fn serve(uri: Uri, request: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    let hashed = path.starts_with(HASHED);
    let file = match Assets::get(path) {
        Some(file) => file,
        None if hashed => return StatusCode::NOT_FOUND.into_response(),
        None => Assets::get("index.html").expect("the app ships an index.html"),
    };
    let mime = HeaderValue::from_str(file.metadata.mimetype())
        .unwrap_or(HeaderValue::from_static("application/octet-stream"));
    let policy = if hashed {
        cache::FOREVER
    } else {
        cache::REVALIDATE
    };
    let mut response = cache::respond(&request, file.data.into_owned(), mime, policy);
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(POLICY),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}
