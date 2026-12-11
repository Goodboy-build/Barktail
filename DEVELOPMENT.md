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

## Frontend conventions

- Keep project, log, and log settings code in their respective folders under `src/features/`. Shared UI lives in `src/components/`.
- Name frontend files in `src/` with kebab-case, such as `worktree-sidebar.tsx`. Keep React component names in PascalCase.
- Use single quotes in JavaScript, TypeScript, and JSX. Omit optional semicolons.
- Run `pnpm lint` to check frontend code, including TypeScript and React Hooks rules. Run `pnpm lint:fix` to apply automatic fixes.
