import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { del, patch, post } from "./api";
import { DateField } from "./calendar";
import { addDays, formatDue, formatTimestampShort, formatWaitDate, nextMonday } from "./dates";
import { ProjectField } from "./projects";
import type { MirroredItem, Project, Task } from "./types";
import {
  CloseIcon,
  ExternalIcon,
  GitHubIssueIcon,
  KeyText,
  MarkdownPreview,
  Sheet,
  SnowIcon,
  toastErr,
  toastOk,
} from "./ui";

interface MirrorDrawerProps {
  mirror: MirroredItem;
  allTasks: Task[];
  projects: Project[];
  today: string;
  canAct: boolean;
  onSelectTask: (task: Task) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function MirrorDrawer({
  mirror,
  allTasks,
  projects,
  today,
  canAct,
  onSelectTask,
  onClose,
  onSaved,
}: MirrorDrawerProps) {
  const [project, setProject] = useState(mirror.project_path ?? "");
  const [due, setDue] = useState(mirror.due ?? "");
  const [waitUntil, setWaitUntil] = useState(mirror.wait_until ?? "");
  const [icebox, setIcebox] = useState(mirror.icebox);
  const [depQuery, setDepQuery] = useState("");
  const [depOpen, setDepOpen] = useState(false);
  const depComboRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setProject(mirror.project_path ?? "");
    setDue(mirror.due ?? "");
    setWaitUntil(mirror.wait_until ?? "");
    setIcebox(mirror.icebox);
    setDepQuery("");
    setDepOpen(false);
  }, [mirror.id]);

  useEffect(() => {
    setProject(mirror.project_path ?? "");
    setDue(mirror.due ?? "");
    setWaitUntil(mirror.wait_until ?? "");
    setIcebox(mirror.icebox);
  }, [mirror.project_path, mirror.due, mirror.wait_until, mirror.icebox]);

  useEffect(() => {
    if (!depOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!depComboRef.current?.contains(event.target as Node)) {
        setDepOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [depOpen]);

  const patchMirror = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!canAct) return;
      try {
        await patch("/api/mirrors", { id: mirror.id, ...payload });
        await onSaved();
      } catch (err) {
        toastErr(err);
      }
    },
    [canAct, mirror.id, onSaved],
  );

  const taskById = useMemo(() => {
    const map = new Map<string, Task>();
    for (const t of allTasks) map.set(t.id, t);
    return map;
  }, [allTasks]);

  const candidateBlockers = useMemo(() => {
    const q = depQuery.trim().toLowerCase();
    return allTasks
      .filter((t) => t.status !== "done" && !mirror.depends_on.includes(t.id))
      .filter((t) => {
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          (t.project_path?.toLowerCase().includes(q) ?? false)
        );
      })
      .slice(0, 12);
  }, [allTasks, mirror.depends_on, depQuery]);

  async function quickDefer(targetDate: string, label: string) {
    setWaitUntil(targetDate);
    await patchMirror({ wait_until: targetDate });
    toastOk(`Waiting until ${label}`);
  }

  async function addDep(blockerId: string) {
    if (!canAct) return;
    try {
      await post("/api/mirrors/dependencies", { mirror_id: mirror.id, blocker_id: blockerId });
      setDepQuery("");
      setDepOpen(false);
      await onSaved();
    } catch (err) {
      toastErr(err);
    }
  }

  async function removeDep(blockerId: string) {
    if (!canAct) return;
    try {
      await del(
        `/api/mirrors/dependencies?mirror_id=${encodeURIComponent(mirror.id)}&blocker_id=${encodeURIComponent(blockerId)}`,
      );
      await onSaved();
    } catch (err) {
      toastErr(err);
    }
  }

  const dueInfo = mirror.due ? formatDue(mirror.due, today) : null;

  return (
    <Sheet label={mirror.title} close={onClose}>
      <div class="drawer-head">
        <span class="mirror-head-icon" aria-hidden="true">
          <GitHubIssueIcon />
        </span>
        <div class="drawer-head-meta">
          <span class="state-chip">
            {mirror.repo}#{mirror.number}
          </span>
          {mirror.icebox ? (
            <span class="state-chip">Icebox</span>
          ) : mirror.blocked_by.length > 0 ? (
            <span class="state-chip blocked">Blocked</span>
          ) : mirror.wait_until && mirror.wait_until > today ? (
            <span class="state-chip waiting">Waiting · {formatWaitDate(mirror.wait_until, today)}</span>
          ) : (
            <span class="state-chip ready">Ready</span>
          )}
          {dueInfo && <span class="drawer-head-text">{dueInfo.label}</span>}
          <a href={mirror.url} target="_blank" rel="noreferrer" class="drawer-ext-link">
            <span>Open on GitHub</span>
            <ExternalIcon />
          </a>
        </div>
      </div>

      <h2 class="drawer-title-readonly">{mirror.title}</h2>
      <p class="mirror-ro-hint">Title, description and status are synced from GitHub (read-only).</p>

      {canAct && !icebox && (
        <div class="quick-bar">
          <span class="quick-label">Defer</span>
          <button type="button" class="mini-btn" onClick={() => quickDefer(addDays(today, 1), "Tomorrow")}>
            Tomorrow
          </button>
          <button type="button" class="mini-btn" onClick={() => quickDefer(nextMonday(today), "Next Mon")}>
            Next Mon
          </button>
          <button type="button" class="mini-btn" onClick={() => quickDefer(addDays(today, 7), "+1 week")}>
            +1 week
          </button>
        </div>
      )}

      <div class="drawer-section">
        <label class="field-label">Description</label>
        {mirror.body?.trim() ? (
          <div class="notes-preview">
            <MarkdownPreview text={mirror.body} />
          </div>
        ) : (
          <p class="muted small">No description.</p>
        )}
      </div>

      <div class="drawer-section">
        <label class="field-label">Project</label>
        {canAct ? (
          <ProjectField
            projects={projects}
            value={project}
            onChange={(path) => {
              setProject(path);
              patchMirror({ project: path || null });
            }}
          />
        ) : (
          <div class="readonly-val">
            {mirror.project_path ? (
              <span class="tag">
                <KeyText path={mirror.project_path} />
              </span>
            ) : (
              <span class="muted">No project</span>
            )}
          </div>
        )}
      </div>

      <div class="drawer-grid">
        <div class="field">
          <label class="field-label">Due</label>
          {canAct ? (
            <DateField
              value={due}
              today={today}
              mode="due"
              placeholder="None"
              onChange={(val) => {
                setDue(val);
                patchMirror({ due: val || null });
              }}
            />
          ) : (
            <div class="readonly-val mono">{mirror.due ?? "—"}</div>
          )}
        </div>

        <div class="field">
          <label class="field-label">Wait until</label>
          {canAct ? (
            <DateField
              value={waitUntil}
              today={today}
              mode="wait"
              placeholder="Now"
              onChange={(val) => {
                setWaitUntil(val);
                patchMirror({ wait_until: val || null });
              }}
            />
          ) : (
            <div class="readonly-val mono">{mirror.wait_until ?? "—"}</div>
          )}
        </div>
      </div>

      <div class="drawer-section">
        <label class="field-label">Depends on</label>
        <div class="dep-panel">
          {mirror.depends_on.map((depId) => {
            const blocker = taskById.get(depId);
            const satisfied = blocker ? blocker.status === "done" : false;
            return (
              <div class="dep-row" key={depId}>
                <span class={`dep-dot ${satisfied ? "done" : "open"}`} title={satisfied ? "Completed" : "Blocking"} />
                <button
                  type="button"
                  class={`dep-link ${satisfied ? "done" : ""}`}
                  onClick={() => blocker && onSelectTask(blocker)}
                >
                  {blocker ? blocker.title : depId}
                </button>
                {canAct && (
                  <button
                    type="button"
                    class="dep-rm"
                    aria-label="Remove blocker"
                    title="Remove blocker"
                    onClick={() => removeDep(depId)}
                  >
                    <CloseIcon />
                  </button>
                )}
              </div>
            );
          })}

          {canAct && (
            <div class="combo dep-add-wrap" ref={depComboRef}>
              <input
                type="text"
                class="dep-add-input"
                placeholder="+ Add blocker…"
                value={depQuery}
                onFocus={() => setDepOpen(true)}
                onClick={() => setDepOpen(true)}
                onInput={(e) => {
                  setDepQuery(e.currentTarget.value);
                  setDepOpen(true);
                }}
              />
              {depOpen && (
                <div class="combo-menu">
                  {candidateBlockers.length === 0 ? (
                    <div class="popover-empty">No matching open tasks</div>
                  ) : (
                    candidateBlockers.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        class="popover-item dep-opt"
                        onClick={() => addDep(t.id)}
                      >
                        <span class="dep-opt-title">{t.title}</span>
                        {t.project_path && <span class="mono muted small">{t.project_path}</span>}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
          {!canAct && mirror.depends_on.length === 0 && <p class="muted small dep-empty">None</p>}
        </div>
      </div>

      <div class="drawer-footer">
        <div class="drawer-footer-actions">
          {canAct && (
            <button
              type="button"
              class={`button icon icebox-foot-btn ${icebox ? "on" : ""}`}
              aria-label="Icebox"
              aria-pressed={icebox}
              title={icebox ? "Remove from Icebox" : "Move to Icebox"}
              onClick={() => {
                const next = !icebox;
                setIcebox(next);
                patchMirror({ icebox: next });
              }}
            >
              <SnowIcon />
            </button>
          )}
        </div>
        <span class="drawer-created-foot">
          Updated on GitHub {formatTimestampShort(mirror.updated_at)} · Synced{" "}
          {formatTimestampShort(mirror.synced_at)}
        </span>
      </div>
    </Sheet>
  );
}
