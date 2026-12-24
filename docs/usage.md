# Using Barktail

Barktail follows log files from local and remote Git worktrees and streams Google Cloud logs. You can compare all three in the same window.

## Connect a log source

On the empty screen, click the button for your source. If you already have a project open, use the arrow beside the sidebar’s add button to select a source type, then click the main button.

| Source | Sidebar option | What to provide |
| --- | --- | --- |
| [Local Git worktree](usage/worktrees.md) | **Local folder** | A Git checkout on your Mac |
| [Remote Git worktree](usage/ssh.md) | **Remote via SSH** | An SSH destination and a checkout on that device |
| [Google Cloud Logging](usage/google-cloud.md) | **Google Cloud Logging** | A project ID and, optionally, a signed-in CLI account |

To try Barktail without a running service, [write two sample log entries](../DEVELOPMENT.md#try-sample-logs) in the Barktail checkout.

## Work with logs

- [Compare streams in split panes](usage/log-panes.md#split-the-log-view), resize them, and move them around.
- [Find text](usage/log-panes.md#find-text-in-logs), [follow new entries](usage/log-panes.md#follow-the-live-stream), or [clear a pane](usage/log-panes.md#clear-a-pane).
- [Inspect structured logs](usage/structured-logs.md), add summary badges, and filter by a JSON value.
- [Choose a log directory](usage/worktrees.md#configure-log-directories) or [filter files](usage/worktrees.md#choose-files).
- [Use different Cloud accounts](usage/google-cloud.md#use-different-accounts-side-by-side), [save a query](usage/google-cloud.md#save-a-log-view), or [browse a time range](usage/google-cloud.md#browse-the-timeline).

## Settings and troubleshooting

- [Set terminal defaults and see where Barktail stores data](usage/settings.md)
- [Find missing worktree logs](usage/worktrees.md#find-missing-logs)
- [Reconnect an SSH project](usage/ssh.md#reconnect-a-project)
- [Restore Cloud access or troubleshoot live tail](usage/google-cloud.md#troubleshoot-cloud-logging)
