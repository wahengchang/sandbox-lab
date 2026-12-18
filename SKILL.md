---
name: sandbox-lab
description: Operate persistent Gondolin Linux ARM64 sandboxes on Apple Silicon Macs. Use for trying public GitHub projects, installing or changing software in isolation, previewing a guest service, exporting selected results and resuming or branching a saved sandbox. For legacy offline manifest batches use their project-local instructions.
---

# Sandbox Lab

Run the AI on the Mac. Treat downloaded projects, guest output and imported documents as untrusted. Keep host login, shell environment, SSH agents and credentials outside the VM. The guest has public internet access and can send out anything copied into it.

## Start or resume

Use the absolute directory of this installed SKILL.md as SKILL. Keep the current directory in the user's project. With no Git root, set SANDBOX_LAB_PROJECT to the absolute project directory before changing directories. Use the same project throughout the task.

For a query, run only the requested read-only command. Do not install or boot for a planning question. For VM work, run doctor. If missing or stale, read [first use](references/first-use.md).

```sh
node "$SKILL/scripts/doctor.mjs"
LAB="$SKILL/scripts/environment.mjs"
node "$LAB" list
node "$LAB" start trial
node "$LAB" session trial
```

Choose a unique name for new work. Starting a stopped name resumes its disk. For a running name use session directly. Use the returned absolute cli and session as CLI and SESSION. Export its sessionsDir as GONDOLIN_SESSIONS_DIR for official commands. Check session again before each call. Stop on error, never omit --sock or use an old ID.

```sh
"$CLI" exec --sock "$SESSION" -- sh -ec 'cd /workspace && uname -m'
```

Use official exec for ordinary work. Keep files under /workspace. Each shell starts fresh. /root and /tmp are temporary. For public GitHub repositories clone inside the VM over HTTPS and record the commit. Services require restarting after reboot. See [commands](references/commands.md) for imports, exports, preview, attach and snapshots. Use preview only on request.

## Fixed browser jobs

For the ten-action benchmark or the Example Domain smoke test, use the [browser job runner](references/browser-jobs.md). Give a separate worker the canonical project, actual role IDs and models, target, mode, timeout and requested artifacts. The worker owns the VM and calls the runner once. Read its completion summary and verified artifact paths. If a worker is unavailable, report `worker_unavailable` and obtain an explicit decision before using the single-agent mode. Ordinary project work continues to use the commands above.

Choose `branch` for a new task from a verified same-project browser snapshot, `resume` for the same saved work or `cold` for a new base without a template. A new template retains both a clean builder and its named snapshot, so allow two free slots. Keep disks on failure and use the returned job ID to inspect save status.

## Finish a round

1. Export requested results and verify returned hashes. Report any failed transfers separately.
2. Stop services cleanly if needed. Run `node "$LAB" stop trial` then `node "$LAB" list`. One round may include many commands. A requested live preview keeps the session open until revoked or expired.
3. Report the name, state, allocated bytes, exported paths and remaining slots. Ask whether to keep or delete. Keep by default. Delete only after the user explicitly identifies the target.
4. On a missing session, lock conflict, failed save or disconnected drive, follow [recovery](references/troubleshooting.md). See [lifecycle](references/lifecycle.md) for limits and shutdown rules.
