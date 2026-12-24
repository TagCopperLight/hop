import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import "./style.css";

import { render } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { get } from "./api";
import { fitApp } from "./app";
import { CaptureBar, CaptureSheet } from "./capture";
import { todayIso } from "./dates";
import { DevicesPage } from "./devices";
import { TaskDrawer } from "./drawer";
import { EntryFrame, LoginScreen, PairScreen } from "./entry";
import { MirrorDrawer } from "./mirror_drawer";
import { MenuSheet, MobileBar, Sidebar, useNavigation } from "./nav";
import { keepShell } from "./shell";
import { closeOverlay, openOverlay, usePlace, type Overlay, type Route } from "./router";
import { change, derive, retry, start, useStore, type Data, type Snapshot } from "./store";
import { TaskViews } from "./tasks";
import type { Device, Me, Task, ViewKind } from "./types";
import { Button, KeyText, Toasts, toastErr, toastOk } from "./ui";

const LEAVE_MS = 160;

const VIEW_TITLES: Record<ViewKind, string> = {
  inbox: "Inbox",
  ready: "Ready",
  due: "Due",
  waiting: "Waiting",
  blocked: "Blocked",
  icebox: "Icebox",
  done: "Done",
  all: "All",
};

function pageTitle(route: Route): string {
  switch (route.kind) {
    case "home":
      return "Home";
    case "no-project":
      return "No project";
    case "project":
      return route.path;
    case "mirrors":
      return "GitHub";
    case "settings":
      return "Settings";
    case "view":
      return VIEW_TITLES[route.view];
  }
}

function useToday(): string {
  const [today, setToday] = useState(todayIso);
  useEffect(() => {
    const update = () => setToday(todayIso());
    const timer = window.setInterval(update, 60_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return today;
}

function useLeaving(overlay: Overlay | null): { shown: Overlay | null; leaving: boolean } {
  const [shown, setShown] = useState(overlay);
  if (overlay && overlay !== shown) setShown(overlay);
  useEffect(() => {
    if (overlay) return;
    const timer = window.setTimeout(() => setShown(null), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [overlay]);
  return { shown: overlay ?? shown, leaving: overlay === null };
}

function toggleDone(task: Task) {
  if (task.status === "done") {
    change({ kind: "reopen-task", id: task.id });
    toastOk(`Reopened “${task.title}”`);
    return;
  }
  change({ kind: "complete-task", id: task.id });
  toastOk(`Completed “${task.title}”`, {
    label: "Undo",
    run: () => change({ kind: "reopen-task", id: task.id }),
  });
}

function connectionNote({ offline, unsent }: Snapshot): string | null {
  if (!offline) return null;
  if (unsent === 0) return "Offline";
  return `Offline · ${unsent} unsent`;
}

function Shell({ me, stored, store }: { me: Me; stored: Data; store: Snapshot }) {
  const { route, overlay } = usePlace();
  const { shown, leaving } = useLeaving(overlay);
  const today = useToday();
  const data = useMemo(() => derive(stored, today), [stored, today]);
  const nav = useNavigation(data, route, today);
  const [devices, setDevices] = useState<Device[]>([]);
  const captureInputRef = useRef<HTMLInputElement>(null);
  const canAct = me.acts;
  const note = connectionNote(store);

  const loadDevices = useCallback(async () => {
    try {
      setDevices(await get<Device[]>("/api/devices"));
    } catch (err) {
      toastErr(err);
    }
  }, []);

  useEffect(() => {
    if (route.kind === "settings") void loadDevices();
  }, [route.kind, loadDevices]);

  useEffect(() => {
    if (overlay) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select") || target?.isContentEditable) return;
      if (event.key === "/" && captureInputRef.current) {
        event.preventDefault();
        captureInputRef.current.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [overlay]);

  const openTask = shown?.kind === "task" ? data.tasks.find((task) => task.id === shown.id) : undefined;
  const openIssue = shown?.kind === "issue" ? data.mirrors.find((item) => item.id === shown.id) : undefined;
  const missing = (overlay?.kind === "task" && !openTask) || (overlay?.kind === "issue" && !openIssue);
  useEffect(() => {
    if (missing) closeOverlay();
  }, [missing]);

  const showCapture =
    canAct &&
    route.kind !== "settings" &&
    route.kind !== "mirrors" &&
    !(route.kind === "view" && route.view === "done");

  return (
    <div class="shell">
      {store.offline && (
        <div class="cut" role="status">
          <span>Connection interrupted, reconnecting</span>
        </div>
      )}

      <header class={`mobile-top ${note ? "offline" : ""}`}>
        <a href="/" class="mobile-brand" aria-label="hop">
          <img src="/wordmark-dark.svg" alt="hop" />
        </a>
        {note && <span class="connection-note">{note}</span>}
      </header>

      <Sidebar nav={nav} />

      <main class={`main ${store.offline ? "dimmed" : ""}`}>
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
              <h1 class="page-title">{pageTitle(route)}</h1>
            )}
            {!canAct && <span class="ro-pill">Read-only</span>}
          </div>

          {showCapture && (
            <CaptureBar inputRef={captureInputRef} route={route} projects={data.projects} today={today} />
          )}

          {route.kind === "settings" ? (
            <DevicesPage
              devices={devices}
              currentDeviceId={me.id}
              canAct={canAct}
              adding={shown?.kind === "add-device"}
              onChanged={loadDevices}
            />
          ) : (
            <TaskViews
              route={route}
              tasks={data.tasks}
              mirrors={data.mirrors}
              today={today}
              canAct={canAct}
              onToggleDone={toggleDone}
              onOpenTask={(task) => openOverlay({ kind: "task", id: task.id })}
              onOpenMirror={(mirror) => openOverlay({ kind: "issue", id: mirror.id })}
            />
          )}
        </div>
      </main>

      <MobileBar nav={nav} canCapture={canAct} />

      <div class={leaving ? "leaving" : ""}>
        {shown?.kind === "menu" && <MenuSheet nav={nav} />}
        {shown?.kind === "capture" && canAct && (
          <CaptureSheet route={route} projects={data.projects} today={today} />
        )}
        {openTask && (
          <TaskDrawer
            key={openTask.id}
            task={openTask}
            data={data}
            today={today}
            canAct={canAct}
            onToggleDone={toggleDone}
          />
        )}
        {openIssue && (
          <MirrorDrawer key={openIssue.id} mirror={openIssue} data={data} today={today} canAct={canAct} />
        )}
      </div>
    </div>
  );
}

function Loading({ offline }: { offline: boolean }) {
  if (!offline) return <EntryFrame />;
  return (
    <EntryFrame>
      <h1>Can’t reach hop</h1>
      <p class="muted">Check your connection. It keeps trying on its own.</p>
      <Button class="primary" onClick={retry}>
        Try again
      </Button>
    </EntryFrame>
  );
}

function Screen() {
  const store = useStore();
  if (store.access === "login") return <LoginScreen onAuthenticated={retry} />;
  if (store.access === "pair") return <PairScreen onAuthenticated={retry} />;
  if (!store.me || !store.data) return <Loading offline={store.offline} />;
  return <Shell me={store.me} stored={store.data} store={store} />;
}

fitApp();
keepShell();
start();
render(
  <>
    <Screen />
    <Toasts />
  </>,
  document.getElementById("app")!,
);
