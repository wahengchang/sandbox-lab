# Troubleshooting

- Missing prerequisites or invalid readiness — restore PATH, run doctor, then install. A failed self-check leaves the previous runtime intact. For rollback restore the known working Skill revision and rerun install against its lock.
- LAB unavailable — stop writes. Reconnect the same writable volume and verify its identity. Resume only when requested. Do not reset the binding or switch drives.
- Busy or full — run list. Reuse or stop the current session. If five slots are used, ask before deleting a named entry. Space shortages do not prevent listing or an attempted save.
- Lost manager — check list, the registered processes and official list. A running manager can answer session. Never kill an unknown process or delete a lock by age. With explicit recovery intent, run recover NAME ID using the stable ID from list. It refuses live or ambiguous owners. It keeps residual files and checks a converted copy before publishing. Interrupted filesystems may still need guest repair. Preserve all disks if verification fails.
- Stale index lock, missing signing key or conflicting owner — retain the workspace, inspect the last signed state and logs with the operator. Do not replace state with data from a cloned repository.
- Transfer interrupted — verify the source and scan again. Only completed exports appear in artifacts. Report failed exports and still try to save the environment.
- Preview unavailable — check the guest port and service logs, then revoke and request a fresh preview. The IPv4 loopback port is assigned dynamically.

## Long home directories

macOS has a short Unix socket path limit. If doctor reports a long session path, set a short private directory before install or start. Keep this variable identical for every management and official CLI invocation, including subsequent shells. For example, create it once with the following commands.

```sh
export GONDOLIN_SESSIONS_DIR="$(mktemp -d /private/tmp/sl-sessions.XXXXXXXX)"
printf '%s\n' "$GONDOLIN_SESSIONS_DIR"
```

Reuse the printed path for the rest of the session. The session response supplies sessionsDir. If an older installation started with a truncated path, stop the VM with the management script before restarting. Do not create a second VM to work around failed discovery.
