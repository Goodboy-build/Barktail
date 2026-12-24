# Git worktrees and log files

[Usage guide](../usage.md) · [Connect over SSH](ssh.md) · [Log panes](log-panes.md)

## Open a project or worktree

1. Click **Add repository…** and choose any checkout of a Git repository. If the sidebar is set to another source type, choose **Local folder** from the arrow menu first.
2. Select a worktree under the project. Barktail looks for `.log` files in that checkout’s `tmp/logs` directory by default.
3. Open **Worktree paths** in the pane toolbar to check which checkout and log directory you’re watching.

Adding the main checkout or a linked worktree opens the same project. For a remote checkout, [connect over SSH](ssh.md) first. Both local and remote worktrees use the directory and file controls below.

### Organize the sidebar

Open the worktree’s **…** menu. **Rename…** sets a display name in Barktail. Clear the name and save to restore the Git name. **Pin worktree** keeps the worktree at the top of its project.

Each row shows when its logs last changed. Hover over the icon for Git details. Amber means uncommitted changes, blue means unpushed commits, and grey means clean. **Recently active** includes worktrees with log changes in the last 24 hours. Clean worktrees without recent logs appear under **Other worktrees**.

Barktail refreshes the list and activity when you switch back to the app. To pick up a new checkout sooner, choose **Refresh worktrees** from the project menu. Streams continue between refreshes.

**Remove from sidebar** removes the saved Git project. Your files stay on disk and Barktail keeps your log preferences in case you add the project again.

## Configure log directories

Choose **Log directories…** from the project menu to set a default for all its worktrees. A relative path starts at each checkout’s root. For example, if every checkout writes `api.log` and `frontend.log` under `tmp/logs`, enter `tmp/logs` once.

| Checkout | Setting | Directory Barktail opens |
| --- | --- | --- |
| Main | Repository default | `<main-root>/tmp/logs` |
| Linked | Repository default | `<worktree-root>/tmp/logs` |
| Linked | Override of `var/log/dev` | `<worktree-root>/var/log/dev` |

For a single checkout, open its **…** menu and choose **Log directory override…**. Enter a relative path or select a specific local folder. For SSH, enter a relative path or an absolute path on the remote device such as `/var/log/my-app`. Choose **Use repository default** and save to remove the override.

Changing the default updates every worktree that inherits it. Only panes whose directory changes restart. Open panes keep their display controls, and each directory remembers its file selection.

## Choose files

Click **Watching … files** in the pane toolbar to open the picker.

- **Select all** includes current and future files. After you uncheck a file, new files start unchecked until you select them or choose **Select all** again.
- **Show selected files only** limits the picker to checked files. Click it again to see the full list. This toggle leaves the output unchanged.
- Type a filename, folder, or wildcard such as `apis-*.log` to narrow the output. **Select matches** and **Deselect matches** change only matching files. New matches start unchecked while you search.
- The search stays active when you close the picker. Choose **Clear file filter** beside the file count to return to your selected files. Changing the selection or search returns you to live logs.

Barktail pauses reading unchecked files so they can’t displace visible lines. When you select a file again, Barktail keeps any retained lines and catches up with up to 100 recent lines from the last 64 KiB. If a selection is too large for an SSH request, the previous selection and stream stay in place. Narrow your search or use **Select all**.

## Read older lines

The initial scan shows up to 100 complete lines from the last 64 KiB of each visible file. Barktail reads newly created visible files from the beginning, keeps up to 3,000 live lines per pane, and marks lines longer than 16 KiB as truncated.

Scroll up near the top to load up to 32 older lines at a time across the selected files that match your search. You can reach lines written while a file was hidden. In an empty pane, choose **Load older logs**. If loading fails, choose **Retry loading older logs** or scroll up again.

History includes complete lines still in the current files. Barktail doesn’t open rotated archives.

## Find missing logs

1. Check **Worktree paths**. Barktail waits for a missing directory to appear. A path containing a symlink is unavailable.
2. Check the filename and depth. Barktail scans `.log` files in the chosen directory and up to two folders below it, such as `services/api/app.log`. It skips symlinks and names that aren’t valid UTF-8.
3. Clear the file filter and check the file selection. If you applied a [JSON value filter](structured-logs.md#filter-by-a-value), clear that too.

When a log rotates, Barktail finishes reading the open file before showing its replacement. In large directories it keeps only some files open. Keep renamed files in the same folder until Barktail catches up. A closed file’s final writes can be missed if it rotates or disappears between scans. Data overwritten in place and files created and removed between scans can also be missed.
