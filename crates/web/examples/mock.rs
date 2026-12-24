use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, Result};
use axum::Router;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use hop_api::keys::generate_key;
use hop_api::{CreateTask, MirroredItem, Recurrence, TaskStatus, UpdateMirror, UpdateProject};
use hop_server::config::AuthorizedView;
use hop_server::db::Store;
use hop_server::http::AppState;
use hop_server::spawn_test_server;
use hop_web::app::App;
use hop_web::settings::WebSettings;
use hop_web::store::WebStore;
use jiff::civil::Date;
use jiff::{Span, Timestamp, ZonedDateTime};
use rusqlite::{Connection, params};
use tokio::net::TcpListener;
use uuid::Uuid;

const SESSION_SECS: u64 = 60 * 60 * 24;
const FINISHED_TASKS: i64 = 400;
const LONG_NOTES: &str = "# Plan

Everything the notes can hold, so the preview has something to show.

## Checklist

- [x] Read the *old* report
- [ ] Compare it with `restic snapshots --json`
- [ ] Ask about the ~~first~~ **second** quote

## Steps

1. Stop the service
2. Run the command below
3. Follow [the guide](https://example.com/a/very/long/path/that/should/wrap/properly/on/a/narrow/screen)

```sh
docker compose --file /srv/backups/compose.yml run --rm restic check --read-data-subset=5% --verbose
```

> A quote that is long enough to run over more than one line on a phone.

https://example.com/averyveryveryverylongurlwithoutanyplacetobreakitselfonanarrowscreenatall";

#[tokio::main]
async fn main() -> Result<()> {
    let port: u16 = match std::env::args().nth(1) {
        Some(raw) => raw.parse().context("the port must be a number")?,
        None => 8090,
    };
    let dir = tempfile::tempdir()?;
    let full = instance(&dir.path().join("full"), port, seed).await?;
    let empty = instance(&dir.path().join("empty"), port + 1, |_, _| Ok(())).await?;
    println!("Every state:  http://localhost:{port}/api/mock/full");
    println!("Read-only:    http://localhost:{port}/api/mock/read-only");
    println!("Signed out:   http://localhost:{port}/api/mock/signed-out");
    println!("New device:   http://localhost:{port}/api/mock/new-device");
    println!("No tasks:     http://localhost:{}/api/mock/full", port + 1);
    tokio::try_join!(full, empty)?;
    Ok(())
}

async fn instance(
    dir: &Path,
    port: u16,
    fill: fn(&Store, &Path) -> Result<()>,
) -> Result<impl Future<Output = Result<()>> + use<>> {
    std::fs::create_dir_all(dir)?;
    let key = generate_key(&dir.join("web.key"))?;
    let database = dir.join("hop.db");
    let store = Store::open(&database)?;
    fill(&store, &database)?;
    let views = BTreeMap::from([(
        "web".to_string(),
        AuthorizedView {
            key: key.public_key().clone(),
            acts: true,
        },
    )]);
    let server = spawn_test_server(AppState::new(store, views)).await?;

    let web_store = WebStore::open(&dir.join("web.db"))?;
    let (laptop, laptop_token) = web_store.create_device("Laptop Firefox", true)?;
    let (wall, wall_token) = web_store.create_device("Wall display", false)?;
    web_store.create_device(
        "Android (A phone with a surprisingly long model name)",
        true,
    )?;
    let laptop_session = web_store.open_session(laptop.id, SESSION_SECS)?;
    let wall_session = web_store.open_session(wall.id, SESSION_SECS)?;
    let settings = WebSettings {
        listen: format!("127.0.0.1:{port}"),
        data_dir: dir.to_path_buf(),
        origin: format!("http://localhost:{port}"),
        server: format!("http://{server}"),
        name: "web".into(),
        session_secs: SESSION_SECS,
    };
    let listener = TcpListener::bind(&settings.listen).await?;
    let app: Arc<App> = App::with_parts(settings, web_store, key)?;

    let sign_in = |device: &str, session: &str| {
        let cookies = [("hop_device", device), ("hop_session", session)]
            .map(|(name, value)| format!("{name}={value}; Path=/; HttpOnly; SameSite=Lax"));
        get(async move || enter(&cookies))
    };
    let router = Router::new()
        .route("/api/mock/full", sign_in(&laptop_token, &laptop_session))
        .route("/api/mock/read-only", sign_in(&wall_token, &wall_session))
        .route("/api/mock/signed-out", sign_in(&laptop_token, ""))
        .route("/api/mock/new-device", sign_in("", ""))
        .merge(hop_web::router(app));
    Ok(async move { Ok(axum::serve(listener, router).await?) })
}

fn enter(cookies: &[String]) -> Response {
    let mut headers = HeaderMap::new();
    for cookie in cookies {
        headers.append(
            header::SET_COOKIE,
            HeaderValue::from_str(cookie).expect("tokens are plain text"),
        );
    }
    (headers, Redirect::to("/")).into_response()
}

struct Seeder<'a> {
    store: &'a Store,
    today: Date,
}

