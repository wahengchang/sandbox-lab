# Clean worker launcher

`scripts/worker-launch.mjs` starts one AGY, OpenCode, Codex or Claude Code worker without your personal rules, skills, MCP servers, plugins, settings or conversation history. It reuses your existing subscription login. With `--vm` it also lets the worker operate one Sandbox Lab VM (see below). Without `--vm` it never touches a VM.

```sh
node "$SKILL/scripts/worker-launch.mjs" run codex --task "Summarize the failing test" --timeout 600
node "$SKILL/scripts/worker-launch.mjs" run claude --task "..." --model sonnet
node "$SKILL/scripts/worker-launch.mjs" run opencode --task "..." --model PROVIDER/MODEL
node "$SKILL/scripts/worker-launch.mjs" run agy --task "..."
```

Add `--dry-run` to print the plan without creating anything and `--keep` to keep the temporary directories. 
Each run uses a new empty working directory and passes only PATH, LANG, LC_ALL, TERM, TMPDIR, USER and LOGNAME. Claude Code also gets HOME and CLAUDE_CONFIG_DIR to keep its login. Proxy and TLS variables are dropped, and TMPDIR is shared with your Mac. Codex, OpenCode and AGY get a fresh home (Codex and OpenCode also a fresh XDG tree) with only a symbolic link to your existing login file: `auth.json`, or for AGY `~/.gemini/antigravity-cli/antigravity-oauth-token` (AGY writes it when it runs in an SSH session; if you only signed in on the desktop the token may be in the Keychain, and the launcher then stops with a missing-credential error). AGY reads a file token only when it thinks it runs in an SSH session, so the launcher sets `SSH_CONNECTION` and `SSH_CLIENT`. Without them AGY looks in the Keychain and asks you to sign in. The task goes in as one argument, never through a shell, and cannot start with a dash.

The worker runs in its own process group. A timeout (default 600 seconds), Ctrl-C or SIGTERM kills the whole group, then the temporary directories are removed. `opencode` needs `--model PROVIDER/MODEL`. A task cannot equal a `codex exec` subcommand name such as `review`.

Limits: workers share your subscription quota. Never log out of a shared credential. A worker running as your macOS user can still read your files. Account-side cloud memory is not controlled. The unit tests use stub executables. All four real CLIs were run once through the launcher on 2026-12-19, in `--vm` mode against one real VM; other models, prompts and long runs are untested. Real CLI runs from the 2026-12-19 drafts are not repeated in this repository.

## Work inside a VM

Start the VM first with `environment.mjs start NAME`, then add `--vm NAME` and set `SANDBOX_LAB_PROJECT` to the project that owns it:

```sh
node "$SKILL/scripts/worker-launch.mjs" run codex --vm trial --task "Run sandbox-vm uname -m and report it"
```

The worker still runs on your Mac and keeps its login there; nothing credential-like enters the VM. The launcher puts a `sandbox-vm` helper on the worker's PATH and tells the worker to use only it. The helper takes the VM name and ID from the launch, checks both and that the VM is running on every call, then runs the command through the official Gondolin CLI.

This is a convention, not a barrier. The worker runs as your macOS user, so it could call Gondolin or the manager socket directly. Per CLI: for Claude Code the launcher pre-approves only `Bash(sandbox-vm:*)`, but its other built-in tools such as Read are not removed. Codex runs with `-s danger-full-access` because its default sandbox blocks the manager socket (`connect EPERM`). OpenCode and AGY needed no extra setting in headless mode. A real-VM check on 2026-12-19 had all four write a marker file under `/workspace` in one VM, and the files were found there and not on the Mac. Two VMs in parallel and the binding between different workers are not yet tested.
