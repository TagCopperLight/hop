import { afterEach, expect, spyOn, test } from "bun:test";
import type { Data } from "../src/store";
import type { Task } from "../src/types";

const TODAY = "2026-12-24";

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    body: null,
    status: "open",
    project_path: null,
    due: null,
    wait_until: null,
    recurrence: null,
    depends_on: [],
    blocked_by: [],
    ready: true,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    completed_at: null,
    ...fields,
  };
}

const kept = new Map<string, string>([
  [
    "hop.saved",
    JSON.stringify({
      me: { id: "me", name: "Phone", acts: true },
      data: { tasks: [task("a"), task("b", { depends_on: ["a"] })], projects: [], mirrors: [] } satisfies Data,
    }),
  ],
]);

let respond: (method: string, path: string) => Response | Promise<Response> = () => new Response("{}");
const sent: string[] = [];

class LiveEvents extends EventTarget {
  static readonly CLOSED = 2;
  static readonly all: LiveEvents[] = [];
  readyState = 1;
  onopen?: () => void;
  constructor() {
    super();
    LiveEvents.all.push(this);
  }
  close() {
    this.readyState = LiveEvents.CLOSED;
  }
}

Object.assign(globalThis, {
  window: {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms / 1000),
    setInterval: (run: () => void, ms: number) => setInterval(run, ms / 1000),
    clearTimeout,
    clearInterval,
    addEventListener() {},
  },
  document: Object.assign(new EventTarget(), { hidden: false }),
  EventSource: LiveEvents,
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  },
  fetch: async (path: string, init: RequestInit) => {
    sent.push(`${init.method} ${path} ${init.body ?? ""}`.trim());
    return respond(init.method!, path);
  },
});

const { change, derive, start } = await import("../src/store");

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const unsent = () => JSON.parse(kept.get("hop.unsent") ?? "[]") as { kind: string; patch?: unknown }[];

afterEach(async () => {
  respond = () => new Response("{}");
  await settled();
  sent.length = 0;
});

test("readiness follows blockers and the local date", () => {
  const data: Data = {
    tasks: [
      task("done", { status: "done" }),
      task("open"),
      task("unblocked", { depends_on: ["done"] }),
      task("blocked", { depends_on: ["done", "open"] }),
      task("waiting", { wait_until: "2026-12-25" }),
      task("woken", { wait_until: TODAY }),
    ],
    projects: [],
    mirrors: [],
  };
  const ready = derive(data, TODAY)
    .tasks.filter((item) => item.ready)
    .map((item) => item.id);
  expect(ready).toEqual(["open", "unblocked", "woken"]);
});

test("a refused change is dropped, and later ones still go out", async () => {
  respond = (method) => (method === "PATCH" ? new Response("no", { status: 400 }) : new Response(null, { status: 204 }));
  change({ kind: "patch-task", id: "a", patch: { title: "" } });
  change({ kind: "delete-task", id: "b" });
  await settled();
  expect(sent).toEqual(['PATCH /api/tasks/a {"title":""}', "DELETE /api/tasks/b"]);
  expect(unsent()).toEqual([]);
});

test("changes survive a lost connection, in order, with edits merged", async () => {
  respond = () => Promise.reject(new TypeError("offline"));
  change({ kind: "complete-task", id: "a" });
  await settled();
  change({ kind: "patch-task", id: "a", patch: { title: "one" } });
  change({ kind: "patch-task", id: "a", patch: { due: TODAY } });
  await settled();
  expect(unsent()).toEqual([
    { kind: "complete-task", id: "a" },
    { kind: "patch-task", id: "a", patch: { title: "one", due: TODAY } },
  ]);
});

test("a failed load is tried again, and a silent live connection is replaced", async () => {
  const answers: Record<string, unknown> = { "/api/me": { device: { id: "me", name: "Phone", acts: true } } };
  const loads = () => sent.filter((line) => line === "GET /api/me").length;
  respond = () => Promise.reject(new TypeError("offline"));
  start();
  LiveEvents.all[0].onopen!();
  await settled();
  const failed = loads();
  respond = (method, path) =>
    method === "GET" ? Response.json(answers[path] ?? []) : new Response("no", { status: 400 });
  await Bun.sleep(20);
  expect(loads()).toBeGreaterThan(failed);
  expect(LiveEvents.all).toHaveLength(1);

  const now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now + 40_000);
  LiveEvents.all[0].dispatchEvent(new Event("ping"));
  clock.mockImplementation(() => now + 80_000);
  await Bun.sleep(30);
  expect(LiveEvents.all).toHaveLength(1);
  clock.mockImplementation(() => now + 90_000);
  await Bun.sleep(30);
  expect(LiveEvents.all).toHaveLength(2);
  clock.mockRestore();
});
