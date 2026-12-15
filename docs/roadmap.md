# Barktail roadmap

Looking for something to work on now? See [first contributions and larger changes](../up_next.md).

## Why Barktail

AI agents now start our development environments for us. When we need to debug, we often have to reconstruct which worktree an agent used, which services it started, and where it sent their output. Barktail lets us find those logs again by opening the worktree and seeing its live output in one place.

When several worktrees run side by side, each has its own copy of the same log paths. For example, an API server and a web frontend might write to separate files under each checkout’s `tmp/logs` directory. Debugging a request means finding the checkout that handled it, opening the right files, and switching between streams to follow what happened.

## Future ideas

### Register worktrees from the CLI

Give AI agents a non-interactive `barktail add` command they can run when they create a worktree. The command should use the current checkout by default, accept an explicit worktree path, and let agents specify where their processes will write logs. The worktree should appear in Barktail’s sidebar even if its logs haven’t been created yet.

```sh
barktail add --worktree /path/to/worktree --log-dir tmp/logs
```

### Share log settings in `bark.json`

Let teams check a `bark.json` file into the repository root to define the default log directory for each worktree. An agent can read it before starting services and write their logs to the configured path relative to its worktree. Barktail reads the same setting to find those logs.

### Filter more of the stream

Add text search across log messages and log level filtering. Include and exclude patterns could also let a worktree follow custom filenames and archived logs.

### Show Docker service logs

Detect Docker and running containers or Compose services associated with each worktree. Add a Docker icon to the log viewer that users can toggle to include those service logs alongside local log files. Keep Docker logs off by default and disable the icon when Docker is unavailable or no running services match the worktree.

### Tunnel worktree services through a custom domain

Let developers reach a service running in a worktree through a domain they own. Barktail could map a hostname to the service’s local port through a built-in tunnel or an ngrok integration.
