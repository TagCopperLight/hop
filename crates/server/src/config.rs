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
    #[serde(default)]
    pub mirrors: MirrorsConfig,
    #[serde(default)]
    pub psst: Option<PsstConfig>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ViewEntry {
    pub key: String,
    #[serde(default)]
    pub acts: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MirrorsConfig {
    #[serde(default)]
    pub github: Option<GitHubMirrorConfig>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubMirrorConfig {
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub token_env: Option<String>,
    #[serde(default = "default_github_api")]
    pub api_base: String,
    #[serde(default = "default_mirror_interval")]
    pub interval_secs: u64,
    #[serde(default)]
    pub user_issues: bool,
    #[serde(default)]
    pub user_project: Option<String>,
    #[serde(default)]
    pub repos: Vec<GitHubRepoRule>,
}

impl GitHubMirrorConfig {
    pub fn resolved_token(&self) -> Option<String> {
        if let Some(t) = &self.token
            && !t.trim().is_empty()
        {
            return Some(t.trim().to_string());
        }
        if let Some(var) = &self.token_env
            && let Ok(val) = std::env::var(var)
            && !val.trim().is_empty()
        {
            return Some(val.trim().to_string());
        }
        None
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubRepoRule {
    pub repo: String,
    #[serde(default)]
    pub project: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PsstConfig {
    pub server: String,
    #[serde(default = "default_psst_source")]
    pub source: String,
    #[serde(default = "default_digest_hour")]
    pub digest_hour_utc: i8,
    #[serde(default = "default_notify_interval")]
    pub check_interval_secs: u64,
}

fn default_github_api() -> String {
    "https://api.github.com".into()
}

fn default_mirror_interval() -> u64 {
    300
}

fn default_psst_source() -> String {
    "hop".into()
}

fn default_digest_hour() -> i8 {
    7
}

fn default_notify_interval() -> u64 {
    900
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
