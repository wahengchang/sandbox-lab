# Clean worker launcher

`scripts/worker-launch.mjs` starts one AGY, OpenCode, Codex or Claude Code worker without your personal rules, skills, MCP servers, plugins, settings or conversation history. It reuses your existing subscription login. It does not touch the VM scripts and does not restrict which VM a worker may reach. That needs a separate command proxy.

```sh
node "$SKILL/scripts/worker-launch.mjs" run codex --task "Summarize the failing test" --timeout 600
node "$SKILL/scripts/worker-launch.mjs" run claude --task "..." --model sonnet
node "$SKILL/scripts/worker-launch.mjs" run opencode --task "..." --model PROVIDER/MODEL
node "$SKILL/scripts/worker-launch.mjs" login agy   # once, no-browser login into a dedicated home
node "$SKILL/scripts/worker-launch.mjs" run agy --task "..."
```

Add `--dry-run` to print the plan without creating anything and `--keep` to keep the temporary directories. `--root` or `SANDBOX_LAB_WORKERS` moves the AGY home from `~/.sandbox-lab-workers`.

Each run uses a new empty working directory and passes only PATH, LANG, LC_ALL, TERM, TMPDIR, USER and LOGNAME. Claude Code also gets HOME and CLAUDE_CONFIG_DIR to keep its login. Proxy, TLS and SSH variables are dropped, and TMPDIR is shared with your Mac. Codex and OpenCode get a fresh home and XDG tree with only a symbolic link to your existing `auth.json`. The task goes in as one argument, never through a shell, and cannot start with a dash.

The worker runs in its own process group. A timeout (default 600 seconds), Ctrl-C or SIGTERM kills the whole group, then the temporary directories are removed. `opencode` needs `--model PROVIDER/MODEL`. A task cannot equal a `codex exec` subcommand name such as `review`.

Limits: AGY runs reuse one `agy-home` under the worker root, so AGY keeps its own conversation history between runs. Run `login agy` as the same user and keep that directory private; the launcher refuses a group or world writable home. Workers share your subscription quota. Never log out of a shared credential. A worker running as your macOS user can still read your files. Account-side cloud memory is not controlled. The tests use stub executables, and the environment allowlist has not been smoke-tested against the four real CLIs. Real CLI runs from the 2026-12-19 drafts are not repeated in this repository.
