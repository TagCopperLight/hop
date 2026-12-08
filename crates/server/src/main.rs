use std::path::PathBuf;

use anyhow::{Result, bail};
use hop_server::config::ServerConfig;

#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let first = args.next();
    if first.as_deref() == Some("health") {
        let config_path =
            PathBuf::from(args.next().unwrap_or_else(|| "/etc/hop/server.toml".into()));
        let cfg = ServerConfig::load(&config_path)?;
        let url = format!("http://{}/health", cfg.listen);
        let resp = ureq::get(&url).call()?;
        if !resp.status().is_success() {
            bail!("unhealthy status {}", resp.status());
        }
        return Ok(());
    }
    let config_path = match first.as_deref() {
        Some("--config") => PathBuf::from(args.next().unwrap_or_else(|| "server.toml".into())),
        Some(path) => PathBuf::from(path),
        None => PathBuf::from("server.toml"),
    };
    let cfg = ServerConfig::load(&config_path)?;
    hop_server::serve(cfg).await
}
