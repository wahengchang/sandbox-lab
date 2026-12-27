# Resumable deletion validation

An interrupted deletion previously removed the signed index entry before it removed any disks. Deletion now records its intent first, moves verified disks into a private same-volume directory, and removes the index entry after the files are gone. The command still verifies the full SHA-256 of each disk. It uses a fixed 1 MiB buffer and reuses the confirmed volume identity for the duration of the command. It checks for open files before staging and again before unlinking.

## Benchmarks

Apple M2 with 8 GiB RAM, macOS 26.6, and Node 22.22.0. Each trial ran the real delete CLI against newly created synthetic files on APFS. Each fixture included a current disk, a history file and a rescued file. The current disk was either 1 MiB or 750 MiB. The sparse fixture wrote one of every four 1 MiB regions. The history and rescued files were 1 MiB each. Three trials per revision alternated which revision ran first. This used a warm-cache protocol with freshly written and flushed fixtures. Actual cache residency was uncontrolled.

| APFS volume | Fixture | Baseline wall seconds by trial | Candidate wall seconds by trial | Median |
|---|---|---|---|---|
| Internal | Small | 0.579, 0.575, 0.573 | 0.542, 0.545, 0.523 | 0.575 → 0.542 |
| Internal | Dense | 2.894, 2.970, 2.814 | 1.011, 1.011, 0.885 | 2.894 → 1.011 |
| Internal | Sparse | 2.823, 2.878, 2.848 | 1.053, 0.913, 0.905 | 2.848 → 0.913 |
| External | Small | 0.588, 0.581, 0.598 | 0.530, 0.535, 0.531 | 0.588 → 0.531 |
| External | Dense | 2.985, 2.978, 3.062 | 0.889, 2.092, 2.637 | 2.985 → 2.092 |
| External | Sparse | 2.863, 2.833, 2.836 | 0.939, 0.981, 1.012 | 2.836 → 0.981 |

For the internal dense fixture, median SHA-256 time went from 2.338 s to 0.439 s. Median volume tooling time went from 0.389 s to 0.204 s. The additional open-file check increased its median phase time from 0.108 s to 0.217 s. Median candidate index, staging, unlink and sync measurements were 0.012 s, less than 1 ms, 0.007 s and 0.050 s, respectively. The phase timings can overlap. The baseline hash phase measures the full child command, while the candidate hash timing sums the buffer reads and SHA-256 operations.

Both revisions read 752 MiB logically on the dense and sparse cases. The sparse write pattern reported 190 MiB allocated on external APFS and 752 MiB internally, so the internal run does not demonstrate sparse physical allocation. The per-command physical read byte count is unknown. For the internal dense fixture, median combined user and system CPU time fell from 2.70 s to 0.76 s. Median peak command footprint rose from 16.6 MiB to 19.7 MiB. All paired trials started and finished at normal pressure. External dense timing varied between runs. These results show reduced hashing CPU and the measured wall times under this protocol. Cold external performance and physical I/O savings were not measured.

Separate internal dense experiments on the initial candidate with CPU niceness and a disk-only throttling policy yielded wall medians of 0.887 s and 1.048 s respectively. The initial candidate measured 0.992 s under its default policy. Those exploratory runs had uncontrolled cache residency and no foreground latency measure. The manager retains the default scheduling policy. The open-file matrix showed that a batch with one closed and one open file can exit with status 1 while reporting an open PID. Deletion retains the per-file check.

In separate internal dense trials the command was stopped after unlinking the current disk. After verifying the dead fixture owner and releasing the fixture lock, resuming took 0.342 s, 0.334 s and 0.333 s. Each retry hashed the two remaining 1 MiB files. The baseline removed the index entry before this interruption point and offered no signed state to resume from.

<details>
<summary>Per-trial CPU, memory and block operation results</summary>

