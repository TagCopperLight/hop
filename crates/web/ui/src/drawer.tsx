import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { del, patch, post } from "./api";
import { DateField } from "./calendar";
import {
  addDays,
  buildRecurrence,
  formatDue,
  formatRecurrence,
  formatTimestampShort,
  formatWaitDate,
  nextMonday,
  parseRecurrence,
  type ParsedRecurrence,
  type RecurrenceKind,
} from "./dates";
import { ProjectField } from "./projects";
import type { MirroredItem, Project, Task, TaskStatus } from "./types";
import { CheckIcon, CloseIcon, Confirm, GitHubIssueIcon, KeyText, MarkdownPreview, Seg, Sheet, SnowIcon, toastErr, toastOk } from "./ui";

interface TaskDrawerProps {
  task: Task;
  allTasks: Task[];
  allMirrors: MirroredItem[];
  projects: Project[];
  today: string;
  canAct: boolean;
  onSelectTask: (task: Task) => void;
  onSelectMirror: (mirror: MirroredItem) => void;
  onClose: () => void;
  onToggleDone: (task: Task) => Promise<void>;
  onSaved: () => Promise<void>;
}

const WEEKDAYS: [string, string][] = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function TaskDrawer({
  task,
  allTasks,
  allMirrors,
  projects,
  today,
  canAct,
  onSelectTask,
  onSelectMirror,
  onClose,
  onToggleDone,
  onSaved,
}: TaskDrawerProps) {
  const [title, setTitle] = useState(task.title);
  const [body, setBody] = useState(task.body ?? "");
  const [editingNotes, setEditingNotes] = useState(!task.body);
  const [project, setProject] = useState(task.project_path ?? "");
  const [due, setDue] = useState(task.due ?? "");
  const [waitUntil, setWaitUntil] = useState(task.wait_until ?? "");
  const [rec, setRec] = useState<ParsedRecurrence>(() => parseRecurrence(task.recurrence));
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [depQuery, setDepQuery] = useState("");
  const [depOpen, setDepOpen] = useState(false);

  const depComboRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setTitle(task.title);
    setBody(task.body ?? "");
    setEditingNotes(!task.body);
    setProject(task.project_path ?? "");
    setDue(task.due ?? "");
    setWaitUntil(task.wait_until ?? "");
    setRec(parseRecurrence(task.recurrence));
    setStatus(task.status);
    setDepQuery("");
    setDepOpen(false);
  }, [task.id]);

  useEffect(() => {
    setProject(task.project_path ?? "");
    setDue(task.due ?? "");
    setWaitUntil(task.wait_until ?? "");
    setRec(parseRecurrence(task.recurrence));
    setStatus(task.status);
  }, [task.project_path, task.due, task.wait_until, task.recurrence, task.status]);

  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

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

  const patchTask = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!canAct) return;
      try {
        await patch(`/api/tasks/${task.id}`, payload);
        await onSaved();
      } catch (err) {
        toastErr(err);
      }
    },
    [canAct, task.id, onSaved],
  );

  const schedulePatch = useCallback(
    (payload: Record<string, unknown>) => {
      if (!canAct) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        patchTask(payload);
      }, 450);
    },
    [canAct, patchTask],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const flushPendingText = useCallback(() => {
    if (!canAct) return;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const updates: Record<string, unknown> = {};
    const trimmedTitle = title.trim();
    if (trimmedTitle && trimmedTitle !== task.title) updates.title = trimmedTitle;
    const normalizedBody = body.trim() ? body : null;
    if (normalizedBody !== (task.body?.trim() ? task.body : null)) updates.body = normalizedBody;
    const normalizedProj = project.trim() || null;
    if (normalizedProj !== (task.project_path ?? null)) updates.project = normalizedProj;
    if (Object.keys(updates).length > 0) {
      patchTask(updates);
    }
  }, [canAct, title, body, project, task, patchTask]);

  const handleClose = () => {
    flushPendingText();
    onClose();
  };

  const taskById = useMemo(() => {
    const map = new Map<string, Task>();
    for (const t of allTasks) map.set(t.id, t);
    return map;
  }, [allTasks]);

  const unlocks = useMemo(
    () => allTasks.filter((t) => t.status !== "done" && t.depends_on.includes(task.id)),
    [allTasks, task.id],
  );

  const unlocksMirrors = useMemo(
    () => allMirrors.filter((m) => m.depends_on.includes(task.id)),
    [allMirrors, task.id],
  );

  const candidateBlockers = useMemo(() => {
    const q = depQuery.trim().toLowerCase();
    return allTasks
      .filter((t) => t.id !== task.id && t.status !== "done" && !task.depends_on.includes(t.id))
      .filter((t) => {
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          (t.project_path?.toLowerCase().includes(q) ?? false)
        );
      })
      .slice(0, 12);
  }, [allTasks, task.id, task.depends_on, depQuery]);

  async function quickDefer(targetDate: string, label: string) {
    setWaitUntil(targetDate);
    await patchTask({ wait_until: targetDate });
    toastOk(`Waiting until ${label}`);
  }

  async function addDep(blockerId: string) {
    if (!canAct) return;
    try {
      await post(`/api/tasks/${task.id}/dependencies`, { blocker_id: blockerId });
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
      await del(`/api/tasks/${task.id}/dependencies/${blockerId}`);
      await onSaved();
    } catch (err) {
      toastErr(err);
    }
  }

  async function removeTask() {
    if (!canAct) return;
    await del(`/api/tasks/${task.id}`);
    await onSaved();
    onClose();
    toastOk("Task deleted");
  }

  const updateRecurrence = (next: ParsedRecurrence) => {
    setRec(next);
    patchTask({ recurrence: buildRecurrence(next) });
  };

  const dueInfo = task.due ? formatDue(task.due, today) : null;

  return (
    <Sheet label={task.title} close={handleClose}>
      <div class="drawer-head">
        {canAct && (
          <button
            type="button"
            class={`check-box lg ${task.status === "done" ? "checked" : ""}`}
            aria-label={task.status === "done" ? "Reopen task" : "Complete task"}
            onClick={() => onToggleDone(task)}
          >
            {task.status === "done" && <CheckIcon size={14} />}
          </button>
        )}
        <div class="drawer-head-meta">
          {task.status === "done" ? (
            <span class="state-chip done">Done</span>
          ) : task.status === "icebox" ? (
            <span class="state-chip">Icebox</span>
          ) : task.blocked_by.length > 0 ? (
            <span class="state-chip blocked">Blocked</span>
          ) : task.wait_until && task.wait_until > today ? (
            <span class="state-chip waiting">Waiting · {formatWaitDate(task.wait_until, today)}</span>
          ) : (
            <span class="state-chip ready">Ready</span>
          )}
          {dueInfo && <span class="drawer-head-text">{dueInfo.label}</span>}
        </div>
      </div>

      {canAct ? (
        <textarea
          ref={titleRef}
          rows={1}
          class="drawer-title-input"
          aria-label="Task title"
          value={title}
          onInput={(e) => {
            const val = e.currentTarget.value;
            setTitle(val);
            if (val.trim()) schedulePatch({ title: val.trim() });
          }}
          onBlur={flushPendingText}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      ) : (
        <h2 class="drawer-title-readonly">{task.title}</h2>
      )}

      {canAct && task.status === "open" && (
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
        <div class="drawer-section-head">
          <label class="field-label">Notes</label>
          {canAct && (
            <button
              type="button"
              class="button quiet small"
              onClick={() => setEditingNotes(!editingNotes)}
            >
              {editingNotes ? (body.trim() ? "Preview" : "") : "Edit"}
            </button>
          )}
        </div>
        {canAct && editingNotes ? (
          <textarea
            class="field-textarea"
            rows={5}
            value={body}
            placeholder="Markdown notes, links, context…"
            onInput={(e) => {
              const val = e.currentTarget.value;
              setBody(val);
              schedulePatch({ body: val.trim() ? val : null });
            }}
            onBlur={() => {
              flushPendingText();
              if (body.trim()) setEditingNotes(false);
            }}
          />
        ) : body.trim() ? (
          <div
            class={`notes-preview ${canAct ? "clickable" : ""}`}
            onClick={() => canAct && setEditingNotes(true)}
            title={canAct ? "Click to edit notes" : undefined}
          >
            <MarkdownPreview text={body} />
          </div>
        ) : (
          <p class="muted small">No notes.</p>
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
              patchTask({ project: path || null });
            }}
          />
        ) : (
          <div class="readonly-val">
            {task.project_path ? (
              <span class="tag">
                <KeyText path={task.project_path} />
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
                patchTask({ due: val || null });
              }}
            />
          ) : (
            <div class="readonly-val mono">{task.due ?? "—"}</div>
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
                patchTask({ wait_until: val || null });
              }}
            />
          ) : (
            <div class="readonly-val mono">{task.wait_until ?? "—"}</div>
          )}
        </div>
      </div>

      <div class="drawer-section">
        <label class="field-label">Recurrence</label>
        {canAct ? (
          <div class="rec-editor">
            <Seg<RecurrenceKind>
              label="Recurrence schedule"
              options={[
                ["none", "None"],
                ["daily", "Daily"],
                ["weekly", "Weekly"],
                ["monthly", "Monthly"],
                ["yearly", "Yearly"],
              ]}
              value={rec.kind}
              onChange={(kind) => updateRecurrence({ ...rec, kind })}
            />
            {rec.kind === "weekly" && (
              <div class="rec-sub">
                {WEEKDAYS.map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    class={`mini-btn ${rec.weekday === k ? "on" : ""}`}
                    onClick={() => updateRecurrence({ ...rec, weekday: k })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {rec.kind === "monthly" && (
              <div class="rec-sub inline">
                <span class="muted small">Day of month</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  class="field-input small-num"
                  value={rec.monthDay}
                  onInput={(e) => updateRecurrence({ ...rec, monthDay: Number(e.currentTarget.value) || 1 })}
                />
              </div>
            )}
            {rec.kind === "yearly" && (
              <div class="rec-sub inline">
                <select
                  class="field-select"
                  value={rec.yearMonth}
                  onChange={(e) => updateRecurrence({ ...rec, yearMonth: Number(e.currentTarget.value) || 1 })}
                >
                  {MONTHS.map((m, idx) => (
                    <option key={m} value={idx + 1}>
                      {m}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={31}
                  class="field-input small-num"
                  value={rec.yearDay}
                  onInput={(e) => updateRecurrence({ ...rec, yearDay: Number(e.currentTarget.value) || 1 })}
                />
              </div>
            )}
          </div>
        ) : (
          <div class="readonly-val">{task.recurrence ? formatRecurrence(task.recurrence) : "None"}</div>
        )}
      </div>

      <div class="drawer-section">
        <label class="field-label">Depends on</label>
        <div class="dep-panel">
          {task.depends_on.map((depId) => {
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
          {!canAct && task.depends_on.length === 0 && <p class="muted small dep-empty">None</p>}
        </div>
      </div>

      {(unlocks.length > 0 || unlocksMirrors.length > 0) && (
        <div class="drawer-section">
          <label class="field-label">Unlocks ({unlocks.length + unlocksMirrors.length})</label>
          <div class="dep-panel">
            {unlocks.map((child) => (
              <div class="dep-row" key={child.id}>
                <span class="dep-dot unlock" />
                <button type="button" class="dep-link" onClick={() => onSelectTask(child)}>
                  {child.title}
                </button>
                {child.project_path && <span class="mono muted small">{child.project_path}</span>}
              </div>
            ))}
            {unlocksMirrors.map((child) => (
              <div class="dep-row" key={child.id}>
                <span class="mirror-head-icon" aria-hidden="true">
                  <GitHubIssueIcon />
                </span>
                <button type="button" class="dep-link" onClick={() => onSelectMirror(child)}>
                  {child.title}
                </button>
                <span class="mono muted small">
                  {child.repo}#{child.number}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div class="drawer-footer">
        <div class="drawer-footer-actions">
          {canAct && <Confirm onClick={removeTask}>Delete</Confirm>}
          {canAct && status !== "done" && (
            <button
              type="button"
              class={`button icon icebox-foot-btn ${status === "icebox" ? "on" : ""}`}
              aria-label="Icebox"
              aria-pressed={status === "icebox"}
              title={status === "icebox" ? "Remove from Icebox" : "Move to Icebox"}
              onClick={() => {
                const nextStatus: TaskStatus = status === "icebox" ? "open" : "icebox";
                setStatus(nextStatus);
                patchTask({ status: nextStatus });
              }}
            >
              <SnowIcon />
            </button>
          )}
        </div>
        <span class="drawer-created-foot">
          Created {formatTimestampShort(task.created_at)}
          {task.completed_at ? ` · Done ${formatTimestampShort(task.completed_at)}` : ""}
        </span>
      </div>
    </Sheet>
  );
}
