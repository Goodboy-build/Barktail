# Using Barktail

Barktail follows local log files for the worktree selected in the sidebar.

## Open a project or worktree

Click **Add repository…** and choose any Git checkout. Add more repositories to keep their worktrees together in the sidebar. Barktail restores saved projects and reopens the last selected worktree when it is available.

When the workspace is ready, the loading screen fades across the window. The sidebar and pane titles share the title bar with the macOS window controls. Drag the Barktail name or the empty space beside a pane title to move the window.

Open the **…** menu next to a worktree and choose **Rename…** to give it a display name in Barktail. Clear the name and save to show the Git name again. Choose **Pin worktree** to keep it visible at the top of its project.

Each worktree shows how long ago its logs changed. Its icon color shows the Git state, and hovering over it shows the details:

- Amber: uncommitted changes
- Blue: unpushed commits
- Grey: clean

Worktrees with log changes in the last 24 hours appear under **Recently active**. Clean worktrees without recent logs are folded under **Other worktrees**.

Choose **Remove from sidebar** from a project’s actions menu to remove it from the saved list. Barktail leaves the repository and its files on disk and keeps your log preferences so you can add the project again.

## Split the log view

Open the **…** menu next to a worktree and choose **Add right** or **Add below** to split the selected pane and open the worktree in the new space. Click inside a pane or on its title to target it for the next sidebar selection or split. The active pane has a blue outline and the other panes dim to 60% opacity.

Drag any divider to resize the panes on either side. With a divider focused, use the arrow keys to resize. Drag a pane by its title or grip and drop it on another pane’s edge to move it above, below, left, or right. Drop it in the center to swap the two panes. Use a pane’s close button to close it and give its space to the adjacent panes. Barktail restores the layout, divider positions, and each pane’s worktree and viewer settings when it reopens.

## Set terminal defaults

Press **⌘,** or choose **Barktail → Settings…** to set **Log filenames** (Text, Icon, or Hidden), **Follow latest**, and **Wrap lines**. Choose **Save settings** to use these defaults the next time you open a worktree or add a split.

Open panes keep their current settings, including when Barktail restores them at launch. A choice you make in a pane’s toolbar takes precedence over the corresponding default for that worktree and log directory. File selections stay local to the directory.

## Configure log directories

Choose **Log directories…** from a project’s actions menu to set its repository default. To set an override for a checkout, open that worktree’s **…** menu and choose **Log directory override…**. Choose **Use repository default** and save to clear an override.

If each checkout writes `api.log` and `frontend.log` under `tmp/logs`, set the repository default to `tmp/logs`.

| Checkout | Setting | Directory opened |
| --- | --- | --- |
| Main checkout | Inherited | `<main-root>/tmp/logs` |
| Linked worktree | Inherited | `<worktree-root>/tmp/logs` |
| Linked worktree | Override set to `var/log/dev` | `<worktree-root>/var/log/dev` |

The viewer shows the full effective directory and waits if it has yet to be created. Changing the repository default updates every worktree that inherits it. A worktree override may point to a relative folder or a specific local folder selected in the app. Barktail restarts only the panes whose directory changed and saves their new paths and viewer settings for the next launch.

Changing directories keeps **Follow latest**, **Wrap lines**, and **Log filenames** in each open pane. Each pane remembers its hidden files separately for each directory while you switch back and forth. New worktrees use their own settings.

Barktail reports a log directory as unavailable if its path contains a symlink.

## Read the live stream

- Barktail follows `.log` files in the configured directory and up to two folder levels below it. The scan skips symlinks. The viewer shows relative paths such as `services/api/app.log`.
- The first scan shows up to 100 complete lines from the last 64 KiB of each file. Barktail reads new files from the beginning and keeps the latest 3,000 lines per pane. It marks lines longer than 16 KiB as truncated.
- When a log rotates, Barktail finishes reading the open file before showing its replacement. It can miss data overwritten in place or files created and removed entirely between scans.
- Click **Watching … files** and type a filename, folder name, or wildcard pattern such as `apis-*.log` to filter the visible logs as you type. While the filter is active, the bulk actions select or deselect only matching files. The filter stays active when you close the picker. Use **Clear file filter** beside the file count to return to your selected files.
- Use **Wrap lines** to switch between wrapped lines and horizontal scrolling. Turn off **Follow latest** to read earlier entries while new ones arrive.
- Use **Log filenames** to show the file as text, show a file icon with the name on hover or focus, or hide the filename column. Text is the default. In narrow panes with **Wrap lines** enabled, filenames appear above their messages.
- **Clear logs** empties Barktail’s current history while new lines keep streaming. The log files stay on disk.
- Hover over a log line and click its clipboard icon to copy the line. Structured entries copy their original JSON.
- Click an HTTP or HTTPS link in a log message to open it in your default browser.

### Structured entries

An expanded entry stays open when you filter it out and show it again, even if the filter briefly matches no files. Clearing the pane or letting the entry leave its history removes the expansion.

Click a recognized Google Cloud JSON log row to open its JSON tree and bring its summary into view. You can keep several entries open at once. The summary row and JSON controls stay visible as you scroll through an entry. Use the icons at the top right of the JSON viewer to expand or collapse all nested fields or copy the full original JSON. Click a branch’s chevron to toggle it, or click a value and choose **Copy value**. The row shows the local time with milliseconds when a timestamp is available. Hover over the formatted time to see the original timestamp. [Google Cloud structured logging](https://docs.cloud.google.com/logging/docs/structured-logging) · [Cloud Logging LogEntry](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry)

## Local settings

Barktail stores projects, worktree display names and pins, log directory settings, terminal defaults, and each stream’s display preferences in `~/.barktail/config.json`. On startup, if the new file is missing, Barktail imports any settings from its previous location at `~/Library/Application Support/dev.barktail.desktop/` and keeps the original as a backup.
