import type { ComponentType } from "preact";
import { useMemo, useState } from "preact/hooks";
import { closeOverlay, openOverlay, routeHref, type Route } from "./router";
import type { Data } from "./store";
import type { MirroredItem, Project, Task } from "./types";
import { ChevronIcon, HomeIcon, IceboxIcon, MoreIcon, PlusIcon, ReadyIcon, SettingsIcon, Sheet } from "./ui";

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
  const byPath = new Map<string, ProjectNode>();
  for (const project of projects) {
    if (project.archived && !showArchived) continue;
    byPath.set(project.path, {
      path: project.path,
      name: project.path.slice(project.path.lastIndexOf("/") + 1),
      archived: project.archived,
      count: 0,
      children: [],
    });
  }

  for (const item of [...tasks, ...mirrors]) {
    if (!item.ready) continue;
    for (let path = item.project_path ?? ""; path; path = path.slice(0, Math.max(0, path.lastIndexOf("/")))) {
      const node = byPath.get(path);
      if (node) node.count++;
    }
  }

  const roots: ProjectNode[] = [];
  for (const node of byPath.values()) {
    const parent = byPath.get(node.path.slice(0, Math.max(0, node.path.lastIndexOf("/"))));
    (parent?.children ?? roots).push(node);
  }

  const sortTree = (nodes: ProjectNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name));
    for (const n of nodes) sortTree(n.children);
  };
  sortTree(roots);
  return roots;
}

const ancestors = (path: string) =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));

type ViewCount = "ready" | "due" | "waiting" | "blocked" | "icebox" | "done" | "mirrors" | "unfiled";

function countViews({ tasks, mirrors }: Data, today: string): Record<ViewCount, number> {
  const counts = { ready: 0, due: 0, waiting: 0, blocked: 0, icebox: 0, done: 0, mirrors: mirrors.length, unfiled: 0 };
  const add = (item: Task | MirroredItem) => {
    if (item.ready) counts.ready++;
    if (item.ready && item.project_path === null) counts.unfiled++;
    if (item.due !== null) counts.due++;
    if (item.wait_until !== null && item.wait_until > today) counts.waiting++;
    if (item.blocked_by.length > 0) counts.blocked++;
  };
  for (const task of tasks) {
    if (task.status === "open") add(task);
    else counts[task.status]++;
  }
  for (const item of mirrors) {
    if (item.icebox) counts.icebox++;
    else add(item);
  }
  return counts;
}

interface View {
  href: string;
  label: string;
  count?: ViewCount;
}

const HOME: View = { href: "/", label: "Home" };
const READY: View = { href: "/ready", label: "Ready", count: "ready" };
const ICEBOX: View = { href: "/icebox", label: "Icebox", count: "icebox" };
const MORE_VIEWS: View[] = [
  { href: "/due", label: "Due", count: "due" },
  { href: "/waiting", label: "Waiting", count: "waiting" },
  { href: "/blocked", label: "Blocked", count: "blocked" },
  { href: "/github", label: "GitHub", count: "mirrors" },
  { href: "/done", label: "Done", count: "done" },
];

export interface Navigation {
  here: string;
  counts: Record<ViewCount, number>;
  tree: ProjectNode[];
  archivedCount: number;
  showArchived: boolean;
  toggleArchived: () => void;
  isExpanded: (path: string) => boolean;
  toggle: (path: string) => void;
}

export function useNavigation(data: Data, route: Route, today: string): Navigation {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [showArchived, setShowArchived] = useState(false);
  const counts = useMemo(() => countViews(data, today), [data, today]);
  const tree = useMemo(
    () => buildProjectTree(data.projects, data.tasks, data.mirrors, showArchived),
    [data, showArchived],
  );
  const activePath = route.kind === "project" ? route.path : "";
  const [revealed, setRevealed] = useState("");
  if (revealed !== activePath) {
    setRevealed(activePath);
    setToggled({ ...toggled, ...Object.fromEntries(ancestors(activePath).map((path) => [path, true])) });
  }
  return {
    here: routeHref(route),
    counts,
    tree,
    archivedCount: data.projects.filter((project) => project.archived).length,
    showArchived,
    toggleArchived: () => setShowArchived(!showArchived),
    isExpanded: (path) => Boolean(toggled[path]),
    toggle: (path) => setToggled({ ...toggled, [path]: !toggled[path] }),
  };
}

function NavItem({ nav, view, subtle = false }: { nav: Navigation; view: View; subtle?: boolean }) {
  const count = view.count ? nav.counts[view.count] : 0;
  return (
    <a href={view.href} class={`nav-item ${subtle ? "subtle" : ""} ${nav.here === view.href ? "active" : ""}`}>
      <span>{view.label}</span>
      {count > 0 && <span class="nav-count">{count}</span>}
    </a>
  );
}

function SettingsItem({ nav }: { nav: Navigation }) {
  return (
    <a href="/settings" class={`nav-item settings-nav ${nav.here === "/settings" ? "active" : ""}`}>
      <span class="settings-nav-label">
        <SettingsIcon />
        <span>Settings</span>
      </span>
    </a>
  );
}

