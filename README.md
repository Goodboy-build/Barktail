![Barktail. Live logs for Git worktrees. A dog's tail trails into colored Git branches.](.github/banner/barktail.png)

Barktail is a macOS desktop log viewer for Git worktrees. Watch live logs from several checkouts in resizable panes and pick up where you left off when the app reopens.

![Barktail showing pinned worktrees in the sidebar, two live log panes, and an expanded Cloud Logging entry.](.github/screenshots/barktail.jpg)

https://github.com/user-attachments/assets/06b1a662-ac50-47a7-a63b-d43c5479ad9f

## Get started

Download the macOS DMG for Apple Silicon or Intel from [GitHub Releases](https://github.com/TriPSs/Barktail/releases/latest).

1. Click **Add repository…** and choose any checkout of a local Git repository.
2. Select a worktree in the sidebar. Barktail follows the `*.log` files in that checkout’s `tmp/logs` directory by default.
3. Use a worktree’s **…** menu to rename or pin it, open it in a split pane, or override its log directory. Use **Log directories…** in the project menu to set the repository default.

Barktail shows the source file on every row and preserves ANSI colors. Search and filter files, toggle wrapping, open links, copy a line, or expand a structured Cloud Logging entry to inspect its fields and copy the original JSON.

## Documentation

- [Usage guide](docs/usage.md) for log directory settings, file filters, and structured entries
- [Development](DEVELOPMENT.md) for macOS setup, builds, and architecture
- [Roadmap](docs/roadmap.md) for the project’s motivation and future ideas
