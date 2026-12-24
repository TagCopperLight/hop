use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use axum::routing::get;
use axum::{Json, Router};
use hop_api::keys::generate_key;
use hop_api::{CreateTask, MirroredItem, UpdateMirror, ViewKind};
use hop_server::config::{AuthorizedView, GitHubMirrorConfig, GitHubRepoRule};
use hop_server::db::Store;
use hop_server::http::AppState;
use hop_server::mirrors::sync_github_once;
use hop_server::notify::{build_digest, build_due_alerts, sign_psst_frame};
use jiff::civil::Date;
use serde_json::{Value, json};
use ssh_key::SshSig;
use tokio::net::TcpListener;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_mirror_sync_and_removal() {
    let repo_issues: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(vec![
        json!({
            "number": 12,
            "title": "Fix wildcard TLS",
            "body": "Renew the wildcard cert\n\n- check Caddy\n- check CoreDNS",
            "html_url": "https://github.com/owner/repo/issues/12",
            "updated_at": "2026-12-08T10:00:00Z"
        }),
        json!({
            "number": 13,
            "title": "Pull request should be ignored",
            "html_url": "https://github.com/owner/repo/pull/13",
            "updated_at": "2026-12-08T10:00:00Z",
            "pull_request": { "url": "https://api.github.com/repos/owner/repo/pulls/13" }
        }),
    ]));
    let user_issues: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(vec![json!({
        "number": 5,
        "title": "Assigned upstream bug",
        "html_url": "https://github.com/other/lib/issues/5",
        "updated_at": "2026-12-08T11:00:00Z",
        "repository": { "full_name": "other/lib" }
    })]));

    let repo_state = repo_issues.clone();
    let user_state = user_issues.clone();
    let mock = Router::new()
        .route(
            "/repos/owner/repo/issues",
            get(move || {
                let items = repo_state.lock().unwrap().clone();
                async move { Json(items) }
            }),
        )
        .route(
            "/issues",
            get(move || {
                let items = user_state.lock().unwrap().clone();
                async move { Json(items) }
            }),
        );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock).await;
    });

    let store = Store::open_in_memory().unwrap();
    let state = AppState::new(store, BTreeMap::<String, AuthorizedView>::new());
    let cfg = GitHubMirrorConfig {
        token: None,
        token_env: None,
        token_file: None,
        api_base: format!("http://{addr}"),
        interval_secs: 300,
        user_issues: true,
        user_project: Some("github".into()),
        repos: vec![GitHubRepoRule {
            repo: "owner/repo".into(),
            project: Some("dev/repo".into()),
        }],
    };

    let today: Date = "2026-12-08".parse().unwrap();
    let mut events = state.events.subscribe();
    let count = sync_github_once(&cfg, Some("test-token"), &state)
        .await
        .unwrap();
    assert_eq!(count, 2);
    assert_eq!(events.try_recv().unwrap().kind, "mirrors.synced");
    sync_github_once(&cfg, Some("test-token"), &state)
        .await
        .unwrap();
    assert!(events.try_recv().is_err());

    let all: Vec<MirroredItem> = state
        .store
        .lock()
        .unwrap()
        .list_mirrors(None, true, today)
        .unwrap();
    assert_eq!(all.len(), 2);
    let dev_only = state
        .store
        .lock()
        .unwrap()
        .list_mirrors(Some("dev"), true, today)
        .unwrap();
    assert_eq!(dev_only.len(), 1);
    assert_eq!(dev_only[0].number, 12);
    assert_eq!(dev_only[0].project_path.as_deref(), Some("dev/repo"));
    assert!(dev_only[0].body.as_deref().unwrap().contains("check Caddy"));
    assert!(dev_only[0].ready);

    let mirror_id = dev_only[0].id.clone();
    let blocker = state
        .store
        .lock()
        .unwrap()
        .create_task(
            CreateTask {
                title: "Prerequisite".into(),
                ..Default::default()
            },
            today,
        )
        .unwrap();
    state
        .store
        .lock()
        .unwrap()
        .add_mirror_dependency(&mirror_id, blocker.id)
        .unwrap();
    let blocked = state
        .store
        .lock()
        .unwrap()
        .list_mirrors(Some("dev"), true, today)
        .unwrap();
    assert!(!blocked[0].ready);
    assert_eq!(blocked[0].blocked_by, vec![blocker.id]);

    state
        .store
        .lock()
        .unwrap()
        .complete_task(blocker.id, today)
        .unwrap();
    let unblocked = state
        .store
        .lock()
        .unwrap()
        .list_mirrors(Some("dev"), true, today)
        .unwrap();
    assert!(unblocked[0].ready);
    assert!(unblocked[0].blocked_by.is_empty());

    let iced = state
        .store
        .lock()
        .unwrap()
        .update_mirror(
            UpdateMirror {
                id: mirror_id.clone(),
                icebox: Some(true),
                ..Default::default()
            },
            today,
        )
        .unwrap();
    assert!(iced.icebox);
    assert!(!iced.ready);

    repo_issues.lock().unwrap().clear();
    let count = sync_github_once(&cfg, Some("test-token"), &state)
        .await
        .unwrap();
    assert_eq!(count, 1);
    let dev_after = state
        .store
        .lock()
        .unwrap()
        .list_mirrors(Some("dev"), true, today)
        .unwrap();
    assert!(dev_after.is_empty());
}

#[test]
fn psst_digest_alerts_signing_and_dedup() {
    let dir = tempfile::tempdir().unwrap();
    let key = generate_key(&dir.path().join("server.key")).unwrap();
    let store = Store::open_in_memory().unwrap();
    let today: Date = "2026-12-08".parse().unwrap();

    store
        .create_task(
            CreateTask {
                title: "Overdue bill".into(),
                due: Some("2026-12-05".into()),
                ..Default::default()
            },
            today,
        )
        .unwrap();
    store
        .create_task(
            CreateTask {
                title: "Submit report".into(),
                due: Some("2026-12-08".into()),
                ..Default::default()
            },
            today,
        )
        .unwrap();

    let tasks = store.list_tasks(ViewKind::Due, None, true, today).unwrap();
    let digest = build_digest(&tasks, today).expect("digest should exist");
    assert_eq!(digest.level, "warn");
    assert!(digest.summary.contains("1 overdue"));
    assert!(digest.summary.contains("1 due today"));

    let alerts = build_due_alerts(&tasks, today);
    assert_eq!(alerts.len(), 2);

    let frame_json = sign_psst_frame("hop", &key, &digest).unwrap();
    let frame: Value = serde_json::from_str(&frame_json).unwrap();
    assert_eq!(frame["type"], "message");
    assert_eq!(frame["signer"], "hop");
    let payload = frame["payload"].as_str().unwrap();
    let sig: SshSig = frame["sig"].as_str().unwrap().parse().unwrap();
    key.public_key()
        .verify("psst-message", payload.as_bytes(), &sig)
        .unwrap();

    assert!(!store.was_notified(&digest.dedup_key).unwrap());
    store.mark_notified(&digest.dedup_key).unwrap();
    assert!(store.was_notified(&digest.dedup_key).unwrap());
}
