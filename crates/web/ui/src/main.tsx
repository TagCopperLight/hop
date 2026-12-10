import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import "./style.css";

import { render } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { get, HttpError, post } from "./api";
import { CaptureBar } from "./capture";
import { todayIso } from "./dates";
import { DevicesPage } from "./devices";
import { TaskDrawer } from "./drawer";
import { LoginScreen, PairScreen } from "./entry";
import { MirrorDrawer } from "./mirror_drawer";
import { routeHref, useRoute } from "./router";
import { TaskViews } from "./tasks";
import type { Device, MeResponse, MirroredItem, Project, Task, ViewKind } from "./types";
import { ChevronIcon, KeyText, MenuIcon, SettingsIcon, Sheet, Toasts, toastErr, toastOk } from "./ui";

type AuthMode = "loading" | "pair" | "login" | "ready";

interface ProjectNode {
  path: string;
  name: string;
  archived: boolean;
  count: number;
  children: ProjectNode[];
}

function buildProjectTree(
  projects: Project[],
  tasks: Task[],
  mirrors: MirroredItem[],
  showArchived: boolean,
): ProjectNode[] {
  const filtered = projects.filter((p) => showArchived || !p.archived);
  const byPath = new Map<string, ProjectNode>();

  const countFor = (path: string) => {
    const prefix = `${path}/`;
    const taskCount = tasks.filter(
      (t) =>
        t.status === "open" &&
        t.ready &&
        (t.project_path === path || (t.project_path?.startsWith(prefix) ?? false)),
    ).length;
    const mirrorCount = mirrors.filter(
      (m) =>
        m.ready &&
        (m.project_path === path || (m.project_path?.startsWith(prefix) ?? false)),
    ).length;
    return taskCount + mirrorCount;
  };

  for (const p of filtered) {
    const slash = p.path.lastIndexOf("/");
    byPath.set(p.path, {
      path: p.path,
      name: slash === -1 ? p.path : p.path.slice(slash + 1),
      archived: p.archived,
      count: countFor(p.path),
      children: [],
    });
  }

  const roots: ProjectNode[] = [];
  for (const node of byPath.values()) {
    const slash = node.path.lastIndexOf("/");
    const parentPath = slash === -1 ? null : node.path.slice(0, slash);
    const parent = parentPath ? byPath.get(parentPath) : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortTree = (nodes: ProjectNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name));
    for (const n of nodes) sortTree(n.children);
  };
  sortTree(roots);
  return roots;
}

