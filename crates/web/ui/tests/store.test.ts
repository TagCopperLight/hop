import { afterEach, expect, test } from "bun:test";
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

Object.assign(globalThis, {
  window: globalThis,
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

const { change, derive } = await import("../src/store");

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
