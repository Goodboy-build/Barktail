# Using Barktail

Barktail follows log files for Git worktrees on your Mac and on remote devices over SSH. It also opens recent log entries from Google Cloud Logging projects.

## Open a project or worktree

Click **Add repository…** and choose any Git checkout. The sidebar button defaults to **Local folder**. Use the arrow beside it to choose **Local folder**, **Remote via SSH**, or **Google Cloud Logging**, then click the main button. Barktail restores saved projects and reopens the last selected worktree when it is available.

When you switch back to Barktail, the sidebar refreshes worktrees and activity. To pick up a new worktree while Barktail stays in front, choose **Refresh worktrees** from the project menu. Live log streams keep updating between sidebar refreshes.

When the workspace is ready, the loading screen fades across the window. The sidebar and pane titles share the title bar with the macOS window controls. Drag the Barktail name or the empty space beside a pane title to move the window. When you reopen Barktail, it restores the window’s last regular size and position. If you disconnected a display, Barktail brings the window back on screen.

Scrollbars fade in when you hover over a scrollable area and fade out when you leave. The sidebar scrollbar sits over the right edge so project names keep the full width of the list. With macOS **Reduce Motion** enabled, scrollbars appear and disappear immediately.

Open the **…** menu next to a worktree and choose **Rename…** to give it a display name in Barktail. Clear the name and save to show the Git name again. Choose **Pin worktree** to keep it visible at the top of its project.

Each worktree shows how long ago its logs changed. Its icon color shows the Git state, and hovering over it shows the details:

- Amber: uncommitted changes
- Blue: unpushed commits
- Grey: clean

Worktrees with log changes in the last 24 hours appear under **Recently active**. Clean worktrees without recent logs are folded under **Other worktrees**.

Choose **Remove from sidebar** from a project’s actions menu to remove it from the saved list. Barktail leaves the repository and its files on disk and keeps your log preferences so you can add the project again.

## Open a repository over SSH

Use a Linux or macOS device with an ARM64 or x86-64 processor. The SSH session needs Git with support for `git worktree list --porcelain -z`. Barktail uses `/bin/sh` and standard utilities in `/usr/bin` or `/bin`, including either `sha256sum` or `shasum`.

The first time you browse, open or restore a remote project, Barktail copies the matching `barktail-agent` executable over SSH into `~/.cache/barktail` on that device. Barktail verifies the executable’s SHA-256 digest before running it and uploads a new copy if it changes or goes missing.

The agent runs as your SSH user for the duration of a request or live log stream. It needs no administrator privileges or background service. Your SSH account must own the home and cache directories, and other users must not be able to write to them. Barktail creates `~/.cache/barktail` with owner-only permissions and needs to run files there. Older versions can coexist in that directory. You can delete it after disconnecting and Barktail will recreate it on the next connection.

1. In Terminal, check that `ssh devbox` works, replacing `devbox` with your SSH alias or `user@hostname`. Verify the host key on first connection. Barktail uses your Mac’s SSH configuration and requires a trusted host and noninteractive authentication, such as a key available through your SSH agent. Configure custom ports and identity files in `~/.ssh/config`.
2. Click **Add via SSH…** on the empty screen. In the sidebar, first choose **Remote via SSH** from the arrow menu, then click **Add via SSH…**. Enter the same SSH destination. Leave **Remote folder** blank and choose **Browse** to start in your remote home directory, or enter a path such as `~/src/my-app` or `/srv/my-app`.
3. Choose **Add repository**. Barktail opens that checkout and lists the repository’s other worktrees under the SSH destination in the sidebar. Select another worktree or open it in a split alongside local logs.

Hover over the dot beside a remote project’s name or focus it with Tab to see the SSH account, host, status and any error details. Grey means Barktail is connecting. Green means the last check succeeded. Amber means the activity check failed and the displayed details may be stale. Red means Barktail couldn’t list the repository’s worktrees.

Use the same SSH destination each time. Barktail saves projects, log paths and preferences separately for each destination, even if two aliases point to the same machine. For an alias, Barktail remembers the last known account for display while the device is offline. It still uses your SSH configuration to connect.

