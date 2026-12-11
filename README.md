# Barktail

![Barktail. Live logs for Git worktrees. A dog's tail trails into colored Git branches.](.github/banner/barktail.png)

Barktail is a desktop log viewer for Git worktrees.

## The problem

When several worktrees run side by side, each has its own copy of the same log paths. For example, an API server and a web frontend might write to separate files under each checkout's `tmp/logs` directory. Debugging a request means finding the checkout that handled it, opening the right files, and switching between streams to follow what happened. Moving to another worktree means setting up those log tails again.

## The idea

Open a worktree in Barktail and see that checkout's service logs in one live view. A repository-level directory setting gives the app a place to look in every checkout, with overrides for worktrees that use a different layout. Source names and ANSI colors help you follow related events across services while keeping the selected checkout visible.

## How it works

1. **Add a repository.** Choose any checkout of a local Git repository. The app lists its worktrees with their branch, path, and status. Reopen recently used worktrees from the sidebar.
2. **Set a default log directory.** Configure one repository-relative directory. Each worktree resolves that directory from its own root. Set an override for a worktree with a different layout, or reset it to inherit the repository setting.
3. **Open a worktree.** See its effective log directory and follow its files in one live view. Each line identifies its source file. The viewer preserves ANSI colors and highlights recognizable log levels in plain text.

## Log directory settings

If each checkout writes `api.log` and `frontend.log` under `tmp/logs`, set the repository default to `tmp/logs`.

| Checkout | Setting | Directory opened |
| --- | --- | --- |
| Main checkout | Inherited | `<main-root>/tmp/logs` |
| Linked worktree | Inherited | `<worktree-root>/tmp/logs` |
| Linked worktree | Override set to `var/log/dev` | `<worktree-root>/var/log/dev` |

Display the full effective path in the viewer. Changing the repository default updates every worktree that inherits it. A worktree override may point to a relative folder or a specific local folder selected in the app. Store these settings on the device so configuring the viewer requires no repository edits.

## Tech stack

Barktail will use **Tauri 2, Rust, React, TypeScript, and Vite**, with macOS as the first target. The project gives us a practical way to learn Tauri and Rust while building the viewer with familiar frontend tools.

- **Desktop shell.** Tauri hosts the UI in the macOS system webview, opens native folder pickers, and packages the app as a DMG. [Folder picker](https://v2.tauri.app/plugin/dialog/) · [DMG packaging](https://v2.tauri.app/distribute/dmg/)
- **Git and settings.** Rust calls the system Git executable and stores repository defaults, worktree overrides, and recent worktrees in a local JSON file. The UI lists worktrees and updates settings through Tauri commands. [Tauri commands](https://v2.tauri.app/develop/calling-rust/)
- **Log streaming.** Rust polls the selected worktree’s effective log directory and tracks each file’s identity and byte offset. It sends batches of new lines through a Tauri channel. Switching worktrees ends the previous subscription. [Tauri channels](https://v2.tauri.app/develop/calling-frontend/#channels)
- **Viewer.** React and TypeScript handle ANSI styling, filters, search, and follow mode. Vite builds the frontend, and TanStack Virtual renders the visible rows from a bounded history. [Vite setup](https://v2.tauri.app/start/frontend/vite/) · [TanStack Virtual](https://tanstack.com/virtual/latest/docs/introduction)

## Implementation plan

1. **Discover and register worktrees.** Use the system Git executable and `git worktree list --porcelain -z` so checkout paths with spaces are parsed correctly. Identify a repository by its canonical Git common directory to avoid duplicate entries. Refresh the list on demand and when the app regains focus. Show detached and missing worktrees explicitly.
2. **Build the settings and directory picker.** Persist the repository default and worktree overrides in the app's local configuration. Validate the effective directory and show a waiting state if the services have yet to create it. Open the viewer as soon as the directory is available.
3. **Tail log files in the background.** Start with recent lines from each matching file, then read appended bytes from its last offset. Discover new files while the viewer is open. Handle partial lines, truncation, and file replacement during service restarts. Default to `*.log` and allow include and exclude patterns for custom names and archived logs. Read log files without modifying them.
4. **Build the live view.** Preserve line order within each file and merge new lines by arrival. Keep the viewport responsive with batched updates and a bounded in-memory history. Provide file and level filters, text search, copy, and a follow toggle so users can read older lines while the stream continues.
5. **Verify and package the desktop app.** Start on macOS with a sample project running an API server and a web frontend in each of two worktrees. Use disposable Git repositories and log files to cover inheritance, overrides, ANSI colors, bursty output, and log rotation.

## First release checks

- Add a repository through either its main checkout or a linked worktree and see one shared worktree list.
- Set one default directory and confirm that the main checkout and a linked worktree read their own files. Override and reset the path for one worktree.
- Append lines to multiple files and see them stream with source names and colors.
- Restart a process that rotates or truncates its log and see fresh lines continue to arrive.
- Filter and search while logs arrive, then resume following the newest lines.
