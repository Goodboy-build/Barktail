# Up next

## Icon-only folder picker

In **Log directories**, replace the **Browse…** button text with the folder icon. Keep the native directory picker and give the button an accessible name such as **Browse for a log directory**.

## Show all worktrees in Log directories

Show every worktree in the project’s **Log directories** dialog. Each row should show its branch or detached state, path, and whether it inherits the repository default or has an override.

Cap the list at three and a half visible rows. When there are more worktrees, let the list scroll independently so the repository default and save controls stay visible. Apply each override to its own worktree when the user saves.

## Animated boot screen

Show a Barktail boot screen while the app restores saved projects and opens the last used worktree. Animate the dog chasing its tail in a short loop. Use a static dog illustration for reduced motion.

Transition to the workspace as soon as it is ready, including the empty state or any startup error.

## Separate Rust test files

Move the inline tests for repository discovery, settings, log tailing, and Cloud Logging into dedicated test files. Keep them in test-only modules where they need access to private helpers, and preserve the existing `cargo test` coverage.
