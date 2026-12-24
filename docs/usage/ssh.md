# Remote worktrees over SSH

[Usage guide](../usage.md) · [Worktrees and log directories](worktrees.md) · [Log panes](log-panes.md)

## Check the connection

Barktail supports Linux and macOS hosts with ARM64 or x86-64 processors. The remote session needs Git with support for `git worktree list --porcelain -z`, `/bin/sh`, and standard utilities in `/usr/bin` or `/bin`, including `sha256sum` or `shasum`.

In Terminal, run `ssh devbox`, replacing `devbox` with your SSH alias or `user@hostname`. Verify the host key on first connection. Barktail uses your Mac’s SSH configuration and needs a trusted host and noninteractive authentication, such as a key available through your SSH agent. Set custom ports and identity files in `~/.ssh/config`.

## Open a repository over SSH

1. Click **Add via SSH…**. In the sidebar, choose **Remote via SSH** from the arrow menu first.
2. Enter the same destination you tested in Terminal. Leave **Remote folder** blank and choose **Browse** to start in your remote home directory, or enter a path such as `~/src/my-app` or `/srv/my-app`.
3. Choose **Add repository**. Select a worktree under the SSH destination, then [set its log directory](worktrees.md#configure-log-directories) if needed. You can [open it beside local logs](log-panes.md#split-the-log-view).

Use the same destination each time. Barktail saves projects, log paths, and preferences separately for each alias, even when two aliases reach the same host. While offline, Barktail displays the last known account for an alias. Your SSH configuration still determines which account connects.

## Reconnect a project

Hover over the status dot beside the project name or focus it with **Tab** to see the SSH account, host, and any error. Use the up and down arrow keys to scroll through a long error.

| Dot | Meaning |
| --- | --- |
| Grey | Barktail is connecting. |
| Green | The last check succeeded. |
| Amber | The activity check failed. The displayed details may be stale. |
| Red | Barktail couldn’t list the worktrees. |

After a failed worktree or activity check, switching back to the app skips that project. Click **Reconnect** beside the **…** menu or choose it inside the menu to retry and restart disconnected panes. If only one log stream stopped, select its worktree again.

At launch, Barktail reconnects while you use local panes. It lists the last successfully loaded worktrees but disables their rows until the connection returns. Older projects need one successful connection to populate the list. If you pick another worktree while a connection is pending, Barktail keeps your new selection.

**No route to host** can indicate a network or VPN problem. For a nearby device, also check **System Settings → Privacy & Security → Local Network** for Barktail and retry **Browse**. [macOS can grant Terminal and Barktail different permissions](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy).

## What runs on the remote device

When you first browse, open, or restore a remote project, Barktail copies the matching `barktail-agent` executable over SSH to `~/.cache/barktail` on the host. Barktail verifies its SHA-256 digest before running it and uploads a new copy if it changes or goes missing.

The agent runs as your SSH user during a request or live stream. It requires no administrator privileges or background service. Your account must own the home and cache directories, and other users must not be able to write to them. Barktail creates its cache directory with owner-only permissions and needs to execute files there.

Several versions can coexist in that directory. You can delete `~/.cache/barktail` on the remote device after disconnecting. Barktail recreates it on the next connection.
