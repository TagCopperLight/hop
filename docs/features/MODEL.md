# Model

Tasks, projects, readiness, dependencies, dates and recurrence. Part of [HOP](../HOP.md).

## Requirements

1. A task needs only a title; every other field is optional.
2. Dependencies cannot form cycles.
3. Readiness is derived from state, never stored manually.
4. A task can be deferred without pretending it has a deadline.
5. Tasks belong to at most one project; unfiled tasks live in the Inbox.

## Design

### Tasks

Each task stores:

- `id`: stable identifier.
- `title`: short summary.
- `body`: optional Markdown notes.
- `status`: `open`, `done`, or `icebox`.
- `project_id`: optional reference to a project (`null` means Inbox).
- `due`: optional deadline.
- `wait_until`: optional date/time before which the task stays hidden from Ready.
- `recurrence`: optional fixed schedule (for example, monthly on the 1st or every Monday).
- `depends_on`: list of task IDs that must be `done` before this task is actionable.

### Projects

Projects form a tree (e.g. `homelab/hop`, `personal/admin`). A project can be archived once finished so its history stays searchable without cluttering active views.

### Readiness

A task is **Ready** when all of the following hold:

- `status == open` (not `done` and not `icebox`),
- `wait_until` is unset or `<= now`,
- every task in `depends_on` has `status == done`.

Otherwise, an open non-icebox task is either **Waiting** (`wait_until > now`) or **Blocked** (at least one dependency is not `done`).

This also covers real-world waiting conditions without a separate context system: a milestone task like `"Back home from trip"` blocks every task that depends on it, and completing it unlocks all of them at once.

### Recurrence

Fixed schedules only for now. When a recurring task is marked `done`, the server creates or advances the next occurrence according to its schedule.

## Choices

- **No tags or contexts.** Tags add friction during capture and maintenance. Tree-structured projects plus milestone dependencies cover grouping and "cannot do yet" conditions without tags.
- **No relative ("after completion") recurrence yet.** Fixed schedules are enough to start; relative recurrence can be added later if needed.
- **Icebox instead of bookmarks.** Icebox holds uncommitted actions ("check out X", "build Y"). Reference material and knowledge stay in your notes.
- **Solo-only.** No users, permissions, or shared lists.
