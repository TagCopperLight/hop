use std::collections::BTreeMap;

use hop_api::keys::{
    HEADER_SIGNATURE, HEADER_TIMESTAMP, HEADER_VIEW, PrivateKey, generate_key, sign_request,
};
use hop_api::{
    AddDependency, CompleteTaskResponse, CreateTask, HealthResponse, Project, Recurrence, Task,
    TaskStatus, UpdateTask,
};
use hop_server::config::AuthorizedView;
use hop_server::db::Store;
use hop_server::http::AppState;
use hop_server::spawn_test_server;
use serde::Serialize;
use uuid::Uuid;

struct TestClient {
    base: String,
    view: String,
    key: PrivateKey,
    agent: ureq::Agent,
}

impl TestClient {
    fn new(base: String, view: &str, key: PrivateKey) -> Self {
        Self {
            base,
            view: view.to_string(),
            key,
            agent: ureq::Agent::config_builder()
                .http_status_as_error(false)
                .build()
                .into(),
        }
    }

    fn send<B: Serialize>(&self, method: &str, path: &str, body: Option<&B>) -> (u16, String) {
        let bytes = match body {
            Some(b) => serde_json::to_vec(b).unwrap(),
            None => Vec::new(),
        };
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let sig = sign_request(&self.key, ts, method, path, &bytes).unwrap();
        let url = format!("{}{}", self.base, path);
        let mut resp = match method {
            "GET" => self
                .agent
                .get(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .call()
                .unwrap(),
            "DELETE" => self
                .agent
                .delete(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .call()
                .unwrap(),
            "POST" => self
                .agent
                .post(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .header("content-type", "application/json")
                .send(&bytes)
                .unwrap(),
            "PATCH" => self
                .agent
                .patch(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .header("content-type", "application/json")
                .send(&bytes)
                .unwrap(),
            _ => panic!("unsupported method"),
        };
        let status = resp.status().as_u16();
        let text = resp.body_mut().read_to_string().unwrap();
        (status, text)
    }
}

async fn setup() -> (String, TestClient, TestClient, tempfile::TempDir) {
    let (_, base, rw, ro, dir) = setup_with_state().await;
    (base, rw, ro, dir)
}

async fn setup_with_state() -> (AppState, String, TestClient, TestClient, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let rw_key = generate_key(&dir.path().join("rw.key")).unwrap();
    let ro_key = generate_key(&dir.path().join("ro.key")).unwrap();
    let mut views = BTreeMap::new();
    views.insert(
        "cli".to_string(),
        AuthorizedView {
            key: rw_key.public_key().clone(),
            acts: true,
        },
    );
    views.insert(
        "reader".to_string(),
        AuthorizedView {
            key: ro_key.public_key().clone(),
            acts: false,
        },
    );
    let store = Store::open_in_memory().unwrap();
    let state = AppState::new(store, views);
    let addr = spawn_test_server(state.clone()).await.unwrap();
    let base = format!("http://{addr}");
    let rw = TestClient::new(base.clone(), "cli", rw_key);
    let ro = TestClient::new(base.clone(), "reader", ro_key);
    (state, base, rw, ro, dir)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn auth_and_health() {
    let (base, rw, ro, _dir) = setup().await;

    let mut health = ureq::get(format!("{base}/health")).call().unwrap();
    assert_eq!(health.status().as_u16(), 200);
    let body: HealthResponse =
        serde_json::from_str(&health.body_mut().read_to_string().unwrap()).unwrap();
    assert!(body.ok);

    let unauth = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .new_agent()
        .get(format!("{base}/v1/tasks"))
        .call()
        .unwrap();
    assert_eq!(unauth.status().as_u16(), 401);

    let (status, _) = ro.send::<()>("GET", "/v1/tasks?view=ready", None);
    assert_eq!(status, 200);

    let (status, _) = ro.send(
        "POST",
        "/v1/tasks",
        Some(&CreateTask {
            title: "nope".into(),
            ..Default::default()
        }),
    );
    assert_eq!(status, 403);

    let (status, _) = rw.send(
        "POST",
        "/v1/tasks",
        Some(&CreateTask {
            title: "allowed".into(),
            ..Default::default()
        }),
    );
    assert_eq!(status, 201);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn views_dependencies_cycles_and_projects() {
    let (_base, rw, _ro, _dir) = setup().await;

    let (st, text) = rw.send(
        "POST",
        "/v1/tasks?today=2026-12-08",
        Some(&CreateTask {
            title: "Unfiled inbox item".into(),
            ..Default::default()
        }),
    );
    assert_eq!(st, 201);
    let inbox_task: Task = serde_json::from_str(&text).unwrap();
    assert!(inbox_task.ready);

    let (st, text) = rw.send(
        "POST",
        "/v1/tasks?today=2026-12-08",
        Some(&CreateTask {
            title: "Milestone".into(),
            project: Some("homelab/hop".into()),
            ..Default::default()
        }),
    );
    assert_eq!(st, 201);
    let milestone: Task = serde_json::from_str(&text).unwrap();
    assert_eq!(milestone.project_path.as_deref(), Some("homelab/hop"));

    let (st, text) = rw.send(
        "POST",
        "/v1/tasks?today=2026-12-08",
        Some(&CreateTask {
            title: "Blocked task".into(),
            project: Some("homelab/hop".into()),
            depends_on: vec![milestone.id],
            ..Default::default()
        }),
    );
    assert_eq!(st, 201);
    let blocked: Task = serde_json::from_str(&text).unwrap();
    assert!(!blocked.ready);
    assert_eq!(blocked.blocked_by, vec![milestone.id]);

    let (st, text) = rw.send(
        "POST",
        "/v1/tasks?today=2026-12-08",
        Some(&CreateTask {
            title: "Deferred task".into(),
            wait_until: Some("2026-12-20".into()),
            ..Default::default()
        }),
    );
    assert_eq!(st, 201);
    let deferred: Task = serde_json::from_str(&text).unwrap();
    assert!(!deferred.ready);

    let (st, text) = rw.send(
        "POST",
        "/v1/tasks?today=2026-12-08",
        Some(&CreateTask {
            title: "Someday idea".into(),
            status: Some(TaskStatus::Icebox),
            ..Default::default()
        }),
    );
    assert_eq!(st, 201);
    let icebox: Task = serde_json::from_str(&text).unwrap();
    assert!(!icebox.ready);

    let (st, _) = rw.send(
        "POST",
        &format!("/v1/tasks/{}/dependencies", milestone.id),
        Some(&AddDependency {
            blocker_id: blocked.id,
        }),
    );
    assert_eq!(st, 400);

    let (st, text) = rw.send::<()>("GET", "/v1/tasks?view=ready&today=2026-12-08", None);
    assert_eq!(st, 200);
    let ready: Vec<Task> = serde_json::from_str(&text).unwrap();
    let ready_ids: Vec<Uuid> = ready.iter().map(|t| t.id).collect();
    assert!(ready_ids.contains(&inbox_task.id));
    assert!(ready_ids.contains(&milestone.id));
    assert!(!ready_ids.contains(&blocked.id));
    assert!(!ready_ids.contains(&deferred.id));
    assert!(!ready_ids.contains(&icebox.id));

    let (st, text) = rw.send::<()>("GET", "/v1/tasks?view=ready&today=2026-12-20", None);
    assert_eq!(st, 200);
    let later_ready: Vec<Task> = serde_json::from_str(&text).unwrap();
    assert!(later_ready.iter().any(|t| t.id == deferred.id));

    let (st, _) = rw.send::<()>(
        "POST",
        &format!("/v1/tasks/{}/done?today=2026-12-08", milestone.id),
        None,
    );
    assert_eq!(st, 200);

    let (st, text) = rw.send::<()>(
        "GET",
        &format!("/v1/tasks/{}?today=2026-12-08", blocked.id),
        None,
    );
    assert_eq!(st, 200);
    let unblocked: Task = serde_json::from_str(&text).unwrap();
    assert!(unblocked.ready);
    assert!(unblocked.blocked_by.is_empty());

    let (st, text) = rw.send::<()>("GET", "/v1/projects", None);
    assert_eq!(st, 200);
    let projects: Vec<Project> = serde_json::from_str(&text).unwrap();
    let paths: Vec<&str> = projects.iter().map(|p| p.path.as_str()).collect();
    assert_eq!(paths, vec!["homelab", "homelab/hop"]);

    let (st, text) = rw.send::<()>(
        "GET",
        "/v1/tasks?view=all&project=homelab&today=2026-12-08",
        None,
    );
    assert_eq!(st, 200);
    let homelab_tasks: Vec<Task> = serde_json::from_str(&text).unwrap();
    assert_eq!(homelab_tasks.len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_and_idempotent_create() {
    let (_base, rw, _ro, _dir) = setup().await;

    let client_id = Uuid::now_v7();
    let input = CreateTask {
        id: Some(client_id),
        title: "Pay rent".into(),
        due: Some("2026-12-01".into()),
        wait_until: Some("2026-11-28".into()),
        recurrence: Some(Recurrence::Monthly { day: 1 }),
        ..Default::default()
    };
    let (st1, text1) = rw.send("POST", "/v1/tasks?today=2026-12-01", Some(&input));
    assert_eq!(st1, 201);
    let (st2, text2) = rw.send("POST", "/v1/tasks?today=2026-12-01", Some(&input));
    assert_eq!(st2, 201);
    let t1: Task = serde_json::from_str(&text1).unwrap();
    let t2: Task = serde_json::from_str(&text2).unwrap();
    assert_eq!(t1.id, client_id);
    assert_eq!(t2.id, client_id);

    let (st, text) = rw.send::<()>(
        "POST",
        &format!("/v1/tasks/{}/done?today=2026-12-01", client_id),
        None,
    );
    assert_eq!(st, 200);
    let done: CompleteTaskResponse = serde_json::from_str(&text).unwrap();
    assert_eq!(done.task.status, TaskStatus::Done);
    let next = done.next_occurrence.expect("next occurrence created");
    assert_eq!(next.due.as_deref(), Some("2027-01-01"));
    assert_eq!(next.wait_until.as_deref(), Some("2026-12-29"));
    assert_eq!(next.status, TaskStatus::Open);

    let (st, text) = rw.send(
        "PATCH",
        &format!("/v1/tasks/{}?today=2026-12-01", next.id),
        Some(&UpdateTask {
            body: Some(Some("Wire transfer".into())),
            ..Default::default()
        }),
    );
    assert_eq!(st, 200);
    let edited: Task = serde_json::from_str(&text).unwrap();
    assert_eq!(edited.body.as_deref(), Some("Wire transfer"));
    assert_eq!(edited.due.as_deref(), Some("2027-01-01"));

    let (st, text) = rw.send(
        "PATCH",
        &format!("/v1/tasks/{}?today=2026-12-01", next.id),
        Some(&UpdateTask {
            due: Some(None),
            wait_until: Some(None),
            recurrence: Some(None),
            body: Some(None),
            ..Default::default()
        }),
    );
    assert_eq!(st, 200);
    let cleared: Task = serde_json::from_str(&text).unwrap();
    assert_eq!(cleared.due, None);
    assert_eq!(cleared.wait_until, None);
    assert_eq!(cleared.recurrence, None);
    assert_eq!(cleared.body, None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn change_events_carry_the_changed_task() {
    let (state, _base, rw, _ro, _dir) = setup_with_state().await;
    let create = |title: &str| {
        let (status, body) = rw.send(
            "POST",
            "/v1/tasks",
            Some(&CreateTask {
                title: title.into(),
                ..Default::default()
            }),
        );
        assert_eq!(status, 201);
        serde_json::from_str::<Task>(&body).unwrap()
    };
    let blocker = create("Blocker");
    let task = create("Blocked");

    let mut events = state.events.subscribe();
    let path = format!("/v1/tasks/{}", task.id);
    let (status, _) = rw.send(
        "POST",
        &format!("{path}/dependencies"),
        Some(&serde_json::json!({ "blocker_id": blocker.id })),
    );
    assert_eq!(status, 204);
    let updated = events.try_recv().unwrap();
    assert_eq!(updated.kind, "task.updated");
    assert_eq!(updated.task.unwrap().depends_on, [blocker.id]);

    let (status, _) = rw.send::<()>("DELETE", &path, None);
    assert_eq!(status, 204);
    let deleted = events.try_recv().unwrap();
    assert_eq!((deleted.id, deleted.task), (task.id, None));
}
