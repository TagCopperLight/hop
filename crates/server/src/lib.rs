pub mod config;
pub mod db;
pub mod http;

use std::net::SocketAddr;

use anyhow::Result;
use tokio::net::TcpListener;

use crate::config::ServerConfig;
use crate::db::Store;
use crate::http::{AppState, router};

pub async fn serve(cfg: ServerConfig) -> Result<()> {
    let views = cfg.authorized_views()?;
    let db_path = cfg.data_dir.join("hop.db");
    let store = Store::open(&db_path)?;
    let state = AppState::new(store, views);
    let listener = TcpListener::bind(&cfg.listen).await?;
    axum::serve(listener, router(state)).await?;
    Ok(())
}

pub async fn spawn_test_server(state: AppState) -> Result<SocketAddr> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, router(state)).await;
    });
    Ok(addr)
}
