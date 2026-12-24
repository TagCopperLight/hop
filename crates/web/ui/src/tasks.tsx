import { useState } from "preact/hooks";
import {
  diffDays,
  formatCompletedDay,
  formatDue,
  formatRecurrence,
  formatRecurrenceShort,
  formatWaitDate,
  waitBucket,
} from "./dates";
import { routeHref, type Route } from "./router";
import type { MirroredItem, Task } from "./types";
import {
  CheckIcon,
  ChevronIcon,
  ExternalIcon,
  GitHubIssueIcon,
  KeyText,
  NoteIcon,
  RepeatIcon,
} from "./ui";

interface TaskListProps {
  route: Route;
  tasks: Task[];
  mirrors: MirroredItem[];
  today: string;
  canAct: boolean;
  onToggleDone: (task: Task) => void;
  onOpenTask: (task: Task) => void;
  onOpenMirror: (mirror: MirroredItem) => void;
}

type ListEntry =
  | { kind: "task"; task: Task; project_path: string | null; due: string | null; wait_until: string | null; sortKey: string }
  | { kind: "mirror"; mirror: MirroredItem; project_path: string | null; due: string | null; wait_until: string | null; sortKey: string };

function taskEntry(task: Task): ListEntry {
  return {
    kind: "task",
    task,
    project_path: task.project_path,
    due: task.due,
    wait_until: task.wait_until,
    sortKey: task.created_at,
  };
}

function mirrorEntry(mirror: MirroredItem): ListEntry {
  return {
    kind: "mirror",
    mirror,
    project_path: mirror.project_path,
    due: mirror.due,
    wait_until: mirror.wait_until,
    sortKey: mirror.updated_at,
  };
}

function sortEntryByUrgency(a: ListEntry, b: ListEntry): number {
  const ad = a.due ?? "9999-12-31";
  const bd = b.due ?? "9999-12-31";
  if (ad !== bd) return ad.localeCompare(bd);
  return a.sortKey.localeCompare(b.sortKey);
}

function sortByUrgency(a: Task, b: Task): number {
  const ad = a.due ?? "9999-12-31";
  const bd = b.due ?? "9999-12-31";
  if (ad !== bd) return ad.localeCompare(bd);
  return a.created_at.localeCompare(b.created_at);
}

interface ProjectBucket<T> {
  key: string;
  label: string;
  href: string;
  hideProject: string;
  items: T[];
}

