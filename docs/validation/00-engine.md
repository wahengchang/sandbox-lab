# A00 · PASS on Apple M2, macOS 26.6

2026-12-18. Node 22.22.0, Gondolin 0.14.0, krun, 2 CPUs, 1 GiB.
Alpine ARM64 build 9ec8f6c5-bd1f-5ac8-9bc2-2efd531c2359. All five asset hashes matched.
Homebrew qemu-img 11.1.4 arm64 Tahoe bottle SHA-256
f288c8a57e8e61489ac070239fa96c470c19c932c0f26c186bb9be6a29ec67ea.
Locally extracted with verified dependencies outside the repository. No system package manager installed. Users need qemu-img and its libraries.

Session discovery raced startup in the first attempt. Wait for guest readiness before sharing the ID. In the second, two CLI calls agreed, a 31-second command completed, but /root was tmpfs and lost its marker. The final run used /opt. The product uses /workspace.

Reproduce with tests/engine.mjs after dependency setup. In three sequential boots, lsof showed the experiment's 0, 1 and 2.qcow2 respectively writable and only the base and checkpoint ancestors read-only. Separate official exec calls agreed. Both later sessions read the original marker even after writing a different value in the second. The first checkpoint hash remained unchanged. Each runner exited and its session disappeared. Simulated non-publication after the second checkpoint by skipping index advancement. Public HTTPS and loopback preview succeeded. Private HTTP returned 403. This limited check does not certify A04.

Keep CLI exec, list and attach, SDK ingress and checkpoint. Use qemu-img create with explicit backing and SDK rootDiskPath for every boot because automatic resume uses temporary storage. Grow ext4 inside the guest after virtual disk expansion. Raw local evidence in run1, run2 and run3 outside Git.
