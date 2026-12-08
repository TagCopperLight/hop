# hop

hop is a personal task server that holds every task and project in one place, hides anything that cannot be done yet, and lets different views read and update it.

## Requirements

1. One server holds all state, so every view shows the same tasks.
2. Tasks are for a single user; there is no multi-user model or sharing.
3. A task only appears as actionable when it is open, not deferred, not in the icebox, and every task it depends on is done.
4. Capture takes minimal effort from any device, with no required fields beyond a title.
5. External issue trackers are mirrored read-only; hop never writes back to them.
6. A phone client can capture and edit tasks offline and sync them when back online.
7. Agents can read and update tasks through the same server interface as the user.

## Concepts

- **Task**: one thing to do. It has a title, an optional Markdown body, a status (`open`, `done`, or `icebox`), an optional project, optional `due` and `wait_until` dates, an optional fixed recurrence, and optional dependencies.
- **Inbox**: open tasks with no project assigned yet.
- **Project**: a named container for tasks, organized as a tree of folders and subfolders. Projects can be archived.
- **Dependency**: a link saying task B depends on task A. Dependencies form a directed acyclic graph; a task is blocked while any dependency is not done.
- **Ready**: a task that is `open`, not in `icebox`, whose `wait_until` date has passed (or is unset), and whose dependencies are all `done`.
- **Icebox**: a parking lot for ideas and uncommitted tasks so they stay out of active views until promoted.
- **Mirror**: a read-only external item synced from another system (such as a GitHub issue), optionally mapped into a project, linking back to its source.
- **View**: any client that reads or updates the server: the CLI, the web app, the desktop companion, or the phone app.

## How it fits together

```mermaid
flowchart LR
    github["GitHub Issues"] -- "read-only sync" --> server
    subgraph views["Views"]
        web["Web app"]
        cli["CLI / Agents"]
        desktop["Desktop (bar + capture)"]
        mobile["Phone (widget + offline queue)"]
    end
    views <--> server[("hop server")]
    server -- "due & digest alerts" --> psst["psst"]
```

## Features

| File                               | What it covers                                                    |
| ---------------------------------- | ----------------------------------------------------------------- |
| [MODEL](features/MODEL.md)         | Tasks, projects, readiness, dependencies, dates and recurrence    |
| [SERVER](features/SERVER.md)       | Storage, API, notifications and settings                          |
| [MIRRORS](features/MIRRORS.md)     | Read-only external items such as GitHub issues                    |
| [CLI](features/CLI.md)             | Terminal use and agent integration                                |
| [WEB](features/WEB.md)             | Browser views for Inbox, Ready, Due, Projects, Blocked and Icebox |
| [DESKTOP](features/DESKTOP.md)     | Top bar indicator and global quick-capture shortcut               |
| [MOBILE](features/MOBILE.md)       | Phone app, home-screen widget and offline write queue             |
