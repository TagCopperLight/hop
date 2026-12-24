use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};

use hop_api::keys::generate_key;
use hop_api::{CreateTask, Task};
use hop_server::config::AuthorizedView;
use hop_server::db::Store;
use hop_server::http::AppState;
use hop_server::spawn_test_server;
use hop_web::app::App;
use hop_web::settings::WebSettings;
use hop_web::spawn_test_web;
use hop_web::store::WebStore;
use serde_json::{Value, json};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_proxy_and_static_assets() {
    let dir = tempfile::tempdir().unwrap();
    let web_key = generate_key(&dir.path().join("web.key")).unwrap();

    let mut views = BTreeMap::new();
    views.insert(
        "web".to_string(),
        AuthorizedView {
            key: web_key.public_key().clone(),
            acts: true,
        },
    );
    let server_state = AppState::new(Store::open_in_memory().unwrap(), views);
    let server_addr = spawn_test_server(server_state).await.unwrap();

    let settings = WebSettings {
        listen: "127.0.0.1:0".into(),
        data_dir: dir.path().to_path_buf(),
        origin: "http://localhost".into(),
        server: format!("http://{server_addr}"),
        name: "web".into(),
        session_secs: 3600,
    };
    let web_store = WebStore::open_in_memory().unwrap();
    let app = App::with_parts(settings, web_store, web_key).unwrap();
    let web_addr = spawn_test_web(app.clone()).await.unwrap();
    let base = format!("http://{web_addr}");

    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();

    let mut index = agent.get(&format!("{base}/")).call().unwrap();
    assert_eq!(index.status().as_u16(), 200);
    assert!(index.headers().get("content-security-policy").is_some());
    let html = index.body_mut().read_to_string().unwrap();
    assert!(html.contains("<title>hop</title>"));

    let script = html
        .split('"')
        .find(|part| part.starts_with("/assets/") && part.ends_with(".js"))
        .unwrap();
    let asset = agent
        .get(&format!("{base}{script}"))
        .header("accept-encoding", "br")
        .call()
        .unwrap();
    let header = |name| asset.headers().get(name).unwrap().to_str().unwrap();
    assert!(header("cache-control").contains("immutable"));
    assert_eq!(header("content-encoding"), "br");
    let missing = agent
        .get(&format!("{base}/assets/from-an-older-release.js"))
        .call()
        .unwrap();
    assert_eq!(missing.status().as_u16(), 404);

    let mut me = agent.get(&format!("{base}/api/me")).call().unwrap();
    assert_eq!(me.status().as_u16(), 401);
    let me_body: Value = serde_json::from_str(&me.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(me_body["next"], "pair");

    let mut pair = agent
        .post(&format!("{base}/api/pair/start"))
        .header("content-type", "application/json")
        .send(serde_json::to_vec(&json!({ "hint": "Laptop" })).unwrap())
        .unwrap();
    assert_eq!(pair.status().as_u16(), 200);
    let set_cookie = pair
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let pair_body: Value =
        serde_json::from_str(&pair.body_mut().read_to_string().unwrap()).unwrap();
    let code = pair_body["code"].as_str().unwrap().to_string();
    assert_eq!(pair_body["approved"], false);

    {
        let store = app.store.lock().unwrap();
        assert!(store.approve_pairing(&code, "Laptop", true).unwrap());
    }

    let mut status = agent
        .get(&format!("{base}/api/pair/status"))
        .header("cookie", &set_cookie)
        .call()
        .unwrap();
    assert_eq!(status.status().as_u16(), 200);
    let st_body: Value =
        serde_json::from_str(&status.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(st_body["approved"], true);

    let mut ccr = agent
        .post(&format!("{base}/api/pair/passkey"))
        .header("cookie", &set_cookie)
        .send(&[])
        .unwrap();
    assert_eq!(ccr.status().as_u16(), 200);
    let ccr_body: Value = serde_json::from_str(&ccr.body_mut().read_to_string().unwrap()).unwrap();
    assert!(ccr_body["publicKey"]["challenge"].is_string());

    let (rw_cookie, ro_cookie) = {
        let store = app.store.lock().unwrap();
        let (rw_dev, _) = store.create_device("Laptop", true).unwrap();
        let rw_sess = store.open_session(rw_dev.id, 3600).unwrap();
        let (ro_dev, _) = store.create_device("Wall display", false).unwrap();
        let ro_sess = store.open_session(ro_dev.id, 3600).unwrap();
        (
            format!("hop_session={rw_sess}"),
            format!("hop_session={ro_sess}"),
        )
    };

    let events = agent
        .get(&format!("{base}/api/events"))
        .header("cookie", &ro_cookie)
        .call()
        .unwrap();

    let mut created = agent
        .post(&format!("{base}/api/tasks"))
        .header("cookie", &rw_cookie)
        .header("content-type", "application/json")
        .send(
            serde_json::to_vec(&CreateTask {
                title: "Created via hop-web".into(),
                project: Some("dev/hop".into()),
                ..Default::default()
            })
            .unwrap(),
        )
        .unwrap();
    assert_eq!(created.status().as_u16(), 201);
    let task: Task = serde_json::from_str(&created.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(task.title, "Created via hop-web");

    let names: Vec<String> = BufReader::new(events.into_body().into_reader())
        .lines()
        .map(|line| line.unwrap())
        .filter(|line| line.starts_with("event:"))
        .take(2)
        .collect();
    assert_eq!(names, ["event: task.created", "event: ping"]);

    let mut listed = agent
        .get(&format!("{base}/api/tasks?view=ready"))
        .header("cookie", &ro_cookie)
        .call()
        .unwrap();
    assert_eq!(listed.status().as_u16(), 200);
    let tasks: Vec<Task> =
        serde_json::from_str(&listed.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].id, task.id);

    let etag = listed.headers().get("etag").unwrap().to_str().unwrap();
    let unchanged = agent
        .get(&format!("{base}/api/tasks?view=ready"))
        .header("cookie", &ro_cookie)
        .header("if-none-match", etag)
        .call()
        .unwrap();
    assert_eq!(unchanged.status().as_u16(), 304);

    let forbidden = agent
        .post(&format!("{base}/api/tasks"))
        .header("cookie", &ro_cookie)
        .header("content-type", "application/json")
        .send(
            serde_json::to_vec(&CreateTask {
                title: "Should fail".into(),
                ..Default::default()
            })
            .unwrap(),
        )
        .unwrap();
    assert_eq!(forbidden.status().as_u16(), 403);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_pairing_and_bearer_session() {
    let dir = tempfile::tempdir().unwrap();
    let web_key = generate_key(&dir.path().join("web.key")).unwrap();

    let mut views = BTreeMap::new();
    views.insert(
        "web".to_string(),
        AuthorizedView {
            key: web_key.public_key().clone(),
            acts: true,
        },
    );
    let server_state = AppState::new(Store::open_in_memory().unwrap(), views);
    let server_addr = spawn_test_server(server_state).await.unwrap();

    let settings = WebSettings {
        listen: "127.0.0.1:0".into(),
        data_dir: dir.path().to_path_buf(),
        origin: "http://localhost".into(),
        server: format!("http://{server_addr}"),
        name: "web".into(),
        session_secs: 3600,
    };
    let web_store = WebStore::open_in_memory().unwrap();
    let app = App::with_parts(settings, web_store, web_key).unwrap();
    let web_addr = spawn_test_web(app.clone()).await.unwrap();
    let base = format!("http://{web_addr}");

    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();

    let mut pair = agent
        .post(&format!("{base}/api/pair/start"))
        .header("content-type", "application/json")
        .send(serde_json::to_vec(&json!({ "hint": "Android (Pixel)" })).unwrap())
        .unwrap();
    assert_eq!(pair.status().as_u16(), 200);
    let pairing_cookie = pair
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let pair_body: Value =
        serde_json::from_str(&pair.body_mut().read_to_string().unwrap()).unwrap();
    let code = pair_body["code"].as_str().unwrap().to_string();

    let unapproved = agent
        .post(&format!("{base}/api/pair/complete"))
        .header("cookie", &pairing_cookie)
        .send(&[])
        .unwrap();
    assert_eq!(unapproved.status().as_u16(), 403);

    {
        let store = app.store.lock().unwrap();
        assert!(store.approve_pairing(&code, "Phone", true).unwrap());
    }

    let mut completed = agent
        .post(&format!("{base}/api/pair/complete"))
        .header("cookie", &pairing_cookie)
        .send(&[])
        .unwrap();
    assert_eq!(completed.status().as_u16(), 200);
    let body: Value =
        serde_json::from_str(&completed.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(body["device"]["name"], "Phone");
    assert_eq!(body["device"]["acts"], true);
    let device_id = body["device"]["id"].as_str().unwrap().to_string();
    let session_token = body["session_token"].as_str().unwrap().to_string();
    assert!(!session_token.is_empty());
    assert!(!body["device_token"].as_str().unwrap().is_empty());

    let replay = agent
        .post(&format!("{base}/api/pair/complete"))
        .header("cookie", &pairing_cookie)
        .send(&[])
        .unwrap();
    assert_eq!(replay.status().as_u16(), 401);

    let mut me_bearer = agent
        .get(&format!("{base}/api/me"))
        .header("authorization", &format!("Bearer {session_token}"))
        .call()
        .unwrap();
    assert_eq!(me_bearer.status().as_u16(), 200);
    let me_json: Value =
        serde_json::from_str(&me_bearer.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(me_json["device"]["name"], "Phone");

    let mut created = agent
        .post(&format!("{base}/api/tasks"))
        .header("cookie", &format!("hop_session={session_token}"))
        .header("content-type", "application/json")
        .send(
            serde_json::to_vec(&CreateTask {
                title: "From Android".into(),
                ..Default::default()
            })
            .unwrap(),
        )
        .unwrap();
    assert_eq!(created.status().as_u16(), 201);
    let task: Task = serde_json::from_str(&created.body_mut().read_to_string().unwrap()).unwrap();
    assert_eq!(task.title, "From Android");

    let del = agent
        .delete(&format!("{base}/api/devices/{device_id}"))
        .header("authorization", &format!("Bearer {session_token}"))
        .call()
        .unwrap();
    assert_eq!(del.status().as_u16(), 204);

    let revoked = agent
        .get(&format!("{base}/api/me"))
        .header("authorization", &format!("Bearer {session_token}"))
        .call()
        .unwrap();
    assert_eq!(revoked.status().as_u16(), 401);
}
