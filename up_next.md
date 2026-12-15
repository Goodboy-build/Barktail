# Ways to help with Barktail

## First contributions

Pick one task and check the [issues](https://github.com/TriPSs/Barktail/issues) and [pull requests](https://github.com/TriPSs/Barktail/pulls) to see if someone has started it. See [Contributing](CONTRIBUTING.md) for setup and checks.

### Document two pane shortcuts

In the [usage guide](docs/usage.md), explain how **⌘K** clears only the active pane’s history and how double-clicking a divider resets the split to 50%. Check the behavior in [the log panel](src/features/logs/worktree-log-panel.tsx) and [the divider](src/features/logs/split-log-panes.tsx). A reader should be able to try both actions with the [sample logs](DEVELOPMENT.md#try-sample-logs).

### Test closing a nested pane

Add a Vitest case for [`removePane`](src/features/logs/pane-layout.ts) in `src/features/logs/__tests__/pane-layout.test.ts`. Put A on the left and stack B above C on the right. Close B and check that C takes its place, A stays on the left, and the outer divider keeps its previous percentage. Run `pnpm test pane-layout`. No desktop app is needed.

### Test how Cloud Logging picks a message

Add a Rust test in [`cloud_logging.rs`](src-tauri/src/cloud_logging.rs) for a record with `"severity":"INFO"`, a blank `textPayload`, and different messages in `jsonPayload.message` and `message`. Check that both `summarize` and `inspect` choose the nested message. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml cloud_logging`.

## Larger changes

### Test a worktree switch while logs are arriving

Exercise [`useLogStreams`](src/features/logs/use-log-streams.ts) with two panes and a simulated Tauri channel. Deliver a batch before `start_tail` resolves and verify it appears once. Switch one pane to a different worktree, then deliver a late batch from its old reader. That batch should be ignored while the other pane keeps receiving lines. Control the order of events in the test so it works without sleeps or real log files.

### Show all worktrees in Log directories

Show every worktree in the project’s **Log directories** dialog. Each row should show its branch or detached state, path, and whether it inherits the repository default or has an override.

Cap the list at three and a half visible rows. When there are more worktrees, let the list scroll independently so the repository default and save controls stay visible. Apply each override to its own worktree when the user saves.

### Animate the dog chasing its tail

The [loading screen](src/features/projects/workspace-loading-screen.tsx) currently shows a dog wagging its tail. Explore a short loop of the dog chasing its tail. Keep the illustration static for reduced motion.

Transition to the workspace as soon as it is ready, including the empty state or any startup error.

### Separate Rust test files

Move the inline tests for repository discovery, settings, log tailing, and Cloud Logging into dedicated test files. Keep them in test-only modules where they need access to private helpers, and preserve the existing `cargo test` coverage.
