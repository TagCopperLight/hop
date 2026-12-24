use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;

use anyhow::{Context, Result, anyhow, ensure};
use hop_api::{
    CompleteTaskResponse, CreateTask, MirroredItem, Project, Recurrence, Task, TaskStatus,
    UpdateMirror, UpdateProject, UpdateTask, ViewKind, normalize_project_path, parse_date,
};
use jiff::civil::Date;
use jiff::{Timestamp, tz::Offset};
use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

#[derive(Debug)]
pub enum StoreError {
    BadRequest(String),
    NotFound(String),
    Internal(anyhow::Error),
}

impl From<anyhow::Error> for StoreError {
    fn from(err: anyhow::Error) -> Self {
        Self::Internal(err)
    }
}

impl From<rusqlite::Error> for StoreError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Internal(err.into())
    }
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadRequest(msg) | Self::NotFound(msg) => f.write_str(msg),
            Self::Internal(err) => write!(f, "{err}"),
        }
    }
}

pub type StoreResult<T> = std::result::Result<T, StoreError>;

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("opening database {}", path.display()))?;
        let store = Self { conn };
        store.init()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let store = Self { conn };
        store.init()?;
        Ok(store)
    }

    fn init(&self) -> Result<()> {
        self.conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS projects (
                 id TEXT PRIMARY KEY,
                 path TEXT NOT NULL UNIQUE,
                 archived INTEGER NOT NULL DEFAULT 0,
                 created_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS tasks (
                 id TEXT PRIMARY KEY,
                 title TEXT NOT NULL,
                 body TEXT,
                 status TEXT NOT NULL,
                 project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
                 due TEXT,
                 wait_until TEXT,
                 recurrence TEXT,
                 created_at TEXT NOT NULL,
                 updated_at TEXT NOT NULL,
                 completed_at TEXT
             );
             CREATE TABLE IF NOT EXISTS task_dependencies (
                 task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                 blocker_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                 PRIMARY KEY (task_id, blocker_id)
             );
             CREATE TABLE IF NOT EXISTS mirrors (
                 id TEXT PRIMARY KEY,
                 source TEXT NOT NULL,
                 repo TEXT NOT NULL,
                 number INTEGER NOT NULL,
                 title TEXT NOT NULL,
                 body TEXT,
                 url TEXT NOT NULL,
                 project_path TEXT,
                 updated_at TEXT NOT NULL,
                 synced_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS mirror_meta (
                 mirror_id TEXT PRIMARY KEY,
                 project_override INTEGER NOT NULL DEFAULT 0,
                 project_path TEXT,
                 due TEXT,
                 wait_until TEXT,
                 notes TEXT,
                 icebox INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS mirror_dependencies (
                 mirror_id TEXT NOT NULL,
                 blocker_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                 PRIMARY KEY (mirror_id, blocker_id)
             );
             CREATE TABLE IF NOT EXISTS notification_log (
                 dedup_key TEXT PRIMARY KEY,
                 sent_at TEXT NOT NULL
             );",
        )?;
        self.ensure_column("mirrors", "body", "TEXT")?;
        self.ensure_column("mirror_meta", "icebox", "INTEGER NOT NULL DEFAULT 0")?;
        Ok(())
    }

    fn ensure_column(&self, table: &str, column: &str, col_def: &str) -> Result<()> {
        let mut stmt = self.conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let exists = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .filter_map(|r| r.ok())
            .any(|name| name == column);
        if !exists {
            self.conn.execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {col_def}"),
                [],
            )?;
        }
        Ok(())
    }

    pub fn health(&self) -> Result<()> {
        let one: i64 = self.conn.query_row("SELECT 1", [], |row| row.get(0))?;
        ensure!(one == 1, "unexpected health check result");
        Ok(())
    }

    pub fn ensure_project(&self, raw_path: &str) -> StoreResult<Project> {
        let normalized =
            normalize_project_path(raw_path).map_err(|e| StoreError::BadRequest(e.to_string()))?;
        let now = now_rfc3339();
        let mut current = String::new();
        for segment in normalized.split('/') {
            if !current.is_empty() {
                current.push('/');
            }
            current.push_str(segment);
            let existing: Option<String> = self
                .conn
                .query_row(
                    "SELECT id FROM projects WHERE path = ?1",
                    params![current],
                    |row| row.get(0),
                )
                .optional()?;
            if existing.is_none() {
                let id = Uuid::now_v7().to_string();
                self.conn.execute(
                    "INSERT INTO projects (id, path, archived, created_at) VALUES (?1, ?2, 0, ?3)",
                    params![id, current, now],
                )?;
            }
        }
        self.get_project_by_path(&normalized)?
            .ok_or_else(|| StoreError::Internal(anyhow!("project disappeared after insert")))
    }

    pub fn get_project_by_path(&self, path: &str) -> StoreResult<Option<Project>> {
        let row = self
            .conn
            .query_row(
                "SELECT id, path, archived, created_at FROM projects WHERE path = ?1",
                params![path],
                row_to_project,
            )
            .optional()?;
        Ok(row)
    }

    pub fn get_project(&self, id: Uuid) -> StoreResult<Project> {
        self.conn
            .query_row(
                "SELECT id, path, archived, created_at FROM projects WHERE id = ?1",
                params![id.to_string()],
                row_to_project,
            )
            .optional()?
            .ok_or_else(|| StoreError::NotFound(format!("project {id} not found")))
    }

    pub fn list_projects(&self, include_archived: bool) -> StoreResult<Vec<Project>> {
        let sql = if include_archived {
            "SELECT id, path, archived, created_at FROM projects ORDER BY path ASC"
        } else {
            "SELECT id, path, archived, created_at FROM projects WHERE archived = 0 ORDER BY path ASC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map([], row_to_project)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn update_project(&self, id: Uuid, patch: UpdateProject) -> StoreResult<Project> {
        let current = self.get_project(id)?;
        let new_path = match patch.path {
            Some(raw) => {
                normalize_project_path(&raw).map_err(|e| StoreError::BadRequest(e.to_string()))?
            }
            None => current.path.clone(),
        };
        let archived = patch.archived.unwrap_or(current.archived);
        if new_path != current.path {
            let conflict: Option<String> = self
                .conn
                .query_row(
                    "SELECT id FROM projects WHERE path = ?1 AND id != ?2",
                    params![new_path, id.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            if conflict.is_some() {
                return Err(StoreError::BadRequest(format!(
                    "project path {new_path:?} already exists"
                )));
            }
        }
        self.conn.execute(
            "UPDATE projects SET path = ?1, archived = ?2 WHERE id = ?3",
            params![new_path, i64::from(archived), id.to_string()],
        )?;
        self.get_project(id)
    }

    pub fn create_task(&self, input: CreateTask, today: Date) -> StoreResult<Task> {
        let title = input.title.trim();
        if title.is_empty() {
            return Err(StoreError::BadRequest("task title cannot be empty".into()));
        }
        if let Some(due) = &input.due {
            parse_date(due).map_err(|e| StoreError::BadRequest(e.to_string()))?;
        }
        if let Some(wait) = &input.wait_until {
            parse_date(wait).map_err(|e| StoreError::BadRequest(e.to_string()))?;
        }
        if let Some(existing_id) = input.id
            && let Some(existing) = self.find_task(existing_id, today)?
        {
            return Ok(existing);
        }
        let project_id = match &input.project {
            Some(raw) if !raw.trim().is_empty() => Some(self.ensure_project(raw)?.id),
            _ => None,
        };
        let id = input.id.unwrap_or_else(Uuid::now_v7);
        let status = input.status.unwrap_or(TaskStatus::Open);
        let now = now_rfc3339();
        let completed_at = (status == TaskStatus::Done).then(|| now.clone());
        let recurrence = input.recurrence.map(|r| r.to_string());

        self.conn.execute(
            "INSERT INTO tasks (id, title, body, status, project_id, due, wait_until, recurrence, created_at, updated_at, completed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id.to_string(),
                title,
                input.body,
                status.as_str(),
                project_id.map(|p| p.to_string()),
                input.due,
                input.wait_until,
                recurrence,
                now,
                now,
                completed_at,
            ],
        )?;

        for blocker in input.depends_on {
            self.add_dependency(id, blocker)?;
        }

        self.get_task(id, today)
    }

    pub fn find_task(&self, id: Uuid, today: Date) -> StoreResult<Option<Task>> {
        let all = self.load_all_tasks(today)?;
        Ok(all.into_iter().find(|t| t.id == id))
    }

    pub fn get_task(&self, id: Uuid, today: Date) -> StoreResult<Task> {
        self.find_task(id, today)?
            .ok_or_else(|| StoreError::NotFound(format!("task {id} not found")))
    }

    pub fn list_tasks(
        &self,
        view: ViewKind,
        project_filter: Option<&str>,
        include_subprojects: bool,
        today: Date,
    ) -> StoreResult<Vec<Task>> {
        let normalized_project = match project_filter {
            Some(raw) if !raw.trim().is_empty() => Some(
                normalize_project_path(raw).map_err(|e| StoreError::BadRequest(e.to_string()))?,
            ),
            _ => None,
        };
        let tasks = self.load_all_tasks(today)?;
        let today_str = today.to_string();
        let mut filtered: Vec<Task> = tasks
            .into_iter()
            .filter(|task| {
                if let Some(filter_path) = &normalized_project {
                    let Some(task_path) = &task.project_path else {
                        return false;
                    };
                    if include_subprojects {
                        if task_path != filter_path
                            && !task_path.starts_with(&format!("{filter_path}/"))
                        {
                            return false;
                        }
                    } else if task_path != filter_path {
                        return false;
                    }
                }
                match view {
                    ViewKind::Inbox => task.status == TaskStatus::Open && task.project_id.is_none(),
                    ViewKind::Ready => task.ready,
                    ViewKind::Due => task.status == TaskStatus::Open && task.due.is_some(),
                    ViewKind::Waiting => {
                        task.status == TaskStatus::Open
                            && task
                                .wait_until
                                .as_deref()
                                .is_some_and(|w| w > today_str.as_str())
                    }
                    ViewKind::Blocked => {
                        task.status == TaskStatus::Open && !task.blocked_by.is_empty()
                    }
                    ViewKind::Icebox => task.status == TaskStatus::Icebox,
                    ViewKind::Done => task.status == TaskStatus::Done,
                    ViewKind::All => true,
                }
            })
            .collect();

        filtered.sort_by(|a, b| match (&a.due, &b.due) {
            (Some(da), Some(db)) => da.cmp(db).then_with(|| a.created_at.cmp(&b.created_at)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.created_at.cmp(&b.created_at),
        });
        Ok(filtered)
    }

    pub fn update_task(&self, id: Uuid, patch: UpdateTask, today: Date) -> StoreResult<Task> {
        let current = self.get_task(id, today)?;
        let title = match patch.title {
            Some(t) => {
                let trimmed = t.trim();
                if trimmed.is_empty() {
                    return Err(StoreError::BadRequest("task title cannot be empty".into()));
                }
                trimmed.to_string()
            }
            None => current.title,
        };
        let body = patch.body.unwrap_or(current.body);
        let status = patch.status.unwrap_or(current.status);
        let project_id = match patch.project {
            Some(Some(raw)) if !raw.trim().is_empty() => Some(self.ensure_project(&raw)?.id),
            Some(_) => None,
            None => current.project_id,
        };
        let due = match patch.due {
            Some(Some(d)) => {
                parse_date(&d).map_err(|e| StoreError::BadRequest(e.to_string()))?;
                Some(d)
            }
            Some(None) => None,
            None => current.due,
        };
        let wait_until = match patch.wait_until {
            Some(Some(w)) => {
                parse_date(&w).map_err(|e| StoreError::BadRequest(e.to_string()))?;
                Some(w)
            }
            Some(None) => None,
            None => current.wait_until,
        };
        let recurrence = match patch.recurrence {
            Some(r) => r.map(|v| v.to_string()),
            None => current.recurrence.map(|v| v.to_string()),
        };
        let now = now_rfc3339();
        let completed_at = match status {
            TaskStatus::Done => current.completed_at.or_else(|| Some(now.clone())),
            TaskStatus::Open | TaskStatus::Icebox => None,
        };

        self.conn.execute(
            "UPDATE tasks
             SET title = ?1, body = ?2, status = ?3, project_id = ?4, due = ?5, wait_until = ?6,
                 recurrence = ?7, updated_at = ?8, completed_at = ?9
             WHERE id = ?10",
            params![
                title,
                body,
                status.as_str(),
                project_id.map(|p| p.to_string()),
                due,
                wait_until,
                recurrence,
                now,
                completed_at,
                id.to_string(),
            ],
        )?;
        self.get_task(id, today)
    }

    pub fn complete_task(&self, id: Uuid, today: Date) -> StoreResult<CompleteTaskResponse> {
        let current = self.get_task(id, today)?;
        if current.status == TaskStatus::Done {
            return Ok(CompleteTaskResponse {
                task: current,
                next_occurrence: None,
            });
        }
        let now = now_rfc3339();
        self.conn.execute(
            "UPDATE tasks SET status = 'done', updated_at = ?1, completed_at = ?1 WHERE id = ?2",
            params![now, id.to_string()],
        )?;
        let done_task = self.get_task(id, today)?;

        let next_occurrence = if let Some(recurrence) = current.recurrence {
            let base_due = current
                .due
                .as_deref()
                .and_then(|d| d.parse::<Date>().ok())
                .unwrap_or(today);
            let next_due_date = recurrence
                .next_after(base_due.max(today))
                .map_err(StoreError::Internal)?;
            let next_wait = match (&current.due, &current.wait_until) {
                (Some(d), Some(w)) => {
                    if let (Ok(due_d), Ok(wait_d)) = (d.parse::<Date>(), w.parse::<Date>()) {
                        let lead = due_d.since(wait_d).ok();
                        lead.and_then(|span| next_due_date.checked_sub(span).ok())
                            .map(|dt| dt.to_string())
                    } else {
                        None
                    }
                }
                (None, Some(w)) => {
                    let base_wait = w.parse::<Date>().unwrap_or(today);
                    recurrence
                        .next_after(base_wait.max(today))
                        .ok()
                        .map(|dt| dt.to_string())
                }
                _ => None,
            };
            let next = self.create_task(
                CreateTask {
                    id: None,
                    title: current.title,
                    body: current.body,
                    status: Some(TaskStatus::Open),
                    project: current.project_path,
                    due: Some(next_due_date.to_string()),
                    wait_until: next_wait,
                    recurrence: Some(recurrence),
                    depends_on: Vec::new(),
                },
                today,
            )?;
            Some(next)
        } else {
            None
        };

        Ok(CompleteTaskResponse {
            task: done_task,
            next_occurrence,
        })
    }

    pub fn reopen_task(&self, id: Uuid, today: Date) -> StoreResult<Task> {
        let _ = self.get_task(id, today)?;
        let now = now_rfc3339();
        self.conn.execute(
            "UPDATE tasks SET status = 'open', updated_at = ?1, completed_at = NULL WHERE id = ?2",
            params![now, id.to_string()],
        )?;
        self.get_task(id, today)
    }

    pub fn delete_task(&self, id: Uuid) -> StoreResult<()> {
        let affected = self
            .conn
            .execute("DELETE FROM tasks WHERE id = ?1", params![id.to_string()])?;
        if affected == 0 {
            return Err(StoreError::NotFound(format!("task {id} not found")));
        }
        Ok(())
    }

    pub fn add_dependency(&self, task_id: Uuid, blocker_id: Uuid) -> StoreResult<()> {
        if task_id == blocker_id {
            return Err(StoreError::BadRequest(
                "a task cannot depend on itself".into(),
            ));
        }
        self.ensure_task_exists(task_id)?;
        self.ensure_task_exists(blocker_id)?;
        if self.path_exists(blocker_id, task_id)? {
            return Err(StoreError::BadRequest(
                "adding this dependency would create a cycle".into(),
            ));
        }
        self.conn.execute(
            "INSERT OR IGNORE INTO task_dependencies (task_id, blocker_id) VALUES (?1, ?2)",
            params![task_id.to_string(), blocker_id.to_string()],
        )?;
        Ok(())
    }

    pub fn remove_dependency(&self, task_id: Uuid, blocker_id: Uuid) -> StoreResult<()> {
        self.ensure_task_exists(task_id)?;
        self.conn.execute(
            "DELETE FROM task_dependencies WHERE task_id = ?1 AND blocker_id = ?2",
            params![task_id.to_string(), blocker_id.to_string()],
        )?;
        Ok(())
    }

    pub fn replace_mirrors(&self, source: &str, items: &[MirroredItem]) -> StoreResult<bool> {
        let before = self.mirror_contents()?;
        self.conn
            .execute("DELETE FROM mirrors WHERE source = ?1", params![source])?;
        for item in items {
            let project_path = match &item.project_path {
                Some(raw) if !raw.trim().is_empty() => Some(self.ensure_project(raw)?.path),
                _ => None,
            };
            self.conn.execute(
                "INSERT INTO mirrors (id, source, repo, number, title, body, url, project_path, updated_at, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    item.id,
                    item.source,
                    item.repo,
                    item.number as i64,
                    item.title,
                    item.body,
                    item.url,
                    project_path,
                    item.updated_at,
                    item.synced_at,
                ],
            )?;
        }
        Ok(self.mirror_contents()? != before)
    }

    fn mirror_contents(&self) -> StoreResult<Vec<MirroredItem>> {
        let mut items = self.list_mirrors(None, true, today_utc())?;
        for item in &mut items {
            item.synced_at.clear();
        }
        Ok(items)
    }

    pub fn list_mirrors(
        &self,
        project_filter: Option<&str>,
        include_subprojects: bool,
        today: Date,
    ) -> StoreResult<Vec<MirroredItem>> {
        let normalized_project = match project_filter {
            Some(raw) if !raw.trim().is_empty() => Some(
                normalize_project_path(raw).map_err(|e| StoreError::BadRequest(e.to_string()))?,
            ),
            _ => None,
        };

        let mut task_statuses: HashMap<Uuid, TaskStatus> = HashMap::new();
        {
            let mut stmt = self.conn.prepare("SELECT id, status FROM tasks")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (id_str, status_str) = row?;
                let id = parse_uuid(&id_str)?;
                let status: TaskStatus = status_str.parse().map_err(StoreError::Internal)?;
                task_statuses.insert(id, status);
            }
        }

        let mut mirror_deps: HashMap<String, Vec<Uuid>> = HashMap::new();
        {
            let mut stmt = self.conn.prepare(
                "SELECT mirror_id, blocker_id FROM mirror_dependencies ORDER BY blocker_id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (mid, bid_str) = row?;
                mirror_deps
                    .entry(mid)
                    .or_default()
                    .push(parse_uuid(&bid_str)?);
            }
        }

        let today_str = today.to_string();
        let mut stmt = self.conn.prepare(
            "SELECT m.id, m.source, m.repo, m.number, m.title, m.body, m.url,
                    CASE WHEN mm.project_override = 1 THEN mm.project_path ELSE m.project_path END,
                    mm.due, mm.wait_until, COALESCE(mm.icebox, 0),
                    m.updated_at, m.synced_at
             FROM mirrors m
             LEFT JOIN mirror_meta mm ON mm.mirror_id = m.id
             ORDER BY m.repo ASC, m.number ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)? as u64,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, i64>(10)? != 0,
                row.get::<_, String>(11)?,
                row.get::<_, String>(12)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                source,
                repo,
                number,
                title,
                body,
                url,
                project_path,
                due,
                wait_until,
                icebox,
                updated_at,
                synced_at,
            ) = row?;
            if let Some(filter_path) = &normalized_project {
                let Some(item_path) = &project_path else {
                    continue;
                };
                if include_subprojects {
                    if item_path != filter_path
                        && !item_path.starts_with(&format!("{filter_path}/"))
                    {
                        continue;
                    }
                } else if item_path != filter_path {
                    continue;
                }
            }
            let depends_on = mirror_deps.remove(&id).unwrap_or_default();
            let blocked_by: Vec<Uuid> = depends_on
                .iter()
                .copied()
                .filter(|blocker_id| task_statuses.get(blocker_id) != Some(&TaskStatus::Done))
                .collect();
            let deferred = wait_until
                .as_deref()
                .is_some_and(|w| w > today_str.as_str());
            let ready = !icebox && !deferred && blocked_by.is_empty();
            out.push(MirroredItem {
                id,
                source,
                repo,
                number,
                title,
                body,
                url,
                project_path,
                due,
                wait_until,
                icebox,
                depends_on,
                blocked_by,
                ready,
                updated_at,
                synced_at,
            });
        }
        Ok(out)
    }

    pub fn update_mirror(&self, patch: UpdateMirror, today: Date) -> StoreResult<MirroredItem> {
        let existing = self
            .list_mirrors(None, true, today)?
            .into_iter()
            .find(|m| m.id == patch.id)
            .ok_or_else(|| StoreError::NotFound(format!("mirror {} not found", patch.id)))?;

        let current_override: (i64, Option<String>) = self
            .conn
            .query_row(
                "SELECT project_override, project_path FROM mirror_meta WHERE mirror_id = ?1",
                params![patch.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .unwrap_or((0, None));

        let (project_override, project_path) = match patch.project {
            Some(Some(raw)) if !raw.trim().is_empty() => {
                (1i64, Some(self.ensure_project(&raw)?.path))
            }
            Some(_) => (1i64, None),
            None => current_override,
        };
        let due = match patch.due {
            Some(Some(d)) => {
                parse_date(&d).map_err(|e| StoreError::BadRequest(e.to_string()))?;
                Some(d)
            }
            Some(None) => None,
            None => existing.due,
        };
        let wait_until = match patch.wait_until {
            Some(Some(w)) => {
                parse_date(&w).map_err(|e| StoreError::BadRequest(e.to_string()))?;
                Some(w)
            }
            Some(None) => None,
            None => existing.wait_until,
        };
        let icebox = patch.icebox.unwrap_or(existing.icebox);

        self.conn.execute(
            "INSERT INTO mirror_meta (mirror_id, project_override, project_path, due, wait_until, icebox)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(mirror_id) DO UPDATE SET
               project_override = excluded.project_override,
               project_path = excluded.project_path,
               due = excluded.due,
               wait_until = excluded.wait_until,
               icebox = excluded.icebox",
            params![
                patch.id,
                project_override,
                project_path,
                due,
                wait_until,
                i64::from(icebox),
            ],
        )?;

        self.list_mirrors(None, true, today)?
            .into_iter()
            .find(|m| m.id == patch.id)
            .ok_or_else(|| StoreError::NotFound(format!("mirror {} not found", patch.id)))
    }

    pub fn add_mirror_dependency(&self, mirror_id: &str, blocker_id: Uuid) -> StoreResult<()> {
        self.ensure_mirror_exists(mirror_id)?;
        self.ensure_task_exists(blocker_id)?;
        self.conn.execute(
            "INSERT OR IGNORE INTO mirror_dependencies (mirror_id, blocker_id) VALUES (?1, ?2)",
            params![mirror_id, blocker_id.to_string()],
        )?;
        Ok(())
    }

    pub fn remove_mirror_dependency(&self, mirror_id: &str, blocker_id: Uuid) -> StoreResult<()> {
        self.ensure_mirror_exists(mirror_id)?;
        self.conn.execute(
            "DELETE FROM mirror_dependencies WHERE mirror_id = ?1 AND blocker_id = ?2",
            params![mirror_id, blocker_id.to_string()],
        )?;
        Ok(())
    }

    fn ensure_mirror_exists(&self, id: &str) -> StoreResult<()> {
        let exists: Option<String> = self
            .conn
            .query_row("SELECT id FROM mirrors WHERE id = ?1", params![id], |row| {
                row.get(0)
            })
            .optional()?;
        if exists.is_none() {
            return Err(StoreError::NotFound(format!("mirror {id} not found")));
        }
        Ok(())
    }

    pub fn was_notified(&self, dedup_key: &str) -> StoreResult<bool> {
        let found: Option<String> = self
            .conn
            .query_row(
                "SELECT dedup_key FROM notification_log WHERE dedup_key = ?1",
                params![dedup_key],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn mark_notified(&self, dedup_key: &str) -> StoreResult<()> {
        let now = now_rfc3339();
        self.conn.execute(
            "INSERT OR IGNORE INTO notification_log (dedup_key, sent_at) VALUES (?1, ?2)",
            params![dedup_key, now],
        )?;
        Ok(())
    }

    fn ensure_task_exists(&self, id: Uuid) -> StoreResult<()> {
        let exists: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM tasks WHERE id = ?1",
                params![id.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(StoreError::NotFound(format!("task {id} not found")));
        }
        Ok(())
    }

    fn path_exists(&self, start: Uuid, target: Uuid) -> StoreResult<bool> {
        let mut stmt = self
            .conn
            .prepare("SELECT task_id, blocker_id FROM task_dependencies")?;
        let mut graph: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        let rows = stmt.query_map([], |row| {
            let t: String = row.get(0)?;
            let b: String = row.get(1)?;
            Ok((t, b))
        })?;
        for row in rows {
            let (t, b) = row?;
            let tid = parse_uuid(&t)?;
            let bid = parse_uuid(&b)?;
            graph.entry(tid).or_default().push(bid);
        }

        let mut visited = HashSet::new();
        let mut queue = VecDeque::from([start]);
        while let Some(node) = queue.pop_front() {
            if node == target {
                return Ok(true);
            }
            if !visited.insert(node) {
                continue;
            }
            if let Some(neighbors) = graph.get(&node) {
                for &next in neighbors {
                    queue.push_back(next);
                }
            }
        }
        Ok(false)
    }

    fn load_all_tasks(&self, today: Date) -> StoreResult<Vec<Task>> {
        let mut projects: HashMap<Uuid, String> = HashMap::new();
        {
            let mut stmt = self.conn.prepare("SELECT id, path FROM projects")?;
            let rows = stmt.query_map([], |row| {
                let id: String = row.get(0)?;
                let path: String = row.get(1)?;
                Ok((id, path))
            })?;
            for row in rows {
                let (id, path) = row?;
                projects.insert(parse_uuid(&id)?, path);
            }
        }

        let mut deps: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT task_id, blocker_id FROM task_dependencies ORDER BY blocker_id")?;
            let rows = stmt.query_map([], |row| {
                let t: String = row.get(0)?;
                let b: String = row.get(1)?;
                Ok((t, b))
            })?;
            for row in rows {
                let (t, b) = row?;
                deps.entry(parse_uuid(&t)?)
                    .or_default()
                    .push(parse_uuid(&b)?);
            }
        }

        let mut raw_tasks = Vec::new();
        let mut status_by_id = HashMap::new();
        {
            let mut stmt = self.conn.prepare(
                "SELECT id, title, body, status, project_id, due, wait_until, recurrence, created_at, updated_at, completed_at
                 FROM tasks",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, Option<String>>(10)?,
                ))
            })?;
            for row in rows {
                let (
                    id_str,
                    title,
                    body,
                    status_str,
                    project_id_str,
                    due,
                    wait_until,
                    rec_str,
                    created_at,
                    updated_at,
                    completed_at,
                ) = row?;
                let id = parse_uuid(&id_str)?;
                let status: TaskStatus = status_str.parse().map_err(StoreError::Internal)?;
                let project_id = match project_id_str {
                    Some(p) => Some(parse_uuid(&p)?),
                    None => None,
                };
                let recurrence = match rec_str {
                    Some(r) => Some(r.parse::<Recurrence>().map_err(StoreError::Internal)?),
                    None => None,
                };
                status_by_id.insert(id, status);
                raw_tasks.push((
                    id,
                    title,
                    body,
                    status,
                    project_id,
                    due,
                    wait_until,
                    recurrence,
                    created_at,
                    updated_at,
                    completed_at,
                ));
            }
        }

        let today_str = today.to_string();
        let mut tasks = Vec::with_capacity(raw_tasks.len());
        for (
            id,
            title,
            body,
            status,
            project_id,
            due,
            wait_until,
            recurrence,
            created_at,
            updated_at,
            completed_at,
        ) in raw_tasks
        {
            let depends_on = deps.remove(&id).unwrap_or_default();
            let blocked_by: Vec<Uuid> = depends_on
                .iter()
                .copied()
                .filter(|blocker_id| status_by_id.get(blocker_id) != Some(&TaskStatus::Done))
                .collect();
            let deferred = wait_until
                .as_deref()
                .is_some_and(|w| w > today_str.as_str());
            let ready = status == TaskStatus::Open && !deferred && blocked_by.is_empty();
            let project_path = project_id.and_then(|pid| projects.get(&pid).cloned());
            tasks.push(Task {
                id,
                title,
                body,
                status,
                project_id,
                project_path,
                due,
                wait_until,
                recurrence,
                depends_on,
                blocked_by,
                ready,
                created_at,
                updated_at,
                completed_at,
            });
        }
        Ok(tasks)
    }
}

fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    let id_str: String = row.get(0)?;
    let path: String = row.get(1)?;
    let archived: i64 = row.get(2)?;
    let created_at: String = row.get(3)?;
    let id = id_str.parse::<Uuid>().map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Project {
        id,
        path,
        archived: archived != 0,
        created_at,
    })
}

fn parse_uuid(s: &str) -> StoreResult<Uuid> {
    s.parse::<Uuid>()
        .map_err(|e| StoreError::Internal(anyhow!("invalid uuid {s:?}: {e}")))
}

pub fn today_utc() -> Date {
    Offset::UTC.to_datetime(Timestamp::now()).date()
}

fn now_rfc3339() -> String {
    Timestamp::now().to_string()
}

pub fn parse_optional_date_override(raw: Option<&str>) -> Result<Date> {
    match raw {
        Some(s) => parse_date(s),
        None => Ok(today_utc()),
    }
}

pub fn validate_view(raw: Option<&str>) -> Result<ViewKind> {
    match raw {
        Some(s) => s.parse(),
        None => Ok(ViewKind::Ready),
    }
}
