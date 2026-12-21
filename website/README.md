# Barktail website

Run these commands from the repository root with Node.js 24 and pnpm 12.15.0.

```sh
pnpm install --frozen-lockfile
pnpm dev:website
```

Vite prints the local URL. Run `pnpm build:website` to produce the static site in `website/dist/`. Serve that directory with `pnpm exec vite preview website` or publish its contents to a static host. Asset paths are relative, so the build also works under a subdirectory.

[Vercel](../vercel.json) builds from the repository root and publishes `website/dist/`. The root `dist/` directory belongs to the desktop app.

The page uses HTML, Tailwind CSS, and a small script for the demo dialog and copying the setup commands. Check the demo, the full-size screenshot, and the setup instructions after updating the app.

- The screenshot and video in `public/` link to the captures in `.github/`, and the dog logo links to the app’s SVG in `src-tauri/icons/`. Build from a checkout that preserves symlinks. Vite copies these files into the output.
- When replacing the demo MP4, use the same export for the GitHub video attachment in the root README so it plays inline.
- The hero illustration in `assets/night-watch.webp` is based on the [Barktail banner](../.github/banner/barktail.png). The animated branches are inline SVG.
- The Latin variable font comes from `@fontsource-variable/geist` 5.3.1. Its [SIL Open Font License](public/fonts/geist-license.txt) ships with the site.
