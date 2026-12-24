import { useEffect, useState } from "preact/hooks";
import { get, HttpError, isUnauthorized, isUnreachable, request, type Method } from "./api";
import { signOutOfApp } from "./app";
import type {
  CompletedTask,
  Me,
  MeResponse,
  MirroredItem,
  MirrorPatch,
  NewTask,
  Project,
  Task,
  TaskEvent,
  TaskPatch,
} from "./types";
import { toastErr } from "./ui";

export interface Data {
  tasks: Task[];
  projects: Project[];
  mirrors: MirroredItem[];
}

export type Change =
  | { kind: "create-task"; id: string; task: NewTask }
  | { kind: "patch-task"; id: string; patch: TaskPatch }
  | { kind: "complete-task"; id: string }
  | { kind: "reopen-task"; id: string }
  | { kind: "delete-task"; id: string }
  | { kind: "add-task-blocker"; id: string; blocker: string }
  | { kind: "remove-task-blocker"; id: string; blocker: string }
  | { kind: "patch-mirror"; id: string; patch: MirrorPatch }
  | { kind: "add-mirror-blocker"; id: string; blocker: string }
  | { kind: "remove-mirror-blocker"; id: string; blocker: string };

export type Access = "unknown" | "granted" | "login" | "pair";

export interface Snapshot {
  access: Access;
  me: Me | null;
  data: Data | null;
  unsent: number;
  offline: boolean;
}

interface Saved {
  me: Me;
  data: Data;
}

const SAVED_KEY = "hop.saved";
const UNSENT_KEY = "hop.unsent";
const SAVE_DELAY_MS = 500;
const OFFLINE_AFTER_MS = 6000;
const RETRY_MS = 5000;
const SILENCE_MS = 45_000;
const WATCH_MS = 10_000;
const TASK_EVENTS = ["task.created", "task.updated", "task.completed", "task.deleted"];
const OTHER_EVENTS = ["project.created", "project.updated", "mirrors.synced"];

const saved = read<Saved>(SAVED_KEY);
let access: Access = saved ? "granted" : "unknown";
let me: Me | null = saved?.me ?? null;
let base: Data | null = saved?.data ?? null;
let unsent: Change[] = read<Change[]>(UNSENT_KEY) ?? [];
let offline = false;

let merges = 0;
let loading = false;
let loadAgain = false;
let sending = false;
let source: EventSource | null = null;
let saveTimer = 0;
let offlineTimer = 0;
let connectTimer = 0;
let sendTimer = 0;
let loadTimer = 0;
let watchTimer = 0;
let heardAt = 0;

let snapshot = takeSnapshot();
const listeners = new Set<(snapshot: Snapshot) => void>();

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    localStorage.removeItem(key);
  }
}

function takeSnapshot(): Snapshot {
  return { access, me, data: base && unsent.reduce(apply, base), unsent: unsent.length, offline };
}

function publish() {
  snapshot = takeSnapshot();
  for (const listener of listeners) listener(snapshot);
}

function setBase(next: Data) {
  base = next;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, SAVE_DELAY_MS);
}

function save() {
  window.clearTimeout(saveTimer);
  if (me && base) write(SAVED_KEY, { me, data: base } satisfies Saved);
}

function setUnsent(next: Change[]) {
  unsent = next;
  write(UNSENT_KEY, unsent);
}

export function useStore(): Snapshot {
  const [current, setCurrent] = useState(snapshot);
  useEffect(() => {
    listeners.add(setCurrent);
    setCurrent(snapshot);
    return () => {
      listeners.delete(setCurrent);
    };
  }, []);
  return current;
}

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export function change(next: Change) {
  const last = unsent.length - 1;
  const previous = unsent[last];
  const inFlight = sending && last === 0;
  if (next.kind === "patch-task" && previous?.kind === "patch-task" && previous.id === next.id && !inFlight) {
    setUnsent([...unsent.slice(0, last), { ...next, patch: { ...previous.patch, ...next.patch } }]);
  } else {
    setUnsent([...unsent, next]);
  }
  publish();
  void send();
}

function call(entry: Change): [Method, string, unknown?] {
  switch (entry.kind) {
    case "create-task":
      return ["POST", "/api/tasks", { id: entry.id, ...entry.task }];
    case "patch-task":
      return ["PATCH", `/api/tasks/${entry.id}`, entry.patch];
    case "complete-task":
      return ["POST", `/api/tasks/${entry.id}/done`, {}];
    case "reopen-task":
      return ["POST", `/api/tasks/${entry.id}/reopen`, {}];
    case "delete-task":
      return ["DELETE", `/api/tasks/${entry.id}`];
    case "add-task-blocker":
      return ["POST", `/api/tasks/${entry.id}/dependencies`, { blocker_id: entry.blocker }];
    case "remove-task-blocker":
      return ["DELETE", `/api/tasks/${entry.id}/dependencies/${entry.blocker}`];
    case "patch-mirror":
      return ["PATCH", "/api/mirrors", { id: entry.id, ...entry.patch }];
    case "add-mirror-blocker":
      return ["POST", "/api/mirrors/dependencies", { mirror_id: entry.id, blocker_id: entry.blocker }];
    case "remove-mirror-blocker":
      return [
        "DELETE",
        `/api/mirrors/dependencies?mirror_id=${encodeURIComponent(entry.id)}&blocker_id=${entry.blocker}`,
      ];
  }
}

