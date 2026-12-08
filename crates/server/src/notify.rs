use std::time::Duration;

use anyhow::{Context, Result, bail};
use futures_util::{SinkExt, StreamExt};
use hop_api::keys::PrivateKey;
use hop_api::{Task, TaskStatus, ViewKind};
use jiff::civil::Date;
use jiff::{Timestamp, tz::Offset};
use serde::Serialize;
use ssh_key::HashAlg;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use uuid::Uuid;

use crate::config::PsstConfig;
use crate::http::AppState;

const PSST_NAMESPACE: &str = "psst-message";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingAlert {
    pub dedup_key: String,
    pub topic_key: String,
    pub level: &'static str,
    pub summary: String,
}

#[derive(Serialize)]
struct PsstMessage<'a> {
    id: Uuid,
    time: Timestamp,
    level: &'a str,
    key: &'a str,
    summary: &'a str,
}

#[derive(Serialize)]
struct PsstSourceFrame<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    signer: &'a str,
    payload: String,
    sig: String,
}

pub fn build_digest(tasks: &[Task], today: Date) -> Option<PendingAlert> {
    let today_str = today.to_string();
    let mut overdue = Vec::new();
    let mut due_today = Vec::new();
    for task in tasks {
        if task.status != TaskStatus::Open {
            continue;
        }
        let Some(due) = task.due.as_deref() else {
            continue;
        };
        if due < today_str.as_str() {
            overdue.push(task.title.as_str());
        } else if due == today_str.as_str() {
            due_today.push(task.title.as_str());
        }
    }
    if overdue.is_empty() && due_today.is_empty() {
        return None;
    }
    let level = if !overdue.is_empty() { "warn" } else { "info" };
    let mut parts = Vec::new();
    if !overdue.is_empty() {
        parts.push(format!("{} overdue", overdue.len()));
    }
    if !due_today.is_empty() {
        parts.push(format!("{} due today", due_today.len()));
    }
    let summary = format!("Daily digest: {}", parts.join(", "));
    Some(PendingAlert {
        dedup_key: format!("digest:{today_str}"),
        topic_key: "digest".into(),
        level,
        summary,
    })
}

pub fn build_due_alerts(tasks: &[Task], today: Date) -> Vec<PendingAlert> {
    let today_str = today.to_string();
    let mut out = Vec::new();
    for task in tasks {
        if task.status != TaskStatus::Open {
            continue;
        }
        let Some(due) = task.due.as_deref() else {
            continue;
        };
        if due == today_str.as_str() {
            out.push(PendingAlert {
                dedup_key: format!("due:{}:{today_str}", task.id),
                topic_key: format!("due-{}", task.id),
                level: "info",
                summary: format!("Due today: {}", task.title),
            });
        } else if due < today_str.as_str() {
            out.push(PendingAlert {
                dedup_key: format!("overdue:{}:{today_str}", task.id),
                topic_key: format!("due-{}", task.id),
                level: "warn",
                summary: format!("Overdue ({due}): {}", task.title),
            });
        }
    }
    out
}

pub fn sign_psst_frame(source: &str, key: &PrivateKey, alert: &PendingAlert) -> Result<String> {
    let msg = PsstMessage {
        id: Uuid::now_v7(),
        time: Timestamp::now(),
        level: alert.level,
        key: &alert.topic_key,
        summary: &alert.summary,
    };
    let payload = serde_json::to_string(&msg)?;
    let sig = key.sign(PSST_NAMESPACE, HashAlg::Sha512, payload.as_bytes())?;
    let frame = PsstSourceFrame {
        kind: "message",
        signer: source,
        payload,
        sig: sig.to_string(),
    };
    Ok(serde_json::to_string(&frame)?)
}

pub async fn send_psst_alert(
    server_url: &str,
    source: &str,
    key: &PrivateKey,
    alert: &PendingAlert,
) -> Result<()> {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let frame = sign_psst_frame(source, key, alert)?;
    let (mut ws, _) = connect_async(server_url)
        .await
        .with_context(|| format!("connecting to psst at {server_url}"))?;
    ws.send(WsMessage::Text(frame.into())).await?;
    if let Some(reply) = ws.next().await {
        let msg = reply?;
        if let WsMessage::Text(text) = msg
            && text.contains("\"refused\"")
        {
            bail!("psst refused message: {text}");
        }
    }
    let _ = ws.close(None).await;
    Ok(())
}

pub fn spawn_psst_notifier(cfg: PsstConfig, key: PrivateKey, state: AppState) {
    let interval = Duration::from_secs(cfg.check_interval_secs.max(60));
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(interval);
        loop {
            ticker.tick().await;
            if let Err(err) = check_and_notify(&cfg, &key, &state).await {
                eprintln!("psst notification check failed: {err:#}");
            }
        }
    });
}

async fn check_and_notify(cfg: &PsstConfig, key: &PrivateKey, state: &AppState) -> Result<()> {
    let dt = Offset::UTC.to_datetime(Timestamp::now());
    let today = dt.date();
    let tasks = {
        let store = state.store.lock().unwrap();
        store
            .list_tasks(ViewKind::Due, None, true, today)
            .map_err(|e| anyhow::anyhow!("{e}"))?
    };

    let mut alerts = Vec::new();
    if dt.hour() >= cfg.digest_hour_utc
        && let Some(digest) = build_digest(&tasks, today)
    {
        alerts.push(digest);
    }
    alerts.extend(build_due_alerts(&tasks, today));

    for alert in alerts {
        let already_sent = {
            let store = state.store.lock().unwrap();
            store
                .was_notified(&alert.dedup_key)
                .map_err(|e| anyhow::anyhow!("{e}"))?
        };
        if already_sent {
            continue;
        }
        send_psst_alert(&cfg.server, &cfg.source, key, &alert).await?;
        let store = state.store.lock().unwrap();
        store
            .mark_notified(&alert.dedup_key)
            .map_err(|e| anyhow::anyhow!("{e}"))?;
    }
    Ok(())
}