function groupByFirstSubpath<T extends { project_path: string | null }>(
  items: T[],
  basePath: string | null,
): { direct: T[]; subprojects: ProjectBucket<T>[] } {
  const direct: T[] = [];
  const map = new Map<string, ProjectBucket<T>>();
  const prefix = basePath ? `${basePath}/` : "";

  for (const item of items) {
    const p = item.project_path;
    if (basePath === null) {
      if (!p) {
        direct.push(item);
        continue;
      }
      const slash = p.indexOf("/");
      const seg = slash === -1 ? p : p.slice(0, slash);
      let bucket = map.get(seg);
      if (!bucket) {
        bucket = {
          key: seg,
          label: seg,
          href: routeHref({ kind: "project", path: seg }),
          hideProject: seg,
          items: [],
        };
        map.set(seg, bucket);
      }
      bucket.items.push(item);
    } else {
      if (!p || p === basePath || !p.startsWith(prefix)) {
        direct.push(item);
        continue;
      }
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf("/");
      const seg = slash === -1 ? rest : rest.slice(0, slash);
      const fullPath = `${basePath}/${seg}`;
      let bucket = map.get(fullPath);
      if (!bucket) {
        bucket = {
          key: fullPath,
          label: seg,
          href: routeHref({ kind: "project", path: fullPath }),
          hideProject: fullPath,
          items: [],
        };
        map.set(fullPath, bucket);
      }
      bucket.items.push(item);
    }
  }

  const subprojects = [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
  return { direct, subprojects };
}

interface RowProps {
  task: Task;
  today: string;
  canAct: boolean;
  hideProject?: string | null;
  showIceboxBadge?: boolean;
  showWaitDate?: boolean;
  onToggleDone: (task: Task) => void;
  onOpenTask: (task: Task) => void;
}

function TaskRow({
  task,
  today,
  canAct,
  hideProject,
  showIceboxBadge,
  showWaitDate,
  onToggleDone,
  onOpenTask,
}: RowProps) {
  const dueInfo = task.due && task.status !== "done" ? formatDue(task.due, today) : null;
  const isOverdue = dueInfo?.tone === "overdue";
  const showProject = Boolean(task.project_path && task.project_path !== hideProject);
  const displayProject =
    task.project_path && hideProject && task.project_path.startsWith(`${hideProject}/`)
      ? task.project_path.slice(hideProject.length + 1)
      : task.project_path;
  const waiting = task.status === "open" && task.wait_until && task.wait_until > today;
  const showWait = Boolean((showWaitDate || waiting) && task.wait_until && task.wait_until > today);

  return (
    <div
      class={`row task-row ${isOverdue ? "overdue" : ""} ${task.status === "done" ? "is-done" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => onOpenTask(task)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenTask(task);
        }
      }}
    >
      {canAct ? (
        <button
          type="button"
          class={`check-box ${task.status === "done" ? "checked" : ""}`}
          aria-label={task.status === "done" ? `Reopen ${task.title}` : `Complete ${task.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleDone(task);
          }}
        >
          {task.status === "done" && <CheckIcon size={13} />}
        </button>
      ) : (
        <span class={`ro-gutter-dot ${task.status === "done" ? "done" : ""}`} aria-hidden="true" />
      )}

      <div class="task-body">
        <div class="task-line">
          <span class="task-title">{task.title}</span>
          {showProject && task.project_path && displayProject && (
            <a
              href={routeHref({ kind: "project", path: task.project_path })}
              class="tag"
              onClick={(e) => e.stopPropagation()}
            >
              <KeyText path={displayProject} />
            </a>
          )}
          {showIceboxBadge && task.status === "icebox" && (
            <span class="tag muted-tag">icebox</span>
          )}
          {task.body && (
            <span class="note-mark" title="Has notes">
              <NoteIcon />
            </span>
          )}
        </div>
      </div>

      <div class="task-right">
        <div class="task-meta-right">
          {task.recurrence && (
            <span class="meta-rec" title={formatRecurrence(task.recurrence)}>
              <RepeatIcon />
              <span>{formatRecurrenceShort(task.recurrence)}</span>
            </span>
          )}
          {task.recurrence && (showWait || dueInfo) && <span class="meta-sep">·</span>}
          {showWait && task.wait_until && (
            <span class="meta-wait">until {formatWaitDate(task.wait_until, today)}</span>
          )}
          {showWait && dueInfo && <span class="meta-sep">·</span>}
          {dueInfo && <span class={`meta-due ${dueInfo.tone}`}>{dueInfo.label}</span>}
        </div>
      </div>
    </div>
  );
}

function IssueTag({ item }: { item: MirroredItem }) {
  return (
    <span class="tag mirror-tag">
      <span class="key-prefix">{item.repo}</span>
      <span>#{item.number}</span>
    </span>
  );
}

