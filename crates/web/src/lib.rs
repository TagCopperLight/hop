pub mod api;
pub mod app;
pub mod assets;
pub mod cache;
pub mod settings;
pub mod store;
pub mod upstream;

use std::net::SocketAddr;
use std::sync::Arc;

use anyhow::Result;
use axum::Router;
use tokio::net::TcpListener;
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};

use crate::app::App;

pub fn router(app: Arc<App>) -> Router {
    let predicate = DefaultPredicate::new().and(NotForContentType::new("font/"));
    api::router(app)
        .fallback(assets::serve)
        .layer(CompressionLayer::new().compress_when(predicate))
}

pub async fn serve(app: Arc<App>) -> Result<()> {
    let listener = TcpListener::bind(&app.settings.listen).await?;
    eprintln!("hop-web listening on {}", listener.local_addr()?);
    axum::serve(listener, router(app)).await?;
    Ok(())
}

pub async fn spawn_test_web(app: Arc<App>) -> Result<SocketAddr> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, router(app)).await;
    });
    Ok(addr)
}
