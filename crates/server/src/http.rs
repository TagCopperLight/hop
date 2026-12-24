use std::collections::BTreeMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};

use axum::body::{Body, to_bytes};
use axum::extract::{Path, Query, State};
use axum::http::{Method, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use futures_util::Stream;
use hop_api::keys::{HEADER_SIGNATURE, HEADER_TIMESTAMP, HEADER_VIEW, verify_request};
use hop_api::{
    AddDependency, ChangeEvent, CompleteTaskResponse, CreateProject, CreateTask, HealthResponse,
    MirrorDependency, MirroredItem, Project, Task, UpdateMirror, UpdateProject, UpdateTask,
};
use jiff::Timestamp;
use serde::Deserialize;
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::config::AuthorizedView;
use crate::db::{Store, StoreError, parse_optional_date_override, today_utc, validate_view};

const MAX_BODY_BYTES: usize = 1024 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub store: Arc<Mutex<Store>>,
    pub views: Arc<BTreeMap<String, AuthorizedView>>,
    pub events: broadcast::Sender<ChangeEvent>,
}

impl AppState {
    pub fn new(store: Store, views: BTreeMap<String, AuthorizedView>) -> Self {
        let (events, _) = broadcast::channel(256);
        Self {
            store: Arc::new(Mutex::new(store)),
            views: Arc::new(views),
            events,
        }
    }

    pub(crate) fn emit(&self, kind: &str, id: Uuid) {
        let _ = self.events.send(ChangeEvent {
            kind: kind.to_string(),
            id,
            task: None,
        });
    }

    fn emit_task(&self, kind: &str, task: &Task) {
        let _ = self.events.send(ChangeEvent {
            kind: kind.to_string(),
            id: task.id,
            task: Some(task.clone()),
        });
    }
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/v1/tasks", get(list_tasks).post(create_task))
        .route(
            "/v1/tasks/{id}",
            get(get_task).patch(update_task).delete(delete_task),
        )
        .route("/v1/tasks/{id}/done", post(complete_task))
        .route("/v1/tasks/{id}/reopen", post(reopen_task))
        .route("/v1/tasks/{id}/dependencies", post(add_dependency))
        .route(
            "/v1/tasks/{id}/dependencies/{blocker_id}",
            delete(remove_dependency),
        )
        .route("/v1/projects", get(list_projects).post(create_project))
        .route("/v1/projects/{id}", patch(update_project))
        .route("/v1/mirrors", get(list_mirrors).patch(update_mirror))
        .route(
            "/v1/mirrors/dependencies",
            post(add_mirror_dependency).delete(remove_mirror_dependency),
        )
        .route("/v1/events", get(stream_events))
        .layer(middleware::from_fn_with_state(state.clone(), auth_layer));

    Router::new()
        .route("/health", get(health))
        .merge(api)
        .with_state(state)
}

async fn auth_layer(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Result<Response, (StatusCode, String)> {
    let method = req.method().clone();
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| req.uri().path().to_string());

    let view_name = req
        .headers()
        .get(HEADER_VIEW)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "missing x-hop-view".into()))?
        .to_string();
    let timestamp: i64 = req
        .headers()
        .get(HEADER_TIMESTAMP)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "invalid x-hop-timestamp".into()))?;
    let sig = req
        .headers()
        .get(HEADER_SIGNATURE)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "missing x-hop-signature".into()))?
        .to_string();

    let view = state
        .views
        .get(&view_name)
        .ok_or_else(|| (StatusCode::UNAUTHORIZED, "unknown view".into()))?;

    let is_mutation = matches!(
        method,
        Method::POST | Method::PATCH | Method::PUT | Method::DELETE
    );
    if is_mutation && !view.acts {
        return Err((StatusCode::FORBIDDEN, "view is read-only".into()));
    }

    let (parts, body) = req.into_parts();
    let bytes = to_bytes(body, MAX_BODY_BYTES).await.map_err(|_| {
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            "request body too large".into(),
        )
    })?;

    verify_request(
        &view.key,
        Timestamp::now(),
        timestamp,
        method.as_str(),
        &path_and_query,
        &bytes,
        &sig,
    )
    .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;

    let rebuilt = Request::from_parts(parts, Body::from(bytes));
    Ok(next.run(rebuilt).await)
}

async fn health(
    State(state): State<AppState>,
) -> Result<Json<HealthResponse>, (StatusCode, String)> {
    let store = state.store.lock().unwrap();
    store
        .health()
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e.to_string()))?;
    Ok(Json(HealthResponse { ok: true }))
}

#[derive(Debug, Deserialize)]
struct ListTasksQuery {
    view: Option<String>,
    project: Option<String>,
    #[serde(default = "default_true")]
    include_subprojects: bool,
    today: Option<String>,
}

fn default_true() -> bool {
    true
}

async fn list_tasks(
    State(state): State<AppState>,
    Query(query): Query<ListTasksQuery>,
) -> Result<Json<Vec<Task>>, ApiError> {
    let view =
        validate_view(query.view.as_deref()).map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let store = state.store.lock().unwrap();
    let tasks = store.list_tasks(
        view,
        query.project.as_deref(),
        query.include_subprojects,
        today,
    )?;
    Ok(Json(tasks))
}

#[derive(Debug, Deserialize)]
struct DateQuery {
    today: Option<String>,
}

