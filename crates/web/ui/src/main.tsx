import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import "./style.css";

import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { del, get, HttpError, patch, post } from "./api";
import { logInWithPasskey, pairWithExistingPasskey, registerPasskey } from "./passkey";
import type { Device, MeResponse, MirroredItem, Project, Task, TaskStatus, ViewKind } from "./types";

type AuthMode = "loading" | "pair" | "login" | "ready";
type Section = ViewKind | "mirrors" | "settings";

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function AuthView({ mode, onAuthenticated }: { mode: "pair" | "login"; onAuthenticated: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "pair") return;
    let active = true;
    const hint = navigator.userAgent.includes("Mobile") ? "Phone" : "Browser";
    post<{ code: string; approved: boolean; has_passkey: boolean }>("/api/pair/start", { hint })
      .then((res) => {
        if (!active) return;
        setCode(res.code);
        setApproved(res.approved);
        setHasPasskey(res.has_passkey);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });

    const timer = window.setInterval(async () => {
      try {
        const st = await get<{ approved: boolean; has_passkey: boolean }>("/api/pair/status");
        if (!active) return;
        setApproved(st.approved);
        setHasPasskey(st.has_passkey);
      } catch {
      }
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [mode]);

  async function handleAction(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="auth-shell">
      <div class="auth-card">
        <img class="auth-logo" src="/wordmark-dark.svg" alt="hop" />
        {error && <div class="error-banner">{error}</div>}
        {mode === "login" ? (
          <>
            <h1 class="auth-title">Welcome back</h1>
            <p class="auth-copy">Sign in with your passkey to open hop.</p>
            <button
              class="btn btn-primary"
              disabled={busy}
              onClick={() => handleAction(logInWithPasskey)}
            >
              {busy ? "Waiting for passkey..." : "Sign in with passkey"}
            </button>
          </>
        ) : !approved ? (
          <>
            <h1 class="auth-title">Approve this device</h1>
            <p class="auth-copy">
              Approve this code from an existing device, or run{" "}
              <code>hop-web approve {code ?? "..."}</code> in the container.
            </p>
            <div class="pair-code">{code ?? "---- ----"}</div>
          </>
        ) : (
          <>
            <h1 class="auth-title">Device approved</h1>
            <p class="auth-copy">Finish setup by registering or verifying a passkey.</p>
            <button
              class="btn btn-primary"
              disabled={busy}
              onClick={() => handleAction(registerPasskey)}
            >
              {busy ? "Waiting for passkey..." : "Create passkey"}
            </button>
            {hasPasskey && (
              <button
                class="btn"
                disabled={busy}
                onClick={() => handleAction(pairWithExistingPasskey)}
              >
                Use existing passkey
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function App() {
  const [auth, setAuth] = useState<AuthMode>("loading");
  const [me, setMe] = useState<MeResponse["device"] | null>(null);
  const [section, setSection] = useState<Section>("ready");
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [mirrors, setMirrors] = useState<MirroredItem[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [editing, setEditing] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState("");
  const [newProject, setNewProject] = useState("");
  const [newDue, setNewDue] = useState("");
  const [newWait, setNewWait] = useState("");

  const [approveCode, setApproveCode] = useState("");
  const [approveName, setApproveName] = useState("");

  async function checkAuth() {
    try {
      const res = await get<MeResponse>("/api/me");
      setMe(res.device);
      setAuth("ready");
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        try {
          const parsed = JSON.parse(err.body) as { next?: string };
          setAuth(parsed.next === "login" ? "login" : "pair");
          return;
        } catch {
        }
      }
      setAuth("pair");
    }
  }

  async function loadData() {
    try {
      const [allTasks, allProjects, allMirrors] = await Promise.all([
        get<Task[]>("/api/tasks?view=all"),
        get<Project[]>("/api/projects"),
        get<MirroredItem[]>("/api/mirrors"),
      ]);
      setTasks(allTasks);
      setProjects(allProjects);
      setMirrors(allMirrors);
      setEditing((curr) => (curr ? allTasks.find((t) => t.id === curr.id) ?? null : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function loadDevices() {
    try {
      setDevices(await get<Device[]>("/api/devices"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    checkAuth();
  }, []);

  useEffect(() => {
    if (auth !== "ready") return;
    loadData();
    const es = new EventSource("/api/events");
    es.onmessage = () => loadData();
    for (const kind of ["task.created", "task.updated", "task.deleted", "task.completed", "project.created", "project.updated", "mirrors.synced"]) {
      es.addEventListener(kind, () => loadData());
    }
    return () => es.close();
  }, [auth]);

  useEffect(() => {
    if (auth === "ready" && section === "settings") {
      loadDevices();
    }
  }, [auth, section]);

  const today = todayIso();

  const counts = useMemo(() => {
    let inbox = 0;
    let ready = 0;
    let due = 0;
    let waiting = 0;
    let blocked = 0;
    let icebox = 0;
    for (const t of tasks) {
      if (t.status === "open" && !t.project_id) inbox++;
      if (t.ready) ready++;
      if (t.status === "open" && t.due) due++;
      if (t.status === "open" && t.wait_until && t.wait_until > today) waiting++;
      if (t.status === "open" && t.blocked_by.length > 0) blocked++;
      if (t.status === "icebox") icebox++;
    }
    return { inbox, ready, due, waiting, blocked, icebox };
  }, [tasks, today]);

  const visibleTasks = useMemo(() => {
    const filtered = tasks.filter((t) => {
      if (selectedProject) {
        if (!t.project_path) return false;
        if (t.project_path !== selectedProject && !t.project_path.startsWith(`${selectedProject}/`)) {
          return false;
        }
        return t.status !== "done";
      }
      switch (section) {
        case "inbox":
          return t.status === "open" && !t.project_id;
        case "ready":
          return t.ready;
        case "due":
          return t.status === "open" && Boolean(t.due);
        case "waiting":
          return t.status === "open" && Boolean(t.wait_until && t.wait_until > today);
        case "blocked":
          return t.status === "open" && t.blocked_by.length > 0;
        case "icebox":
          return t.status === "icebox";
        case "done":
          return t.status === "done";
        default:
          return true;
      }
    });
    return filtered.sort((a, b) => {
      if (a.due && b.due) return a.due.localeCompare(b.due);
      if (a.due) return -1;
      if (b.due) return 1;
      return a.created_at.localeCompare(b.created_at);
    });
  }, [tasks, section, selectedProject, today]);

  const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  async function handleCapture(e: Event) {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    setError(null);
    try {
      await post("/api/tasks", {
        title,
        project: (newProject.trim() || selectedProject) || null,
        due: newDue || null,
        wait_until: newWait || null,
        status: section === "icebox" ? "icebox" : "open",
      });
      setNewTitle("");
      setNewDue("");
      setNewWait("");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function toggleDone(task: Task) {
    setError(null);
    try {
      if (task.status === "done") {
        await post(`/api/tasks/${task.id}/reopen`);
      } else {
        await post(`/api/tasks/${task.id}/done`);
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleApproveDevice(e: Event) {
    e.preventDefault();
    if (!approveCode.trim()) return;
    setError(null);
    try {
      await post("/api/devices/approve", {
        code: approveCode.trim(),
        name: approveName.trim() || null,
      });
      setApproveCode("");
      setApproveName("");
      await loadDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (auth === "loading") {
    return <div class="auth-shell">Loading...</div>;
  }
  if (auth === "pair" || auth === "login") {
    return <AuthView mode={auth} onAuthenticated={() => checkAuth()} />;
  }

  const visibleMirrors = useMemo(() => {
    if (selectedProject) {
      return mirrors.filter(
        (m) =>
          m.project_path === selectedProject ||
          Boolean(m.project_path && m.project_path.startsWith(`${selectedProject}/`)),
      );
    }
    if (section === "mirrors") {
      return mirrors;
    }
    return [];
  }, [mirrors, selectedProject, section]);

  const heading = selectedProject
    ? selectedProject
    : section === "settings"
      ? "Devices & settings"
      : section === "mirrors"
        ? "GitHub"
        : section.charAt(0).toUpperCase() + section.slice(1);

  return (
    <div class="layout">
      <aside class="sidebar">
        <div class="brand">
          <img src="/wordmark-dark.svg" alt="hop" />
        </div>
        <nav class="nav-group">
          {(
            [
              ["inbox", "Inbox", counts.inbox],
              ["ready", "Ready", counts.ready],
              ["due", "Due", counts.due],
              ["waiting", "Waiting", counts.waiting],
              ["blocked", "Blocked", counts.blocked],
              ["icebox", "Icebox", counts.icebox],
              ["mirrors", "GitHub", mirrors.length],
              ["done", "Done", null],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              class={`nav-item ${!selectedProject && section === key ? "active" : ""}`}
              onClick={() => {
                setSelectedProject(null);
                setSection(key);
              }}
            >
              <span>{label}</span>
              {count !== null && count > 0 && <span class="nav-count">{count}</span>}
            </button>
          ))}
        </nav>

        <div class="nav-group">
          <div class="nav-label">Projects</div>
          {projects.map((p) => (
            <button
              key={p.id}
              class={`nav-item ${selectedProject === p.path ? "active" : ""}`}
              onClick={() => {
                setSelectedProject(p.path);
                setSection("all");
              }}
            >
              <span>{p.path}</span>
            </button>
          ))}
        </div>

        <div class="nav-group" style={{ marginTop: "auto" }}>
          <button
            class={`nav-item ${!selectedProject && section === "settings" ? "active" : ""}`}
            onClick={() => {
              setSelectedProject(null);
              setSection("settings");
            }}
          >
            <span>Devices</span>
            <span class="nav-count">{me?.name}</span>
          </button>
        </div>
      </aside>

      <main class="main">
        <div class="main-header">
          <h1 class="main-title">{heading}</h1>
        </div>
        {error && <div class="error-banner">{error}</div>}

        {section === "settings" && !selectedProject ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
            <form class="capture-form" onSubmit={handleApproveDevice}>
              <input
                type="text"
                placeholder="Approval code (e.g. ABCD EFGH)"
                value={approveCode}
                onInput={(e) => setApproveCode((e.target as HTMLInputElement).value)}
              />
              <input
                type="text"
                placeholder="Device name (optional)"
                value={approveName}
                onInput={(e) => setApproveName((e.target as HTMLInputElement).value)}
              />
              <button class="btn btn-primary" type="submit">
                Approve device
              </button>
            </form>
            <div class="dep-list">
              {devices.map((d) => (
                <div class="dep-item" key={d.id}>
                  <div>
                    <strong>{d.name}</strong>{" "}
                    <span class="pill">{d.acts ? "read-write" : "read-only"}</span>
                  </div>
                  {d.id !== me?.id && (
                    <button
                      class="btn btn-danger"
                      onClick={async () => {
                        await del(`/api/devices/${d.id}`);
                        await loadDevices();
                      }}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <>
            {section !== "mirrors" && (
              <form class="capture-form" onSubmit={handleCapture}>
                <input
                  type="text"
                  placeholder="Add a task..."
                  value={newTitle}
                  onInput={(e) => setNewTitle((e.target as HTMLInputElement).value)}
                />
                {!selectedProject && (
                  <input
                    type="text"
                    placeholder="project/path"
                    style={{ maxWidth: "150px" }}
                    value={newProject}
                    onInput={(e) => setNewProject((e.target as HTMLInputElement).value)}
                  />
                )}
                <input
                  type="date"
                  title="Due date"
                  value={newDue}
                  onInput={(e) => setNewDue((e.target as HTMLInputElement).value)}
                />
                <input
                  type="date"
                  title="Wait until"
                  value={newWait}
                  onInput={(e) => setNewWait((e.target as HTMLInputElement).value)}
                />
                <button class="btn btn-primary" type="submit">
                  Add
                </button>
              </form>
            )}

            {visibleTasks.length === 0 && visibleMirrors.length === 0 ? (
              <div class="empty">Nothing here right now.</div>
            ) : (
              <div class="task-list">
                {visibleTasks.map((task) => {
                  const overdue = Boolean(task.due && task.due < today && task.status === "open");
                  return (
                    <div class="task-row" key={task.id}>
                      <button
                        class={`check-btn ${task.status === "done" ? "done" : ""}`}
                        onClick={() => toggleDone(task)}
                        title={task.status === "done" ? "Reopen" : "Complete"}
                      >
                        {task.status === "done" ? "✓" : ""}
                      </button>
                      <div class="task-content" onClick={() => setEditing(task)}>
                        <div class={`task-title ${task.status === "done" ? "done" : ""}`}>
                          {task.title}
                        </div>
                        <div class="task-meta">
                          {task.project_path && <span class="pill">{task.project_path}</span>}
                          {task.due && (
                            <span class={`pill ${overdue ? "pill-overdue" : "pill-due"}`}>
                              due {task.due}
                            </span>
                          )}
                          {task.wait_until && task.wait_until > today && (
                            <span class="pill">wait {task.wait_until}</span>
                          )}
                          {task.recurrence && <span class="pill">every {task.recurrence}</span>}
                          {task.blocked_by.length > 0 && (
                            <span class="pill pill-blocked">
                              blocked by{" "}
                              {task.blocked_by
                                .map((id) => taskById.get(id)?.title ?? id.slice(0, 8))
                                .join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {visibleMirrors.map((item) => (
                  <a
                    class="task-row"
                    key={item.id}
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ textDecoration: "none" }}
                  >
                    <div class="task-content">
                      <div class="task-title">{item.title}</div>
                      <div class="task-meta">
                        <span class="pill pill-blocked">
                          {item.repo}#{item.number}
                        </span>
                        {item.project_path && <span class="pill">{item.project_path}</span>}
                        <span class="pill">read-only ↗</span>
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </>
        )}
      </main>

      {editing && (
        <TaskDrawer
          task={editing}
          allTasks={tasks}
          onClose={() => setEditing(null)}
          onChanged={loadData}
          onError={setError}
        />
      )}
    </div>
  );
}

function TaskDrawer({
  task,
  allTasks,
  onClose,
  onChanged,
  onError,
}: {
  task: Task;
  allTasks: Task[];
  onClose: () => void;
  onChanged: () => Promise<void>;
  onError: (msg: string | null) => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [body, setBody] = useState(task.body ?? "");
  const [project, setProject] = useState(task.project_path ?? "");
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [due, setDue] = useState(task.due ?? "");
  const [waitUntil, setWaitUntil] = useState(task.wait_until ?? "");
  const [recurrence, setRecurrence] = useState(task.recurrence ?? "");
  const [blockerPick, setBlockerPick] = useState("");

  useEffect(() => {
    setTitle(task.title);
    setBody(task.body ?? "");
    setProject(task.project_path ?? "");
    setStatus(task.status);
    setDue(task.due ?? "");
    setWaitUntil(task.wait_until ?? "");
    setRecurrence(task.recurrence ?? "");
  }, [task.id, task.updated_at]);

  const byId = new Map(allTasks.map((t) => [t.id, t]));
  const availableBlockers = allTasks.filter(
    (t) => t.id !== task.id && !task.depends_on.includes(t.id) && t.status !== "done",
  );

  async function save(e: Event) {
    e.preventDefault();
    onError(null);
    try {
      await patch(`/api/tasks/${task.id}`, {
        title,
        body: body.trim() ? body : null,
        status,
        project: project.trim() ? project.trim() : null,
        due: due || null,
        wait_until: waitUntil || null,
        recurrence: recurrence.trim() ? recurrence.trim() : null,
      });
      await onChanged();
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div class="modal-backdrop" onClick={onClose}>
      <form class="drawer" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div class="field">
          <label>Title</label>
          <input value={title} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} />
        </div>
        <div class="field">
          <label>Notes (Markdown)</label>
          <textarea value={body} onInput={(e) => setBody((e.target as HTMLTextAreaElement).value)} />
        </div>
        <div class="row-2">
          <div class="field">
            <label>Project</label>
            <input
              placeholder="Inbox"
              value={project}
              onInput={(e) => setProject((e.target as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <label>Status</label>
            <select
              value={status}
              onChange={(e) => setStatus((e.target as HTMLSelectElement).value as TaskStatus)}
            >
              <option value="open">Open</option>
              <option value="icebox">Icebox</option>
              <option value="done">Done</option>
            </select>
          </div>
        </div>
        <div class="row-2">
          <div class="field">
            <label>Due</label>
            <input
              type="date"
              value={due}
              onInput={(e) => setDue((e.target as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <label>Wait until</label>
            <input
              type="date"
              value={waitUntil}
              onInput={(e) => setWaitUntil((e.target as HTMLInputElement).value)}
            />
          </div>
        </div>
        <div class="field">
          <label>Recurrence (daily, weekly:mon, monthly:1, yearly:01-15)</label>
          <input
            placeholder="none"
            value={recurrence}
            onInput={(e) => setRecurrence((e.target as HTMLInputElement).value)}
          />
        </div>
        <div class="field">
          <label>Depends on</label>
          <div class="dep-list">
            {task.depends_on.map((id) => (
              <div class="dep-item" key={id}>
                <span>{byId.get(id)?.title ?? id}</span>
                <button
                  type="button"
                  class="btn"
                  onClick={async () => {
                    await del(`/api/tasks/${task.id}/dependencies/${id}`);
                    await onChanged();
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
            <select
              style={{ flex: 1 }}
              value={blockerPick}
              onChange={(e) => setBlockerPick((e.target as HTMLSelectElement).value)}
            >
              <option value="">Add blocker...</option>
              {availableBlockers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              class="btn"
              disabled={!blockerPick}
              onClick={async () => {
                if (!blockerPick) return;
                onError(null);
                try {
                  await post(`/api/tasks/${task.id}/dependencies`, { blocker_id: blockerPick });
                  setBlockerPick("");
                  await onChanged();
                } catch (err) {
                  onError(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Add
            </button>
          </div>
        </div>
        <div class="drawer-actions">
          <button
            type="button"
            class="btn btn-danger"
            onClick={async () => {
              await del(`/api/tasks/${task.id}`);
              await onChanged();
              onClose();
            }}
          >
            Delete
          </button>
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="button" class="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" class="btn btn-primary">
              Save
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

render(<App />, document.getElementById("app")!);