function MirrorRow({
  item,
  today,
  hideProject,
  showIceboxBadge,
  showWaitDate,
  onOpen,
}: {
  item: MirroredItem;
  today: string;
  hideProject?: string | null;
  showIceboxBadge?: boolean;
  showWaitDate?: boolean;
  onOpen: (mirror: MirroredItem) => void;
}) {
  const showProject = Boolean(item.project_path && item.project_path !== hideProject);
  const displayProject =
    item.project_path && hideProject && item.project_path.startsWith(`${hideProject}/`)
      ? item.project_path.slice(hideProject.length + 1)
      : item.project_path;
  const dueInfo = item.due ? formatDue(item.due, today) : null;
  const isOverdue = dueInfo?.tone === "overdue";
  const waiting = !item.icebox && item.wait_until && item.wait_until > today;
  const showWait = Boolean((showWaitDate || waiting) && item.wait_until && item.wait_until > today);

  return (
    <div
      class={`row mirror-row ${isOverdue ? "overdue" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => onOpen(item)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(item);
        }
      }}
    >
      <span class="mirror-gutter" aria-hidden="true">
        <GitHubIssueIcon />
      </span>
      <div class="task-body">
        <div class="task-line">
          <span class="task-title">{item.title}</span>
          <IssueTag item={item} />
          {showProject && item.project_path && displayProject && (
            <a
              href={routeHref({ kind: "project", path: item.project_path })}
              class="tag"
              onClick={(e) => e.stopPropagation()}
            >
              <KeyText path={displayProject} />
            </a>
          )}
          {showIceboxBadge && item.icebox && (
            <span class="tag muted-tag">icebox</span>
          )}
          {item.body && (
            <span class="note-mark" title="Has description">
              <NoteIcon />
            </span>
          )}
        </div>
      </div>
      <div class="mirror-right">
        {showWait && item.wait_until && (
          <span class="meta-wait">until {formatWaitDate(item.wait_until, today)}</span>
        )}
        {showWait && dueInfo && <span class="meta-sep">·</span>}
        {dueInfo && <span class={`meta-due ${dueInfo.tone}`}>{dueInfo.label}</span>}
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer"
          class="mirror-ext"
          aria-label={`Open ${item.repo}#${item.number} on GitHub`}
          title="Open on GitHub"
          onClick={(e) => e.stopPropagation()}
        >
          <ExternalIcon />
        </a>
      </div>
    </div>
  );
}

function EmptyState({ title, note }: { title: string; note?: string }) {
  return (
    <div class="editorial-empty">
      <p class="editorial-empty-title">{title}</p>
      {note && <p class="editorial-empty-note">{note}</p>}
    </div>
  );
}

export function TaskViews({
  route,
  tasks,
  mirrors,
  today,
  canAct,
  onToggleDone,
  onOpenTask,
  onOpenMirror,
}: TaskListProps) {
  const [showProjectWaiting, setShowProjectWaiting] = useState(false);
  const [showProjectIcebox, setShowProjectIcebox] = useState(false);

  const taskById = new Map<string, Task>();
  for (const t of tasks) taskById.set(t.id, t);

  const renderRow = (
    task: Task,
    opts?: { hideProject?: string | null; showIceboxBadge?: boolean; showWaitDate?: boolean },
  ) => (
    <TaskRow
      key={task.id}
      task={task}
      today={today}
      canAct={canAct}
      hideProject={opts?.hideProject}
      showIceboxBadge={opts?.showIceboxBadge}
      showWaitDate={opts?.showWaitDate}
      onToggleDone={onToggleDone}
      onOpenTask={onOpenTask}
    />
  );

  const renderEntry = (
    entry: ListEntry,
    opts?: { hideProject?: string | null; showIceboxBadge?: boolean; showWaitDate?: boolean },
  ) =>
    entry.kind === "task" ? (
      renderRow(entry.task, opts)
    ) : (
      <MirrorRow
        key={entry.mirror.id}
        item={entry.mirror}
        today={today}
        hideProject={opts?.hideProject}
        showIceboxBadge={opts?.showIceboxBadge}
        showWaitDate={opts?.showWaitDate}
        onOpen={onOpenMirror}
      />
    );

  if (route.kind === "home") {
    const dueEntries: ListEntry[] = [
      ...tasks.filter((t) => t.status === "open" && t.due).map(taskEntry),
      ...mirrors.filter((m) => !m.icebox && m.due).map(mirrorEntry),
    ];
    const overdue = dueEntries
      .filter((e) => e.due && diffDays(e.due, today) < 0)
      .sort(sortEntryByUrgency);
    const dueToday = dueEntries
      .filter((e) => e.due && diffDays(e.due, today) === 0)
      .sort(sortEntryByUrgency);
    const thisWeek = dueEntries
      .filter((e) => e.due && diffDays(e.due, today) > 0 && diffDays(e.due, today) <= 7)
      .sort(sortEntryByUrgency);
    const totalReady = tasks.filter((t) => t.ready).length + mirrors.filter((m) => m.ready).length;

    if (overdue.length + dueToday.length + thisWeek.length === 0) {
      return (
        <div class="editorial-empty">
          <p class="editorial-empty-title">All clear</p>
          <p class="editorial-empty-note">
            Nothing overdue or due this week.{" "}
            {totalReady > 0 && (
              <a href="/ready" class="md-link">
                See {totalReady} ready {totalReady === 1 ? "task" : "tasks"}
              </a>
            )}
          </p>
        </div>
      );
    }

    const renderOverdueCard = (entry: ListEntry) => {
      const dueInfo = entry.due ? formatDue(entry.due, today) : null;
      if (entry.kind === "mirror") {
        const m = entry.mirror;
        return (
          <div
            class="home-card tinted overdue"
            key={m.id}
            role="button"
            tabIndex={0}
            onClick={() => onOpenMirror(m)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpenMirror(m);
              }
            }}
          >
            <span class="mirror-gutter" aria-hidden="true">
              <GitHubIssueIcon />
            </span>
            <div class="home-card-body">
              <div class="home-card-top">
                <IssueTag item={m} />
                {dueInfo && <span class={`meta-due ${dueInfo.tone}`}>{dueInfo.label}</span>}
              </div>
              <p class="home-card-title">{m.title}</p>
            </div>
          </div>
        );
      }
      const task = entry.task;
      return (
        <div
          class="home-card tinted overdue"
          key={task.id}
          role="button"
          tabIndex={0}
          onClick={() => onOpenTask(task)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpenTask(task);
            }
          }}
        >
          {canAct ? (
            <button
              type="button"
              class="check-box"
              aria-label={`Complete ${task.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleDone(task);
              }}
            />
          ) : (
            <span class="ro-gutter-dot" aria-hidden="true" />
          )}
          <div class="home-card-body">
            <div class="home-card-top">
              {task.project_path ? (
                <a
                  href={routeHref({ kind: "project", path: task.project_path })}
                  class="tag"
                  onClick={(e) => e.stopPropagation()}
                >
                  <KeyText path={task.project_path} />
                </a>
              ) : (
                <a
                  href="/no-project"
                  class="tag muted-tag"
                  onClick={(e) => e.stopPropagation()}
                >
                  No project
                </a>
              )}
              {dueInfo && <span class={`meta-due ${dueInfo.tone}`}>{dueInfo.label}</span>}
            </div>
            <p class="home-card-title">{task.title}</p>
          </div>
        </div>
      );
    };

    return (
      <div class="groups home-groups">
        {overdue.length > 0 && (
          <section class="group">
            <div class="group-head overdue">
              <h2>Overdue</h2>
              <span class="group-count">{overdue.length}</span>
            </div>
            <div class="home-cards">{overdue.map(renderOverdueCard)}</div>
          </section>
        )}

        {dueToday.length > 0 && (
          <section class="group">
            <div class="group-head">
              <h2>Today</h2>
              <span class="group-count">{dueToday.length}</span>
            </div>
            <div class="task-list">{dueToday.map((e) => renderEntry(e))}</div>
          </section>
        )}

        {thisWeek.length > 0 && (
          <section class="group">
            <div class="group-head">
              <h2>This week</h2>
              <a href="/ready" class="button quiet small">
                All {totalReady} ready
              </a>
            </div>
            <div class="task-list">{thisWeek.map((e) => renderEntry(e))}</div>
          </section>
        )}
      </div>
    );
  }

  if (route.kind === "mirrors") {
    if (mirrors.length === 0) {
      return <EmptyState title="No mirrored issues" note="Configured GitHub issues appear here." />;
    }
    return (
      <div class="task-list">
        {mirrors.map((m) => (
          <MirrorRow
            key={m.id}
            item={m}
            today={today}
            showIceboxBadge
            showWaitDate
            onOpen={onOpenMirror}
          />
        ))}
      </div>
    );
  }

  if (route.kind === "project" || route.kind === "no-project") {
    const projectPath = route.kind === "project" ? route.path : null;
    const prefix = projectPath ? `${projectPath}/` : null;
    const matchesProject = (p: string | null) =>
      projectPath === null ? p === null : p === projectPath || (p?.startsWith(prefix!) ?? false);
    const scopedTasks = tasks.filter((t) => matchesProject(t.project_path));
    const scopedMirrors = mirrors.filter((m) => matchesProject(m.project_path));

    const ready: ListEntry[] = [
      ...scopedTasks.filter((t) => t.ready).map(taskEntry),
      ...scopedMirrors.filter((m) => m.ready).map(mirrorEntry),
    ].sort(sortEntryByUrgency);

    const waitingOrBlocked: ListEntry[] = [
      ...scopedTasks.filter((t) => t.status === "open" && !t.ready).map(taskEntry),
      ...scopedMirrors.filter((m) => !m.icebox && !m.ready).map(mirrorEntry),
    ].sort(sortEntryByUrgency);

    const icebox: ListEntry[] = [
      ...scopedTasks.filter((t) => t.status === "icebox").map(taskEntry),
      ...scopedMirrors.filter((m) => m.icebox).map(mirrorEntry),
    ].sort(sortEntryByUrgency);

    if (ready.length === 0 && waitingOrBlocked.length === 0 && icebox.length === 0) {
      return (
        <EmptyState
          title="Project clear"
          note={projectPath ? `No open tasks or issues in ${projectPath}.` : "No unassigned tasks or issues."}
        />
      );
    }

    const renderSubgrouped = (
      list: ListEntry[],
      opts?: { showIceboxBadge?: boolean; showWaitDate?: boolean },
    ) => {
      if (projectPath === null) {
        return <div class="task-list">{list.map((e) => renderEntry(e, { hideProject: null, ...opts }))}</div>;
      }
      const { direct, subprojects } = groupByFirstSubpath(list, projectPath);
      if (subprojects.length === 0) {
        return (
          <div class="task-list">
            {direct.map((e) => renderEntry(e, { hideProject: projectPath, ...opts }))}
          </div>
        );
      }
      return (
        <div class="subgroups">
          {direct.length > 0 && (
            <div class="task-list">
              {direct.map((e) => renderEntry(e, { hideProject: projectPath, ...opts }))}
            </div>
          )}
          {subprojects.map((sub) => (
            <div class="subgroup" key={sub.key}>
              <div class="subgroup-head">
                <a href={sub.href} class="subgroup-link">
                  {sub.label}
                </a>
                <span class="subgroup-count">{sub.items.length}</span>
              </div>
              <div class="task-list">
                {sub.items.map((e) => renderEntry(e, { hideProject: sub.hideProject, ...opts }))}
              </div>
            </div>
          ))}
        </div>
      );
    };

    return (
      <div class="groups">
        {ready.length > 0 && (
          <section class="group">
            <div class="group-head">
              <h2>Ready</h2>
              <span class="group-count">{ready.length}</span>
            </div>
            {renderSubgrouped(ready)}
          </section>
        )}

        {waitingOrBlocked.length > 0 && (
          <section class="group">
            <button
              type="button"
              class="group-head collapsible"
              onClick={() => setShowProjectWaiting(!showProjectWaiting)}
            >
              <span class="group-head-left">
                <ChevronIcon open={showProjectWaiting} />
                <h2>Waiting &amp; Blocked</h2>
              </span>
              <span class="group-count">{waitingOrBlocked.length}</span>
            </button>
            {showProjectWaiting && renderSubgrouped(waitingOrBlocked, { showWaitDate: true })}
          </section>
        )}

        {icebox.length > 0 && (
          <section class="group">
            <button
              type="button"
              class="group-head collapsible"
              onClick={() => setShowProjectIcebox(!showProjectIcebox)}
            >
              <span class="group-head-left">
                <ChevronIcon open={showProjectIcebox} />
                <h2>Icebox</h2>
              </span>
              <span class="group-count">{icebox.length}</span>
            </button>
            {showProjectIcebox && renderSubgrouped(icebox, { showIceboxBadge: true })}
          </section>
        )}
      </div>
    );
  }

  if (route.kind !== "view") return null;

  switch (route.view) {
    case "ready": {
      const items: ListEntry[] = [
        ...tasks.filter((t) => t.ready).map(taskEntry),
        ...mirrors.filter((m) => m.ready).map(mirrorEntry),
      ].sort(sortEntryByUrgency);
      if (items.length === 0) {
        return <EmptyState title="All caught up" note="Nothing actionable right now." />;
      }
      const { direct, subprojects } = groupByFirstSubpath(items, null);

      return (
        <div class="groups">
          {subprojects.map((bucket) => (
            <section class="group" key={bucket.key}>
              <div class="group-head">
                <a href={bucket.href} class="group-link">
                  <h2>{bucket.label}</h2>
                </a>
                <span class="group-count">{bucket.items.length}</span>
              </div>
              <div class="task-list">
                {bucket.items.map((e) => renderEntry(e, { hideProject: bucket.hideProject }))}
              </div>
            </section>
          ))}
          {direct.length > 0 && (
            <section class="group" key="__none__">
              <div class="group-head">
                <a href="/no-project" class="group-link muted">
                  <h2>No project</h2>
                </a>
                <span class="group-count">{direct.length}</span>
              </div>
              <div class="task-list">{direct.map((e) => renderEntry(e))}</div>
            </section>
          )}
        </div>
      );
    }

    case "inbox": {
      const items = tasks.filter((t) => t.status === "open" && t.project_path === null).sort(sortByUrgency);
      if (items.length === 0) {
        return <EmptyState title="Inbox clear" note="Everything has a home." />;
      }
      return <div class="task-list">{items.map((t) => renderRow(t, { showWaitDate: true }))}</div>;
    }

    case "due": {
      const items: ListEntry[] = [
        ...tasks.filter((t) => t.status === "open" && t.due !== null).map(taskEntry),
        ...mirrors.filter((m) => !m.icebox && m.due !== null).map(mirrorEntry),
      ].sort(sortEntryByUrgency);
      if (items.length === 0) {
        return <EmptyState title="No deadlines" note="Nothing has a due date." />;
      }
      const overdue = items.filter((e) => e.due && diffDays(e.due, today) < 0);
      const dueToday = items.filter((e) => e.due && diffDays(e.due, today) === 0);
      const thisWeek = items.filter((e) => e.due && diffDays(e.due, today) > 0 && diffDays(e.due, today) <= 7);
      const later = items.filter((e) => e.due && diffDays(e.due, today) > 7);

      const sections = [
        { title: "Overdue", items: overdue, tone: "overdue" },
        { title: "Today", items: dueToday, tone: "today" },
        { title: "This week", items: thisWeek },
        { title: "Later", items: later },
      ].filter((s) => s.items.length > 0);

      return (
        <div class="groups">
          {sections.map((sec) => (
            <section class="group" key={sec.title}>
              <div class={`group-head ${sec.tone ?? ""}`}>
                <h2>{sec.title}</h2>
                <span class="group-count">{sec.items.length}</span>
              </div>
              <div class="task-list">{sec.items.map((e) => renderEntry(e, { showWaitDate: true }))}</div>
            </section>
          ))}
        </div>
      );
    }

    case "waiting": {
      const items: ListEntry[] = [
        ...tasks
          .filter((t) => t.status === "open" && t.wait_until !== null && t.wait_until > today)
          .map(taskEntry),
        ...mirrors
          .filter((m) => !m.icebox && m.wait_until !== null && m.wait_until > today)
          .map(mirrorEntry),
      ].sort((a, b) => (a.wait_until ?? "").localeCompare(b.wait_until ?? ""));
      if (items.length === 0) {
        return <EmptyState title="Nothing waiting" note="No deferred tasks right now." />;
      }
      const order = ["Tomorrow", "This week", "Next week", "Later"];
      const buckets = new Map<string, ListEntry[]>();
      for (const e of items) {
        const key = waitBucket(e.wait_until!, today);
        const list = buckets.get(key) ?? [];
        list.push(e);
        buckets.set(key, list);
      }
      return (
        <div class="groups">
          {order
            .filter((k) => buckets.has(k))
            .map((k) => {
              const list = buckets.get(k)!;
              return (
                <section class="group" key={k}>
                  <div class="group-head">
                    <h2>{k}</h2>
                    <span class="group-count">{list.length}</span>
                  </div>
                  <div class="task-list">{list.map((e) => renderEntry(e, { showWaitDate: true }))}</div>
                </section>
              );
            })}
        </div>
      );
    }

    case "blocked": {
      const blockedTasks = tasks.filter((t) => t.status === "open" && t.blocked_by.length > 0);
      const blockedMirrors = mirrors.filter((m) => !m.icebox && m.blocked_by.length > 0);
      if (blockedTasks.length === 0 && blockedMirrors.length === 0) {
        return <EmptyState title="Nothing blocked" note="No tasks are waiting on dependencies." />;
      }
      const byBlocker = new Map<string, ListEntry[]>();
      for (const t of blockedTasks) {
        const entry = taskEntry(t);
        for (const blockerId of t.blocked_by) {
          const list = byBlocker.get(blockerId) ?? [];
          list.push(entry);
          byBlocker.set(blockerId, list);
        }
      }
      for (const m of blockedMirrors) {
        const entry = mirrorEntry(m);
        for (const blockerId of m.blocked_by) {
          const list = byBlocker.get(blockerId) ?? [];
          list.push(entry);
          byBlocker.set(blockerId, list);
        }
      }
      for (const list of byBlocker.values()) {
        list.sort(sortEntryByUrgency);
      }
      return (
        <div class="groups">
          {[...byBlocker.entries()].map(([blockerId, dependents]) => {
            const blocker = taskById.get(blockerId);
            return (
              <section class="group" key={blockerId}>
                <div class="group-head blocker-head">
                  <div class="blocker-head-main">
                    {canAct && blocker && (
                      <button
                        type="button"
                        class="check-box"
                        title={`Complete "${blocker.title}" to unblock`}
                        aria-label={`Complete blocker ${blocker.title}`}
                        onClick={() => onToggleDone(blocker)}
                      />
                    )}
                    <button
                      type="button"
                      class="blocker-title-btn"
                      onClick={() => blocker && onOpenTask(blocker)}
                    >
                      <h2>{blocker ? blocker.title : blockerId}</h2>
                    </button>
                  </div>
                  <span class="group-count">{dependents.length}</span>
                </div>
                <div class="task-list">{dependents.map((e) => renderEntry(e))}</div>
              </section>
            );
          })}
        </div>
      );
    }

    case "icebox": {
      const items: ListEntry[] = [
        ...tasks.filter((t) => t.status === "icebox").map(taskEntry),
        ...mirrors.filter((m) => m.icebox).map(mirrorEntry),
      ].sort(sortEntryByUrgency);
      if (items.length === 0) {
        return <EmptyState title="Icebox empty" note="Someday ideas live here, out of sight." />;
      }
      return <div class="task-list">{items.map((e) => renderEntry(e))}</div>;
    }

    case "done": {
      const items = tasks
        .filter((t) => t.status === "done")
        .sort((a, b) => (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at));
      if (items.length === 0) {
        return <EmptyState title="Nothing completed yet" />;
      }
      const groups: { label: string; items: Task[] }[] = [];
      for (const t of items) {
        const label = formatCompletedDay(t.completed_at ?? t.updated_at, today);
        const last = groups[groups.length - 1];
        if (last && last.label === label) {
          last.items.push(t);
        } else {
          groups.push({ label, items: [t] });
        }
      }
      return (
        <div class="groups">
          {groups.map((g) => (
            <section class="group" key={g.label}>
              <div class="group-head">
                <h2>{g.label}</h2>
                <span class="group-count">{g.items.length}</span>
              </div>
              <div class="task-list">{g.items.map((t) => renderRow(t))}</div>
            </section>
          ))}
        </div>
      );
    }

    default:
      return null;
  }
}
