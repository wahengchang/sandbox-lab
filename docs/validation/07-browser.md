# A12 · Browser jobs on an 8 GiB Mac

On 2026-12-18 the five fresh branches reached their first verified local click in a median **8.800–9.137 s** from runner receipt. The three cold installations took **92.240–92.655 s** to reach the same milestone. A new branch also saved and stopped faster, with a median total of 20.031 s against 97.672 s cold. All 13 local runs completed ten verified clicks. Each exported two PNGs and one H.264 clip. All five branch upper bounds were below 30 seconds on the runner clock. A separate three-run pilot below includes controller time and role-attributed usage.

## Setup and scope

The single Mac had an Apple M2, eight logical CPUs, 8 GiB RAM, macOS 26.6 and Node 22.22.0. Gondolin 0.14.0 ran one krun VM at a time with two vCPUs, 1 GiB RAM and a 2 GiB virtual disk. All three disposable projects and the image cache were on the same external volume. The guest was Alpine 3.23.7 aarch64, Linux 6.12.68 and Node 24.18.1. The recipe pinned Chromium 149.0.7827.53-r0, FFmpeg 8.0.1-r1, Open Sans 0_git20210927-r1 and NSS tools 3.123.1-r0.

An Astra 6.3 controller assigned the live suite to a Sol 6.2 worker. The worker ran the deterministic jobs sequentially. Three cold environments started from the base image. Two independent builders created one named snapshot in each template project. Five local branches started from those snapshots. Five additional jobs reopened the first cold environment and preserved its history. One more branch ran the public smoke. The harness interleaved the groups. It reused the first completed cold job for this run. The checked-in harness starts all groups in fresh projects and requires real role settings.

Cold means that the guest lacked the pinned packages. The same host runtime and image cache were in use throughout. Package mirror and OS disk cache state were uncontrolled. A repeat install during the earlier capability probe found the original three packages present in 390 ms. That probe predates the addition of NSS tools.

## Elapsed time

Each value below is seconds from runner receipt, reported as **median / slowest**. A range brackets a guest milestone on the host clock. Its endpoints use the host request and response times, the guest's monotonic offsets, and outward rounding. The endpoint medians and maxima are computed independently. Completion includes validated export where applicable, checkpointing and the final inventory check.

| Milestone | Cold local (3/3) | Template build (2/2) | Fresh branch local (5/5) | Same environment local (5/5) |
| --- | ---: | ---: | ---: | ---: |
| VM ready | 3.689 / 4.794 | 4.383 / 4.557 | 6.445 / 6.642 | 6.283 / 7.131 |
| Install finished | 91.523 / 128.189 | 106.579 / 107.781 | — | — |
| Local run requested | 91.539 / 128.206 | — | 6.547 / 6.829 | 6.402 / 7.338 |
| Browser ready | 92.146–92.561 / 128.727–129.173 | 107.135–107.793 / 108.425–109.330 | 8.653–8.990 / 8.996–9.332 | 8.545–8.891 / 9.537–9.922 |
| First valid click | 92.240–92.655 / 128.829–129.275 | — | 8.800–9.137 / 9.150–9.486 | 8.681–9.027 / 9.787–10.172 |
| Guest run or build check finished | 93.205 / 129.952 | 107.921 / 109.370 | 9.921 / 10.289 | 9.842 / 11.046 |
| Exports verified | 94.396 / 131.137 | — | 11.051 / 11.432 | 11.012 / 12.468 |
| Saved and confirmed stopped | 97.667 / 134.680 | 111.551 / 113.167 | 20.025 / 20.458 | 19.605 / 21.247 |
| Snapshot verified | — | 120.465 / 123.935 | — | — |
| Job finished | 97.672 / 134.686 | 120.573 / 124.110 | 20.031 / 20.463 | 19.611 / 21.253 |

The cold guest installation itself took a median 87.518 s and at most 123.993 s. Build installation took 101.636 / 102.932 s. The complete guest local operation, including capture, browser close and encoding, took 1.253 / 1.302 s cold, 3.126 / 3.187 s on a branch and 3.096 / 3.325 s on resume. Separate encoder duration and standalone image-verification time were unavailable. VM readiness includes the manager's startup checks.

