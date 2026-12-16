![Barktail. Live logs for Git worktrees. A dog's tail trails into colored Git branches.](.github/banner/barktail.png)

Barktail is a macOS desktop log viewer for Git worktrees. If two branches both write to `tmp/logs/api.log`, watch them side by side in separate panes. Barktail restores your layout when you reopen the app.

[Run from source](#run-from-source-on-macos) · [Try sample logs](DEVELOPMENT.md#try-sample-logs) · [Find a first contribution](up_next.md#first-contributions) · [Report a bug](https://github.com/TriPSs/Barktail/issues/new/choose)

![Barktail showing pinned worktrees in the sidebar, two live log panes, and an expanded Cloud Logging entry.](.github/screenshots/barktail.jpg)

https://github.com/user-attachments/assets/98f56eb6-d3fb-4e49-9eb7-3df471d9a5c7

## Run from source on macOS

Install Git, Node.js 24, pnpm 12.15.0, rustup, and the Xcode command line tools (`xcode-select --install`).

```sh
git clone https://github.com/TriPSs/Barktail.git
cd Barktail
pnpm install --frozen-lockfile
pnpm tauri dev
```

To update, quit Barktail, run `git pull --tags`, and rerun `pnpm install --frozen-lockfile` and `pnpm tauri dev`.

## Build the production macOS app

After installing the dependencies above, build and open the app from the repository root.

```sh
pnpm tauri build --bundles app -- --locked
open src-tauri/target/release/bundle/macos/Barktail.app
```

## Watch logs

1. Click **Add repository…** to choose a local checkout. To [browse a remote device](docs/usage.md#open-a-repository-over-ssh), use **Add via SSH…** on the empty screen or select **Remote via SSH** from the sidebar button’s arrow menu.
2. Select a worktree in the sidebar. Barktail follows the `*.log` files in that checkout’s `tmp/logs` directory by default.
3. Use a worktree’s **…** menu to rename or pin it, open it in a split pane, or override its log directory. Use **Log directories…** in the project menu to set the repository default.

Barktail shows the source file on each row by default and preserves ANSI colors. Search and filter files, toggle wrapping, open links, copy a line, or expand a structured Cloud Logging entry to inspect its fields and copy the original JSON.

## Contributing

Help us reproduce a bug, document a shortcut, or test where a dragged pane lands. You can work on the docs, website, and TypeScript tests without a Mac. The [contributing guide](CONTRIBUTING.md) explains how to get started and which checks to run.

## Documentation

- [Usage guide](docs/usage.md) for log directory settings, file filters, and structured entries
- [Development](DEVELOPMENT.md) for macOS setup, builds, and architecture
- [Roadmap](docs/roadmap.md) for the project’s motivation and future ideas
- [Release notes](https://github.com/TriPSs/Barktail/releases)
- [Report a security vulnerability privately](SECURITY.md)

## License

Barktail is available under the [MIT License](LICENSE). The website’s Geist font has its own [SIL Open Font License](website/public/fonts/geist-license.txt).
