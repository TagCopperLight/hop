# Web

The browser view for organizing, triaging, and reviewing tasks. Part of [HOP](../HOP.md).

## Requirements

1. Runs in its own container, connects to the server as a view with its own Ed25519 key, and serves browsers.
2. Devices enroll with a one-time approval code (approved on the CLI for the first device, or from an existing device afterwards) and authenticate with passkeys. Native mobile clients ([MOBILE](MOBILE.md)) receive a session token directly upon approval without needing a passkey inside a WebView.
3. Loads fast and stays responsive on both desktop and mobile browsers.
4. Makes triaging Inbox, checking Ready/Due work, and browsing the project tree effortless.
5. Shows why a task is blocked or waiting, and makes adding or removing dependencies straightforward.
6. Reflects changes made from other views in real time.

## Design

Core views:

- **Inbox**: unfiled tasks waiting to be assigned a project, deferred, moved to Icebox, or done.
- **Ready**: all actionable tasks right now, sorted with overdue and upcoming deadlines surfaced clearly.
- **Due**: tasks with deadlines, highlighting overdue items.
- **Projects**: folder tree showing each project's Ready, Blocked/Waiting, and mirrored GitHub items.
- **Blocked / Waiting**: tasks hidden from Ready, grouped by what blocks them or when they wake up.
- **Icebox**: uncommitted ideas that can be promoted to active tasks at any time.

Each task opens a detail view for its optional Markdown body, dates, recurrence, and dependency links.
