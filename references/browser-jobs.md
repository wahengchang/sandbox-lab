# Fixed browser jobs

Use the browser runner for a repeatable ten-action local page or an HTTPS smoke test of `https://example.org/`. Local runs (except template builds) produce `start.png`, `finish.png` and `clip.mp4`. The smoke test checks the page title, final URL and successful response. Its result contains an HTTP status and page-ready time. Neither target opens a preview.

## Assign and run one job

The controller sends a separate worker the job fields in [SKILL.md](../SKILL.md#fixed-browser-jobs). Keep any reporting preferences outside the job JSON. The runner records the declared IDs and models. Agent authentication, restricted host tools, process permissions and model billing belong to the calling system. A missing independent worker yields `worker_unavailable`. For an explicitly selected single-agent experiment set `singleAgent` to `true` and omit the worker or match the controller ID and model exactly.

The controller takes `projectRef` from the `project` field of `node "$SKILL/scripts/environment.mjs" list` in the approved project. Worktrees are separate projects. In every worker shell, including status and cancellation calls, set `PROJECT_REF` to that exact dispatched path, even when starting in a subdirectory. Use the absolute installed skill path as `SKILL`. Set the four role variables below to the actual role IDs and model IDs from your dispatch system.

```sh
export SANDBOX_LAB_PROJECT="${PROJECT_REF:?Set PROJECT_REF from the dispatch}"
cd "$SANDBOX_LAB_PROJECT" || exit 1
JOB="$SKILL/scripts/browser-job.mjs"
node "$SKILL/scripts/doctor.mjs" || exit 1
node "$SKILL/scripts/environment.mjs" list
```

Stop on error or if the returned `project` differs from the dispatched `projectRef`. Check names and slots before writing files. The example runs two separate jobs in order, a clean build and a fresh branch. It needs three free slots and creates new request files exclusively. Outputs are fixed. Adding an `artifacts` field or other unknown keys returns `invalid_job`.

```sh
node --input-type=module <<'JS'
import fs from 'node:fs'
const e = process.env
const controller = { id: e.BROWSER_BENCH_CONTROLLER_ID, model: e.BROWSER_BENCH_CONTROLLER_MODEL }
const worker = { id: e.BROWSER_BENCH_WORKER_ID, model: e.BROWSER_BENCH_WORKER_MODEL }
if (![controller.id, controller.model, worker.id, worker.model, e.SANDBOX_LAB_PROJECT].every(Boolean))
  throw Error('Set the canonical project and the four actual role values')
for (const [mode, jobId, environment] of [
  ['build', 'build-v1', 'browser-builder-v1'],
  ['branch', 'trial-01', 'browser-trial-01'],
]) {
  const job = { jobId, projectRef: e.SANDBOX_LAB_PROJECT, controller, worker, mode, environment,
    snapshot: 'browser-v1', target: 'local', timeoutSeconds: 600 }
  fs.writeFileSync(jobId + '.json', JSON.stringify(job) + '\n', { flag: 'wx', mode: 0o600 })
}
JS
```

Only after both files were created successfully, run the build. Wait for `state: completed` and a verified snapshot before running the branch.

```sh
node "$JOB" run build-v1.json
```

```sh
node "$JOB" run trial-01.json
```

| Mode | Source and behavior | Free slots needed at start |
| --- | --- | ---: |
| `cold` | New environment from the base image. Install the pinned recipe, run, export and save. Omit `snapshot`. | 1 |
| `build` | New, clean builder with the local target. Install, check isolation, stop, copy and verify a newly named snapshot. | 2 |
| `branch` | New environment from the named, verified recipe snapshot in this project. Run without reinstalling. | 1 |
| `resume` | Continue the named environment from its last successful browser job with a matching saved disk. Omit `snapshot`. | 0 |

`target` defaults to `local`. Use `public` for a separate smoke test. Names and job IDs use up to 48 ASCII letters, digits, underscores or hyphens and start with a letter or digit. The default timeout is 600 seconds and its accepted range is 1–3,600. Supply an optional past ISO timestamp in `requestedAt` if you know the actual request time. Omitting it leaves dispatch delay unknown.

The process emits a VM-ready JSON line after start and a final summary with failures, shutdown state, timestamps, relative artifact paths, byte counts and SHA-256. Wait for the process once. A matching duplicate job ID returns the recorded state. A different specification under that ID fails. A competing job can return `busy`. Recheck the existing job and choose a new ID for a deliberately new attempt.

```sh
node "$JOB" status trial-01
node "$JOB" cancel trial-01
```

Use `status` for bounded phase samples, package and sandbox checks, guest timings and the last verified result. Use `cancel` only for a job you intend to interrupt. The cancellation acknowledgment means the request was recorded. Check the worker's terminal result and `stopState` to confirm saving. Private journals and recipe receipts live under the host configuration's `browser-jobs` directory. Exported files remain in the project's `.sandbox-lab/artifacts`.

## When a package pin disappears

Cold starts and builds need the exact recipe versions on the configured Alpine mirror. `recipe_unavailable` means APK could not resolve the requested packages. Check mirror reachability and the Alpine release and architecture before changing pins. `recipe_mismatch` means a receipt or installed version failed validation. For work independent of this recipe, use the [ordinary manager](commands.md).

To update, verify the new packages on a clean guest, revise the pins and recipe ID in `scripts/browser-guest.mjs`, and run the tests. Any driver change invalidates old browser receipts. Use new builder and snapshot names with two free slots, plus one more for a fresh validation branch. Verify local media, isolation and the public smoke before adoption. Keep the old snapshot and matching driver revision for rollback. Snapshots do not receive security updates automatically. Avoid using an outdated browser for public sites.

## Trust, recovery and updates

- The base image ID and guest driver digest bind the host receipt to the signed inventory's stable item ID and disk hash. The manager rechecks the source at start and verifies checkpoint bytes. Existing ordinary environments and snapshots keep their original manager interface. To refresh the recipe, build under new names. A stale receipt fails closed.
- The guest browser uses a dedicated non-root account. The driver checks Chromium's own diagnostics and kernel evidence for namespaced, seccomp-filtered renderers. For the public test, the disposable browser profile trusts the configured Gondolin guest CA. The page's intercepted requests are restricted to the exact public URL and GET method. The VM still permits public HTTP(S), including package downloads. This fixture supplies no VM-wide origin allowlist. Treat any network content as untrusted.
- A normal cancel asks the specific driver to clean up. A guest deadline and a grace period cover a lost client. The manager waits for scoped transfers, then attempts to save. Browser transfers use a 45-second SDK signal. Gondolin 0.14.0 can still wait indefinitely for the final guest acknowledgment after sending an upload's last byte. An older manager also retains its original behavior. On an uncertain save, interrupted worker or missing drive, inspect the signed manager inventory and follow the [recovery procedure](troubleshooting.md). Keep the last verified disks and locks intact.
- Every checkpoint can add disk history. With five slots, one builder and one snapshot leave three slots for working environments if the project starts empty. On a full project, inspect references, IDs and allocated bytes. Deletion needs explicit authorization for the specific entry. To stop using templates, use a new `cold` job or return to the [ordinary manager](commands.md). Rollback requires no disk-format migration or deletion.

For costs, first-action bounds and the evidence behind the slot budget, see the [browser validation](../docs/validation/07-browser.md) and [measurement strategy](../docs/browser-strategy.md).
