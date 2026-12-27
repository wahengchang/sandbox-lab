# Disk and session lifecycle

An environment has a stable ID and each boot has a fresh session. Project selection uses SANDBOX_LAB_PROJECT, then Git root, then the launch directory. The project must be writable. Its .sandbox-lab directory holds signed state, disks, artifacts, logs and staging files. Keep the project and backing image at their original paths. Moving a directory or losing the host signing key requires manual recovery.

One managed VM may run at once. The lock covers cooperating entry points. Other direct Gondolin invocations and unpatched legacy tools are outside this guarantee. Each launch uses 2 vCPUs, 1 GiB RAM and a 2 GiB virtual root. Five entries per project include named snapshots and recovery entries. A normal checkpoint uses no extra slot. Earlier versions consume storage. APFS clone allocation can make per-file totals differ from physical space reclaimed.

A manager holds the VM while the agent is away. It observes pinned SDK session connections. Connected commands and previews delay shutdown. A background service alone does not. Preview is HTTP on 127.0.0.1 and accessible by local processes. It expires after 30 minutes unless extended. After 30 minutes without work the manager checkpoints and exits. List reports the latest reason on return.

Checkpoints preserve disk contents. Processes, memory, /root, /tmp, /var/tmp, /var/cache and /var/log do not persist. A new overlay protects the previous version. The manager checks the image, runner and checkpoint backing before replacing the index. Referenced snapshots cannot be deleted. Deletion keeps artifacts and logs.

Delete one explicit stopped item with `delete NAME ID`. Deletion can proceed at normal (green) or warning (yellow) memory pressure. It pauses at the next check if pressure is critical (red), unknown, or unreadable. A deletion that reaches `deleting` reserves the name and slot until all of its disks have been removed. Reconnect the original storage and retry the same name and ID when pressure is green or yellow. The `removedBytes` result counts allocated blocks associated with the removed files. Actual space reclaimed can differ because APFS can share or retain blocks.