async fn create_task(
    State(state): State<AppState>,
    Query(query): Query<DateQuery>,
    Json(input): Json<CreateTask>,
) -> Result<(StatusCode, Json<Task>), ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let task = {
        let store = state.store.lock().unwrap();
        store.create_task(input, today)?
    };
    state.emit_task("task.created", &task);
    Ok((StatusCode::CREATED, Json(task)))
}

async fn get_task(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<DateQuery>,
) -> Result<Json<Task>, ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let store = state.store.lock().unwrap();
    Ok(Json(store.get_task(id, today)?))
}

async fn update_task(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<DateQuery>,
    Json(patch): Json<UpdateTask>,
) -> Result<Json<Task>, ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let task = {
        let store = state.store.lock().unwrap();
        store.update_task(id, patch, today)?
    };
    state.emit_task("task.updated", &task);
    Ok(Json(task))
}

async fn delete_task(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    {
        let store = state.store.lock().unwrap();
        store.delete_task(id)?;
    }
    state.emit("task.deleted", id);
    Ok(StatusCode::NO_CONTENT)
}

async fn complete_task(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<DateQuery>,
) -> Result<Json<CompleteTaskResponse>, ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let res = {
        let store = state.store.lock().unwrap();
        store.complete_task(id, today)?
    };
    state.emit_task("task.completed", &res.task);
    if let Some(next) = &res.next_occurrence {
        state.emit_task("task.created", next);
    }
    Ok(Json(res))
}

async fn reopen_task(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<DateQuery>,
) -> Result<Json<Task>, ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let task = {
        let store = state.store.lock().unwrap();
        store.reopen_task(id, today)?
    };
    state.emit_task("task.updated", &task);
    Ok(Json(task))
}

async fn add_dependency(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<AddDependency>,
) -> Result<StatusCode, ApiError> {
    let task = {
        let store = state.store.lock().unwrap();
        store.add_dependency(id, body.blocker_id)?;
        store.get_task(id, today_utc())?
    };
    state.emit_task("task.updated", &task);
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_dependency(
    State(state): State<AppState>,
    Path((id, blocker_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    let task = {
        let store = state.store.lock().unwrap();
        store.remove_dependency(id, blocker_id)?;
        store.get_task(id, today_utc())?
    };
    state.emit_task("task.updated", &task);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct ListProjectsQuery {
    #[serde(default)]
    include_archived: bool,
}

async fn list_projects(
    State(state): State<AppState>,
    Query(query): Query<ListProjectsQuery>,
) -> Result<Json<Vec<Project>>, ApiError> {
    let store = state.store.lock().unwrap();
    Ok(Json(store.list_projects(query.include_archived)?))
}

async fn create_project(
    State(state): State<AppState>,
    Json(body): Json<CreateProject>,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let project = {
        let store = state.store.lock().unwrap();
        store.ensure_project(&body.path)?
    };
    state.emit("project.created", project.id);
    Ok((StatusCode::CREATED, Json(project)))
}

async fn update_project(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(patch): Json<UpdateProject>,
) -> Result<Json<Project>, ApiError> {
    let project = {
        let store = state.store.lock().unwrap();
        store.update_project(id, patch)?
    };
    state.emit("project.updated", project.id);
    Ok(Json(project))
}

#[derive(Debug, Deserialize)]
struct ListMirrorsQuery {
    project: Option<String>,
    #[serde(default = "default_true")]
    include_subprojects: bool,
    today: Option<String>,
}

async fn list_mirrors(
    State(state): State<AppState>,
    Query(query): Query<ListMirrorsQuery>,
) -> Result<Json<Vec<MirroredItem>>, ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let store = state.store.lock().unwrap();
    Ok(Json(store.list_mirrors(
        query.project.as_deref(),
        query.include_subprojects,
        today,
    )?))
}

async fn update_mirror(
    State(state): State<AppState>,
    Query(query): Query<DateQuery>,
    Json(body): Json<UpdateMirror>,
) -> Result<Json<MirroredItem>, ApiError> {
    let today = parse_optional_date_override(query.today.as_deref())
        .map_err(|e| StoreError::BadRequest(e.to_string()))?;
    let item = {
        let store = state.store.lock().unwrap();
        store.update_mirror(body, today)?
    };
    state.emit("mirrors.synced", Uuid::nil());
    Ok(Json(item))
}

async fn add_mirror_dependency(
    State(state): State<AppState>,
    Json(body): Json<MirrorDependency>,
) -> Result<StatusCode, ApiError> {
    {
        let store = state.store.lock().unwrap();
        store.add_mirror_dependency(&body.mirror_id, body.blocker_id)?;
    }
    state.emit("mirrors.synced", Uuid::nil());
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_mirror_dependency(
    State(state): State<AppState>,
    Query(query): Query<MirrorDependency>,
) -> Result<StatusCode, ApiError> {
    {
        let store = state.store.lock().unwrap();
        store.remove_mirror_dependency(&query.mirror_id, query.blocker_id)?;
    }
    state.emit("mirrors.synced", Uuid::nil());
    Ok(StatusCode::NO_CONTENT)
}

async fn stream_events(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events.subscribe();
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let event = rx.recv().await.ok()?;
        let payload = serde_json::to_string(&event).unwrap_or_default();
        Some((Ok(Event::default().event(event.kind).data(payload)), rx))
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

struct ApiError(StoreError);

impl From<StoreError> for ApiError {
    fn from(err: StoreError) -> Self {
        Self(err)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self.0 {
            StoreError::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg).into_response(),
            StoreError::NotFound(msg) => (StatusCode::NOT_FOUND, msg).into_response(),
            StoreError::Internal(err) => {
                (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response()
            }
        }
    }
}
