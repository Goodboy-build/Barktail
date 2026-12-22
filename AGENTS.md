# Barktail

Barktail is a macOS desktop log viewer for local and SSH Git worktrees and Google Cloud Logging projects. Run commands from the repository root.

## Index

- [Local development](#local-development)
- [Where to make changes](#where-to-make-changes)
- [Behavior to preserve](#behavior-to-preserve)
- [Sidebar rows](#sidebar-rows)
- [Log panes](#log-panes)
- [Structured log summaries](#structured-log-summaries)
- [Log performance](#log-performance)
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
- `src-tauri/src/main.rs` registers the desktop handlers in `commands.rs`. Keep reader lifetimes in `readers.rs`, persistence in `settings.rs` and its submodules, and structured entry parsing and Cloud Logging integration in `cloud_logging.rs` and its submodules.
- The desktop app and SSH agent share Git discovery and file tracking in `src-tauri/crates/barktail-reader/src/repository.rs` and `src-tauri/crates/barktail-reader/src/tail.rs`.
- When changing a Tauri command or channel, update the Rust handler, Serde field names, and corresponding `invoke` or `Channel` calls together. Register new commands in `tauri::generate_handler!`. Include new shared types in `src-tauri/src/bindings.rs` and run `pnpm bindings` to refresh `src/lib/bindings.ts`.

## Behavior to preserve

- Identify projects by the canonical Git common directory. Resolve relative log directories against each worktree root. A worktree override takes precedence over the repository default.
- Keep readers independent per pane. In `use-log-streams.ts`, handle batches that arrive before `start_tail` resolves and ignore updates from replaced readers.
- Follow log rotation and truncation, skip symlinks, and preserve the original JSON for copying structured entries. Clearing a pane only clears its in-memory history.

## Sidebar rows

- Use [SidebarRow](src/features/sidebar/sidebar-row.tsx) and the shared `sidebar-row-list` layout for selectable sidebar items. Keep the 32-pixel row height, 1-pixel gap, and shared icon and label alignment across Git worktrees, Cloud projects, and saved views. Keep saved views indented under their project with the same gap to the first view.
- Use the shared [sidebar row actions](src/features/sidebar/sidebar-row-actions.tsx) for worktrees, Cloud projects, and saved Cloud views. Give the selection control the full row width and place its ellipsis at the trailing edge inside the row highlight. Keep row geometry steady on hover. On desktop, reveal the ellipsis on hover or keyboard focus and keep it visible while the menu is open.
- Keep cached SSH worktrees listed and disabled while their connection is unavailable. Keep Cloud projects, saved views, and cached logs accessible when sign-in expires. Put the Cloud connection color and tooltip on the cloud icon itself. Use green for online and red for unavailable.

## Log panes

- Open worktrees, Cloud projects, and saved Cloud views in the same split layout. Use the shared pane header and log controls for file names, follow, wrapping, and clearing. Keep each pane's stream running when another pane is added or moved.
- Display logs oldest to newest. Stream Cloud logs when live tail is available, fall back to polling, and show cached history when offline.
- Put the Cloud time range immediately to the left of the log controls. Offer the last 24 hours, 7 days, 14 days, and 30 days.
- Keep Cloud paging actions in the scrolling list. Reveal **Load older logs** at the top when earlier pages are available. At the bottom, reveal **Load newer logs** while later pages remain and **Refresh logs** at the newest page. Let continued scrolling toward either edge trigger its action. Page within the selected time range and continue past pages already visible from the cache. Bring prepended rows into view when the user clicks **Load older logs** and stays at the top.
- Merge refreshed logs into the displayed history, keeping earlier context and its paging cursor within the pane’s history limits. Show the refresh spinner during the request and hide its row when it finishes.
- Save persistent toolbar preferences on the log source. Worktrees use their log directory settings. Each named Cloud view and each Cloud project's unfiltered log have their own range, filenames, follow, wrapping, and timeline preferences, shared by panes showing that source. Save trace grouping on the named view.
- Expose configurable log toolbar defaults in Settings unless explicitly requested otherwise. Include **Cloud log time range** in Terminal defaults.
- Configure a saved Cloud view’s time range, timeline, and trace grouping from its pane toolbar. Keep **Add log view** and **Edit log view** focused on the name and Cloud Logging filter.
- Use Terminal defaults for new worktree and Cloud panes when the source has no saved preference for a control. Preserve open pane settings when the defaults change.
- Put the timeline toggle in the shared log controls and render the timeline above the scrolling output.
- Plot loaded file entries for worktrees. For Cloud panes, request timestamps across the selected range using the saved filter and label estimates. Opening the chart highlights the interval in view and preserves the log contents, scroll position, and reader. Until a bar is selected, the highlight follows the logs in view as the user scrolls.
- Clicking a Cloud timeline bar switches the pane to that interval. If its logs leave room in the pane, prepend earlier matching logs. Let users scroll to earlier and later pages and keep the selected bar highlighted while browsing.

## Structured log summaries

- Save selected summary fields separately for each Cloud project’s unfiltered view and each named log view. Keep worktree summary fields per pane. Put field values in badges immediately after the log level and show the field path on hover. Use the badge’s context menu to expose **Copy value** for the full value, value filtering, and field removal.
- For individual HTTP entries, show the timestamp, level, selected field badges, any trace badge, colored method badge, status code, user agent, optional payload message, and URL in that order. Use muted text for the URL when a payload message is present. Keep the full JSON available for inspection and copying.
- Cap the user-agent preview at 39 characters and show the full value in a tooltip when shortened.

## Log performance

- Keep reader batches and in-memory history bounded. Scope log entry subscriptions to their pane and virtualize log rows and long file lists. Use stable row keys to anchor history paging.
- Reuse prepared search text while the entry and displayed fields are unchanged. Reuse timeline buckets when only the highlight moves. Batch Cloud cache size checks for small entries when the cache has headroom, keeping writes bounded for large entries and nearly full caches.
- For changes to log hot paths, measure before and after with the same representative input on the same machine. Record the input size and a metric for the affected path, such as lines per second, search latency, or Cloud request count. Use a split-pane burst to check the webview and the Rust benchmark to isolate reading and parsing. [Sample burst and reader benchmark](DEVELOPMENT.md#try-a-burst-of-logs)
- Use the existing tests to verify bounded history, incremental search, and Cloud paging. [Worktree history](src/features/logs/__tests__/log-history.test.ts), [row search](src/features/logs/__tests__/log-row-search.test.ts), [Cloud paging](src/features/projects/__tests__/cloud-projects.test.ts)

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
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace

# Node scripts
node --test scripts/*.test.mjs
```

For website changes, run `pnpm lint` and `pnpm build:website`.

For changes spanning React and Rust, run both sets of checks and the relevant [macOS smoke checks](DEVELOPMENT.md#smoke-checks). Update [the usage guide](docs/usage.md) when user-facing behavior changes.
