# Barktail

Barktail is a macOS desktop log viewer for Git worktrees. Run commands from the repository root.

## Index

- [Local development](#local-development)
- [Where to make changes](#where-to-make-changes)
- [Behavior to preserve](#behavior-to-preserve)
- [Sidebar rows](#sidebar-rows)
- [Log panes](#log-panes)
- [Structured log summaries](#structured-log-summaries)
- [Style and tests](#style-and-tests)

## Local development

Use Git, Node.js 24, pnpm 12.15.0, rustup, and the Xcode command line tools. Rustup reads the toolchain pin from `rust-toolchain.toml`.

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

`pnpm dev` starts only Vite. Use `pnpm tauri dev` to exercise native commands, directory pickers, and live log streams.

## Where to make changes

- `src/barktail-app.tsx` composes the React UI. Keep feature code in `src/features/{projects,sidebar,settings,logs}/`. Reuse the Tailwind and Base UI components in `src/components/ui/`. The `@/` alias resolves to `src/`.
- `src-tauri/src/main.rs` registers the handlers in `commands.rs`. Keep reader lifetimes in `readers.rs`, Git discovery in `repository.rs`, persistence in `settings.rs` and its submodules, file tracking in `tail.rs`, and structured log parsing in `cloud_logging.rs`.
- When changing a Tauri command or channel, update the Rust handler, Serde field names, and corresponding `invoke` or `Channel` calls together. Register new commands in `tauri::generate_handler!`. Include new shared types in `src-tauri/src/bindings.rs` and run `pnpm bindings` to refresh `src/lib/bindings.ts`.

## Behavior to preserve

- Identify projects by the canonical Git common directory. Resolve relative log directories against each worktree root. A worktree override takes precedence over the repository default.
- Keep readers independent per pane. In `use-log-streams.ts`, handle batches that arrive before `start_tail` resolves and ignore updates from replaced readers. Keep history bounded and rows virtualized.
- Follow log rotation and truncation, skip symlinks, and preserve the original JSON for copying structured entries. Clearing a pane only clears its in-memory history.

## Sidebar rows

- Use [SidebarRow](src/features/sidebar/sidebar-row.tsx) and the shared `sidebar-row-list` layout for selectable sidebar items. Keep the 32-pixel row height, 1-pixel gap, and shared icon and label alignment across Git worktrees, Cloud projects, and saved views. Keep saved views indented under their project with the same gap to the first view.
- Use the shared [sidebar row actions](src/features/sidebar/sidebar-row-actions.tsx) for worktrees, Cloud projects, and saved Cloud views. Give the selection control the full row width and place its ellipsis at the trailing edge inside the row highlight. Keep row geometry steady on hover. On desktop, reveal the ellipsis on hover or keyboard focus and keep it visible while the menu is open.
- Keep cached SSH worktrees listed and disabled while their connection is unavailable. Keep Cloud projects, saved views, and cached logs accessible when sign-in expires. Put the Cloud connection color and tooltip on the cloud icon itself. Use green for online and red for unavailable.

## Log panes

- Open worktrees, Cloud projects, and saved Cloud views in the same split layout. Use the shared pane header and log controls for file names, follow, wrapping, and clearing. Keep each pane's stream running when another pane is added or moved.
- Display logs oldest to newest. Stream Cloud logs when live tail is available, fall back to polling, and show cached history when offline.
- Put the Cloud time range immediately to the left of the log controls. Offer the last 24 hours, 7 days, 14 days, and 30 days. Load older pages within the selected range.
- Reveal **Load older logs** at the top and **Refresh logs** at the bottom of Cloud output. Keep both actions in the scrolling list. Merge refresh results into the displayed history, keeping earlier context and its paging cursor within the pane’s history limits. Show the refresh spinner during the request and hide its row when it finishes. Skip history pages already visible in the cache and bring new entries into view after a click when the user stays at the top.
- Save persistent toolbar preferences on the log source. Worktrees use their log directory settings. Each named Cloud view and each Cloud project's unfiltered log have their own range, filenames, follow, wrapping, and timeline preferences, shared by panes showing that source. Save trace grouping on the named view.
- Expose configurable log toolbar options in Settings unless explicitly requested otherwise. Include **Cloud log time range** in Terminal defaults. Configure a saved Cloud view’s time range, timeline, and trace grouping from its log pane toolbar.
- Use Terminal defaults for new worktree and Cloud panes when the source has no saved preference for a control. Preserve open pane settings when the defaults change.
- Put the timeline toggle in the shared log controls and render the timeline above the scrolling output.
- Plot loaded file entries for worktrees. For Cloud panes, request timestamps across the selected range using the saved filter and label estimates. On opening the chart, highlight the interval already in view and preserve the log contents, scroll position, and reader. Only switch the logs to a time interval when the user clicks its bar. If that interval leaves room in the pane, prepend earlier matching logs within the selected time range and keep the clicked bar highlighted.

## Structured log summaries

- Save selected summary fields separately for each Cloud project’s unfiltered view and each named log view. Keep worktree summary fields per pane. Put field values in badges immediately after the log level, show the field path on hover, and let users remove a field from its badge’s context menu.
- For HTTP summaries, use timestamp, level, selected field badges, colored method badge, status code, user agent, and URL in that order. When an HTTP entry includes a payload message, put the message before the URL and show the URL in muted text. Keep the full JSON available for inspection and copying.
- Cap the user-agent preview at 39 characters and show the full value in a tooltip when shortened.

## Style and tests

Use kebab-case frontend filenames, PascalCase components, and named interfaces for component props. Use two spaces, single quotes including JSX, and no optional semicolons. ESLint enforces import order and one JSX prop per line.

Add Vitest cases in a nearby `__tests__/*.test.ts` file. Put Rust tests in the relevant module’s `tests.rs` under `#[cfg(test)] mod tests;`. Use temporary directories for Git, log, and settings fixtures.

Run the relevant checks from [CI](.github/workflows/pull-requests.yml).

```sh
# Frontend
pnpm lint
pnpm build
pnpm test

# Rust
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml

# Node scripts
node --test scripts/*.test.mjs
```

For changes spanning React and Rust, run both sets of checks and the relevant [macOS smoke checks](DEVELOPMENT.md#smoke-checks). Update [the usage guide](docs/usage.md) when user-facing behavior changes.
