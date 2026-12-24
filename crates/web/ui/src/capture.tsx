import type { RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { CalendarPanel } from "./calendar";
import { formatDue, formatWaitDate } from "./dates";
import { ProjectPickerMenu } from "./projects";
import { closeOverlay, type Route } from "./router";
import { change, newId } from "./store";
import type { Project } from "./types";
import { KeyText, SnowIcon, Sheet, toastOk } from "./ui";

interface CaptureBarProps {
  inputRef: RefObject<HTMLInputElement | null>;
  route: Route;
  projects: Project[];
  today: string;
  inSheet?: boolean;
}

export function CaptureSheet(props: Omit<CaptureBarProps, "inputRef" | "inSheet">) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  return (
    <Sheet label="Add a task" close={closeOverlay} bare>
      <CaptureBar {...props} inputRef={inputRef} inSheet />
    </Sheet>
  );
}

export function CaptureBar({ inputRef, route, projects, today, inSheet = false }: CaptureBarProps) {
  const defaultProject = route.kind === "project" ? route.path : "";
  const defaultIcebox = route.kind === "view" && route.view === "icebox";
  const [title, setTitle] = useState("");
  const [projectChoice, setProjectChoice] = useState<{ base: string; value: string } | null>(null);
  const [due, setDue] = useState("");
  const [waitUntil, setWaitUntil] = useState("");
  const [iceboxChoice, setIceboxChoice] = useState<{ base: boolean; value: boolean } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [openMenu, setOpenMenu] = useState<"project" | "due" | "wait" | null>(null);
  const wrapRef = useRef<HTMLFormElement>(null);

  const project = projectChoice && projectChoice.base === defaultProject ? projectChoice.value : defaultProject;
  const icebox = iceboxChoice && iceboxChoice.base === defaultIcebox ? iceboxChoice.value : defaultIcebox;

  const hasMeta = Boolean((project && project !== defaultProject) || due || waitUntil || icebox !== defaultIcebox);
  const showMeta = inSheet || expanded || hasMeta || title.length > 0;

  useEffect(() => {
    if (!expanded && !openMenu) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setOpenMenu(null);
        if (!title.trim() && !hasMeta) {
          setExpanded(false);
        }
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (openMenu) {
          setOpenMenu(null);
        } else if (!title.trim() && !hasMeta) {
          setExpanded(false);
          inputRef.current?.blur();
        }
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [expanded, openMenu, title, hasMeta, inputRef]);


  function closePicker() {
    setOpenMenu(null);
    inputRef.current?.focus();
  }

  function submit(event: Event) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    const targetProject = project.trim() || null;
    change({
      kind: "create-task",
      id: newId(),
      task: {
        title: trimmed,
        project: targetProject,
        due: due || null,
        wait_until: waitUntil || null,
        status: icebox ? "icebox" : "open",
      },
    });
    setTitle("");
    setProjectChoice(null);
    setDue("");
    setWaitUntil("");
    setIceboxChoice(null);
    setOpenMenu(null);
    setExpanded(false);
    inputRef.current?.blur();
    if (inSheet) closeOverlay();

    const deferred = Boolean(waitUntil && waitUntil > today);
    if (icebox) {
      if (!(route.kind === "view" && route.view === "icebox")) {
        toastOk("Added to Icebox");
      }
    } else if (deferred && !(route.kind === "view" && route.view === "waiting")) {
      toastOk(`Added to Waiting (${formatWaitDate(waitUntil, today)})`);
    } else if (!targetProject && route.kind === "project") {
      toastOk("Added to No project");
    } else if (
      targetProject &&
      route.kind === "view" &&
      (route.view === "blocked" || route.view === "waiting" || (route.view === "due" && !due))
    ) {
      toastOk(`Added to ${targetProject}`);
    } else if (targetProject && (route.kind === "no-project" || (route.kind === "project" && targetProject !== route.path))) {
      toastOk(`Added to ${targetProject}`);
    } else if (inSheet) {
      toastOk(targetProject ? `Added to ${targetProject}` : "Task added");
    }
  }

  const placeholder =
    route.kind === "project"
      ? `Add to ${route.path}…`
      : route.kind === "view" && route.view === "icebox"
        ? "Add an idea to Icebox…"
        : "Add a task…";

  return (
    <form class={`capture ${showMeta ? "open" : ""} ${inSheet ? "in-sheet" : ""}`} ref={wrapRef} onSubmit={submit}>
      <div class="capture-main">
        <input
          ref={inputRef}
          class="capture-input"
          type="text"
          enterkeyhint="done"
          autocomplete="off"
          placeholder={placeholder}
          value={title}
          onFocus={() => setExpanded(true)}
          onInput={(e) => setTitle(e.currentTarget.value)}
        />
        {!showMeta && (
          <kbd class="capture-kbd" aria-hidden="true">
            /
          </kbd>
        )}
        {showMeta && (
          <button
            type="submit"
            class="button primary capture-submit"
            disabled={!title.trim()}
          >
            Add
          </button>
        )}
      </div>

      {showMeta && (
        <div class="capture-bar">
          <div class="capture-chip-wrap">
            <button
              type="button"
              class={`chip ${project ? "set" : ""}`}
              onClick={() => setOpenMenu(openMenu === "project" ? null : "project")}
            >
              {project ? (
                <span class="chip-v">
                  <KeyText path={project} />
                </span>
              ) : (
                <span class="chip-p">No project</span>
              )}
            </button>
            {openMenu === "project" && (
              <div class="popover proj-popover">
                <ProjectPickerMenu
                  projects={projects}
                  value={project}
                  onSelect={(path) => {
                    setProjectChoice({ base: defaultProject, value: path });
                    closePicker();
                  }}
                />
              </div>
            )}
          </div>

          <div class="capture-chip-wrap">
            <button
              type="button"
              class={`chip ${due ? "set" : ""}`}
              onClick={() => setOpenMenu(openMenu === "due" ? null : "due")}
            >
              <span class="chip-k">Due</span>
              {due ? <span class="chip-v">{formatDue(due, today).label}</span> : <span class="chip-p">None</span>}
            </button>
            {openMenu === "due" && (
              <div class="popover cal-popover">
                <CalendarPanel
                  value={due}
                  today={today}
                  mode="due"
                  onSelect={(iso) => {
                    setDue(iso);
                    closePicker();
                  }}
                />
              </div>
            )}
          </div>

          <div class="capture-chip-wrap">
            <button
              type="button"
              class={`chip ${waitUntil ? "set" : ""}`}
              onClick={() => setOpenMenu(openMenu === "wait" ? null : "wait")}
            >
              <span class="chip-k">Wait</span>
              {waitUntil ? <span class="chip-v">{formatWaitDate(waitUntil, today)}</span> : <span class="chip-p">Now</span>}
            </button>
            {openMenu === "wait" && (
              <div class="popover cal-popover">
                <CalendarPanel
                  value={waitUntil}
                  today={today}
                  mode="wait"
                  onSelect={(iso) => {
                    setWaitUntil(iso);
                    closePicker();
                  }}
                />
              </div>
            )}
          </div>

          <button
            type="button"
            class={`chip chip-icon ${icebox ? "set" : ""}`}
            aria-label="Icebox"
            title={icebox ? "Icebox (on)" : "Icebox (off)"}
            aria-pressed={icebox}
            onClick={() => setIceboxChoice({ base: defaultIcebox, value: !icebox })}
          >
            <SnowIcon />
          </button>
        </div>
      )}
    </form>
  );
}
