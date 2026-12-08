import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { patch } from "./api";
import { DateField } from "./calendar";
import { formatDue, formatTimestampShort } from "./dates";
import { ProjectField } from "./projects";
import type { MirroredItem, Project } from "./types";
import { ExternalIcon, GitHubIssueIcon, KeyText, MarkdownPreview, Sheet, toastErr } from "./ui";

interface MirrorDrawerProps {
  mirror: MirroredItem;
  projects: Project[];
  today: string;
  canAct: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function MirrorDrawer({
  mirror,
  projects,
  today,
  canAct,
  onClose,
  onSaved,
}: MirrorDrawerProps) {
  const [project, setProject] = useState(mirror.project_path ?? "");
  const [due, setDue] = useState(mirror.due ?? "");
  const [waitUntil, setWaitUntil] = useState(mirror.wait_until ?? "");
  const [notes, setNotes] = useState(mirror.notes ?? "");
  const [editingNotes, setEditingNotes] = useState(!mirror.notes);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setProject(mirror.project_path ?? "");
    setDue(mirror.due ?? "");
    setWaitUntil(mirror.wait_until ?? "");
    setNotes(mirror.notes ?? "");
    setEditingNotes(!mirror.notes);
  }, [mirror.id]);

  useEffect(() => {
    setProject(mirror.project_path ?? "");
    setDue(mirror.due ?? "");
    setWaitUntil(mirror.wait_until ?? "");
  }, [mirror.project_path, mirror.due, mirror.wait_until]);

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

  const scheduleNotes = useCallback(
    (val: string) => {
      if (!canAct) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        patchMirror({ notes: val.trim() ? val : null });
      }, 450);
    },
    [canAct, patchMirror],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const flushNotes = useCallback(() => {
    if (!canAct) return;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const normalized = notes.trim() ? notes : null;
    if (normalized !== (mirror.notes?.trim() ? mirror.notes : null)) {
      patchMirror({ notes: normalized });
    }
  }, [canAct, notes, mirror.notes, patchMirror]);

  const handleClose = () => {
    flushNotes();
    onClose();
  };

  const dueInfo = mirror.due ? formatDue(mirror.due, today) : null;

  return (
    <Sheet label={mirror.title} close={handleClose}>
      <div class="drawer-head">
        <span class="mirror-head-icon" aria-hidden="true">
          <GitHubIssueIcon />
        </span>
        <div class="drawer-head-meta">
          <span class="state-chip">
            {mirror.repo}#{mirror.number}
          </span>
          {dueInfo && <span class="drawer-head-text">{dueInfo.label}</span>}
          <a href={mirror.url} target="_blank" rel="noreferrer" class="drawer-ext-link">
            <span>Open on GitHub</span>
            <ExternalIcon />
          </a>
        </div>
      </div>

      <h2 class="drawer-title-readonly">{mirror.title}</h2>
      <p class="mirror-ro-hint">Title and status are synced from GitHub (read-only).</p>

      <div class="drawer-section">
        <div class="drawer-section-head">
          <label class="field-label">Personal notes</label>
          {canAct && (
            <button
              type="button"
              class="button quiet small"
              onClick={() => setEditingNotes(!editingNotes)}
            >
              {editingNotes ? (notes.trim() ? "Preview" : "") : "Edit"}
            </button>
          )}
        </div>
        {canAct && editingNotes ? (
          <textarea
            class="field-textarea"
            rows={4}
            value={notes}
            placeholder="Local notes for this issue…"
            onInput={(e) => {
              const val = e.currentTarget.value;
              setNotes(val);
              scheduleNotes(val);
            }}
            onBlur={() => {
              flushNotes();
              if (notes.trim()) setEditingNotes(false);
            }}
          />
        ) : notes.trim() ? (
          <div
            class={`notes-preview ${canAct ? "clickable" : ""}`}
            onClick={() => canAct && setEditingNotes(true)}
            title={canAct ? "Click to edit notes" : undefined}
          >
            <MarkdownPreview text={notes} />
          </div>
        ) : (
          <p class="muted small">No personal notes.</p>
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

      <div class="drawer-created-foot">
        Updated on GitHub {formatTimestampShort(mirror.updated_at)} · Synced{" "}
        {formatTimestampShort(mirror.synced_at)}
      </div>
    </Sheet>
  );
}
