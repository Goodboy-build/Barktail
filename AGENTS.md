# Barktail

Barktail is a macOS desktop log viewer for Git worktrees. Run commands from the repository root.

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

# Release scripts
node --test scripts/*.test.mjs
```

For changes spanning React and Rust, run both sets of checks and the relevant [macOS smoke checks](DEVELOPMENT.md#smoke-checks). Update [the usage guide](docs/usage.md) when user-facing behavior changes.