The separate public branch succeeded once. VM ready was 6.426 s, run requested 6.610 s, browser ready 8.934–9.273 s, page ready 9.763–10.102 s, and the completed guest result arrived at 10.294 s. Example Domain returned 200 and the wrapper reported a blocked additional request. The manager confirmed stop at 19.472 s and finished at 19.482 s. This target has zero benchmark actions and produces no media. Earlier public probing failed Chromium certificate validation. A per-run NSS profile containing the guest's Gondolin CA enabled the verified HTTPS result.

The harness's optional `requestedAt` covered only local job-file creation to runner receipt, 30–38 ms where present. The first cold job omitted it. Per-job controller deliberation, worker dispatch and model usage were unavailable in this suite. The historical 462 s browser-preparation interval ended at script launch on another workload. The historical interval and this suite have different workload and timing boundaries. This suite can compare disk preparation modes. It cannot separate scripting, role separation or model choice.

## Storage and resource trade-offs

| Work | Median summed file allocation increase (MiB/job) | Peak sampled runner RSS (MiB) | Peak runner CPU (%) | Lowest guest memory available (MiB) | Lowest guest disk available (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cold local | 736.3 | 615.5 | 202.5 | 749.9 | 1,086.7 |
| Build and snapshot | 1,472.3 | 580.7 | 200.4 | 750.8 | 1,086.7 |
| Fresh branch local | 736.6 | 644.6 | 205.5 | 738.6 | 1,081.8 |
| Same environment local | 737.3 | 662.4 | 205.6 | 734.4 | 1,081.6 |
| Public branch | 736.2 | 617.7 | 204.8 | 753.4 | 1,082.0 |

The build row counts both the builder and its snapshot. APFS may share their blocks. The table sums allocated bytes per file and cannot predict reclaimable space. Sampled free space on the shared volume fell by about 1,472 MiB during each build, including any concurrent filesystem activity.

The runner sampled host values at phase boundaries and every two seconds. The guest sampled whole-guest CPU ticks, available memory and free disk at 50 ms intervals. Host pressure levels were 1–2. Sampled free space on the shared project/cache volume ranged from 175.15 to 188.10 GiB. CPU percentages can span multiple cores. RSS belongs to the VM runner. The controller, worker and total-system memory peaks were unmeasured. Phase sampling may miss brief peaks. Separate internal-volume consumption was unmeasured.

The first cold environment occupied 772,096,000 allocated bytes after its initial save. The next five saves brought the cumulative total to 1,545,240,576, 2,318,909,440, 3,092,185,088, 3,864,674,304 and 4,637,229,056 bytes. Those five saves added 3.600 GiB and left six disk generations in one slot. The two template projects each ended with five stopped entries and zero free slots. The cold project ended with three stopped entries and two free slots. File allocation includes history.

Using the medians for complete jobs gives a time break-even of **two fresh branches**. The one-time build took 120.573 s and each branch saved an estimated 77.641 s against a cold run. This calculation assumes repeat jobs similar to the measured page and excludes future template maintenance. The original media workload and model costs use different boundaries. A monetary break-even for these VM jobs is unknown.

The earlier package probe measured 177,248 KiB used before installation and 874,352 KiB after the four browser packages and their dependencies. After the timed suite, an APK dry run requested `build-base cmake git` in a browser branch. Its solver proposed 25 additional packages and estimated 988.6 MiB in total for 242 packages from their metadata. Guest disk use stayed at 871,556 KiB with 1,110,532 KiB available. The dry run measured no installation peak, general-purpose snapshot build, branch speed or upgrade cost. Keep heavy developer tools as a recipe until repeated use justifies a second stored template.

## Correctness and failure evidence

- All 39 exported files matched their recorded lengths and SHA-256 on the host. Independent verification decoded all 13 complete 640 × 480 H.264 clips with 11 frames and checked both PNGs for each job. Corresponding start images, finish images and clips each had identical hashes across the 13 local jobs.
- The browser and initial renderers used an unprivileged UID. Chromium reported a namespace sandbox with PID and network namespaces and seccomp-BPF with TSYNC. Kernel process status confirmed nested renderer PID namespaces, `NoNewPrivs=1`, seccomp mode 2 and an extra renderer filter. The recipe checks both sources before accepting work.
- A replay of the completed first job returned its recorded result. The sixth entry requested in a full template project failed with `quota_full` in 306 ms and started no VM. A marker created in one branch was absent in another and survived reopening the first. Both source snapshot hashes remained unchanged. The final signed inventories showed all entries stopped.
- The earlier capability probe left a diagnostic guest exec behind after interrupting an interactive certificate command. Session discovery and stop returned busy during a later transfer. The controller authorized fixture-specific shutdown and official recovery after checking session, processes and disk holders. Recovery took 12.32 s, preserved the working disk byte-for-byte and verified a recovered checkpoint. This occurred outside the timed suite. The new browser manager bounds file acquisition and uses guest-side cancellation. A final SDK upload acknowledgment can still stall. Follow the [browser recovery guidance](../../references/browser-jobs.md).
- The original preflight suite passed 29/29. After adding the package error regression test, all **30/30** passed with the optional SDK-network and recovery fixtures enabled. Concurrent claims, duplicate jobs, cancel during prepare or run, timed-out work, unavailable storage, low disk, memory pressure, redirect/browser errors, failed exports, failed saves, source mismatches and interrupted workers have simulated cases. The stuck diagnostic and recovery, warm isolation markers, full-project refusal and public smoke have real-VM evidence. The timed suite did not induce every failure on the live host.

## Development and benchmark accounting

At the original delivery cutoff (2026-12-18 10:00:45 UTC), the controller, browser, host and research sessions, all five handoff sessions and 22 separate decision and probe calls totaled **54,881,572 tokens** (724,504 uncached input, 54,008,041 cached input, 149,027 output). The estimate was **578.79 standard credits** under the [recorded rates](../browser-strategy.md#usage-calculator). We summed nine session counter deltas and counted the shared decision controller once. This covers implementation, coordination, testing, troubleshooting and delivery through that cutoff. It excludes the historical workload, subsequent review and unrelated account activity. We lack actual billing and provider request IDs for cross-session reconciliation.

During the timed suite window (09:37:48.860–09:51:27.757 UTC), the controller recorded 3,747,146 tokens (46.77 credits) and the worker 5,635,359 (19.38 credits). Their combined 9,382,505 tokens and 66.15 credits are already included above. The window includes harness development and verification. Session events cannot isolate each job's agent cost, so these totals do not establish a monetary break-even.

## Fresh-context handoff pilot

After the timed suite, three configurations ran sequentially in fresh agent contexts. Each used the same prevalidated script to resume the second cold environment. Each run completed ten actions, exported three artifacts and stopped. The table separates dispatch (controller task start to runner receipt) from runner work. End-to-end first click adds dispatch to the runner's first-action bounds. Finish is measured at controller completion. All models used low reasoning effort.

| Sequence and model roles | Dispatch (s) | Runner finished (s after receipt) | First click from task start (s) | Controller finished (s from task start) |
| --- | ---: | ---: | ---: | ---: |
| 1 · Single Astra 6.2 | 7.461 | 19.364 | 16.684–17.005 | 30.314 |
| 2 · Astra 6.2 controller and Astra 6.2 worker | 34.733 | 19.526 | 44.010–44.327 | 61.883 |
| 3 · Astra 6.2 controller and Sol 6.2 worker | 34.359 | 19.344 | 43.323–43.656 | 60.593 |

The same-model controller initially declined before invoking a worker. One clarification of the existing authorization allowed the run to proceed. Its delay and reported counters are included. Each configuration contributed just one observation, in the listed order, on the same hydrated disk. The single agent and the same-model worker each invoked just the validated wrapper. The Sol worker made five additional read-only preflight calls to inspect the source and job and run doctor before its one launch. Those calls and differing prompt-cache states affected the observed token totals.

| Configuration and role | Usage events | Uncached input | Cached input | Output | Total tokens | Standard credits equivalent | USD equivalent |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Single Astra, sole role and total | 2 | 22,651 | 21,527 | 152 | 44,330 | 4.8974700 | 0.1958988 |
| Same-model controller, Astra | 4 | 1,695 | 86,886 | 382 | 88,963 | 1.5898600 | 0.0635944 |
| Same-model worker, Astra | 2 | 1,192 | 43,054 | 180 | 44,426 | 0.8489400 | 0.0339576 |
| **Same-model total** | **6** | **2,887** | **129,940** | **562** | **133,389** | **2.4388000** | **0.0975520** |
| Mixed-model controller, Astra | 3 | 899 | 65,067 | 258 | 66,224 | 1.0884700 | 0.0435388 |
| Mixed-model worker, Sol | 7 | 27,154 | 141,257 | 600 | 169,011 | 1.8608425 | 0.0744337 |
| **Mixed-model total** | **10** | **28,053** | **206,324** | **858** | **235,235** | **2.9493125** | **0.1179725** |

Each row uses the changes in that session's cumulative counters. The sums of the directly recorded per-request counters matched the cumulative totals for all five sessions. The controller's recorded increments excluded the worker's counters. Usage events are observations from the sessions. Reconciliation against unique provider request IDs and actual bills was unavailable. The 2026-12-18 Astra rates per million uncached/cached/output tokens were 200/10/1,000 credits and USD 8/0.4/40. Sol rates were 50/2.5/250 credits and USD 2/0.1/10. Figures cover the roles in these three pilot jobs. They exclude development, preflight, model-selection probes and unrelated account activity.

Both split-role runs reached a first click within 90 seconds and used fewer than 300,000 recorded role tokens. The single-agent run also fell within the 30-second / 100,000-token stretch bounds. With one sample per configuration, differences in time, token mix and rate equivalents cannot establish repeatable savings or a preferred worker model. These same-environment resumes are separate from the five fresh-branch measurements above.

## Reproduce

Cold runs and template builds depend on the pinned Alpine packages still being available. See [package updates and rollback](../../references/browser-jobs.md#when-a-package-pin-disappears). In a separate disposable VM, a test copy of the driver requested an unavailable Chromium revision with APK simulation enabled. The job reported `recipe_unavailable` at install, exported nothing and confirmed a saved, stopped environment.

Use a trusted disposable parent with enough disk for three projects and retained history, the pinned runtime, a verified image and one available VM slot on the Mac. If this installation uses a generated shell setup such as `~/.config/sandbox-lab/env.sh`, source it in this shell. Set `DISPOSABLE_PARENT` to an existing absolute directory and export the actual controller and worker IDs and models. Run from a checkout of this revision.

```sh
node scripts/doctor.mjs
: "${BROWSER_BENCH_CONTROLLER_ID:?}" "${BROWSER_BENCH_CONTROLLER_MODEL:?}"
: "${BROWSER_BENCH_WORKER_ID:?}" "${BROWSER_BENCH_WORKER_MODEL:?}"
node tests/browser-benchmark.mjs "$DISPOSABLE_PARENT"
```

For an explicitly authorized single-agent experiment, set `BROWSER_BENCH_SINGLE_AGENT=1` and supply the controller settings alone. The harness checks role settings before creating fresh directories. It generates private requests and a `report.json` beneath the parent, rehashes exports, records each job's status and verifies final inventory. The independent media decoding above supplemented the harness. Keep journals, media, hashes of personal data, paths and raw usage outside Git.

The runner checks the mechanical advantage of a prepared browser disk. For the model-only decision pilot, its failures, versioned token accounting and the remaining A–F experimental controls, see the [agent and snapshot strategy](../browser-strategy.md). The next controlled agent comparison needs equal workloads, genuinely independent contexts, observed dispatch times, per-request usage from every role, and separate reporting of warm same-environment jobs and new branches.
