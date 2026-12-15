# Using Barktail

Barktail follows local log files for the worktree selected in the sidebar.

## Open a project or worktree

Click **Add repository…** and choose any Git checkout. Add more repositories to keep their worktrees together in the sidebar. Barktail lists each checkout on one line with its branch or display name and, once it has log files, how long ago they last changed. The icon colour shows the most pressing Git state: orange for unstaged, untracked, or conflicting changes, otherwise green for staged changes, otherwise blue for unpushed commits, and grey when it’s clean. A faded icon means Barktail hasn’t read the Git state yet or couldn’t read it. Hover over a worktree for its full branch, the Git state in words, and when its logs changed. Barktail checks this every 10 seconds while it’s visible. At startup, the sidebar shows placeholders until the first check is done. It restores saved projects and reopens the last selected worktree when it is available.

Open the **…** menu next to a worktree and choose **Rename…** to give it a display name in Barktail. Clear the name and save to show the Git name again. Choose **Pin worktree** to keep it visible at the top of its project.

Unpinned worktrees whose logs changed in the last 24 hours appear under **Recently active**, newest first. The rest appear under **Other worktrees**, where clean worktrees are folded away behind **N clean worktrees** when the project also has pinned or recently active worktrees. Click it to show them, and Barktail remembers your choice per project on this computer. The selected worktree always stays visible. While your pointer or keyboard focus is in the sidebar, worktrees keep their place, and they move to their new group when you leave it.

Choose **Remove from sidebar** from a project’s actions menu to remove it from the saved list. Barktail leaves the repository and its files on disk and keeps your log preferences so you can add the project again.

## Split the log view

Open the **…** menu next to a worktree and choose **Add right** or **Add below** to split the selected pane and open the worktree in the new space. Click inside a pane or on its header to target it for the next sidebar selection or split.

Drag any divider to resize the panes on either side. With a divider focused, use the arrow keys to resize. Drag a pane by its header and drop it on another pane’s edge to move it above, below, left, or right. Drop it in the center to swap the two panes. Use a pane’s close button to close it and give its space to the adjacent panes. Barktail restores the layout, divider positions, and each pane’s worktree and viewer settings when it reopens.

## Configure log directories

Choose **Log directories…** from a project’s actions menu to set its repository default. To set an override for a checkout, open that worktree’s **…** menu and choose **Log directory override…**. Choose **Use repository default** and save to clear an override.

If each checkout writes `api.log` and `frontend.log` under `tmp/logs`, set the repository default to `tmp/logs`.

| Checkout | Setting | Directory opened |
| --- | --- | --- |
| Main checkout | Inherited | `<main-root>/tmp/logs` |
| Linked worktree | Inherited | `<worktree-root>/tmp/logs` |
| Linked worktree | Override set to `var/log/dev` | `<worktree-root>/var/log/dev` |

The viewer shows the full effective directory and waits if it has yet to be created. Changing the repository default updates every worktree that inherits it. A worktree override may point to a relative folder or a specific local folder selected in the app.

Barktail reports a log directory as unavailable if its path contains a symlink.

## Read the live stream

- Barktail follows `.log` files in the configured directory and up to two folder levels below it. The scan skips symlinks. The viewer shows relative paths such as `services/api/app.log`.
- Click **Watching … files** and type a filename, folder name, or wildcard pattern such as `apis-*.log` to filter the visible logs as you type. While the filter is active, the bulk actions select or deselect only matching files. The filter stays active when you close the picker. Use **Clear file filter** beside the file count to return to your selected files.
- Use **Wrap lines** to switch between wrapped lines and horizontal scrolling. Turn off **Follow latest** to read earlier entries while new ones arrive.
- **Clear logs** empties Barktail’s current history while new lines keep streaming. The log files stay on disk.
- Hover over a log line and click its clipboard icon to copy the line. Structured entries copy their original JSON.
- Click an HTTP or HTTPS link in a log message to open it in your default browser.

### Structured entries

Click a recognized Google Cloud JSON log row to expand its message, metadata, and formatted entry below the row. The row shows the local time with milliseconds when a timestamp is available. The details retain the original timestamp. Use **Copy JSON** to copy the full original log entry. [Google Cloud structured logging](https://docs.cloud.google.com/logging/docs/structured-logging) · [Cloud Logging LogEntry](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry)

## Local settings

Barktail stores projects, worktree display names and pins, log directory settings, and each stream’s visibility, follow, and wrapping preferences in `~/.barktail/config.json`. Whether a project shows its clean worktrees is kept in the app’s local storage instead, so it isn’t in that file. On startup, if the new file is missing, Barktail imports any settings from its previous location at `~/Library/Application Support/dev.barktail.desktop/` and keeps the original as a backup.
