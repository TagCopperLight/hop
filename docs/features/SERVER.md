# Server

Where tasks live, how views talk to it, and how it sends notifications. Part of [HOP](../HOP.md).

## Requirements

1. One server owns the database and runs in a container behind a reverse proxy.
2. Its settings fit in one file, and its data lives in one folder so backups are trivial.
3. Each view authenticates with its own Ed25519 key pair, and does only what its key allows (read-only or read-write).
4. Changes from any view are persisted immediately and visible to all other views.
5. Due alerts and digests are pushed through `psst` rather than a custom notification stack.

## Design

### Storage and deployment

The server runs in a Docker container behind HTTPS, exposes a `/health` endpoint backed by a database check, and stores its database in a single data directory so any backup tool can snapshot it.

### Authentication

Each view (`hop`, `hop-web`, `hop-desktop`, mobile, or an agent) has an Ed25519 key pair. The server's settings list each view's public key under its name and whether it only reads or also writes. Requests prove identity by signing with the view's private key.

### API

The server exposes an HTTP API for reading and mutating tasks and projects, querying computed views (`inbox`, `ready`, `due`, `waiting`, `blocked`, `icebox`, project subtrees), and reading mirrored external items.

Live updates (WebSocket or SSE) let open views stay in sync without manual reloads, and idempotent client mutations support replaying queued offline changes from the phone app.

### Notifications

Instead of implementing its own notification delivery, the server acts as a `psst` source:

- Pushes a daily digest when tasks are due or overdue.
- Pushes targeted alerts when a hard deadline approaches.

## Choices

- **No built-in push notification server.** `psst` already handles delivery across devices.
- **Server as single source of truth.** Plain files (like `todo.txt` or per-project `STATUS.md`) drift across machines and cannot easily drive widgets, dependencies, or mirrors.
