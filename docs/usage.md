# Using Barktail

Barktail follows local log files for the worktree selected in the sidebar.

## Open a project or worktree

Click **Add repository…** and choose any Git checkout. Add more repositories to keep their worktrees together in the sidebar. Barktail lists each checkout’s branch, path, and status. It restores saved projects and reopens the last selected worktree when it is available.

Choose **Remove from sidebar** from a project’s actions menu to remove it from the saved list. Barktail leaves the repository and its files on disk and keeps your log preferences so you can add the project again.

## Configure log directories

Choose **Log directories…** from a project’s actions menu to set its repository default. If that project’s worktree is selected, the dialog also lets you set an override. Choose **Use repository default** and save to clear an override.

If each checkout writes `api.log` and `frontend.log` under `tmp/logs`, set the repository default to `tmp/logs`.

| Checkout | Setting | Directory opened |
| --- | --- | --- |
| Main checkout | Inherited | `<main-root>/tmp/logs` |
| Linked worktree | Inherited | `<worktree-root>/tmp/logs` |
| Linked worktree | Override set to `var/log/dev` | `<worktree-root>/var/log/dev` |

The viewer shows the full effective directory and waits if it has yet to be created. Changing the repository default updates every worktree that inherits it. A worktree override may point to a relative folder or a specific local folder selected in the app.

## Read the live stream

- Click **Watching … files** to find log files by name and show or hide individual sources. The bulk actions select or deselect every file, or just the matches when you search.
- Use **Wrap lines** to switch between wrapped lines and horizontal scrolling. Turn off **Follow latest** to read earlier entries while new ones arrive.
- **Clear logs** empties Barktail’s current history while new lines keep streaming. The log files stay on disk.
- Hover over a log line and click its clipboard icon to copy the line. Structured entries copy their original JSON.
- Click an HTTP or HTTPS link in a log message to open it in your default browser.

### Structured entries

Click a recognized Google Cloud JSON log row to expand its message, metadata, and formatted entry below the row. The row shows the local time with milliseconds when a timestamp is available. The details retain the original timestamp. Use **Copy JSON** to copy the full original log entry. [Google Cloud structured logging](https://docs.cloud.google.com/logging/docs/structured-logging) · [Cloud Logging LogEntry](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry)

## Local settings

Barktail stores projects, log directory settings, and each stream’s visibility, follow, and wrapping preferences in its local `config.json`. On macOS, the file is in `~/Library/Application Support/dev.barktail.desktop/`.
