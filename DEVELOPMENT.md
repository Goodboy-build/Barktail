# Developing Barktail

## Run on macOS

Install Git, Node.js 24, pnpm 12.15.0, rustup, and the Xcode command line tools (`xcode-select --install`). Rustup selects the Rust version pinned in [rust-toolchain.toml](rust-toolchain.toml). [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

pnpm checks that each locked dependency was published at least three days ago. Rustup also installs the build targets listed in `rust-toolchain.toml`. The first desktop build compiles the SSH agent for each supported device.

## Try sample logs

In Barktail, choose **Add repository…** and select your Barktail checkout. With the default log directory set to `tmp/logs`, run these commands from that checkout in a second terminal. Git ignores the sample files here.

```sh
mkdir -p tmp/logs/services
printf '\033[32mINFO\033[0m Checkout started\n' >> tmp/logs/web.log
printf '%s\n' '{"severity":"WARNING","message":"Payment retry","attempt":2}' >> tmp/logs/services/api.log
```

Look for a green **INFO** and a **Payment retry** row. Expand the retry and check that `attempt` is `2`. Open the worktree’s **…** menu and choose **Add right**. Filter one pane to `api.log` and leave the other unfiltered. Run the commands again. Both panes should receive the retry and only the unfiltered pane should show **Checkout started**.

If you see no lines, check **Worktree paths** in the pane toolbar and compare the log directory with `pwd -P` followed by `/tmp/logs`. See [log directory overrides](docs/usage/worktrees.md#configure-log-directories) if they differ.

### Try a burst of logs

With the pane already watching `tmp/logs`, run `pnpm logs:generate`. It writes 100,000 numbered JSON entries to a fresh `tmp/logs/burst-*/requests.log`. Pass a smaller count with `pnpm logs:generate 5000`. Filter one pane to the new filename, leave another pane on a different worktree, and check that both respond to controls while the burst arrives. With **Follow latest** on, the last message should show the requested count.

To measure the Rust reader and JSON parser without the webview or channel, run the manual benchmark. It checks the number of records and prints elapsed time and throughput. Compare runs on the same machine.

```sh
cargo test --release --locked --manifest-path src-tauri/Cargo.toml benchmark_log_burst -- --ignored --nocapture
```

## Build the macOS app

From the Barktail repository root, build the release app bundle.

```sh
pnpm tauri build --bundles app -- --locked
```

The bundle is written to `src-tauri/target/release/bundle/macos/Barktail.app`. Local builds use ad hoc signing by default. For local network testing, launch this bundle from Finder and use a device on your LAN. [macOS tracks network access by code signature](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) and exempts tools started from Terminal. Rebuilding an ad hoc signed app can require a new grant.

Build a local installer for Apple Silicon and Intel with ad hoc signing.

```sh
pnpm tauri build --ci --target universal-apple-darwin --bundles dmg -- --locked
```

The DMG is written to `src-tauri/target/universal-apple-darwin/release/bundle/dmg/` and uses the version from `src-tauri/tauri.conf.json`.

Ad hoc signing requires no Apple Developer account, certificates, or signing secrets. [Tauri ad hoc signing](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing)

## CI and releases

Pull requests and pushes to `main` run ESLint, the desktop frontend and website builds, frontend tests, Rust formatting and lint checks, Rust tests, and release script tests on `ubuntu-latest`. A separate job compiles the Tauri release binary on `macos-latest`. See the [local checks by area](CONTRIBUTING.md#check-your-work) and the [tests workflow](.github/workflows/pull-requests.yml).

Start a release from **Actions → Release → Run workflow** and select `main`. Complete any approval required by the `production` environment to start the publishing job. [Release workflow](.github/workflows/release.yml) · [Run a workflow manually](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

The `production` environment requires no secrets. GitHub Actions supplies `GITHUB_TOKEN` automatically, and the publishing job grants it `contents: write` to create the tag and release. [GitHub token](https://docs.github.com/en/actions/concepts/security/github_token)

- The first release uses the version in `src-tauri/tauri.conf.json`. Subsequent releases use the highest stable tag on `main` and the Conventional Commits since that tag. Breaking changes bump the major version, `feat:` bumps minor, and `fix:`, `perf:`, and `revert:` bump patch. A run skips publishing when there are no qualifying commits. Use a Conventional Commit title when squash merging. [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
- Run `node scripts/plan-release.mjs` to preview the tag and release notes from the current checkout. It prints `null` when the commit history has no changes that qualify for a release.
- The workflow publishes the generated changelog to GitHub Releases and creates a single `vX.Y.Z` tag for the selected `main` commit.
- Barktail checks for updates at launch or when you choose **Barktail → Check for Updates…**. The update dialog appears when GitHub published the latest stable release after the running app was built. It shows both times in UTC and appears once per release version across launches. **View Release** opens the release page. A manual check for an already announced update opens that page directly. [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)

## Architecture

Barktail uses Tauri 2, Rust, React, TypeScript, and Vite.

- Tauri hosts the UI in the macOS webview and opens native directory pickers. [Tauri dialog plugin](https://v2.tauri.app/plugin/dialog/)
- Rust discovers checkouts with `git worktree list --porcelain -z` and uses the canonical Git common directory to identify a project. Startup and activity refreshes share four Git workers. The settings store handles persistence, with separate modules for pane layouts, viewer preferences, and Cloud projects. [Tauri commands](https://v2.tauri.app/develop/calling-rust/)
- The desktop app and [barktail-agent](src-tauri/crates/barktail-agent/src/main.rs) share [barktail-reader](src-tauri/crates/barktail-reader/src/lib.rs) for Git discovery, worktree activity and log file tracking. The desktop parses Cloud Logging entries from the original lines for both local and SSH projects.
- For SSH projects, `remote.rs` prefixes each absolute path with `ssh://` and the SSH destination before it enters the workspace. The path is literal. The system SSH client runs one agent per request or live stream. The app sends a [JSON request](src-tauri/crates/barktail-reader/src/protocol.rs) over standard input. For live streams, subsequent lines update the file selection with a JSON array of relative paths or `null` to follow all files. The agent replies with newline-delimited JSON and sends heartbeats when a log stream is idle. Closing the stream’s input stops its reader.
- Each pane has a reader in `readers.rs`. The tailer keeps a cursor for each log. All readers in a process share a budget for retaining open handles so they can drain rotated files while leaving room for Git, SSH and settings. Other logs reopen on change after the reader checks the path and file identity again. The frontend queues reader changes per pane. Only the affected log panel subscribes to its stream of lines. [Tauri channels](https://v2.tauri.app/develop/calling-frontend/#channels)
- React handles ANSI styling and viewer controls. The controls use Tailwind CSS and shadcn/ui with Base UI primitives. TanStack Virtual renders the visible rows from a bounded history. [TanStack Virtual](https://tanstack.com/virtual/latest/docs/introduction)

### Build and test the SSH agent

The [desktop build script](src-tauri/build.rs) embeds optimized builds of the agent in the app. A macOS build includes ARM64 and x86-64 targets for macOS and Linux. The Linux binaries link statically with musl using the Rust toolchain’s linker. Linux CI builds both Linux agents. No release download is needed when connecting.

For a quick check without Tauri, run the shared crate and standalone agent tests. The desktop suite also exercises deployment using isolated temporary home directories.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml -p barktail-reader -p barktail-agent
```

### Update shared types

The Rust structs and enums define the payloads shared by Tauri and React. Follow the test-only `ts_rs::TS` derives on existing types and add new declarations to [bindings.rs](src-tauri/src/bindings.rs). In `barktail-reader`, gate those derives on the `bindings` feature enabled by the desktop tests. Run `pnpm bindings` after changing a payload and include the generated [bindings.ts](src/lib/bindings.ts) in the same change. The Rust test suite checks for drift. Command names and argument objects still need to match their `invoke` calls.

## Frontend conventions

- Keep project, sidebar, log, and log settings code in their respective folders under `src/features/`. Shared UI lives in `src/components/`.
- Name frontend files in `src/` with kebab-case, such as `worktree-sidebar.tsx`. Keep React component names in PascalCase.
- Use single quotes in JavaScript, TypeScript, and JSX. Omit optional semicolons.
- Run `pnpm lint` to check frontend code, including TypeScript and React Hooks rules. Run `pnpm lint:fix` to apply automatic fixes.
- Run `pnpm test` for frontend tests. Put tests in a `__tests__` directory alongside the code they cover.

## Smoke checks

- Move and resize the window, close it with the red button, and reopen Barktail. Confirm that it restores both size and position. Move it without resizing and repeat with **Cmd+Q**. Quit while in full screen and confirm that Barktail restores the last regular size and position. If you have a second display, quit there and disconnect it before reopening. Check that the window stays on screen.
- Add a repository through its main checkout and a linked worktree. Confirm that both point to the same project in the sidebar.
- Hover over a long sidebar list and then a log pane. Check that the scrollbars fade in and out without moving the content. Drag the sidebar thumb and confirm the project names keep the same width. With **Reduce Motion** enabled, check that the scrollbars appear and disappear immediately.
- Set one default log directory and confirm that each checkout reads its own files. Override and reset the path for one worktree.
- Append lines to multiple files and verify their source names and ANSI colors. Rotate or truncate a file and confirm that new lines still arrive.
- In a split, click the message of a structured entry in the dimmed pane. Only the active pane should change. Click again to expand it, switch panes and click the same message to return. The entry should stay open. Check that the chevron still toggles it on the first click in a dimmed pane.
- Search and filter files while logs arrive. Toggle wrapping and follow mode, then expand a structured entry and copy its JSON. Leave the entry expanded, click **Follow latest** after scrolling up, and check that new lines stay visible as the entry scrolls out of view. Shrink the pane and confirm the newest line stays visible.
- Scroll up a few lines and check that **Follow latest** turns off. Scroll to the bottom to resume, then repeat and click **Follow latest** while lines arrive. Check that the view scrolls smoothly to the end, that scrolling up interrupts it, and that **Reduce Motion** skips the animation. Confirm that switching follow off manually keeps it off when scrolling back down.
- Select a file with more than 3,000 numbered lines. Scroll up and confirm the same row stays in place as older pages arrive. Append a burst of lines, then scroll down through the new rows and back up without a jump at the live boundary. Check the sequence across pages and confirm hidden files stay out of history. Repeat after re-enabling a file that received more than 100 lines while hidden.
- [Add a checkout over SSH](docs/usage/ssh.md#open-a-repository-over-ssh), switch to a linked worktree, and check its logs alongside a local checkout. Try an absolute remote log override, reopen the app, and verify that the host and selected worktree are restored. Disconnect the device and switch back to Barktail. Check the error in the status dot’s tooltip. Verify that waiting and refocusing leave it offline, then bring the device back and choose **Reconnect**. Check that the local pane kept streaming.
- Open [two Cloud projects with different CLI accounts](docs/usage/google-cloud.md#use-different-accounts-side-by-side) in a split. Open a saved view and its timeline. Try an account without access and confirm the existing stream stays connected. Switch to another authorized account and check that only the edited project reloads. Reopen offline and verify that the view shows only the selected account’s cached entries.
