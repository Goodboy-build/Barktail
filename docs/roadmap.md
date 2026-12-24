# Barktail roadmap

Looking for something to work on now? See [first contributions and larger changes](../up_next.md).

## Why Barktail

AI agents now start our development environments for us. When we need to debug, we often have to reconstruct which worktree an agent used, which services it started, and where it sent their output. Barktail lets us find those logs again by opening the worktree and seeing its live output in one place.

When several worktrees run side by side, each has its own copy of the same log paths. For example, an API server and a web frontend might write to separate files under each checkout’s `tmp/logs` directory. Debugging a request means finding the checkout that handled it, opening the right files, and switching between streams to follow what happened.

## Available now

- [Find text in loaded logs](usage/log-panes.md#find-text-in-logs) and [filter by a JSON value](usage/structured-logs.md#filter-by-a-value).
- [Connect Google Cloud Logging projects](usage/google-cloud.md) and follow them alongside local and remote worktrees.

## Future ideas

Discuss these proposals and track their progress in [GitHub Issues](https://github.com/Goodboy-build/Barktail/issues).

- [Register worktrees from the CLI](https://github.com/Goodboy-build/Barktail/issues/22)
- [Share log directory defaults in bark.json](https://github.com/Goodboy-build/Barktail/issues/23)
- [Filter log messages by severity](https://github.com/Goodboy-build/Barktail/issues/24)
- [Follow custom log filenames and open archived logs](https://github.com/Goodboy-build/Barktail/issues/25)
- [Show Docker service logs for a worktree](https://github.com/Goodboy-build/Barktail/issues/26)
- [Tunnel worktree services through a custom domain](https://github.com/Goodboy-build/Barktail/issues/27)
- [Tail logs from Cloud Run services, Cloud Functions, and Cloud Run jobs](https://github.com/Goodboy-build/Barktail/issues/29)
