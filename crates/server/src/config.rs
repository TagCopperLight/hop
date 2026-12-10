use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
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
    #[serde(default)]
    pub token_file: Option<PathBuf>,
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
    pub fn resolve_token(&self) -> Result<Option<String>> {
        if let Some(t) = non_empty(self.token.as_deref()) {
            return Ok(Some(t));
        }
        if let Some(var) = &self.token_env
            && let Some(t) = non_empty(std::env::var(var).ok().as_deref())
        {
            return Ok(Some(t));
        }
        let Some(path) = &self.token_file else {
            return Ok(None);
        };
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading GitHub token file {}", path.display()))?;
        match non_empty(Some(&text)) {
            Some(t) => Ok(Some(t)),
            None => bail!("GitHub token file {} is empty", path.display()),
        }
    }
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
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

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn github(token: Option<&str>, token_file: Option<&Path>) -> GitHubMirrorConfig {
        GitHubMirrorConfig {
            token: token.map(str::to_string),
            token_env: Some("HOP_TEST_TOKEN_THAT_IS_NEVER_SET".into()),
            token_file: token_file.map(Path::to_path_buf),
            api_base: default_github_api(),
            interval_secs: default_mirror_interval(),
            user_issues: false,
            user_project: None,
            repos: Vec::new(),
        }
    }

    fn token_file(content: &str) -> tempfile::NamedTempFile {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(content.as_bytes()).unwrap();
        file
    }

    #[test]
    fn token_file_drops_trailing_newline() {
        let file = token_file("ghp_secret\n");
        let cfg = github(None, Some(file.path()));
        assert_eq!(cfg.resolve_token().unwrap().as_deref(), Some("ghp_secret"));
    }

    #[test]
    fn inline_token_wins_over_token_file() {
        let cfg = github(Some("inline"), Some(Path::new("/nonexistent/hop-token")));
        assert_eq!(cfg.resolve_token().unwrap().as_deref(), Some("inline"));
    }

    #[test]
    fn missing_token_file_is_an_error() {
        let cfg = github(None, Some(Path::new("/nonexistent/hop-token")));
        assert!(cfg.resolve_token().is_err());
    }

    #[test]
    fn empty_token_file_is_an_error() {
        let file = token_file("\n");
        let cfg = github(None, Some(file.path()));
        assert!(cfg.resolve_token().is_err());
    }

    #[test]
    fn no_token_source_means_no_token() {
        assert_eq!(github(None, None).resolve_token().unwrap(), None);
    }

    #[test]
    fn token_file_parses_from_toml() {
        let cfg: GitHubMirrorConfig =
            toml::from_str("token_file = \"/run/secrets/github_token\"").unwrap();
        assert_eq!(
            cfg.token_file.as_deref(),
            Some(Path::new("/run/secrets/github_token"))
        );
    }
}
