pub mod api;
pub mod app;
pub mod assets;
pub mod settings;
pub mod store;
pub mod upstream;

use std::net::SocketAddr;
use std::sync::Arc;

use anyhow::Result;
use tokio::net::TcpListener;

use crate::app::App;

pub async fn serve(app: Arc<App>) -> Result<()> {
    let listener = TcpListener::bind(&app.settings.listen).await?;
    eprintln!("hop-web listening on {}", listener.local_addr()?);
    let router = api::router(app).fallback(assets::serve);
    axum::serve(listener, router).await?;
    Ok(())
}

pub async fn spawn_test_web(app: Arc<App>) -> Result<SocketAddr> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let router = api::router(app).fallback(assets::serve);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(addr)
}
