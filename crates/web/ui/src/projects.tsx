import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Project } from "./types";
import { AutoFocusInput, CheckIcon, KeyText } from "./ui";

interface PickerEntry {
  path: string;
  leaf: string;
  depth: number;
}

function buildFlatTree(projects: Project[]): PickerEntry[] {
  const active = projects.filter((p) => !p.archived).sort((a, b) => a.path.localeCompare(b.path));
  return active.map((p) => {
    const parts = p.path.split("/");
    return {
      path: p.path,
      leaf: parts[parts.length - 1],
      depth: parts.length - 1,
    };
  });
}

export function ProjectPickerMenu({
  projects,
  value,
  onSelect,
}: {
  projects: Project[];
  value: string;
  onSelect: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const entries = useMemo(() => buildFlatTree(projects), [projects]);

  const trimmed = query.trim();
  const filtered = useMemo(() => {
    if (!trimmed) return entries;
    const q = trimmed.toLowerCase();
    return entries.filter((e) => e.path.toLowerCase().includes(q));
  }, [entries, trimmed]);

  const exactExists = entries.some((e) => e.path === trimmed);

  return (
    <div class="proj-picker">
      <AutoFocusInput
        class="proj-picker-search"
        type="text"
        placeholder="Search or create…"
        autocomplete="off"
        value={query}
        onInput={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!trimmed) return;
            if (exactExists) {
              onSelect(trimmed);
            } else if (filtered.length === 1) {
              onSelect(filtered[0].path);
            } else {
              onSelect(trimmed);
            }
          }
        }}
      />
      <div class="proj-picker-list">
        {!trimmed && (
          <button
            type="button"
            class={`proj-opt ${value === "" ? "on" : ""}`}
            onClick={() => onSelect("")}
          >
            <span class="proj-opt-label muted">No project</span>
            {value === "" && (
              <span class="proj-opt-check">
                <CheckIcon size={13} />
              </span>
            )}
          </button>
        )}

        {filtered.map((entry) => {
          const selected = value === entry.path;
          return (
            <button
              key={entry.path}
              type="button"
              class={`proj-opt ${selected ? "on" : ""} ${!trimmed ? `depth-${Math.min(entry.depth, 3)}` : ""}`}
              onClick={() => onSelect(entry.path)}
            >
              <span class="proj-opt-label mono">
                {trimmed ? <KeyText path={entry.path} /> : entry.leaf}
              </span>
              {selected && (
                <span class="proj-opt-check">
                  <CheckIcon size={13} />
                </span>
              )}
            </button>
          );
        })}

        {trimmed && !exactExists && (
          <button
            type="button"
            class="proj-opt create"
            onClick={() => onSelect(trimmed)}
          >
            <span class="proj-opt-label">
              + Create <span class="mono">{trimmed}</span>
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

export function ProjectField({
  projects,
  value,
  onChange,
}: {
  projects: Project[];
  value: string;
  onChange: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div class="date-field" ref={wrapRef}>
      <button
        type="button"
        class={`field-input date-trigger ${value ? "mono" : "muted"}`}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span class="ellipsis">{value ? <KeyText path={value} /> : "No project"}</span>
      </button>
      {open && (
        <div class="popover proj-popover">
          <ProjectPickerMenu
            projects={projects}
            value={value}
            onSelect={(path) => {
              onChange(path);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
