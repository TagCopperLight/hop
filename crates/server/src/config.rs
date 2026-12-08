use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use hop_api::keys::{PublicKey, parse_public_key};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct ServerConfig {
    pub listen: String,
    pub data_dir: PathBuf,
    #[serde(default)]
    pub views: BTreeMap<String, ViewEntry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ViewEntry {
    pub key: String,
    #[serde(default)]
    pub acts: bool,
}

#[derive(Debug, Clone)]
pub struct AuthorizedView {
    pub key: PublicKey,
    pub acts: bool,
}

impl ServerConfig {
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading config {}", path.display()))?;
        let mut cfg: Self =
            toml::from_str(&text).with_context(|| format!("parsing config {}", path.display()))?;
        if cfg.data_dir.is_relative()
            && let Some(parent) = path.parent()
        {
            cfg.data_dir = parent.join(&cfg.data_dir);
        }
        Ok(cfg)
    }

    pub fn authorized_views(&self) -> Result<BTreeMap<String, AuthorizedView>> {
        let mut out = BTreeMap::new();
        for (name, entry) in &self.views {
            let key = parse_public_key(&entry.key)
                .with_context(|| format!("parsing public key for view {name:?}"))?;
            out.insert(
                name.clone(),
                AuthorizedView {
                    key,
                    acts: entry.acts,
                },
            );
        }
        Ok(out)
    }
}