function ProjectTreeList({ nav, nodes, depth }: { nav: Navigation; nodes: ProjectNode[]; depth: number }) {
  return (
    <>
      {nodes.map((node) => {
        const href = routeHref({ kind: "project", path: node.path });
        const hasChildren = node.children.length > 0;
        const isOpen = nav.isExpanded(node.path);
        return (
          <div key={node.path} class={`proj-branch depth-${Math.min(depth, 3)}`}>
            <div class={`proj-row ${nav.here === href ? "active" : ""} ${node.archived ? "archived" : ""}`}>
              {hasChildren ? (
                <button
                  type="button"
                  class="proj-chev"
                  aria-label={isOpen ? `Collapse ${node.name}` : `Expand ${node.name}`}
                  aria-expanded={isOpen}
                  onClick={() => nav.toggle(node.path)}
                >
                  <ChevronIcon open={isOpen} />
                </button>
              ) : (
                <span class="proj-chev-spacer" aria-hidden="true" />
              )}
              <a href={href} class="proj-link">
                <span class="proj-name">{node.name}</span>
                {node.count > 0 && <span class="nav-count">{node.count}</span>}
              </a>
            </div>
            {hasChildren && isOpen && <ProjectTreeList nav={nav} nodes={node.children} depth={depth + 1} />}
          </div>
        );
      })}
    </>
  );
}

function ProjectsSection({ nav }: { nav: Navigation }) {
  return (
    <div class="nav-section projects-section">
      <div class="nav-group-head">
        <span class="nav-group-label">Projects</span>
        {nav.archivedCount > 0 && (
          <button type="button" class="button quiet tiny" onClick={nav.toggleArchived}>
            {nav.showArchived ? "Hide archived" : `+${nav.archivedCount} archived`}
          </button>
        )}
      </div>
      <div class={`proj-row ${nav.here === "/no-project" ? "active" : ""}`}>
        <span class="proj-chev-spacer" aria-hidden="true" />
        <a href="/no-project" class="proj-link">
          <span class="proj-name muted-proj">No project</span>
          {nav.counts.unfiled > 0 && <span class="nav-count">{nav.counts.unfiled}</span>}
        </a>
      </div>
      <ProjectTreeList nav={nav} nodes={nav.tree} depth={0} />
    </div>
  );
}

export function Sidebar({ nav }: { nav: Navigation }) {
  const onMoreView = MORE_VIEWS.some((view) => view.href === nav.here);
  const [moreOpen, setMoreOpen] = useState(onMoreView);
  const [wasOnMoreView, setWasOnMoreView] = useState(onMoreView);
  if (wasOnMoreView !== onMoreView) {
    setWasOnMoreView(onMoreView);
    if (onMoreView) setMoreOpen(true);
  }
  return (
    <aside class="sidebar" aria-label="Navigation">
      <a href="/" class="brand" aria-label="hop">
        <img src="/wordmark-dark.svg" alt="hop" />
      </a>
      <div class="nav-section">
        {[HOME, READY, ICEBOX].map((view) => (
          <NavItem key={view.href} nav={nav} view={view} />
        ))}
      </div>
      <ProjectsSection nav={nav} />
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
            {MORE_VIEWS.map((view) => (
              <NavItem key={view.href} nav={nav} view={view} subtle />
            ))}
          </div>
        )}
      </div>
      <div class="sidebar-foot">
        <SettingsItem nav={nav} />
      </div>
    </aside>
  );
}

export function MenuSheet({ nav }: { nav: Navigation }) {
  return (
    <Sheet label="Navigation" close={closeOverlay} bare>
      <div class="menu-views">
        {MORE_VIEWS.map((view) => (
          <NavItem key={view.href} nav={nav} view={view} />
        ))}
        <SettingsItem nav={nav} />
      </div>
      <ProjectsSection nav={nav} />
    </Sheet>
  );
}

function Tab({ nav, view, Icon }: { nav: Navigation; view: View; Icon: ComponentType }) {
  return (
    <a href={view.href} class={nav.here === view.href ? "active" : ""}>
      <Icon />
      <span>{view.label}</span>
    </a>
  );
}

export function MobileBar({ nav, canCapture }: { nav: Navigation; canCapture: boolean }) {
  const elsewhere = ![HOME, READY, ICEBOX].some((view) => view.href === nav.here);
  return (
    <nav class="mobile-bar" aria-label="Primary views">
      <Tab nav={nav} view={HOME} Icon={HomeIcon} />
      <Tab nav={nav} view={READY} Icon={ReadyIcon} />
      {canCapture && (
        <button
          type="button"
          class="bar-add"
          aria-label="Add a task"
          onClick={() => openOverlay({ kind: "capture" })}
        >
          <span class="bar-add-face">
            <PlusIcon />
          </span>
        </button>
      )}
      <Tab nav={nav} view={ICEBOX} Icon={IceboxIcon} />
      <button type="button" class={elsewhere ? "active" : ""} onClick={() => openOverlay({ kind: "menu" })}>
        <MoreIcon />
        <span>More</span>
      </button>
    </nav>
  );
}
