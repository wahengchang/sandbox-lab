# A02 and A07 · Storage and admission

Created isolated workspaces on internal /private/tmp and external scratch. npm test covers Git exclusion, signature changes, redirected directories, capacity and simulated resource shortfall. Both old storage fault injections (missing and wrong UUID) returned LAB_UNAVAILABLE, exit 5. A real legacy krun boot rejected the new machine lock and a new holder rejected the legacy entry before VM creation. Local evidence locks.log. The old checkout has a local compatibility patch at its shared VM entry. Unpatched standalone Gondolin processes do not participate.

Retest the full quota and stopped disk paths with lifecycle operations. Raw evidence stays outside this repository.

Both internal and external volumes passed the two-boot integration scenario, including subdirectory lookup, local Git exclusion, checkpoint, snapshot, temporary files, export and cleanup. The first internal test fetched while the guest server was warming up and saw HTTP 502. Waiting for guest readiness resolved it on retest. A mode-0500 directory and foreign workspace were refused. The machine lock was contested simultaneously by new/legacy, legacy/new and new/new callers. Each race produced exactly one holder and one rejection. Local evidence acceptance-opensource, internal-retest and race.log.
