# Contributing to Barktail

If you’re new here, pick a [first contribution](up_next.md#first-contributions). Each one has a starting file and a way to check your work. A small documentation fix or a test for a single edge case is welcome as a pull request on its own.

## Help without writing code

- **Try the [sample logs](DEVELOPMENT.md#try-sample-logs)** on macOS. If a step is confusing, tell us where you got stuck and what you expected to see.
- **Reproduce a bug.** Search [existing issues](https://github.com/TriPSs/Barktail/issues) and add a smaller example or a result from another macOS version. If you found something new, [open an issue](https://github.com/TriPSs/Barktail/issues/new/choose).
- **Describe a workflow.** Which worktrees and services are you watching? What do you have to leave Barktail to do? A concrete example helps shape the [roadmap](docs/roadmap.md).

Use made-up logs and paths. Check screenshots for tokens, customer data, repository names, and usernames. [Report security vulnerabilities privately](SECURITY.md).

## Make a change

Check [open pull requests](https://github.com/TriPSs/Barktail/pulls) for overlapping work. For a larger feature, discuss the idea in an issue first. If you’re picking up an existing issue, a short comment lets others know.

Fork Barktail, clone your fork, and create a branch from `main`. Run commands from the repository root.

**Docs** can be edited directly on GitHub. Preview the Markdown and follow any links you changed.

**TypeScript tests and the [website](website/README.md)** need Node.js 24 and pnpm 12.15.0. You can run them without Rust, Xcode, or a Mac.

```sh
pnpm install --frozen-lockfile
pnpm test
```

**To run the desktop app**, follow the [macOS setup](DEVELOPMENT.md#run-on-macos). Use `pnpm tauri dev` for the native app. `pnpm dev` starts only the Vite server.

Start in [`src/features/`](src/features) for the UI, [`src-tauri/src/`](src-tauri/src) for desktop commands and settings, or [`src-tauri/crates/`](src-tauri/crates) for Git discovery, log readers and the SSH agent. The [architecture overview](DEVELOPMENT.md#architecture) explains how they fit together.

## Check your work

Run the checks for the parts you changed. The [CI workflow](.github/workflows/pull-requests.yml) runs the full set.

| Area | Local checks |
| --- | --- |
| React and TypeScript | `pnpm lint`, `pnpm build`, `pnpm test` |
| Website | `pnpm lint`, `pnpm build:website`, preview with `pnpm dev:website` |
| Node scripts | `node --test scripts/*.test.mjs` |
| Rust | Install rustup and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/), then run the three commands below. On Ubuntu, see the [packages installed by CI](.github/workflows/pull-requests.yml). |

```sh
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
```

Keep Vitest cases in a nearby `__tests__/*.test.ts` file and Rust tests in the relevant module’s `tests.rs`. Use temporary directories for Git, log, and settings fixtures. For changes that cross the Tauri boundary, [refresh the shared types](DEVELOPMENT.md#update-shared-types) with `pnpm bindings`, check both sides and try the relevant [macOS smoke checks](DEVELOPMENT.md#smoke-checks).

## Open a pull request

Keep the change focused and explain how someone else can verify it. Mention any checks you couldn’t run so a reviewer can help. Update the [usage guide](docs/usage.md) for user-facing changes.

Use a descriptive title such as `fix: Keep the selected pane active after a swap` or `docs: Explain how to filter nested logs`. Barktail uses [Conventional Commits for release notes](DEVELOPMENT.md#ci-and-releases).
