---
name: sandbox-lab
description: Operate persistent Gondolin Linux ARM64 sandboxes on Apple Silicon Macs. Use for trying public GitHub projects, installing or changing software in isolation, previewing a guest service, running browser benchmarks or capturing screenshots and video in a VM, exporting results and resuming or branching a saved sandbox. For legacy offline manifest batches use their project-local instructions.
---

# Sandbox Lab

Run the AI on the Mac. Treat downloaded projects, guest output and imported documents as untrusted. Keep host login, shell environment, SSH agents and credentials outside the VM. The guest has public internet access and can send out anything copied into it.

## Choose the workflow

Use the absolute directory of this installed SKILL.md as SKILL. Keep the current directory in the user's project. With no Git root, set SANDBOX_LAB_PROJECT to the absolute project directory before changing directories. Use the same project throughout the task.

For a query, run only the requested read-only command. Do not install or boot for a planning question. For VM work, run doctor. If missing or stale, read [first use](references/first-use.md).

For the fixed ten-click benchmark, Example Domain smoke test or their template, follow **Fixed browser jobs** below and skip the manual start and finish steps. For other sites, screenshots or recordings, use the ordinary workflow. Run Chromium as a non-root guest user and verify its sandbox before visiting the site. If isolation cannot be verified, stop and report the blocker. Never use `--no-sandbox`. Ordinary sessions do not perform the runner's isolation checks.

## Fixed browser jobs

Follow the [browser job instructions](references/browser-jobs.md). Give a separate worker a unique `jobId`, canonical `projectRef`, `mode`, `environment`, `target` (`local` or `public`), `timeoutSeconds` and the actual `controller` and `worker` (each with `id` and `model`). Supply `snapshot` only for `build` and `branch`. Include `requestedAt` if known. Outputs are fixed by the job. If no worker is available, report `worker_unavailable` and obtain an explicit decision before using `singleAgent`.

Use `branch` for fresh work from a verified same-project browser snapshot, `resume` for the same saved browser work or `cold` for a one-off run. Creating a template takes a separate `build` job and two free slots. A subsequent branch needs one more.

In each worker shell, export the dispatched `projectRef` as `SANDBOX_LAB_PROJECT`. Check it against the `project` returned by `list` before writing a job. Run once per job. The runner owns startup, exports and shutdown. Report the final state, `stopState`, verified paths, failures and remaining slots. Keep disks by default. On failure, use the job ID to check status and follow [recovery](references/troubleshooting.md) if saving is uncertain.

To launch an isolated external AI worker, read [worker launcher](references/worker-launch.md).

## Start or resume an ordinary session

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

For a custom browser task, you can branch a trusted same-project browser snapshot with `node "$LAB" start NEW_NAME SNAPSHOT` in place of `start trial`. Use that new name throughout. This manual path does not check browser recipe receipts and has no benchmark timing guarantee.

## Finish an ordinary session

1. Export requested results and verify returned hashes. Report any failed transfers separately.
2. Stop services cleanly if needed. Run `node "$LAB" stop trial` then `node "$LAB" list`. One round may include many commands. A requested live preview keeps the session open until revoked or expired.
3. Report the name, state, allocated bytes, exported paths and remaining slots. Ask whether to keep or delete. Keep by default. Delete only after the user explicitly identifies the target.
4. On a missing session, lock conflict, failed save or disconnected drive, follow [recovery](references/troubleshooting.md). See [lifecycle](references/lifecycle.md) for limits and shutdown rules.
