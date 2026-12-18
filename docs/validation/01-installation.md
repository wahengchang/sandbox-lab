# A01 · Local checks

Simulated minimal HOME with /usr/bin:/bin had neither node nor qemu-img. Supplied Node 22.22.0 and a verified tool directory plus the existing external cache binding. A real local installation used npm ci, checked the pinned assets, booted, wrote a file, tested HTTPS and private HTTP denial, saved, rebooted, read the file and cleaned up. Running install from a second directory returned byte-identical readiness with the same runtime and timestamp. Doctor only reads. Local logs install1, install2 and simulated.

The clean Mac GitHub test remains a separate release requirement.

Skills CLI 1.11.0 installed the GitHub source globally for Codex with an isolated HOME. The scripts compared byte-for-byte with the public checkout. The existing local bootstrap was recognized when supplied with its original external binding. Removing the binding in the test HOME triggered a configuration mismatch.

Revision ba3bfd2 was installed from GitHub into another empty HOME without a LAB binding, local image or readiness. Doctor failed without creating settings. The installer fetched the pinned archive, verified it and completed both boots. The second run from a different directory was byte-identical. A simulated Node version mismatch caused doctor to request verification, and the refreshed installation passed. Separately, injecting a failed qemu-img create preserved the previous readiness byte-for-byte and its doctor still passed. These checks use an existing Mac with Node and qemu-img supplied. A01 remains BLOCKED for a real clean Mac.
