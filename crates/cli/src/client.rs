use std::io::BufRead;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use hop_api::keys::{
    HEADER_SIGNATURE, HEADER_TIMESTAMP, HEADER_VIEW, PrivateKey, read_key, sign_request,
};
use hop_api::{
    AddDependency, CompleteTaskResponse, CreateProject, CreateTask, MirroredItem, Project, Task,
    UpdateProject, UpdateTask, ViewKind,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use uuid::Uuid;

use crate::config::CliConfig;

const EVENT_SILENCE_LIMIT: Duration = Duration::from_secs(45);

pub struct Client {
    base_url: String,
    view: String,
    key: PrivateKey,
    agent: ureq::Agent,
}

impl Client {
    pub fn from_config(cfg: &CliConfig) -> Result<Self> {
        let key = read_key(&cfg.key)?;
        Ok(Self {
            base_url: cfg.server.clone(),
            view: cfg.name.clone(),
            key,
            agent: ureq::Agent::config_builder()
                .http_status_as_error(false)
                .build()
                .into(),
        })
    }

    pub fn list_tasks(&self, view: ViewKind, project: Option<&str>) -> Result<Vec<Task>> {
        let mut path = format!("/v1/tasks?view={}", view.as_str());
        if let Some(proj) = project {
            path.push_str("&project=");
            path.push_str(&percent_encode(proj));
        }
        self.request_json("GET", &path, None::<&()>)
    }

    pub fn get_task(&self, id: Uuid) -> Result<Task> {
        self.request_json("GET", &format!("/v1/tasks/{id}"), None::<&()>)
    }

    pub fn create_task(&self, input: &CreateTask) -> Result<Task> {
        self.request_json("POST", "/v1/tasks", Some(input))
    }

    pub fn update_task(&self, id: Uuid, patch: &UpdateTask) -> Result<Task> {
        self.request_json("PATCH", &format!("/v1/tasks/{id}"), Some(patch))
    }

    pub fn complete_task(&self, id: Uuid) -> Result<CompleteTaskResponse> {
        self.request_json("POST", &format!("/v1/tasks/{id}/done"), None::<&()>)
    }

    pub fn reopen_task(&self, id: Uuid) -> Result<Task> {
        self.request_json("POST", &format!("/v1/tasks/{id}/reopen"), None::<&()>)
    }

    pub fn delete_task(&self, id: Uuid) -> Result<()> {
        self.request_empty("DELETE", &format!("/v1/tasks/{id}"), None::<&()>)
    }

    pub fn add_dependency(&self, id: Uuid, blocker_id: Uuid) -> Result<()> {
        self.request_empty(
            "POST",
            &format!("/v1/tasks/{id}/dependencies"),
            Some(&AddDependency { blocker_id }),
        )
    }

    pub fn remove_dependency(&self, id: Uuid, blocker_id: Uuid) -> Result<()> {
        self.request_empty(
            "DELETE",
            &format!("/v1/tasks/{id}/dependencies/{blocker_id}"),
            None::<&()>,
        )
    }

    pub fn list_projects(&self, include_archived: bool) -> Result<Vec<Project>> {
        let path = if include_archived {
            "/v1/projects?include_archived=true"
        } else {
            "/v1/projects"
        };
        self.request_json("GET", path, None::<&()>)
    }

    pub fn create_project(&self, path: &str) -> Result<Project> {
        self.request_json(
            "POST",
            "/v1/projects",
            Some(&CreateProject {
                path: path.to_string(),
            }),
        )
    }

    pub fn update_project(&self, id: Uuid, patch: &UpdateProject) -> Result<Project> {
        self.request_json("PATCH", &format!("/v1/projects/{id}"), Some(patch))
    }

    pub fn list_mirrors(&self, project: Option<&str>) -> Result<Vec<MirroredItem>> {
        let mut path = "/v1/mirrors".to_string();
        if let Some(proj) = project {
            path.push_str("?project=");
            path.push_str(&percent_encode(proj));
        }
        self.request_json("GET", &path, None::<&()>)
    }

    pub fn events(&self) -> Result<Events> {
        let mut resp = self.send("GET", "/v1/events", None::<&()>)?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.body_mut().read_to_string()?;
            bail!("server returned {status}: {text}");
        }
        let reader = std::io::BufReader::new(resp.into_body().into_reader());
        let (lines, rx) = mpsc::channel();
        thread::spawn(move || {
            for line in reader.lines() {
                let Ok(line) = line else { break };
                if lines.send(line.starts_with("event:")).is_err() {
                    break;
                }
            }
        });
        Ok(Events { rx })
    }

    fn send<B: Serialize>(
        &self,
        method: &str,
        path_and_query: &str,
        body: Option<&B>,
    ) -> Result<ureq::http::Response<ureq::Body>> {
        let bytes = match body {
            Some(b) => serde_json::to_vec(b)?,
            None => Vec::new(),
        };
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs() as i64;
        let sig = sign_request(&self.key, ts, method, path_and_query, &bytes)?;
        let url = format!("{}{}", self.base_url, path_and_query);

        let resp = match method {
            "GET" => self
                .agent
                .get(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .call()?,
            "DELETE" => self
                .agent
                .delete(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .call()?,
            "POST" => self
                .agent
                .post(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .header("content-type", "application/json")
                .send(&bytes)?,
            "PATCH" => self
                .agent
                .patch(&url)
                .header(HEADER_VIEW, &self.view)
                .header(HEADER_TIMESTAMP, ts.to_string())
                .header(HEADER_SIGNATURE, &sig)
                .header("content-type", "application/json")
                .send(&bytes)?,
            _ => bail!("unsupported method {method}"),
        };
        Ok(resp)
    }

    fn request_json<B: Serialize, T: DeserializeOwned>(
        &self,
        method: &str,
        path_and_query: &str,
        body: Option<&B>,
    ) -> Result<T> {
        let mut resp = self.send(method, path_and_query, body)?;
        let status = resp.status();
        let text = resp.body_mut().read_to_string()?;
        if !status.is_success() {
            bail!("server returned {status}: {text}");
        }
        serde_json::from_str(&text)
            .with_context(|| format!("decoding response from {path_and_query}"))
    }

    fn request_empty<B: Serialize>(
        &self,
        method: &str,
        path_and_query: &str,
        body: Option<&B>,
    ) -> Result<()> {
        let mut resp = self.send(method, path_and_query, body)?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.body_mut().read_to_string()?;
            bail!("server returned {status}: {text}");
        }
        Ok(())
    }
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub struct Events {
    rx: mpsc::Receiver<bool>,
}

impl Events {
    pub fn next_change(&self) -> Result<()> {
        loop {
            match self.rx.recv_timeout(EVENT_SILENCE_LIMIT) {
                Ok(true) => break,
                Ok(false) => continue,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    bail!("lost the server: no keep-alive for {EVENT_SILENCE_LIMIT:?}")
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    bail!("the server closed the event stream")
                }
            }
        }
        while self.rx.try_recv().is_ok() {}
        Ok(())
    }
}