At launch, you can use local panes while Barktail reconnects to saved SSH projects. Barktail keeps the last successfully listed SSH worktrees in the sidebar across restarts. Their rows are disabled while connecting or offline and become available again after reconnecting. Projects saved before this feature need one successful connection to populate the cache. If you select a different worktree in a pane while it connects, Barktail keeps your new selection.

If an SSH worktree or activity check fails, Barktail skips that project when you switch back to the app. Focus the project’s status dot and use the up and down arrow keys to scroll through a long error. Click the **Reconnect** icon just left of the **…** menu to retry and restart disconnected panes for that project. You can also choose **Reconnect** in the menu. Reopening Barktail checks saved SSH projects again. If only a log stream disconnects, select its worktree again to restart it.

If you see **No route to host** for a nearby device, check the network or VPN connection. macOS can [allow Terminal to connect independently of Barktail](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy). Check **System Settings → Privacy & Security → Local Network** for Barktail, then retry **Browse**.

## Open a Google Cloud Logging project

1. Install the Google Cloud CLI on your Mac and sign in from Terminal with `gcloud auth login`. Confirm that `gcloud auth list` shows the account you want to use as active. [Install the Google Cloud CLI](https://docs.cloud.google.com/sdk/docs/install-sdk) · [gcloud auth login](https://docs.cloud.google.com/sdk/gcloud/reference/auth/login)
2. Click **Add Cloud project…** on the empty screen. In the sidebar, choose **Google Cloud Logging** from the arrow menu, then click **Add Cloud project…**. Enter the project ID and choose **Connect**. Barktail checks whether the active account can list logs and saves the project even if there are no recent entries. The account needs `logging.logEntries.list` on the project, included in the Logs Viewer role (`roles/logging.viewer`). [Cloud Logging access control](https://docs.cloud.google.com/logging/docs/access-control)
3. Select the project to open up to 50 recent entries from its time range and begin following new entries. The newest entries are at the bottom. Choose **Refresh Cloud logs** to fetch again or retry live tailing. Click an entry to expand its JSON, or use its clipboard control to copy it.

Hover over a Cloud Logging project to reveal the **…** menu inside the right edge of its row and choose **Add log view…** to save a name and a filter. Paste or type a Cloud Logging query, for example `severity >= ERROR`, and choose **Save view**. Saved views appear alphabetically beneath their project and use the same row spacing and menu placement as worktrees. Queries can contain multiple lines and timestamp conditions. The project entry opens all logs within the selected time range and each saved view applies its filter within that range. Use the saved view’s **…** menu to edit or remove it. You can also reach the menus with Tab. [Cloud Logging query language](https://docs.cloud.google.com/logging/docs/view/logging-query-language)

Use the time range to the left of the log controls to choose **Last 24 hours**, **Last 7 days**, **Last 14 days**, or **Last 30 days**. Each saved view and the project's unfiltered log remember their own range across panes and app restarts. With **Timeline** enabled, Barktail requests timestamps across that range using the saved Cloud Logging filter. Busy ranges can use a sample and show **Estimated**. If your filter already samples by `insertId` and the timeline reaches its counting limit, choose a shorter range or narrow the filter. Opening the timeline highlights the interval in view and keeps your place in the log list. Choose **Refresh Cloud timeline** for updated counts in live view. Click a bar to browse its logs. If they leave room in the pane, Barktail prepends earlier matching logs within the selected time range and keeps the bar highlighted. Hide the timeline to resume live logs.

Scroll all the way to the top to find **Load older logs**. Choose it to bring older entries into view, or keep scrolling up to fetch them as you browse. After selecting a timeline bar, keep scrolling up for earlier intervals or down for later intervals within the selected time range. **Load newer logs** is available at the bottom while there are later pages to load. At the newest page, choose **Refresh logs** or keep scrolling down to check for fresh entries. Fresh entries join the current list and keep the older history within the pane’s normal limits. The refresh row shows progress and disappears when the request finishes. If the entries fit in the pane, scroll toward either edge or press **Home** or **End** to reveal that action. In live mode, choose **Follow latest** to return to the newest entries.

Barktail checks access to saved projects when you open the app or switch back to it. The cloud icon turns green when access succeeds and red when a connection fails. Hover over the icon for details. For an expired login, run `gcloud auth login` and choose **Retry Cloud logs**. The retry control is also available with the timeline open in live view. If access is denied, verify the project ID and active account and ask an administrator for access.

Barktail looks for `gcloud` on PATH and in common Homebrew and Google Cloud SDK installation directories. On macOS, it also checks your interactive login shell’s PATH for a custom installation. You can also start the app from a Terminal where `gcloud version` works, for example `/Applications/Barktail.app/Contents/MacOS/barktail`, to use that Terminal’s PATH directly.

Barktail uses your existing CLI sign-in for Cloud Logging counts and `gcloud beta logging tail` for live entries. If live tail is unavailable, Barktail checks for new entries every five seconds with `gcloud logging read`. The tail command needs the beta component and Python’s `grpcio` package. A direct API client using `entries.tail` could use Application Default Credentials independently of the CLI sign-in. [gcloud beta logging tail](https://docs.cloud.google.com/sdk/gcloud/reference/beta/logging/tail) · [Cloud Logging live tail setup](https://docs.cloud.google.com/logging/docs/view/streaming-live-tailing) · [Application Default Credentials](https://docs.cloud.google.com/docs/authentication/application-default-credentials)

Cloud panels have the same **Log filenames**, **Follow latest**, **Wrap lines**, **Timeline**, and **Clear logs** controls as worktree panes. Each saved view and the project's unfiltered log remember their own filenames, follow, wrapping, and timeline preferences. **Clear logs** clears the current panel without deleting its offline cache.

In a saved Cloud view such as **Security**, turn on **Group by trace** in the log pane toolbar to fold consecutive entries with the same trace into one row. A trace group shows its first timestamp, event count, and the full request URL when available. It also shows the last timestamp when it falls in a different second. Expand the group to see each event's date and time and open or copy its original JSON.

With **Log filenames** set to **Text**, the filename column lists the group's distinct sources. In **Icon** mode, hover over the file or stacked files icon for the source names. Hover over the blue trace icon for the full trace ID. Each summary badge uses the newest event in the group that contains its field. Hover over the badge to see the field path and the contributing event's timestamp.

Barktail stores Google Cloud log entries in `~/.barktail/cloud-logs/logs.sqlite3`. The database has a 512 MiB limit, shared across Cloud projects and saved views. Barktail evicts the oldest entries as the cache fills.

When the network or sign-in is unavailable, scroll to the top and choose **Load older logs** to browse cached entries within the selected time range. Click a bar in the cached timeline and scroll in either direction to browse nearby cached logs. **Remove from sidebar** removes the project, its views, and its cached data. If Barktail can’t remove the cached log entries, the project stays in the sidebar so you can retry **Remove from sidebar**.

## Split the log view

Open the **…** menu next to a worktree, Cloud project, or saved Cloud view and choose **Add right** or **Add below** to split the selected pane and open that source in the new space. Click inside a pane or on its title to target it for the next sidebar selection or split. The active pane has a blue outline and the other panes dim to 60% opacity.

Click the text of a structured log entry in a dimmed pane to select the pane without expanding or collapsing the entry. Click the text again to toggle details. The chevron, copy button and links work on the first click.

In a short pane, scroll over the controls to reach the log output, then scroll inside the output to browse entries.

Drag any divider to resize the panes on either side. With a divider focused, use the arrow keys to resize. Drag a pane by its title or grip and drop it on another pane’s edge to move it above, below, left, or right. Drop it in the center to swap the two panes. Use a pane’s close button to close it and give its space to the adjacent panes. Barktail restores the layout, divider positions, log sources, and viewer settings when it reopens.

## Set terminal defaults

Press **⌘,** or choose **Barktail → Settings…** to set **Log filenames** (Text, Icon, or Hidden), **Follow latest**, **Wrap lines**, **Show timeline**, and **Cloud log time range**. Choose **Save settings** to apply the defaults when you open a log source that has no saved preference for that control.

Open panes keep their current settings, including when Barktail restores them at launch. A choice you make in a worktree pane’s toolbar takes precedence over the corresponding default for that worktree and log directory. File selections stay local to the directory.

Use **Timeline** in a pane’s toolbar to show or hide its activity chart. Hover over a bar for its time and count. In a worktree pane, the chart counts loaded entries and clicking a bar jumps to the first entry in that interval. Barktail uses the time it received live lines when the logs lack timestamps. Older lines without a timestamp are still available in the log output. Use the magnifying glasses to zoom and the arrows to move through a zoomed range.

## Configure log directories

Choose **Log directories…** from a project’s actions menu to set its repository default. To set an override for a checkout, open that worktree’s **…** menu and choose **Log directory override…**. Choose **Use repository default** and save to clear an override.

If each checkout writes `api.log` and `frontend.log` under `tmp/logs`, set the repository default to `tmp/logs`.

| Checkout | Setting | Directory opened |
| --- | --- | --- |
| Main checkout | Inherited | `<main-root>/tmp/logs` |
| Linked worktree | Inherited | `<worktree-root>/tmp/logs` |
| Linked worktree | Override set to `var/log/dev` | `<worktree-root>/var/log/dev` |

The viewer shows the full effective directory and waits if it has yet to be created. Changing the repository default updates every worktree that inherits it. A worktree override may point to a relative folder or a specific local folder selected in the app. For SSH worktrees, type a relative path or an absolute path on that device, such as `/var/log/my-app`. Barktail restarts only the panes whose directory changed and saves their new paths and viewer settings for the next launch.

Changing directories keeps **Follow latest**, **Wrap lines**, **Timeline**, and **Log filenames** in each open pane. Each pane remembers its file selection separately for each directory while you switch back and forth. New worktrees use their own settings.

Barktail reports a log directory as unavailable if its path contains a symlink.

## Read the live stream

- Barktail follows `.log` files in the configured directory and up to two folder levels below it. The scan skips symlinks and files or folders whose names aren't valid UTF-8. The viewer shows relative paths such as `services/api/app.log`.
- The first scan shows up to 100 complete lines from the last 64 KiB of each visible file. Barktail reads new visible files from the beginning and keeps up to 3,000 live lines per pane. It marks lines longer than 16 KiB as truncated.
- When a log rotates, Barktail finishes reading the open file before showing its replacement. In large directories it keeps a limited number of logs open and reopens the rest when they change. If a closed file rotates or disappears between scans, its final writes can be missed. Barktail can also miss data overwritten in place or files created and removed entirely between scans.
- Click **Watching … files** to choose which files to show. By default, new files appear automatically. Once you uncheck a file, new files appear unchecked in the picker until you select them. Choose **Select all** to resume showing new files automatically.
- Click **Show selected files only** to the right of **Deselect all** to review checked files in the picker. Click it again to see the full list. This only changes the list in the picker.
- If a file selection is too large for an SSH request, Barktail keeps the previous selection and stream. Narrow your search or use **Select all** to follow every file.
- Type a filename, folder name, or wildcard pattern such as `apis-*.log` to filter the visible logs. New matches start unchecked while you search. **Select matches** and **Deselect matches** affect only matching files. The search stays active when you close the picker. Use **Clear file filter** beside the file count to return to your selected files.
- Barktail lists hidden files but pauses reading them, so their updates cannot push visible lines out of the pane’s history. When you show a file again, Barktail keeps any retained lines and catches up with up to 100 recent lines from the last 64 KiB.
- If an empty pane cannot load older lines, choose **Retry loading older logs** or scroll up to try again.
- When a log rotates, Barktail drains unread lines before showing its replacement. If there are too many logs to hold open, keep the renamed file in the same folder until Barktail catches up. Removing it immediately can lose the last lines.
- Scroll up near the top of the pane to load up to 32 older lines at a time across the selected files that match your search. Keep scrolling to reach the beginning of each file, including lines written while a file was hidden. If the pane is empty, choose **Load older logs**. History is limited to complete lines still in the current files. Barktail doesn’t open rotated archives.
- **Follow latest** pauses as soon as you scroll up. New lines keep arriving in the background. Click **Follow latest** to scroll smoothly to the newest line and follow incoming updates, or scroll down to catch up a page at a time. With macOS **Reduce Motion** enabled, the button takes you straight to the end. At the bottom, following resumes automatically unless you switched it off manually. Changing the file selection or search returns you to the live view.
- Use **Wrap lines** to switch between wrapped lines and horizontal scrolling.
- Use **Log filenames** to show the file as text, show a file icon with the name on hover or focus, or hide the filename column. Text is the default. In narrow panes with **Wrap lines** enabled, filenames appear above their messages.
- **Clear logs** empties the pane’s in-memory history while new lines keep streaming. You can load the lines again from disk by scrolling up.
- Hover over a log line and click its clipboard icon to copy the line. Structured entries copy their original JSON.
- Click an HTTP or HTTPS link in a log message to open it in your default browser.

### Find text in logs

Press **⌘F** to search the loaded rows in the active worktree or Cloud log pane. Barktail highlights matches as you type and ignores letter case. Use **Enter** and **Shift+Enter** to move between matching rows. Press **Esc** to close the search and remove the highlights.

Search includes log messages, displayed summary fields, and trace IDs. Navigating to a matching event in a collapsed trace opens its group. Clearing the search closes groups that Find opened and keeps groups you opened yourself. Moving to a match pauses **Follow latest** while new logs continue to arrive.

### Structured entries

An expanded entry stays open when you filter it out and show it again, even if the filter briefly matches no files. **Follow latest** keeps showing new lines while entries are open. Scroll up or switch following off to hold your place while reading. Clearing the pane or letting the entry leave its history removes the expansion.

Click a recognized Google Cloud JSON log row to open its JSON tree and bring its summary into view. You can keep several entries open at once. The summary row and JSON controls stay visible as you scroll through an entry. Multiline values such as stack traces keep their line breaks and indentation in the JSON tree. Use the icons at the top right of the JSON viewer to expand or collapse all nested fields or copy the full original JSON. Click a branch’s chevron to toggle it, or click a value and choose **Copy value**. The row shows the local time with milliseconds when a timestamp is available. Hover over the formatted time to see the original timestamp. [Google Cloud structured logging](https://docs.cloud.google.com/logging/docs/structured-logging) · [Cloud Logging LogEntry](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry)

Click a JSON value and choose **Add field to summary line** to show its value in a badge after the log level. Hover over the badge to see the field path. Click or right-click the badge and choose **Copy value** to copy its full value, or choose **Remove field from summary line** to remove the badge. Each saved Cloud log view and the project’s unfiltered view remember their own fields. Worktree panes remember their fields individually.

Click or right-click a JSON value or summary badge and choose **Show matching entries** or **Hide matching entries**. Barktail compares the exact value at that field path in the current pane, including live entries and pages you load in either direction. A Cloud value filter stays active when you select a different timeline bar or return to live logs. Choose **Clear value filter** above the log output to show all loaded entries again.

HTTP summaries show the timestamp, log level, selected field values, colored method badge, status, user agent, and URL in that order. When a payload message is present, it appears before the URL, which is shown in muted text. Recognized browser user agents show the browser name and reported version, such as **Safari 26.1**. Other user agents show up to 39 characters of the original string. Hover over a browser label or shortened value to see the full user agent. Expand the entry to see its full JSON.

## Local settings

Barktail stores projects, saved Cloud Logging filters, worktree display names and pins, log directory settings, terminal defaults, and each stream’s display preferences in `~/.barktail/config.json`. Cloud Logging credentials stay with the Google Cloud CLI.

If your settings are still in `~/Library/Application Support/dev.barktail.desktop/`, move them into the current format using a build with migration support before upgrading. In that build, resave any worktree file filters that use the old hidden-file list so Barktail stores their checked paths as `selectedFiles`.
