use std::collections::BTreeMap;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use hop_api::MirroredItem;
use jiff::Timestamp;
use serde::Deserialize;
use uuid::Uuid;

use crate::config::GitHubMirrorConfig;
use crate::http::AppState;

#[derive(Debug, Deserialize)]
struct GitHubIssue {
    number: u64,
    title: String,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    updated_at: String,
    #[serde(default)]
    pull_request: Option<serde_json::Value>,
    #[serde(default)]
    repository: Option<GitHubRepoRef>,
    #[serde(default)]
    repository_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubRepoRef {
    full_name: String,
}

pub fn spawn_github_poller(cfg: GitHubMirrorConfig, token: Option<String>, state: AppState) {
    let interval = Duration::from_secs(cfg.interval_secs.max(30));
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(interval);
        loop {
            ticker.tick().await;
            if let Err(err) = sync_github_once(&cfg, token.as_deref(), &state).await {
                eprintln!("github mirror sync failed: {err:#}");
            }
        }
    });
}

pub async fn sync_github_once(
    cfg: &GitHubMirrorConfig,
    token: Option<&str>,
    state: &AppState,
) -> Result<usize> {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let client = reqwest::Client::builder()
        .user_agent("hop-server")
        .build()?;
    let api_base = cfg.api_base.trim_end_matches('/');
    let synced_at = Timestamp::now().to_string();

    let mut by_id: BTreeMap<String, MirroredItem> = BTreeMap::new();

    if cfg.user_issues {
        let url = format!("{api_base}/issues?filter=all&state=open&per_page=100");
        let issues = fetch_issues(&client, &url, token).await?;
        for issue in issues {
            if issue.pull_request.is_some() {
                continue;
            }
            let repo = extract_repo(&issue).unwrap_or_else(|| "github".into());
            let id = format!("github:{repo}#{}", issue.number);
            let body = issue.body.filter(|b| !b.trim().is_empty());
            by_id.insert(
                id.clone(),
                MirroredItem {
                    id,
                    source: "github".into(),
                    repo,
                    number: issue.number,
                    title: issue.title,
                    body,
                    url: issue.html_url,
                    project_path: cfg.user_project.clone(),
                    due: None,
                    wait_until: None,
                    icebox: false,
                    depends_on: Vec::new(),
                    blocked_by: Vec::new(),
                    ready: true,
                    updated_at: issue.updated_at,
                    synced_at: synced_at.clone(),
                },
            );
        }
    }

    for rule in &cfg.repos {
        let url = format!(
            "{api_base}/repos/{}/issues?state=open&per_page=100",
            rule.repo
        );
        let issues = fetch_issues(&client, &url, token).await?;
        for issue in issues {
            if issue.pull_request.is_some() {
                continue;
            }
            let id = format!("github:{}#{}", rule.repo, issue.number);
            let body = issue.body.filter(|b| !b.trim().is_empty());
            by_id.insert(
                id.clone(),
                MirroredItem {
                    id,
                    source: "github".into(),
                    repo: rule.repo.clone(),
                    number: issue.number,
                    title: issue.title,
                    body,
                    url: issue.html_url,
                    project_path: rule.project.clone(),
                    due: None,
                    wait_until: None,
                    icebox: false,
                    depends_on: Vec::new(),
                    blocked_by: Vec::new(),
                    ready: true,
                    updated_at: issue.updated_at,
                    synced_at: synced_at.clone(),
                },
            );
        }
    }

    let items: Vec<MirroredItem> = by_id.into_values().collect();
    let count = items.len();
    let changed = {
        let store = state.store.lock().unwrap();
        store
            .replace_mirrors("github", &items)
            .map_err(|e| anyhow::anyhow!("{e}"))?
    };
    if changed {
        state.emit("mirrors.synced", Uuid::nil());
    }
    Ok(count)
}

async fn fetch_issues(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
) -> Result<Vec<GitHubIssue>> {
    let mut req = client
        .get(url)
        .header("accept", "application/vnd.github+json");
    if let Some(t) = token {
        req = req.header("authorization", format!("Bearer {t}"));
    }
    let resp = req
        .send()
        .await
        .with_context(|| format!("requesting {url}"))?;
    let status = resp.status();
    let text = resp.text().await?;
    if !status.is_success() {
        bail!("github {url} returned {status}: {text}");
    }
    serde_json::from_str(&text).with_context(|| format!("decoding github response from {url}"))
}

fn extract_repo(issue: &GitHubIssue) -> Option<String> {
    if let Some(repo) = &issue.repository {
        return Some(repo.full_name.clone());
    }
    if let Some(url) = &issue.repository_url
        && let Some((_, tail)) = url.split_once("/repos/")
    {
        return Some(tail.to_string());
    }
    None
}
