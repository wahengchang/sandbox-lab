# Validation record

Evidence was collected on macOS 26.6, Apple M2, Node 22.22.0 and Gondolin 0.14.0. Raw logs, machine identifiers, credentials and disks stay off GitHub. PASS requires every condition. A partial check leaves the overall case open.

| Case | Evidence | Status |
|---|---|---|
| A00 | [Engine](00-engine.md) | PASS |
| A01 | [Install](01-installation.md) | BLOCKED on a clean Mac, isolated HOME passed |
| A02 | [Storage](02-storage.md) | PASS |
| A03 | [Continuity](03-session.md) | PASS |
| A04 | [Network](03-session.md) | PASS with simulated resolution and metadata cases |
| A05 | [Copies](03-session.md) | PASS including simulated interruption |
| A06 | [Persistence](04-lifecycle.md) | PASS |
| A07 | [Quota](04-lifecycle.md) | PASS |
| A08 | [Preview](05-recovery.md) | PASS with real timer |
| A09 | [Recovery](05-recovery.md) | PASS with injected failures |
| A10 | [Independent skill](06-release.md) | PASS after independent retry |
| A11 | [Legacy regression](06-release.md) | PASS |
| A12 | [Fixed browser jobs](07-browser.md) | PASS for cold, build, branch, resume, public smoke and verified media. Model and general-purpose snapshot comparisons have separate evidence limits. |
| A13 | [Resumable deletion](08-cleanup.md) | PASS for the synthetic macOS CLI and interruption cases. Cold-cache and physical disconnect results remain unmeasured. |

Run npm test. With the installed runtime, set LAB_NETWORK_TEST=1 for SDK policy checks. For the recovery fixture, set LAB_RECOVERY_PROJECT to a disposable directory and LAB_RECOVERY_CHECKPOINT to a known local checkpoint from this image. Run while no VM is active. It creates retained test disks for inspection.

For offline recovery regression tests, use an isolated home and Sandbox Lab configuration directory. Set `LAB_RECOVERY_QEMU` to a verified qemu-img executable and `LAB_RECOVERY_RUNTIME` to a directory with the pinned dependencies from `npm ci`. Run `node --test tests/recovery-integrity.test.mjs` or include these variables with `npm test`. The suite uses synthetic disks and a fixture machine lock. It exercises native QEMU checks and comparisons, pinned SDK checkpoint readback, a terminated staging process, and simulated interruption during lock release.

The low-level engine experiment requires an isolated host with no other VM. Supply LAB_TEST_DIR, GONDOLIN_GUEST_DIR, GONDOLIN_CLI, and an absolute LAB_GUARD executable that checks the test volume and exits nonzero if unavailable. Run node tests/engine.mjs with the pinned dependencies installed in a development checkout. The experiment leaves its disks for inspection.

For an end-to-end run, unset SANDBOX_LAB_PROJECT and set LAB_PROJECT_PARENT to a writable, canonical test directory. Run node tests/acceptance.mjs. It creates a fresh Git project, binds a temporary connection counter on a private interface, tests guest policy before and after restart, checks active command protection and leaves only its test artifacts and logs. Repeat on both internal and external storage. Use synthetic data.
