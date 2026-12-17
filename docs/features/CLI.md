# CLI

Command-line client for terminal use and AI agents. Part of [HOP](../HOP.md).

## Requirements

1. Adding a task takes a single short command with no interactive prompts required.
2. Every read and write operation supports machine-readable output (such as `--json`) so coding agents can use it reliably.
3. The CLI replaces per-project `STATUS.md` files as the way agents inspect and update project work.

## Design

### Human use

- Quick capture into Inbox or a project: `hop add "fix caddy wildcard" [-p homelab/network] [--due ...] [--wait ...]`.
- Inspect views: `hop ready`, `hop inbox`, `hop due`, `hop project <path>`, `hop blocked`, `hop icebox`.
- Manage state: `hop done <id>`, `hop edit <id>`, `hop dep <id> <blocker-id>`.
- Dates (`--due`, `--wait`) take `YYYY-MM-DD` or a day relative to the local date: `today`, `tomorrow`, a weekday such as `fri` (its next occurrence), `+3d` or `+2w`.
- Follow a view live: `--watch` on any view prints it again after every change on the server. With `--json` each version is one line, so other programs (like the desktop bar) can read it as a stream. It exits with an error when it loses the server.

### Agent use

Agents running on any machine call the CLI (or the HTTP API directly) with structured output to check what is ready or blocked in a project, create follow-up tasks, or mark completed work done—removing the need to maintain separate `STATUS.md` files.

## Choices

- **Dedicated CLI over editing plain files.** Keeps agent access uniform across machines and enforces dependency and schema invariants on the server.
