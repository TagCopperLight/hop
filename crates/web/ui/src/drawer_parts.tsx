import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { DateField } from "./calendar";
import { addDays, formatWaitDate, nextMonday } from "./dates";
import { ProjectField } from "./projects";
import type { MirroredItem, MirrorPatch, Project, Task, TaskPatch } from "./types";
import { CloseIcon, KeyText, SnowIcon, toastOk } from "./ui";

type Item = Task | MirroredItem;
type Plan = Pick<TaskPatch & MirrorPatch, "project" | "due" | "wait_until">;

export function ReadinessChip({ item, today }: { item: Item; today: string }) {
  if (item.blocked_by.length > 0) return <span class="state-chip blocked">Blocked</span>;
  if (item.wait_until && item.wait_until > today) {
    return <span class="state-chip waiting">Waiting · {formatWaitDate(item.wait_until, today)}</span>;
  }
  return <span class="state-chip ready">Ready</span>;
}

export function DeferBar({ today, onDefer }: { today: string; onDefer: (date: string) => void }) {
  const choices: [string, string][] = [
    ["Tomorrow", addDays(today, 1)],
    ["Next Mon", nextMonday(today)],
    ["+1 week", addDays(today, 7)],
  ];
  return (
    <div class="quick-bar">
      <span class="quick-label">Defer</span>
      {choices.map(([label, date]) => (
        <button
          key={label}
          type="button"
          class="mini-btn"
          onClick={() => {
            onDefer(date);
            toastOk(`Waiting until ${label}`);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function PlanFields({
  item,
  projects,
  today,
  canAct,
  onChange,
}: {
  item: Item;
  projects: Project[];
  today: string;
  canAct: boolean;
  onChange: (plan: Plan) => void;
}) {
  return (
    <>
      <div class="drawer-section">
        <label class="field-label">Project</label>
        {canAct ? (
          <ProjectField
            projects={projects}
            value={item.project_path ?? ""}
            onChange={(path) => onChange({ project: path || null })}
          />
        ) : (
          <div class="readonly-val">
            {item.project_path ? (
              <span class="tag">
                <KeyText path={item.project_path} />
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
              value={item.due ?? ""}
              today={today}
              mode="due"
              placeholder="None"
              onChange={(date) => onChange({ due: date || null })}
            />
          ) : (
            <div class="readonly-val mono">{item.due ?? "—"}</div>
          )}
        </div>

        <div class="field">
          <label class="field-label">Wait until</label>
          {canAct ? (
            <DateField
              value={item.wait_until ?? ""}
              today={today}
              mode="wait"
              placeholder="Now"
              onChange={(date) => onChange({ wait_until: date || null })}
            />
          ) : (
            <div class="readonly-val mono">{item.wait_until ?? "—"}</div>
          )}
        </div>
      </div>
    </>
  );
}

const MAX_CANDIDATES = 12;

export function BlockerPanel({
  item,
  tasks,
  canAct,
  onOpenTask,
  onAdd,
  onRemove,
}: {
  item: Item;
  tasks: Task[];
  canAct: boolean;
  onOpenTask: (id: string) => void;
  onAdd: (blocker: string) => void;
  onRemove: (blocker: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const comboRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!comboRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks
      .filter((task) => task.id !== item.id && task.status !== "done" && !item.depends_on.includes(task.id))
      .filter((task) => !q || task.title.toLowerCase().includes(q) || task.project_path?.toLowerCase().includes(q))
      .slice(0, MAX_CANDIDATES);
  }, [tasks, item.id, item.depends_on, query]);

  return (
    <div class="drawer-section">
      <label class="field-label">Depends on</label>
      <div class="dep-panel">
        {item.depends_on.map((id) => {
          const blocker = taskById.get(id);
          const satisfied = blocker?.status === "done";
          return (
            <div class="dep-row" key={id}>
              <span class={`dep-dot ${satisfied ? "done" : "open"}`} title={satisfied ? "Completed" : "Blocking"} />
              <button
                type="button"
                class={`dep-link ${satisfied ? "done" : ""}`}
                onClick={() => blocker && onOpenTask(id)}
              >
                {blocker ? blocker.title : id}
              </button>
              {canAct && (
                <button
                  type="button"
                  class="dep-rm"
                  aria-label="Remove blocker"
                  title="Remove blocker"
                  onClick={() => onRemove(id)}
                >
                  <CloseIcon />
                </button>
              )}
            </div>
          );
        })}

        {canAct && (
          <div class="combo dep-add-wrap" ref={comboRef}>
            <input
              type="text"
              class="dep-add-input"
              autocomplete="off"
              placeholder="+ Add blocker…"
              value={query}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setOpen(true);
              }}
            />
            {open && (
              <div class="combo-menu">
                {candidates.length === 0 ? (
                  <div class="popover-empty">No matching open tasks</div>
                ) : (
                  candidates.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      class="popover-item dep-opt"
                      onClick={() => {
                        onAdd(task.id);
                        setQuery("");
                        setOpen(false);
                      }}
                    >
                      <span class="dep-opt-title">{task.title}</span>
                      {task.project_path && <span class="mono muted small">{task.project_path}</span>}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}
        {!canAct && item.depends_on.length === 0 && <p class="muted small dep-empty">None</p>}
      </div>
    </div>
  );
}

export function IceboxButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      class={`button icon icebox-foot-btn ${on ? "on" : ""}`}
      aria-label="Icebox"
      aria-pressed={on}
      title={on ? "Remove from Icebox" : "Move to Icebox"}
      onClick={onToggle}
    >
      <SnowIcon />
    </button>
  );
}