function edit<T extends { id: string }>(items: T[], id: string, update: (item: T) => T): T[] {
  return items.map((item) => (item.id === id ? update(item) : item));
}

const without = (ids: string[], id: string) => ids.filter((other) => other !== id);

function placed<T extends { project?: string | null }>({ project, ...rest }: T) {
  return project === undefined ? rest : { ...rest, project_path: project };
}

function apply(data: Data, entry: Change): Data {
  const now = new Date().toISOString();
  switch (entry.kind) {
    case "create-task":
      if (data.tasks.some((task) => task.id === entry.id)) return data;
      return {
        ...data,
        tasks: [
          ...data.tasks,
          {
            id: entry.id,
            body: null,
            status: "open",
            project_path: null,
            due: null,
            wait_until: null,
            recurrence: null,
            depends_on: [],
            blocked_by: [],
            ready: true,
            created_at: now,
            updated_at: "",
            completed_at: null,
            ...placed(entry.task),
          },
        ],
      };
    case "patch-task":
      return { ...data, tasks: edit(data.tasks, entry.id, (task) => ({ ...task, ...placed(entry.patch) })) };
    case "complete-task":
      return {
        ...data,
        tasks: edit(data.tasks, entry.id, (task) => ({ ...task, status: "done", completed_at: now })),
      };
    case "reopen-task":
      return {
        ...data,
        tasks: edit(data.tasks, entry.id, (task) => ({ ...task, status: "open", completed_at: null })),
      };
    case "delete-task":
      return {
        ...data,
        tasks: data.tasks
          .filter((task) => task.id !== entry.id)
          .map((task) => ({ ...task, depends_on: without(task.depends_on, entry.id) })),
        mirrors: data.mirrors.map((item) => ({ ...item, depends_on: without(item.depends_on, entry.id) })),
      };
    case "add-task-blocker":
      return { ...data, tasks: edit(data.tasks, entry.id, (task) => withBlocker(task, entry.blocker)) };
    case "remove-task-blocker":
      return { ...data, tasks: edit(data.tasks, entry.id, (task) => withoutBlocker(task, entry.blocker)) };
    case "patch-mirror":
      return { ...data, mirrors: edit(data.mirrors, entry.id, (item) => ({ ...item, ...placed(entry.patch) })) };
    case "add-mirror-blocker":
      return { ...data, mirrors: edit(data.mirrors, entry.id, (item) => withBlocker(item, entry.blocker)) };
    case "remove-mirror-blocker":
      return { ...data, mirrors: edit(data.mirrors, entry.id, (item) => withoutBlocker(item, entry.blocker)) };
  }
}

const withBlocker = <T extends { depends_on: string[] }>(item: T, blocker: string): T => ({
  ...item,
  depends_on: [...without(item.depends_on, blocker), blocker],
});

const withoutBlocker = <T extends { depends_on: string[] }>(item: T, blocker: string): T => ({
  ...item,
  depends_on: without(item.depends_on, blocker),
});

export function derive(data: Data, today: string): Data {
  const done = new Set(data.tasks.filter((task) => task.status === "done").map((task) => task.id));
  const settle = <T extends Task | MirroredItem>(item: T, active: boolean): T => {
    const blocked_by = item.depends_on.filter((id) => !done.has(id));
    const deferred = item.wait_until !== null && item.wait_until > today;
    return { ...item, blocked_by, ready: active && !deferred && blocked_by.length === 0 };
  };
  return {
    ...data,
    tasks: data.tasks.map((task) => settle(task, task.status === "open")),
    mirrors: data.mirrors.map((item) => settle(item, !item.icebox)),
  };
}

function mergeTask(task: Task) {
  merges++;
  if (!base) return;
  const known = base.tasks.find((other) => other.id === task.id);
  if (known && known.updated_at > task.updated_at) return;
  setBase({ ...base, tasks: known ? edit(base.tasks, task.id, () => task) : [...base.tasks, task] });
  if (task.project_path && !base.projects.some((project) => project.path === task.project_path)) void load();
}

function settle(entry: Change, response: unknown) {
  switch (entry.kind) {
    case "create-task":
    case "patch-task":
    case "reopen-task":
      mergeTask(response as Task);
      return;
    case "complete-task": {
      const { task, next_occurrence } = response as CompletedTask;
      mergeTask(task);
      if (next_occurrence) mergeTask(next_occurrence);
      return;
    }
    default:
      merges++;
      if (base) setBase(apply(base, entry));
  }
}

