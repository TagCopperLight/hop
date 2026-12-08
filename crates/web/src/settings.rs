use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct WebSettings {
    pub listen: String,
    pub data_dir: PathBuf,
    pub origin: String,
    pub server: String,
    #[serde(default = "default_name")]
    pub name: String,
    #[serde(default = "default_session_secs")]
    pub session_secs: u64,
}

fn default_name() -> String {
    "web".into()
}

fn default_session_secs() -> u64 {
    60 * 60 * 24 * 30
}

impl WebSettings {
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading settings {}", path.display()))?;
        let mut cfg: Self = toml::from_str(&text)
            .with_context(|| format!("parsing settings {}", path.display()))?;
        if cfg.data_dir.is_relative()
            && let Some(parent) = path.parent()
        {
            cfg.data_dir = parent.join(&cfg.data_dir);
        }
        cfg.server = cfg.server.trim_end_matches('/').to_string();
        cfg.origin = cfg.origin.trim_end_matches('/').to_string();
        Ok(cfg)
    }
}
