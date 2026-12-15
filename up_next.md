# Ways to help with Barktail

## First contributions

Pick one task and check the [issues](https://github.com/TriPSs/Barktail/issues) and [pull requests](https://github.com/TriPSs/Barktail/pulls) to see if someone has started it. See [Contributing](CONTRIBUTING.md) for setup and checks.

### Document two pane shortcuts

In the [usage guide](docs/usage.md), explain how **⌘K** clears only the active pane’s history and how double-clicking a divider resets the split to 50%. Check the behavior in [the log panel](src/features/logs/worktree-log-panel.tsx) and [the divider](src/features/logs/split-log-panes.tsx). A reader should be able to try both actions with the [sample logs](DEVELOPMENT.md#try-sample-logs).

### Test where a dragged pane lands

Add Vitest cases for [`paneDropZone`](src/features/logs/pane-layout.ts) in [the pane layout tests](src/features/logs/__tests__/pane-layout.test.ts). Give the pane a nonzero origin and different width and height. Check the center, each edge and the exact 25% boundary. Run `pnpm test pane-layout`. No desktop app is needed.

### Test how Cloud Logging picks a message

Add a Rust test in [`cloud_logging/tests.rs`](src-tauri/src/cloud_logging/tests.rs) for a record with `"severity":"INFO"`, a blank `textPayload`, and different messages in `jsonPayload.message` and `message`. Check that both `summarize` and `inspect` choose the nested message. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml cloud_logging`.

## Larger changes

### Show all worktrees in Log directories

Show every worktree in the project’s **Log directories** dialog. Each row should show its branch or detached state, path, and whether it inherits the repository default or has an override.

Cap the list at three and a half visible rows. When there are more worktrees, let the list scroll independently so the repository default and save controls stay visible. Apply each override to its own worktree when the user saves.

### Animate the dog chasing its tail

The [loading screen](src/features/projects/workspace-loading-screen.tsx) currently shows a dog wagging its tail. Explore a short loop of the dog chasing its tail. Keep the illustration static for reduced motion.

Transition to the workspace as soon as it is ready, including the empty state or any startup error.