function ProjectTreeList({
  nodes,
  depth,
  activePath,
  expanded,
  onToggle,
  onSelect,
}: {
  nodes: ProjectNode[];
  depth: number;
  activePath: string | null;
  expanded: Record<string, boolean>;
  onToggle: (path: string) => void;
  onSelect?: () => void;
}) {
  return (
    <>
      {nodes.map((node) => {
        const hasChildren = node.children.length > 0;
        const isOpen = Boolean(expanded[node.path]);
        const isActive = activePath === node.path;
        return (
          <div key={node.path} class={`proj-branch depth-${Math.min(depth, 3)}`}>
            <div class={`proj-row ${isActive ? "active" : ""} ${node.archived ? "archived" : ""}`}>
              {hasChildren ? (
                <button
                  type="button"
                  class="proj-chev"
                  aria-label={isOpen ? `Collapse ${node.name}` : `Expand ${node.name}`}
                  onClick={() => onToggle(node.path)}
                >
                  <ChevronIcon open={isOpen} />
                </button>
              ) : (
                <span class="proj-chev-spacer" aria-hidden="true" />
              )}
              <a
                href={routeHref({ kind: "project", path: node.path })}
                class="proj-link"
                onClick={() => onSelect?.()}
              >
                <span class="proj-name">{node.name}</span>
                {node.count > 0 && <span class="nav-count">{node.count}</span>}
              </a>
            </div>
            {hasChildren && isOpen && (
              <ProjectTreeList
                nodes={node.children}
                depth={depth + 1}
                activePath={activePath}
                expanded={expanded}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

function Shell({ me, onSessionExpired }: { me: MeResponse["device"]; onSessionExpired: () => void }) {
  const route = useRoute();
  const [today, setToday] = useState(todayIso);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [mirrors, setMirrors] = useState<MirroredItem[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [editing, setEditing] = useState<Task | null>(null);
  const [editingMirror, setEditingMirror] = useState<MirroredItem | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [showArchived, setShowArchived] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const captureInputRef = useRef<HTMLInputElement>(null);

  const canAct = me.acts;

  const isSecondaryRoute =
    route.kind === "mirrors" ||
    (route.kind === "view" && ["due", "waiting", "blocked", "done"].includes(route.view));

  useEffect(() => {
    if (isSecondaryRoute) setMoreOpen(true);
  }, [isSecondaryRoute]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = todayIso();
      setToday((prev) => (prev === next ? prev : next));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadData = useCallback(async () => {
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
      setEditingMirror((curr) => (curr ? allMirrors.find((m) => m.id === curr.id) ?? null : null));
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        onSessionExpired();
        return;
      }
      toastErr(err);
    }
  }, [onSessionExpired]);

  const loadDevices = useCallback(async () => {
    try {
      setDevices(await get<Device[]>("/api/devices"));
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        onSessionExpired();
        return;
      }
      toastErr(err);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    loadData();
    const es = new EventSource("/api/events");
    const refresh = () => loadData();
    es.onopen = () => setDisconnected(false);
    es.onmessage = refresh;
    for (const kind of [
      "task.created",
      "task.updated",
      "task.deleted",
      "task.completed",
      "project.created",
      "project.updated",
      "mirrors.synced",
    ]) {
      es.addEventListener(kind, refresh);
    }
    es.onerror = () => {
      setDisconnected(true);
    };
    return () => es.close();
  }, [loadData]);

  useEffect(() => {
    if (route.kind === "settings") {
      loadDevices();
    }
  }, [route, loadDevices]);

  const counts = useMemo(() => {
    let inbox = 0;
    let ready = 0;
    let due = 0;
    let waiting = 0;
    let blocked = 0;
    let icebox = 0;
    let done = 0;
    let noProjectReady = 0;
    for (const t of tasks) {
      if (t.status === "done") {
        done++;
        continue;
      }
      if (t.status === "icebox") {
        icebox++;
        continue;
      }
      if (t.project_id === null) {
        inbox++;
        if (t.ready) noProjectReady++;
      }
      if (t.ready) ready++;
      if (t.due !== null) due++;
      if (t.wait_until !== null && t.wait_until > today) waiting++;
      if (t.blocked_by.length > 0) blocked++;
    }
    for (const m of mirrors) {
      if (m.icebox) {
        icebox++;
        continue;
      }
      if (m.project_path === null && m.ready) noProjectReady++;
      if (m.ready) ready++;
      if (m.due !== null) due++;
      if (m.wait_until !== null && m.wait_until > today) waiting++;
      if (m.blocked_by.length > 0) blocked++;
    }
    return { inbox, ready, due, waiting, blocked, icebox, done, mirrors: mirrors.length, noProjectReady };
  }, [tasks, mirrors, today]);

  const projectTree = useMemo(
    () => buildProjectTree(projects, tasks, mirrors, showArchived),
    [projects, tasks, mirrors, showArchived],
  );
  const archivedCount = useMemo(() => projects.filter((p) => p.archived).length, [projects]);

  const toggleDone = useCallback(
    async (task: Task) => {
      if (!canAct) return;
      try {
        if (task.status === "done") {
          await post(`/api/tasks/${task.id}/reopen`, {});
          await loadData();
          toastOk(`Reopened “${task.title}”`);
        } else {
          await post(`/api/tasks/${task.id}/done`, {});
          await loadData();
          toastOk(`Completed “${task.title}”`, {
            label: "Undo",
            run: async () => {
              await post(`/api/tasks/${task.id}/reopen`, {});
              await loadData();
            },
          });
        }
      } catch (err) {
        toastErr(err);
      }
    },
    [canAct, loadData],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (editing || editingMirror || mobileMenu) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      if (event.key === "/" && canAct && captureInputRef.current) {
        event.preventDefault();
        captureInputRef.current.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editing, editingMirror, mobileMenu, canAct]);

  const pageTitle = useMemo(() => {
    if (route.kind === "home") return "Home";
    if (route.kind === "no-project") return "No project";
    if (route.kind === "project") return route.path;
    if (route.kind === "mirrors") return "GitHub";
    if (route.kind === "settings") return "Settings";
    const labels: Record<ViewKind, string> = {
      inbox: "Inbox",
      ready: "Ready",
      due: "Due",
      waiting: "Waiting",
      blocked: "Blocked",
      icebox: "Icebox",
      done: "Done",
      all: "All",
    };
    return labels[route.view];
  }, [route]);

  const showCapture =
    canAct &&
    route.kind !== "settings" &&
    route.kind !== "mirrors" &&
    !(route.kind === "view" && route.view === "done");

  const activeProjectPath = route.kind === "project" ? route.path : null;

  useEffect(() => {
    if (!activeProjectPath) return;
    const parts = activeProjectPath.split("/");
    setExpandedProjects((prev) => {
      const next = { ...prev };
      for (let i = 1; i < parts.length; i++) next[parts.slice(0, i).join("/")] = true;
      return next;
    });
  }, [activeProjectPath]);

  const sidebarContent = (onSelect?: () => void) => (
    <>
      <div class="nav-section">
        <a
          href="/"
          class={`nav-item ${route.kind === "home" ? "active" : ""}`}
          onClick={() => onSelect?.()}
        >
          <span>Home</span>
        </a>
        <a
          href="/ready"
          class={`nav-item ${route.kind === "view" && route.view === "ready" ? "active" : ""}`}
          onClick={() => onSelect?.()}
        >
          <span>Ready</span>
          {counts.ready > 0 && <span class="nav-count">{counts.ready}</span>}
        </a>
        <a
          href="/icebox"
          class={`nav-item ${route.kind === "view" && route.view === "icebox" ? "active" : ""}`}
          onClick={() => onSelect?.()}
        >
          <span>Icebox</span>
          {counts.icebox > 0 && <span class="nav-count">{counts.icebox}</span>}
        </a>
      </div>

      <div class="nav-section projects-section">
        <div class="nav-group-head">
          <span class="nav-group-label">Projects</span>
          {archivedCount > 0 && (
            <button
              type="button"
              class="button quiet tiny"
              onClick={() => setShowArchived(!showArchived)}
            >
              {showArchived ? "Hide archived" : `+${archivedCount} archived`}
            </button>
          )}
        </div>
        <div class={`proj-row ${route.kind === "no-project" ? "active" : ""}`}>
          <span class="proj-chev-spacer" aria-hidden="true" />
          <a href="/no-project" class="proj-link" onClick={() => onSelect?.()}>
            <span class="proj-name muted-proj">No project</span>
            {counts.noProjectReady > 0 && <span class="nav-count">{counts.noProjectReady}</span>}
          </a>
        </div>
        {projectTree.length > 0 && (
          <ProjectTreeList
            nodes={projectTree}
            depth={0}
            activePath={activeProjectPath}
            expanded={expandedProjects}
            onToggle={(path) =>
              setExpandedProjects((prev) => ({ ...prev, [path]: !prev[path] }))
            }
            onSelect={onSelect}
          />
        )}
      </div>

      <div class="nav-section more-section">
        <button
          type="button"
          class="nav-more-toggle"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(!moreOpen)}
        >
          <ChevronIcon open={moreOpen} />
          <span>More views</span>
        </button>
        {moreOpen && (
          <div class="nav-more-list">
            <a
              href="/due"
              class={`nav-item subtle ${route.kind === "view" && route.view === "due" ? "active" : ""}`}
              onClick={() => onSelect?.()}
            >
              <span>Due</span>
              {counts.due > 0 && <span class="nav-count">{counts.due}</span>}
            </a>
            <a
              href="/waiting"
              class={`nav-item subtle ${route.kind === "view" && route.view === "waiting" ? "active" : ""}`}
              onClick={() => onSelect?.()}
            >
              <span>Waiting</span>
              {counts.waiting > 0 && <span class="nav-count">{counts.waiting}</span>}
            </a>
            <a
              href="/blocked"
              class={`nav-item subtle ${route.kind === "view" && route.view === "blocked" ? "active" : ""}`}
              onClick={() => onSelect?.()}
            >
              <span>Blocked</span>
              {counts.blocked > 0 && <span class="nav-count">{counts.blocked}</span>}
            </a>
            <a
              href="/github"
              class={`nav-item subtle ${route.kind === "mirrors" ? "active" : ""}`}
              onClick={() => onSelect?.()}
            >
              <span>GitHub</span>
              {counts.mirrors > 0 && <span class="nav-count">{counts.mirrors}</span>}
            </a>
            <a
              href="/done"
              class={`nav-item subtle ${route.kind === "view" && route.view === "done" ? "active" : ""}`}
              onClick={() => onSelect?.()}
            >
              <span>Done</span>
              {counts.done > 0 && <span class="nav-count">{counts.done}</span>}
            </a>
          </div>
        )}
      </div>

      <div class="sidebar-foot">
        <a
          href="/settings"
          class={`nav-item settings-nav ${route.kind === "settings" ? "active" : ""}`}
          onClick={() => onSelect?.()}
        >
          <span class="settings-nav-label">
            <SettingsIcon />
            <span>Settings</span>
          </span>
        </a>
      </div>
    </>
  );

  return (
    <div class="shell">
      {disconnected && (
        <div class="cut" role="status">
          <span>Connection interrupted, reconnecting</span>
        </div>
      )}

      <header class="mobile-top">
        <a href="/" class="mobile-brand" aria-label="hop">
          <img src="/wordmark-dark.svg" alt="hop" />
        </a>
        <button
          type="button"
          class="button icon mobile-menu-btn"
          aria-label="Open navigation"
          onClick={() => setMobileMenu(true)}
        >
          <MenuIcon />
        </button>
      </header>

      <aside class="sidebar" aria-label="Navigation">
        <a href="/" class="brand" aria-label="hop">
          <img src="/wordmark-dark.svg" alt="hop" />
        </a>
        {sidebarContent()}
      </aside>

      <main class={`main ${disconnected ? "dimmed" : ""}`}>
        <div class="main-inner">
          <div class="page-head">
            {route.kind === "project" ? (
              <div class="project-head">
                <p class="crumb">Project</p>
                <h1 class="page-title">
                  <KeyText path={route.path} />
                </h1>
              </div>
            ) : (
              <h1 class="page-title">{pageTitle}</h1>
            )}
            {!canAct && <span class="ro-pill">Read-only</span>}
          </div>

          {showCapture && (
            <CaptureBar
              inputRef={captureInputRef}
              route={route}
              projects={projects}
              today={today}
              onCreated={loadData}
            />
          )}

          {route.kind === "settings" ? (
            <DevicesPage
              devices={devices}
              currentDeviceId={me.id}
              canAct={canAct}
              onChanged={loadDevices}
            />
          ) : (
            <TaskViews
              route={route}
              tasks={tasks}
              mirrors={mirrors}
              today={today}
              canAct={canAct}
              onToggleDone={toggleDone}
              onOpenTask={setEditing}
              onOpenMirror={setEditingMirror}
            />
          )}
        </div>
      </main>

      <nav class="mobile-bar" aria-label="Primary views">
        <a href="/" class={route.kind === "home" ? "active" : ""}>
          <span>Home</span>
        </a>
        <a href="/ready" class={route.kind === "view" && route.view === "ready" ? "active" : ""}>
          <span>Ready</span>
          {counts.ready > 0 && <em class="bar-badge">{counts.ready}</em>}
        </a>
        <a href="/icebox" class={route.kind === "view" && route.view === "icebox" ? "active" : ""}>
          <span>Icebox</span>
          {counts.icebox > 0 && <em class="bar-badge">{counts.icebox}</em>}
        </a>
        <button
          type="button"
          class={
            route.kind === "project" ||
            route.kind === "no-project" ||
            route.kind === "mirrors" ||
            route.kind === "settings" ||
            (route.kind === "view" && !["ready", "icebox"].includes(route.view))
              ? "active"
              : ""
          }
          onClick={() => setMobileMenu(true)}
        >
          <span>More</span>
        </button>
      </nav>

      {mobileMenu && (
        <Sheet label="Navigation" side="left" close={() => setMobileMenu(false)}>
          <div class="mobile-drawer-brand">
            <img src="/wordmark-dark.svg" alt="hop" />
          </div>
          <div class="mobile-drawer-nav">{sidebarContent(() => setMobileMenu(false))}</div>
        </Sheet>
      )}

      {editing && (
        <TaskDrawer
          task={editing}
          allTasks={tasks}
          allMirrors={mirrors}
          projects={projects}
          today={today}
          canAct={canAct}
          onSelectTask={setEditing}
          onSelectMirror={(m) => {
            setEditing(null);
            setEditingMirror(m);
          }}
          onClose={() => setEditing(null)}
          onToggleDone={toggleDone}
          onSaved={loadData}
        />
      )}

      {editingMirror && (
        <MirrorDrawer
          mirror={editingMirror}
          allTasks={tasks}
          projects={projects}
          today={today}
          canAct={canAct}
          onSelectTask={(t) => {
            setEditingMirror(null);
            setEditing(t);
          }}
          onClose={() => setEditingMirror(null)}
          onSaved={loadData}
        />
      )}

      <Toasts />
    </div>
  );
}

function Gate() {
  const [auth, setAuth] = useState<AuthMode>("loading");
  const [me, setMe] = useState<MeResponse["device"] | null>(null);

  const checkAuth = useCallback(async () => {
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
          setAuth("pair");
          return;
        }
      }
      setAuth("pair");
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  if (auth === "loading") {
    return <Toasts />;
  }

  if (auth === "login") {
    return (
      <>
        <LoginScreen onAuthenticated={checkAuth} />
        <Toasts />
      </>
    );
  }

  if (auth === "pair" || !me) {
    return (
      <>
        <PairScreen onAuthenticated={checkAuth} />
        <Toasts />
      </>
    );
  }

  return <Shell me={me} onSessionExpired={checkAuth} />;
}

render(<Gate />, document.getElementById("app")!);
