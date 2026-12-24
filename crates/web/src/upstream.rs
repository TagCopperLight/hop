use anyhow::Result;
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::TryStreamExt;
use hop_api::keys::{HEADER_SIGNATURE, HEADER_TIMESTAMP, HEADER_VIEW, PrivateKey, sign_request};
use jiff::Timestamp;

use crate::cache;

const PING: &[u8] = b"event: ping\ndata: {}\n\n";

#[derive(Clone)]
pub struct Upstream {
    base_url: String,
    view: String,
    key: PrivateKey,
    client: reqwest::Client,
}

impl Upstream {
    pub fn new(base_url: String, view: String, key: PrivateKey) -> Result<Self> {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = reqwest::Client::builder().build()?;
        Ok(Self {
            base_url,
            view,
            key,
            client,
        })
    }

    pub async fn forward(
        &self,
        method: Method,
        path_and_query: &str,
        request: &HeaderMap,
        body: Vec<u8>,
    ) -> Result<Response> {
        let ts = Timestamp::now().as_second();
        let sig = sign_request(&self.key, ts, method.as_str(), path_and_query, &body)?;
        let url = format!("{}{}", self.base_url, path_and_query);
        let req_method = reqwest::Method::from_bytes(method.as_str().as_bytes())?;
        let mut req = self
            .client
            .request(req_method, &url)
            .header(HEADER_VIEW, &self.view)
            .header(HEADER_TIMESTAMP, ts.to_string())
            .header(HEADER_SIGNATURE, sig);
        if !body.is_empty() {
            req = req
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(body);
        }
        let resp = req.send().await?;
        let status = StatusCode::from_u16(resp.status().as_u16())?;
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .cloned()
            .unwrap_or(HeaderValue::from_static("application/octet-stream"));
        let bytes = resp.bytes().await?;
        if method == Method::GET && status == StatusCode::OK {
            return Ok(cache::respond(
                request,
                bytes.to_vec(),
                content_type,
                cache::REVALIDATE_PRIVATELY,
            ));
        }
        Ok((status, [(header::CONTENT_TYPE, content_type)], bytes).into_response())
    }

    pub async fn forward_sse(&self) -> Result<Response> {
        let path = "/v1/events";
        let ts = Timestamp::now().as_second();
        let sig = sign_request(&self.key, ts, "GET", path, &[])?;
        let url = format!("{}{}", self.base_url, path);
        let resp = self
            .client
            .get(&url)
            .header(HEADER_VIEW, &self.view)
            .header(HEADER_TIMESTAMP, ts.to_string())
            .header(HEADER_SIGNATURE, sig)
            .send()
            .await?;
        let status = StatusCode::from_u16(resp.status().as_u16())?;
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream"),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        let stream = resp.bytes_stream().map_ok(with_ping);
        Ok((status, headers, Body::from_stream(stream)).into_response())
    }
}

fn with_ping(chunk: Bytes) -> Bytes {
    if chunk.ends_with(b"\n\n") {
        [&chunk, PING].concat().into()
    } else {
        chunk
    }
}
