# Resumable deletion validation

An interrupted deletion previously removed the signed index entry before it removed any disks. Deletion now records its intent first, moves verified disks into a private same-volume directory, and removes the index entry after the files are gone. The command still verifies the full SHA-256 of each disk. It uses a fixed 1 MiB buffer and reuses the confirmed volume identity for the duration of the command. It checks for open files before staging and again before unlinking.

## Benchmarks

Apple M2 with 8 GiB RAM, macOS 26.6, and Node 22.22.0. Each trial ran the real delete CLI against newly created synthetic files on APFS. Each fixture included a current disk, a history file and a rescued file. The current disk was either 1 MiB or 750 MiB. The sparse fixture wrote one of every four 1 MiB regions. The history and rescued files were 1 MiB each. Three trials per revision alternated which revision ran first. Fixtures had just been written and flushed. Cache residency was uncontrolled.

| APFS volume | Fixture | Baseline wall seconds by trial | Candidate wall seconds by trial | Median |
|---|---|---|---|---|
| Internal | Small | 0.602, 0.594, 0.593 | 0.541, 0.537, 0.552 | 0.594 → 0.541 |
| Internal | Dense | 2.969, 2.906, 2.851 | 1.006, 0.992, 0.889 | 2.906 → 0.992 |
| Internal | Sparse | 2.892, 2.917, 2.920 | 0.930, 0.949, 0.939 | 2.917 → 0.939 |
| External | Small | 0.605, 0.589, 0.588 | 0.524, 0.513, 0.511 | 0.589 → 0.513 |
| External | Dense | 3.023, 2.980, 2.833 | 2.631, 2.580, 0.926 | 2.980 → 2.580 |
| External | Sparse | 2.845, 2.879, 2.871 | 0.994, 0.963, 0.973 | 2.871 → 0.973 |

For the internal dense fixture, median SHA-256 time went from 2.338 s to 0.442 s. Median volume tooling time went from 0.405 s to 0.202 s. Median open-file checking grew from 0.109 s to 0.221 s. Median candidate index and directory sync costs were 0.009 s and 0.047 s, respectively. The instrumented staging calls took less than 1 ms and unlink took 0.006 s. The hash measurement covers read, update and digest operations for the new implementation and the whole hash command for the baseline.

Both revisions read 752 MiB logically on the dense and sparse cases. Reported allocation for the sparse write pattern was 190 MiB on external APFS and 752 MiB on the internal fixture volume. The per-command physical read byte count is unknown. For the internal dense fixture, median combined user and system CPU time fell from 2.70 s to 0.75 s. Peak command footprint increased from about 16.6 MiB to 19.3 MiB. Memory pressure was normal before and after all paired trials, and the measured swap usage was stable. External dense timing was more variable, including within the candidate's own hash phase.

Separate internal dense experiments with CPU niceness and a disk-only throttling policy yielded wall medians of 0.887 s and 1.048 s, respectively, compared with 0.992 s under the default policy. These three-run experiments had uncontrolled cache and no foreground latency measure. The manager retains the default scheduling policy. The open-file matrix showed that a batch with one closed and one open file can exit with status 1 while reporting an open PID, so deletion retains the per-file check.

In a separate internal dense trial the command was stopped after unlinking the current disk. After verifying the dead fixture owner and releasing the fixture lock, resuming took 0.354 s, 0.336 s and 0.339 s across three trials. Each retry hashed the two remaining 1 MiB files. The original implementation had no signed deletion record to resume from at that point.

## Reproducing

Use two local checkouts and a writable disposable fixture parent. The runner creates and removes only its own synthetic fixtures. The benchmark retains the usual cache guard and uses an isolated index and signing key. Run the cases serially on each volume.

```sh
git worktree add --detach /private/tmp/sandbox-lab-cleanup-baseline 531edc8
node tests/cleanup-benchmark.mjs /private/tmp small /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
node tests/cleanup-benchmark.mjs /private/tmp dense /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
node tests/cleanup-benchmark.mjs /private/tmp sparse /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
SANDBOX_BENCH_POLICY=nice node tests/cleanup-benchmark.mjs /private/tmp dense "$PWD"
SANDBOX_BENCH_POLICY=io node tests/cleanup-benchmark.mjs /private/tmp dense "$PWD"
SANDBOX_BENCH_RETRY=1 node tests/cleanup-benchmark.mjs /private/tmp dense "$PWD"
npm test
```

## Safety checks

The CLI tests verify wrong IDs, running entries, referenced snapshots, signatures, path escapes, links, content modifications, real open files, tool errors and high or unreadable pressure. A replacement injected during move was preserved. An injected changed volume UUID rejected resume. Real SIGKILL of the test child before or after publishing intent, after staging, and during unlink left the signed state usable or resumable. The tests manually released only the fixture lock after verifying its recorded owner had exited. Concurrent requests and name reuse retained stable ID checks.

The tests ran on macOS using synthetic files. The changed UUID and replacement cases used fault injection. Physical drive disconnect, sudden power loss, hostile same-user interference during individual filesystem calls and live VM integration were outside this run. Use the [troubleshooting steps](../../references/troubleshooting.md) before rolling back with a deletion in progress.