impl Seeder<'_> {
    fn day(&self, offset: i64) -> Option<String> {
        Some((self.today + Span::new().days(offset)).to_string())
    }

    fn add(&self, title: &str, project: &str, task: CreateTask) -> Result<Uuid> {
        self.store
            .create_task(
                CreateTask {
                    title: title.into(),
                    project: Some(project.into()),
                    ..task
                },
                self.today,
            )
            .map(|task| task.id)
            .map_err(|err| anyhow::anyhow!("adding {title:?}: {err}"))
    }

    fn mirror(&self, number: u64, title: &str, project: Option<&str>) -> MirroredItem {
        let repo = if number > 100 {
            "a-rather-long-organisation/an-even-longer-repository"
        } else {
            "acme/rocket"
        };
        MirroredItem {
            id: format!("github:{repo}#{number}"),
            source: "github".into(),
            repo: repo.into(),
            number,
            title: title.into(),
            body: number.is_multiple_of(2).then(|| LONG_NOTES.into()),
            url: format!("https://github.com/{repo}/issues/{number}"),
            project_path: project.map(str::to_string),
            due: None,
            wait_until: None,
            icebox: false,
            depends_on: Vec::new(),
            blocked_by: Vec::new(),
            ready: true,
            updated_at: Timestamp::now().to_string(),
            synced_at: Timestamp::now().to_string(),
        }
    }
}

