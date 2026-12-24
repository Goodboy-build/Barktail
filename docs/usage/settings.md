# Settings and local data

[Usage guide](../usage.md) · [Log panes](log-panes.md) · [Log directories](worktrees.md#configure-log-directories)

## Set terminal defaults

Press **⌘,** or choose **Barktail → Settings…**. Set **Log filenames** (Text, Icon, or Hidden), **Follow latest**, **Wrap lines**, **Show timeline**, and **Cloud log time range**, then choose **Save settings**.

A default applies when you open a source with no saved preference for that control. Open panes keep their current settings, including when Barktail restores them at launch.

| What you change | Where it applies |
| --- | --- |
| [Log directory](worktrees.md#configure-log-directories) | All worktrees in a repository unless a worktree has an override |
| Worktree display controls and file selection | The worktree and log directory |
| [Cloud time range](google-cloud.md#browse-the-timeline) and display controls | The unfiltered project or a named view, shared by panes showing that source |
| [Cloud account](google-cloud.md#use-different-accounts-side-by-side) | The project and all its saved views |
| [Trace grouping](structured-logs.md#group-events-by-trace) | The named Cloud view |
| [Summary fields](structured-logs.md#add-fields-to-the-summary) | An individual worktree pane, an unfiltered Cloud project, or a named Cloud view |

## Window and motion

Drag the Barktail name or the empty space beside a pane title to move the window. Barktail restores its last regular size and position. If you disconnect a display, Barktail brings the window back on screen.

Scrollbars appear when you hover over a scrollable area. The sidebar scrollbar sits over the right edge so project names keep their width. With macOS **Reduce Motion** enabled, scrollbars appear and disappear immediately and **Follow latest** skips the scrolling animation.

## Local settings

Barktail keeps its local data in `~/.barktail/` on your Mac.

| File or directory | Contents |
| --- | --- |
| `config.json` | Saved projects, Cloud account names and filters, worktree names and pins, log directories, terminal defaults, pane layout, and viewer preferences |
| `window-size.json` | Window dimensions and position |
| `cloud-logs/logs.sqlite3` | Cached log entries, up to 512 MiB shared across accounts, projects, and views. Barktail evicts the oldest entries as the cache fills. |
| `cloud-timelines/` | Cached Cloud timeline counts by account, project, query, and time range |

Google Cloud credentials stay with the Google Cloud CLI. [Explicit accounts have separate caches](google-cloud.md#browse-cached-logs-offline). The [SSH agent](ssh.md#what-runs-on-the-remote-device) lives on the remote device.

### Clear logs or remove a source

- **Clear logs** or **⌘K** empties one pane’s in-memory history. Log files and cached entries stay on disk.
- **Remove from sidebar** on a Git project leaves its files and log preferences in place.
- **Remove from sidebar** on a Cloud project removes its saved views and cached data across accounts. If cache removal fails, the project stays in the sidebar so you can retry.

### Migrate older settings

If your settings are still in `~/Library/Application Support/dev.barktail.desktop/`, use a build with migration support to move them into the current format before upgrading. In that build, resave any worktree file filters that use the old hidden-file list so Barktail stores their checked paths as `selectedFiles`.
