# A06 and A07 · Real multi-round acceptance

Three rounds retained Git 2.52.1, index.html and a second-round marker. Restarting the service served the edited page. Snapshot base produced independent A and B. A retained /workspace/A, B did not see it. Deleting base was refused with both referencing names. With five entries, a sixth was refused. A could still restart, export and stop. Removing the extra snapshot (23134208 allocated bytes) allowed C to start. The final mix was four environments plus one snapshot. Session lookup after shutdown failed. Evidence branches, c and signed project state. Earlier checkpoint versions count toward bytes, not slots.

The quota test used real disks and full API calls. The shell reported the expected nonzero status for the sixth entry. Separate admission tests exercised both directions of old/new contention, concurrent acquisition and mocked CPU, memory and disk pressure. The restored checkpoint includes a new session, and service restart is explicit.