fn seed(store: &Store, database: &Path) -> Result<()> {
    let seeder = Seeder {
        store,
        today: ZonedDateTime::now().date(),
    };
    let day = |offset| seeder.day(offset);
    let open = CreateTask::default;
    let notes = || Some("Short note with a [link](https://example.com).".to_string());

    seeder.add(
        "Renew the domain",
        "homelab/network",
        CreateTask {
            due: day(-12),
            body: notes(),
            ..open()
        },
    )?;
    seeder.add(
        "Answer the landlord about the leaking tap in the kitchen before the plumber leaves for the holidays",
        "personal/admin",
        CreateTask {
            due: day(-1),
            ..open()
        },
    )?;
    seeder.add(
        "Call the bank",
        "",
        CreateTask {
            due: day(-3),
            ..open()
        },
    )?;
    seeder.add(
        "Pay the rent",
        "personal/admin",
        CreateTask {
            due: day(0),
            recurrence: Some(Recurrence::Monthly { day: 1 }),
            ..open()
        },
    )?;
    let review = seeder.add(
        "Review the release notes",
        "dev/rocket",
        CreateTask {
            due: day(0),
            body: Some(LONG_NOTES.into()),
            ..open()
        },
    )?;
    seeder.add(
        "Water the plants",
        "personal/home",
        CreateTask {
            due: day(1),
            recurrence: Some(Recurrence::Weekly { weekday: 6 }),
            ..open()
        },
    )?;
    seeder.add(
        "Back up the photos",
        "homelab/backups",
        CreateTask {
            due: day(4),
            recurrence: Some(Recurrence::Daily),
            body: notes(),
            ..open()
        },
    )?;
    seeder.add(
        "Send the yearly report",
        "work/reports/yearly/finance/a-deeply-nested-project",
        CreateTask {
            due: day(40),
            recurrence: Some(Recurrence::Yearly { month: 2, day: 28 }),
            ..open()
        },
    )?;
    seeder.add(
        "Book the train, one year ahead",
        "personal/travel",
        CreateTask {
            due: day(400),
            ..open()
        },
    )?;

    for (title, offset) in [
        ("Pick up the parcel", 1),
        ("Check the test results", 5),
        ("Follow up on the quote", 11),
        ("Plan the summer trip", 60),
    ] {
        seeder.add(
            title,
            "personal/admin",
            CreateTask {
                wait_until: day(offset),
                due: (offset > 10).then(|| day(offset + 9)).flatten(),
                ..open()
            },
        )?;
    }

    let home = seeder.add("Back home from the trip", "personal/travel", open())?;
    let ship = seeder.add(
        "Ship the new version",
        "dev/rocket/release",
        CreateTask {
            due: day(6),
            depends_on: vec![review],
            ..open()
        },
    )?;
    seeder.add(
        "Announce the new version to everyone who asked for it",
        "dev/rocket/release",
        CreateTask {
            depends_on: vec![ship, review],
            wait_until: day(8),
            ..open()
        },
    )?;
    for title in ["Fix the shelf", "Sort the winter clothes"] {
        seeder.add(
            title,
            "personal/home",
            CreateTask {
                depends_on: vec![home],
                ..open()
            },
        )?;
    }

    for (title, project) in [
        ("Learn to bake bread", ""),
        ("Write a tiny ray tracer", "dev/ideas"),
        (
            "Try a mechanical keyboard with quiet switches",
            "personal/wishlist",
        ),
        ("Build a weather station", "homelab"),
    ] {
        seeder.add(
            title,
            project,
            CreateTask {
                status: Some(TaskStatus::Icebox),
                body: title.starts_with("Build").then(|| LONG_NOTES.into()),
                ..open()
            },
        )?;
    }

    for title in [
        "Unfiled thought",
        "https://example.com/a-link-pasted-as-a-title-that-never-breaks-anywhere-because-it-has-no-spaces",
        "整理房间并预约牙医",
    ] {
        seeder.add(title, "", open())?;
    }
    for index in 1..=30 {
        let project = ["dev/rocket", "dev/rocket/engine", "homelab", "work/reports"][index % 4];
        seeder.add(&format!("Backlog item {index}"), project, open())?;
    }
    for index in 0..FINISHED_TASKS {
        seeder.add(
            &format!("Finished task {}", index + 1),
            ["dev/rocket", "personal/admin", ""][index as usize % 3],
            CreateTask {
                status: Some(TaskStatus::Done),
                body: (index % 5 == 0).then(|| LONG_NOTES.into()),
                ..open()
            },
        )?;
    }
    seeder.add("Old work", "finished/website", open())?;

    let store_error = |err| anyhow::anyhow!("{err}");
    store
        .replace_mirrors(
            "github",
            &[
                seeder.mirror(12, "Engine stalls on cold start", Some("dev/rocket")),
                seeder.mirror(17, "Late issue", Some("dev/rocket")),
                seeder.mirror(23, "Waiting for the upstream fix", Some("dev/rocket/engine")),
                seeder.mirror(31, "Needs the review first", Some("dev/rocket")),
                seeder.mirror(42, "Rewrite it in another language", None),
                seeder.mirror(
                    1284,
                    "A title that explains the whole problem, its context and the workaround in one go",
                    None,
                ),
            ],
        )
        .map_err(store_error)?;
    for (number, due, wait_until, icebox) in [
        (17, day(-2), None, false),
        (23, None, day(3), false),
        (42, None, None, true),
    ] {
        store
            .update_mirror(
                UpdateMirror {
                    id: format!("github:acme/rocket#{number}"),
                    project: None,
                    due: Some(due),
                    wait_until: Some(wait_until),
                    icebox: Some(icebox),
                },
                seeder.today,
            )
            .map_err(store_error)?;
    }
    store
        .add_mirror_dependency("github:acme/rocket#31", review)
        .map_err(store_error)?;

    let archived = store
        .ensure_project("finished/website")
        .map_err(store_error)?;
    store
        .update_project(
            archived.id,
            UpdateProject {
                path: None,
                archived: Some(true),
            },
        )
        .map_err(store_error)?;
    spread_finished_tasks(database)
}

fn spread_finished_tasks(database: &Path) -> Result<()> {
    let conn = Connection::open(database)?;
    for index in 0..FINISHED_TASKS {
        let at = Timestamp::now() - Span::new().hours(index * 5);
        conn.execute(
            "UPDATE tasks SET completed_at = ?1, updated_at = ?1, created_at = ?1 WHERE title = ?2",
            params![at.to_string(), format!("Finished task {}", index + 1)],
        )?;
    }
    Ok(())
}
