# Desktop

Ambient presence and zero-friction capture on the workstation. Part of [HOP](../HOP.md).

## Requirements

1. Stays quiet and unobtrusive in the top bar (icon + small count).
2. A global keyboard shortcut opens a minimal capture prompt from anywhere on the desktop, without switching to a browser or terminal.
3. Submitting the capture prompt sends the task straight to the server and closes immediately.

## Design

### Top bar indicator

A minimal status bar module shows the hop icon and a single number. Clicking it opens the web app (or a compact quick view).

*Open question*: what exact subset the count represents (for example, due today + overdue vs. also including Inbox) is left to decide during implementation.

### Global quick capture

A desktop-wide keybind opens a lightweight single-line launcher/popup (e.g., via the compositor's launcher or a small native popup). Typing a title—with optional project or date shorthand—and pressing Enter creates the task in hop and dismisses the popup in under a second.