async function send() {
  if (sending) return;
  window.clearTimeout(sendTimer);
  sending = true;
  while (unsent.length > 0) {
    const entry = unsent[0];
    try {
      const response = await request(...call(entry));
      settle(entry, response);
      setReachable();
    } catch (err) {
      if (isUnauthorized(err)) {
        void load();
        break;
      }
      if (isUnreachable(err)) {
        goingOffline();
        sendTimer = window.setTimeout(send, RETRY_MS);
        break;
      }
      const alreadyGone = entry.kind === "delete-task" && (err as HttpError).status === 404;
      if (!alreadyGone) toastErr(err);
      else settle(entry, undefined);
    }
    setUnsent(unsent.slice(1));
    publish();
  }
  sending = false;
}

export async function load() {
  if (loading) {
    loadAgain = true;
    return;
  }
  window.clearTimeout(loadTimer);
  loading = true;
  do {
    loadAgain = false;
    const mergesBefore = merges;
    const [who, tasks, projects, mirrors] = await Promise.allSettled([
      get<MeResponse>("/api/me"),
      get<Task[]>("/api/tasks?view=all"),
      get<Project[]>("/api/projects?include_archived=true"),
      get<MirroredItem[]>("/api/mirrors"),
    ]);
    if (who.status === "rejected" && isUnauthorized(who.reason)) {
      signedOut(who.reason);
      break;
    }
    const failed = [who, tasks, projects, mirrors].find((result) => result.status === "rejected");
    if (failed) {
      if (isUnreachable(failed.reason)) {
        goingOffline();
        if (source) loadTimer = window.setTimeout(catchUp, RETRY_MS);
      } else {
        toastErr(failed.reason);
      }
      break;
    }
    if (who.status !== "fulfilled" || tasks.status !== "fulfilled") break;
    if (projects.status !== "fulfilled" || mirrors.status !== "fulfilled") break;
    if (merges === mergesBefore || !base) {
      me = who.value.device;
      setBase({ tasks: tasks.value, projects: projects.value, mirrors: mirrors.value });
      access = "granted";
    }
    if (merges !== mergesBefore) loadAgain = true;
    setReachable();
    publish();
  } while (loadAgain);
  loading = false;
}

function signedOut(err: HttpError) {
  disconnect();
  const { next } = JSON.parse(err.body) as { next: "login" | "pair" };
  if (next === "pair") {
    localStorage.removeItem(SAVED_KEY);
    localStorage.removeItem(UNSENT_KEY);
    window.clearTimeout(saveTimer);
    me = null;
    base = null;
    unsent = [];
  }
  access = next;
  publish();
  signOutOfApp();
}

function setReachable() {
  window.clearTimeout(offlineTimer);
  offlineTimer = 0;
  if (!offline) return;
  offline = false;
  publish();
}

function goingOffline(delay = OFFLINE_AFTER_MS) {
  if (offline || offlineTimer) return;
  offlineTimer = window.setTimeout(() => {
    offlineTimer = 0;
    offline = true;
    publish();
  }, delay);
}

function connect() {
  disconnect();
  const events = new EventSource("/api/events");
  source = events;
  heard();
  watchTimer = window.setInterval(() => {
    if (Date.now() - heardAt > SILENCE_MS) resume();
  }, WATCH_MS);
  events.addEventListener("ping", heard);
  events.onopen = () => {
    heard();
    setReachable();
    void catchUp();
  };
  events.onerror = () => {
    goingOffline();
    if (events.readyState === EventSource.CLOSED) connectTimer = window.setTimeout(resume, RETRY_MS);
  };
  for (const kind of TASK_EVENTS) {
    events.addEventListener(kind, (message) => {
      heard();
      const { id, task } = JSON.parse(message.data) as TaskEvent;
      if (task) {
        mergeTask(task);
      } else {
        merges++;
        if (base) setBase(apply(base, { kind: "delete-task", id }));
      }
      publish();
    });
  }
  for (const kind of OTHER_EVENTS) events.addEventListener(kind, () => void load());
}

function heard() {
  heardAt = Date.now();
}

function disconnect() {
  window.clearTimeout(connectTimer);
  window.clearTimeout(loadTimer);
  window.clearInterval(watchTimer);
  source?.close();
  source = null;
}

async function catchUp() {
  await send();
  await load();
}

function resume() {
  connect();
  void catchUp();
}

export function start() {
  resume();
  document.addEventListener("visibilitychange", () => {
    if (access !== "granted") return;
    if (document.hidden) {
      save();
      disconnect();
    } else {
      resume();
    }
  });
  window.addEventListener("online", () => access === "granted" && resume());
  window.addEventListener("offline", () => goingOffline(0));
}

export function retry() {
  offline = false;
  publish();
  resume();
}
