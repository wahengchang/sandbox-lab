# First use

Requires Apple Silicon macOS 14+, Node.js 22.19+ with npm, qemu-img, and virtualization support. For prerequisites see the [installation guide](../README.md). Do not install a system package manager or elevate privileges without permission.

Run from the target project with SKILL set to the installed skill directory.

```sh
node "$SKILL/scripts/install.mjs"
node "$SKILL/scripts/doctor.mjs"
```

The local bootstrap reuses a configured external LAB. On a new machine with no binding it uses ~/.config/sandbox-lab/cache. If a binding exists but is unavailable, restore the original volume. Never change the old binding automatically. Allow space for the image, two temporary overlays and a 10 GiB reserve.

The installer runs npm ci against the lock in a new runtime, checks the Alpine image, boots a disposable VM, transfers a test file, checks HTTPS and internal address denial, saves, restores and verifies the file, then cleans up. Readiness is published only after success. A matching record skips the probe. Use --verify to force another check. Older runtimes remain outside the skill for rollback. Doctor makes no repairs.

If the skill directory already exists and belongs to another installation, do not overwrite it. Confirm the installed source with npx skills list -g before updating. The local legacy project can have a skill of the same name.
