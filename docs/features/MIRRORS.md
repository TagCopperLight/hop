# Mirrors

Read-only external items synced into hop from other trackers. Part of [HOP](../HOP.md).

## Requirements

1. Mirrored items are strictly read-only in hop; hop never creates, edits, or closes items upstream.
2. Each mirrored item links directly to its canonical URL upstream.
3. Items closed upstream disappear from active views automatically on the next sync.
4. Mirror rules are configured on the server, not per view.

## Design

### GitHub issues

The server periodically polls GitHub using a read-only token and caches matching open issues as external items. Rules can combine two scopes:

- **By repository**: mirror all open issues in explicitly listed repositories, optionally mapped to a hop project (for example, `owner/repo` → `dev/repo`).
- **By user involvement**: mirror open issues assigned to or created by the user across GitHub, landing in a default project or a dedicated external section.

Mirrored items appear alongside native tasks in project and overview views, visually distinguished as external and clickable to open on GitHub. Each mirrored item displays its read-only issue description and can hold local scheduling metadata (project, due date, `wait_until`, icebox, and dependencies on tasks) that never writes back upstream.

## Choices

- **Read-only instead of two-way sync.** Two-way sync introduces conflict resolution, state mismatches, and permission scope creep. Seeing issues in one place and opening GitHub when acting on them avoids split brain without the complexity.
