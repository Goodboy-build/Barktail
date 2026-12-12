# Developing Barktail

## Run on macOS

Install Git, Node.js LTS, pnpm, rustup, and the Xcode command line tools. Rustup selects the Rust version pinned by the project. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

To send a test line using the initial default, run this from the checkout root.

```sh
mkdir -p tmp/logs
printf 'INFO Barktail is receiving logs\n' >> tmp/logs/api.log
```

## Build the macOS app

From the Barktail repository root, build the release app bundle.

```sh
pnpm tauri build --bundles app
```

The bundle is written to `src-tauri/target/release/bundle/macos/Barktail.app`.

## Architecture

Barktail uses Tauri 2, Rust, React, TypeScript, and Vite.

- Tauri hosts the UI in the macOS webview and opens native directory pickers. [Tauri dialog plugin](https://v2.tauri.app/plugin/dialog/)
- Rust discovers checkouts with `git worktree list --porcelain -z` and uses the canonical Git common directory to identify a project. It stores repository defaults and worktree overrides in a local JSON file. [Tauri commands](https://v2.tauri.app/develop/calling-rust/)
- The log reader tracks each file’s identity and byte offset. It discovers new files, handles rotation and truncation, parses Cloud Logging entries, and sends batches to the viewer. Switching worktrees ends the previous subscription. [Tauri channels](https://v2.tauri.app/develop/calling-frontend/#channels)
- React handles ANSI styling and viewer controls. The controls use Tailwind CSS and shadcn/ui with Base UI primitives. TanStack Virtual renders the visible rows from a bounded history. [TanStack Virtual](https://tanstack.com/virtual/latest/docs/introduction)

## Frontend conventions

- Keep project, log, and log settings code in their respective folders under `src/features/`. Shared UI lives in `src/components/`.
- Name frontend files in `src/` with kebab-case, such as `worktree-sidebar.tsx`. Keep React component names in PascalCase.
- Use single quotes in JavaScript, TypeScript, and JSX. Omit optional semicolons.
- Run `pnpm lint` to check frontend code, including TypeScript and React Hooks rules. Run `pnpm lint:fix` to apply automatic fixes.

## Smoke checks

- Add a repository through its main checkout and a linked worktree. Confirm that both point to the same project in the sidebar.
- Set one default log directory and confirm that each checkout reads its own files. Override and reset the path for one worktree.
- Append lines to multiple files and verify their source names and ANSI colors. Rotate or truncate a file and confirm that new lines still arrive.
- Search and filter files while logs arrive. Toggle wrapping and follow mode, then expand a structured entry and copy its JSON.
