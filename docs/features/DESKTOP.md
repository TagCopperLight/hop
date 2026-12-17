# Desktop

Ambient presence and zero-friction capture on the workstation. Part of [HOP](../HOP.md).

## Requirements

1. Stays quiet and unobtrusive in the top bar (icon + small count).
2. A global keyboard shortcut opens a minimal capture prompt from anywhere on the desktop, without switching to a browser or terminal.
3. Submitting the capture prompt sends the task straight to the server and closes immediately.

## Design

### Top bar indicator

A minimal status bar module shows the hop icon and a single number: the open tasks due today or earlier. It turns to the warning colour when one of them is overdue, hides itself at zero, and updates as soon as a task changes. Clicking it opens the web app.

### Global quick capture

A desktop-wide keybind opens a lightweight single-line popup that looks like the desktop's launcher. Typing a title and pressing Enter creates the task in hop and dismisses the popup in under a second. A plain title goes to the Inbox; `#path` sets the project and `!date` sets the due date, with the same date forms as the CLI. A line under the title shows where the task will go before Enter is pressed. If the server refuses the task, the popup stays open with the text and shows the error.
