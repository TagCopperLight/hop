# Mobile

The Android app that hosts the web app without browser chrome and provides native entry points such as home-screen widgets. Part of [HOP](../HOP.md).

## Requirements

1. Shows the web app's UI directly inside a native shell so the two never diverge.
2. Enrolls through the web app's device approval code without requiring a passkey inside the WebView, and stays signed in within the session length.
3. Sends no notifications of its own; due and digest alerts remain handled by `psst`.
4. Planned: provides a native home-screen widget showing current tasks at a glance with one-tap capture.

## Design

### Shell and WebView

The app is a thin native Kotlin shell hosting a full-screen WebView pointed at the user's `hop-web` address. It opens straight on the last known tasks, even offline ([WEB](WEB.md)). It draws behind the system bars, handles Android back-gesture navigation, opens external links in the system browser, and supports deep-linking to a task or capture view.

### Enrollment and authentication

On first launch, the app asks for the `hop-web` address and requests a short enrollment code. Approving that code from an existing acting device (confirmed with a passkey) or from the web app's container CLI issues a session token directly to the app. The app injects that session into the WebView and reuses it for native components such as home-screen widgets. Removing the device from Settings revokes its session at once, and the app returns to enrollment.

### Home-screen widget (planned)

A native Android widget displaying a compact list of actionable or due items and a `+` button for immediate capture without navigating through menus, talking directly to `hop-web`'s API with the device's session token.

## Choices

- **Thin native shell with a WebView, not a separate native UI or bundled hybrid app.** Keeps the UI identical to `hop-web` with zero duplication and no APK rebuilds when the web UI changes, while still allowing native Android home-screen widgets.
- **No notifications in the hop app.** `hop-server` already sends daily digests and overdue alerts to `psst`, so keeping all notifications in `psst` avoids duplicate alerts and removes the need for background push plumbing in `hop`.
- **Device-code pairing without an in-WebView passkey.** Android's WebView does not support WebAuthn reliably. Confirming the approval code with a passkey on an existing device already proves ownership, and the issued token works for both the WebView and future widgets.
