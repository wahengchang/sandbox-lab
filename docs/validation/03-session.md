# A03–05 · Real session and copies

A03 passed. Used start, session and official exec --sock on one live VM. Installed Git 2.52.1 with apk, cloned octocat/Hello-World at 7fd1a60b01f91b314f59955a4e4d4e80d8edf11d and added index.html. A later CLI call slept 31 seconds and retrieved the page. A deliberate exit 42 propagated. Manager startup waited for readiness.

A04 observations. HTTPS returned 200 and package downloads worked. Private IPv4 returned 403 before and after restore. IPv6 ULA failed to connect and link-local timed out. No SSH forwarding, host TCP mappings or WebSocket egress enabled. See network tests for additional policy coverage.

A05 passed in combination with simulated interruption. A 163840-byte random binary round trip produced SHA-256 725656f656a938606ff502b5a285b483c9182d0306f848891968a6162739d928. The guest edited a separate text copy while the host retained the original. A fake .env was excluded. Imported a 1116408-byte static Linux ARM64 BusyBox v1.37.0, checked its help and echo output. npm test exercises unsafe links, credential filters and truncated streams. Evidence a03, scan, import and artifact manifests.

The integration fixture also redirected a guest-local HTTP client to a host-side canary bound to a private interface. Direct and redirected requests returned 403 before and after restore, with zero connections to the canary. The separate SDK policy fixture used synthetic name-to-address results including the metadata address, private ranges, IPv6 and host interfaces. No real metadata service was contacted.
