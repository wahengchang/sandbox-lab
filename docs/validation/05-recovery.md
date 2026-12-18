# A08 and A09 · Preview and recovery

Observed HTTP 200 from the guest service on an ephemeral loopback port. Extension added 30 minutes. Explicit revocation closed access. A fresh service may initially return 502 during startup. Check guest readiness first.

The manager watches the client set and connection events in the locked 0.14.0 IPC implementation. This is a version-specific adapter. Validate it before any SDK upgrade. Checkpoint publication retains previous versions. Recovery requires a matching ID, stopped processes, no open disk and a verified backing chain.

The interruption test in npm test simulates a truncated stream. The real-time idle and interrupted publication checks are tracked separately.

Real timer on 2026-12-18 UTC. The manager started at 07:01:34, served a test page on loopback and recorded expiry at 07:31:35.236. With the caller gone it saved and stopped at 07:31:36.991. The URL became unreachable and the machine lock was released. No accelerated clock was used. A separate acceptance run rejected shutdown during an active five-second command, exercised two preview/revoke cycles with a conflicting listener and rejected the expired session.

The recovery fixture simulated interruption between checkpoint creation and publication using a real saved disk. Live and unrelated owners and open files were refused. Recovery retained the source, converted a copy and verified its guest-visible contents with qemu-img compare. The truncated transfer test produced no partial file. Local evidence verify-real, alltests, timer-url and the recovery test directory.

The recovered copy also booted successfully. The original marker was read and exported again before shutdown. A separate child process exited leaving a real stale machine lock against a synthetic starting record. New acquisition failed until the matching signed record and dead owner were verified. Acquisition succeeded after recovery. Evidence recovered-export, recovered-stop and stale.log.
