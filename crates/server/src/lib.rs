pub mod config;
pub mod db;
pub mod http;
pub mod mirrors;
pub mod notify;

use std::net::SocketAddr;

use anyhow::Result;
use hop_api::keys::own_key;
use tokio::net::TcpListener;

use crate::config::ServerConfig;
use crate::db::Store;
use crate::http::{AppState, router};

pub async fn serve(cfg: ServerConfig) -> Result<()> {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let views = cfg.authorized_views()?;
    std::fs::create_dir_all(&cfg.data_dir)?;
    let key = own_key(&cfg.data_dir.join("server.key"))?;
    eprintln!("hop-server public key: {}", key.public_key().to_openssh()?);
    let db_path = cfg.data_dir.join("hop.db");
    let store = Store::open(&db_path)?;
    let state = AppState::new(store, views);
    if let Some(gh) = cfg.mirrors.github.clone() {
        let token = gh.resolve_token()?;
        mirrors::spawn_github_poller(gh, token, state.clone());
    }
    if let Some(psst) = cfg.psst.clone() {
        notify::spawn_psst_notifier(psst, key, state.clone());
    }
    let listener = TcpListener::bind(&cfg.listen).await?;
    eprintln!("hop-server listening on {}", listener.local_addr()?);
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
