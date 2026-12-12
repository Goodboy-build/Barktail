![Barktail. Live logs for Git worktrees. A dog's tail trails into colored Git branches.](.github/banner/barktail.png)

Barktail is a macOS desktop log viewer for Git worktrees. Add your projects once and switch between checkouts to see each worktree’s live logs in one view.

![Barktail showing sample projects and worktrees in the sidebar and an expanded structured log entry in the viewer.](.github/screenshots/barktail.jpg)

[Watch the demo (MP4)](.github/demo/barktail.mp4)

## Get started

1. Click **Add repository…** and choose any checkout of a local Git repository.
2. Select a worktree in the sidebar. Barktail follows the `*.log` files in that checkout’s `tmp/logs` directory by default.
3. Use **Log directories…** in the project menu to set a different repository default or override it for the selected worktree.

Barktail shows the source file on every row and preserves ANSI colors. Search and filter files, toggle wrapping, or expand a Google Cloud structured entry to see its timestamp and copy the original JSON.

## Documentation

- [Usage guide](docs/usage.md) for log directory settings, file filters, and structured entries
- [Development](DEVELOPMENT.md) for macOS setup, builds, and architecture
- [Roadmap](docs/roadmap.md) for the project’s motivation and future ideas
