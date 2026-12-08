use std::path::PathBuf;

use anyhow::Result;
use hop_server::config::ServerConfig;

#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let config_path = match args.next().as_deref() {
        Some("--config") => PathBuf::from(args.next().unwrap_or_else(|| "server.toml".into())),
        Some(path) => PathBuf::from(path),
        None => PathBuf::from("server.toml"),
    };
    let cfg = ServerConfig::load(&config_path)?;
    hop_server::serve(cfg).await
}
