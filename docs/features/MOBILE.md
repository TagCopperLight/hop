# Mobile

Phone client for on-the-go capture, home-screen visibility, and offline use. Part of [HOP](../HOP.md).

## Requirements

1. Provides a home-screen widget showing current tasks at a glance with one-tap capture.
2. Capturing or checking off tasks works without network connectivity; mutations queue locally and sync automatically once the server is reachable.
3. Built as a native app from the start if required for reliable widgets and offline queuing.

## Design

### Home-screen widget

Displays a compact list of actionable/due items and a `+` button for immediate capture without navigating through menus.

*Open question*: the exact items/count shown on the widget will be designed alongside the desktop bar indicator.

### Offline queue

Every write (create task, mark done, edit) is written to a local queue with a client-generated ID/operation key and applied optimistically to the local cache. When connectivity returns, the client replays queued operations in order against the server and reconciles with the server's state.

## Choices

- **Native app on the table from v1.** PWAs cannot provide reliable home-screen widgets or background sync on mobile OSes; if native is needed for the widget and offline queue, build it natively rather than deferring it indefinitely.
