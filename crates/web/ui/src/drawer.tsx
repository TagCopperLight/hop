import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  buildRecurrence,
  formatDue,
  formatRecurrence,
  formatTimestampShort,
  parseRecurrence,
  type ParsedRecurrence,
  type RecurrenceKind,
} from "./dates";
import { BlockerPanel, DeferBar, IceboxButton, PlanFields, ReadinessChip } from "./drawer_parts";
import { closeOverlay, openOverlay } from "./router";
import { change, type Data } from "./store";
import type { Task, TaskPatch } from "./types";
import { CheckIcon, Confirm, GitHubIssueIcon, MarkdownPreview, Seg, Sheet, toastOk } from "./ui";

const TYPING_PAUSE_MS = 450;

interface TaskDrawerProps {
  task: Task;
  data: Data;
  today: string;
  canAct: boolean;
  onToggleDone: (task: Task) => void;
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

export function TaskDrawer({ task, data, today, canAct, onToggleDone }: TaskDrawerProps) {
  const [title, setTitle] = useState(task.title);
  const [body, setBody] = useState(task.body ?? "");
  const [editingNotes, setEditingNotes] = useState(!task.body);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const typed = useRef<TaskPatch>({});
  const typingTimer = useRef(0);
  const rec = parseRecurrence(task.recurrence);

  const patchTask = useCallback((patch: TaskPatch) => change({ kind: "patch-task", id: task.id, patch }), [task.id]);

  const saveTyped = useCallback(() => {
    window.clearTimeout(typingTimer.current);
    if (Object.keys(typed.current).length > 0) patchTask(typed.current);
    typed.current = {};
  }, [patchTask]);

  const type = (patch: TaskPatch) => {
    typed.current = { ...typed.current, ...patch };
    window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(saveTyped, TYPING_PAUSE_MS);
  };

  useEffect(() => {
    document.addEventListener("visibilitychange", saveTyped);
    return () => {
      document.removeEventListener("visibilitychange", saveTyped);
      saveTyped();
    };
  }, [saveTyped]);

  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  const unlocks = useMemo(
    () => data.tasks.filter((other) => other.status !== "done" && other.depends_on.includes(task.id)),
    [data.tasks, task.id],
  );
  const unlocksMirrors = useMemo(
    () => data.mirrors.filter((item) => item.depends_on.includes(task.id)),
    [data.mirrors, task.id],
  );

  const openTask = (id: string) => openOverlay({ kind: "task", id });
  const updateRecurrence = (next: ParsedRecurrence) => patchTask({ recurrence: buildRecurrence(next) });
  const dueInfo = task.due ? formatDue(task.due, today) : null;

  return (
    <Sheet label={task.title} close={closeOverlay}>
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
          ) : (
            <ReadinessChip item={task} today={today} />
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
          enterkeyhint="done"
          value={title}
          onInput={(e) => {
            const val = e.currentTarget.value;
            setTitle(val);
            if (val.trim()) type({ title: val.trim() });
          }}
          onBlur={saveTyped}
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
        <DeferBar today={today} onDefer={(date) => patchTask({ wait_until: date })} />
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
              type({ body: val.trim() ? val : null });
            }}
            onBlur={() => {
              saveTyped();
              if (body.trim()) setEditingNotes(false);
            }}
          />
        ) : body.trim() ? (
          <div
            class={`notes-preview ${canAct ? "clickable" : ""}`}
            onClick={(e) => canAct && !(e.target as Element).closest("a") && setEditingNotes(true)}
            title={canAct ? "Click to edit notes" : undefined}
          >
            <MarkdownPreview text={body} />
          </div>
        ) : (
          <p class="muted small">No notes.</p>
        )}
      </div>

      <PlanFields item={task} projects={data.projects} today={today} canAct={canAct} onChange={patchTask} />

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

      <BlockerPanel
        item={task}
        tasks={data.tasks}
        canAct={canAct}
        onOpenTask={openTask}
        onAdd={(blocker) => change({ kind: "add-task-blocker", id: task.id, blocker })}
        onRemove={(blocker) => change({ kind: "remove-task-blocker", id: task.id, blocker })}
      />

      {(unlocks.length > 0 || unlocksMirrors.length > 0) && (
        <div class="drawer-section">
          <label class="field-label">Unlocks ({unlocks.length + unlocksMirrors.length})</label>
          <div class="dep-panel">
            {unlocks.map((child) => (
              <div class="dep-row" key={child.id}>
                <span class="dep-dot unlock" />
                <button type="button" class="dep-link" onClick={() => openTask(child.id)}>
                  {child.title}
                </button>
                {child.project_path && <span class="mono muted small ellipsis">{child.project_path}</span>}
              </div>
            ))}
            {unlocksMirrors.map((child) => (
              <div class="dep-row" key={child.id}>
                <span class="mirror-head-icon" aria-hidden="true">
                  <GitHubIssueIcon />
                </span>
                <button
                  type="button"
                  class="dep-link"
                  onClick={() => openOverlay({ kind: "issue", id: child.id })}
                >
                  {child.title}
                </button>
                <span class="mono muted small ellipsis">
                  {child.repo}#{child.number}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div class="drawer-footer">
        <div class="drawer-footer-actions">
          {canAct && (
            <Confirm
              onClick={() => {
                closeOverlay();
                change({ kind: "delete-task", id: task.id });
                toastOk("Task deleted");
              }}
            >
              Delete
            </Confirm>
          )}
          {canAct && task.status !== "done" && (
            <IceboxButton
              on={task.status === "icebox"}
              onToggle={() => patchTask({ status: task.status === "icebox" ? "open" : "icebox" })}
            />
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