| Volume | Fixture | Revision | Trial | Wall ms | User s | System s | Peak footprint MiB | Block inputs | Pressure | Swap used MiB |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
| Internal | Small | Baseline | 1 | 579 | 0.16 | 0.23 | 16.7 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Small | Baseline | 2 | 575 | 0.16 | 0.23 | 16.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Small | Baseline | 3 | 573 | 0.16 | 0.23 | 16.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Small | Candidate | 1 | 542 | 0.11 | 0.26 | 19.4 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Small | Candidate | 2 | 545 | 0.11 | 0.26 | 19.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Small | Candidate | 3 | 523 | 0.10 | 0.26 | 19.3 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Dense | Baseline | 1 | 2894 | 2.32 | 0.38 | 16.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Dense | Baseline | 2 | 2970 | 2.39 | 0.37 | 16.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Dense | Baseline | 3 | 2814 | 2.31 | 0.32 | 16.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Dense | Candidate | 1 | 1011 | 0.42 | 0.34 | 19.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Dense | Candidate | 2 | 1011 | 0.41 | 0.35 | 19.7 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Dense | Candidate | 3 | 885 | 0.40 | 0.31 | 19.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Sparse | Baseline | 1 | 2823 | 2.31 | 0.33 | 16.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Sparse | Baseline | 2 | 2878 | 2.34 | 0.34 | 16.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Sparse | Baseline | 3 | 2848 | 2.31 | 0.34 | 16.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Sparse | Candidate | 1 | 1053 | 0.42 | 0.36 | 19.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Sparse | Candidate | 2 | 913 | 0.41 | 0.33 | 19.7 | 0 | Normal → normal | 2153.19 → 2153.19 |
| Internal | Sparse | Candidate | 3 | 905 | 0.41 | 0.32 | 19.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Small | Baseline | 1 | 588 | 0.16 | 0.23 | 16.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Small | Baseline | 2 | 581 | 0.16 | 0.24 | 16.7 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Small | Baseline | 3 | 598 | 0.16 | 0.24 | 16.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Small | Candidate | 1 | 530 | 0.10 | 0.25 | 19.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Small | Candidate | 2 | 535 | 0.10 | 0.25 | 19.4 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Small | Candidate | 3 | 531 | 0.10 | 0.27 | 19.3 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Dense | Baseline | 1 | 2985 | 2.32 | 0.36 | 16.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Dense | Baseline | 2 | 2978 | 2.31 | 0.35 | 16.7 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Dense | Baseline | 3 | 3062 | 2.32 | 0.35 | 16.7 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Dense | Candidate | 1 | 889 | 0.40 | 0.31 | 19.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Dense | Candidate | 2 | 2092 | 0.40 | 0.35 | 19.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Dense | Candidate | 3 | 2637 | 0.41 | 0.38 | 19.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Sparse | Baseline | 1 | 2863 | 2.30 | 0.34 | 16.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Sparse | Baseline | 2 | 2833 | 2.30 | 0.33 | 16.5 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Sparse | Baseline | 3 | 2836 | 2.31 | 0.33 | 16.8 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Sparse | Candidate | 1 | 939 | 0.40 | 0.31 | 19.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Sparse | Candidate | 2 | 981 | 0.40 | 0.32 | 19.6 | 0 | Normal → normal | 2153.19 → 2153.19 |
| External | Sparse | Candidate | 3 | 1012 | 0.40 | 0.34 | 19.6 | 0 | Normal → normal | 2153.19 → 2153.19 |

</details>

## Reproducing

Use two local checkouts and a writable disposable fixture parent. The runner creates and removes only its own synthetic fixtures. The benchmark retains the usual cache guard and uses an isolated index and signing key. Run the cases serially on each volume.

```sh
git worktree add --detach /private/tmp/sandbox-lab-cleanup-baseline 531edc8
node tests/cleanup-benchmark.mjs /private/tmp small /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
node tests/cleanup-benchmark.mjs /private/tmp dense /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
node tests/cleanup-benchmark.mjs /private/tmp sparse /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
node tests/cleanup-benchmark.mjs /path/to/external-apfs dense /private/tmp/sandbox-lab-cleanup-baseline "$PWD"
SANDBOX_BENCH_POLICY=nice node tests/cleanup-benchmark.mjs /private/tmp dense "$PWD"
SANDBOX_BENCH_POLICY=io node tests/cleanup-benchmark.mjs /private/tmp dense "$PWD"
SANDBOX_BENCH_RETRY=1 node tests/cleanup-benchmark.mjs /private/tmp dense "$PWD"
npm test
```

## Safety checks

The CLI tests verify wrong IDs, running entries, referenced snapshots, signatures, path escapes, links, modifications, real open files, and tool errors. They preserve a file replaced during staging and staged files whose directory was later replaced. A changed UUID and a directory shadow after unlink both fail closed. The same lifecycle preconditions reject a deleting source for ordinary and browser starts. A real CLI test also deletes a snapshot.

The macOS `kern.memorystatus_vm_pressure_level` sysctl converts the internal kernel enum to userspace flags. These flags are `1` for normal, `2` for warning, and `4` for critical. [XNU sysctl handler](https://github.com/apple-oss-distributions/xnu/blob/xnu-12377.121.6/bsd/kern/kern_memorystatus_notify.c#L1884-L1912), [enum conversion](https://github.com/apple-oss-distributions/xnu/blob/xnu-12377.121.6/bsd/kern/kern_memorystatus_notify.c#L1775-L1805), and [userspace flag values](https://github.com/apple-oss-distributions/xnu/blob/xnu-12377.121.6/bsd/sys/event_private.h#L298-L307).

The CLI tests inject normal and warning readings and verify deletion completes. Critical, unknown, and unreadable readings leave the signed index and disks intact. A warning-to-critical change after the first disk is staged leaves a resumable deletion, which completes when a retry reads warning.

A fixture trace verifies that a flushed signed index write precedes the first disk rename. Real SIGKILL of the fixture child covers stops before and after intent publication, after staging, after publishing unlink intent, after unlinking the first file and after the final index commit. The tests release only their locks after verifying the recorded owner exited. Concurrent resumes deliberately overlap in both phases and finish exactly once, including when the finished name is reused. A process stop after the final commit can leave an empty staging directory.

The tests ran on macOS using synthetic files. The changed UUID and replacement cases used fault injection. Physical drive disconnect, sudden power loss, hostile same-user interference during individual filesystem calls and live VM integration were outside this run. Use the [troubleshooting steps](../../references/troubleshooting.md) before rolling back with a deletion in progress.
