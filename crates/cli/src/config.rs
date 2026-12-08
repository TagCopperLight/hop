use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct CliConfig {
    pub server: String,
    pub name: String,
    pub key: PathBuf,
}

impl CliConfig {
    pub fn default_path() -> Result<PathBuf> {
        if let Ok(path) = std::env::var("HOP_CONFIG")
            && !path.is_empty()
        {
            return Ok(PathBuf::from(path));
        }
        let home = std::env::var("HOME").map_err(|_| anyhow!("HOME is not set"))?;
        Ok(PathBuf::from(home).join(".config/hop/cli.toml"))
    }

    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading CLI config {}", path.display()))?;
        let mut cfg: Self = toml::from_str(&text)
            .with_context(|| format!("parsing CLI config {}", path.display()))?;
        if cfg.key.is_relative()
            && let Some(parent) = path.parent()
        {
            cfg.key = parent.join(&cfg.key);
        }
        cfg.server = cfg.server.trim_end_matches('/').to_string();
        Ok(cfg)
    }
}
