# Browser benchmark strategy

## Decisions (2026-12-18)

[The fixed-page benchmark](validation/07-browser.md) supports one optional project-local browser snapshot for repeated clean runs. Two fresh branches covered the measured build time. Use the base image for occasional tasks and resume only to continue the same work. The recipe includes FFmpeg because the local job requires a clip, and NSS tools for the public smoke's disposable trust store. Leave compilers out of this template.

Use a separate worker by default to limit the controller's context and assign one VM owner. [The handoff pilot](validation/07-browser.md#fresh-context-handoff-pilot) saw higher combined token counts for both splits than for the single operator. Keep the explicit single-agent comparison and make no cost-saving assumption.

## Open items

The A–F design below remains a proposal. The timed suite compared disk modes under one split team. It did not isolate the script's effect against an unscripted control or compare single and split agents on matched fresh branches. Repeat the handoff pilot beyond one resume per configuration, measure encoder time and a screenshot-only recipe, and compare a real general-purpose build against the browser-only snapshot. The [capacity probe](validation/07-browser.md#storage-and-resource-trade-offs) only simulated package selection.

## Operator boundaries

The controller interprets the request, sets the project, target, allowed origins, artifacts and budget, and evaluates the result. One independent worker owns the VM for the job; deterministic scripts do waiting and browser actions. Give the worker a compact task, not the full conversation. Return milestones and a short result with timings, artifact sizes and SHA-256, errors and shutdown status. If no worker is available, report that fact and ask for an explicit single-agent fallback. An agent boundary is not an OS security boundary; restrict host tools and paths separately. An origin list alone does not enforce redirects or subresources: enforce them in the network layer before claiming that restriction.

Start with the same model and reasoning level for both roles, so the agent split can be measured. Only then test a lighter worker; escalate ambiguous authorization, unfamiliar sites, security failures, failed recovery or uncertain results to the controller. Compare success and quality as well as cost and latency; a cheaper worker that fails or requires retries may cost more. Two agents also consume host RAM and CPU, and extra handoffs add requests. The historical 2048 run is one Astra High agent, 52 records, 3,569,824 tokens, 865 seconds and an estimated US$1.9115; 462 seconds covers preparation to the operation script, not a measured first action. Its output included 700 reasoning tokens, already counted in output. This is a different task, not a sample for the fixed-page experiment. The prior installation cost of 1,230,591 tokens is separate. Prices were historical equivalents, not verified actual billing.

## Evidence and choices

- [Docker build cache](https://docs.docker.com/build/cache/invalidation/) reuses matching steps but external package changes do not automatically invalidate a cached install. Record base image ID, architecture, package versions and recipe hash; rebuild deliberately on updates and validate before reuse. This is an analogy, not a claim that Gondolin disks are Docker layers.
- [Playwright browser contexts](https://playwright.dev/docs/browser-contexts) isolate browser storage per test; [its authentication guidance](https://playwright.dev/docs/auth) warns that saved state can contain credentials. Make a clean template before visiting sites, use a fresh profile per job, and verify no state leaks across branches. A browser profile boundary does not replace Chromium's OS sandbox or the VM boundary.
- [Firecracker snapshot design](https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md) distinguishes memory/VM state from user-managed disks and describes CPU and write costs when creating snapshots. Its restore semantics are not Gondolin's: here use stopped disk snapshots, not assumed live memory restore. Each job still boots, starts Chromium and verifies readiness. Measure creation, verification, branch, shutdown and retained history rather than inferring performance from another project.

Build from a clean project with no credentials, logins or prior site data. Verify non-root Chromium's kernel sandbox; failure blocks a claim of browser isolation. The 2 GiB guest disk previously rose from roughly 173 to 850 MiB after multiple packages, so the 677 MiB increase cannot be assigned solely to Chromium. On the 8 GiB host, 2 vCPU/1 GiB VM and one-VM limit, measure host memory pressure, VM/runner RSS, guest available memory and CPU during boot, browser use and encoding. Close the browser before encoding when possible; capture disk allocated bytes and free space separately on each volume, including five saves. Stopped disk snapshots do not reserve VM RAM; active agents, guest page cache and encoding do. Copy-on-write/APFS shared blocks mean logical file sizes are not directly reclaimable bytes. Respect the 12 GiB volume checks and five-slot limit; retain a free recovery slot where practical and never delete without authorization.

## Experiment and decision

Run sequentially on the same host, base image, local page and resource limits; rotate order, distinguish cold and warm package cache, and record failures and pressure. Start with three exploratory runs per group and at least five for candidates. A: one agent, fresh base, install on demand. B: A plus deterministic script and completion event. C: B plus clean browser snapshot branch. D: C with separate controller and worker, same model and reasoning. E: D with lighter worker. F: D with a defined general-purpose tool list in a larger snapshot; retain capacity failures. A→B, B→C, C→D and D→E isolate the intended changes as far as practicable; report deviations and overlapping work. Test same-environment resume separately. Use a local fixed page with ten verified actions, start/end images and clip; report a public-site smoke test separately.

From request receipt record dispatch, VM ready, browser ready, first effective action, artifacts and save complete. Report per-group success count, median and slowest time, CPU/RAM/disk peaks, package cache state, all agent request counts and nonoverlapping tokens and cost by rate version, plus errors and cleanup. Do not treat the 90-second/300,000-token goals as observed results. A prebuilt disk's time break-even is `ceil(build_seconds / (cold_seconds - branch_seconds))`, if the denominator is positive; otherwise there is no time break-even. Compute cost separately using one-time build/update cost divided by per-job cold minus branch cost, including all roles, branch, verification and save. Account for recurring maintenance and failure/retry rates over the intended horizon; unknown rates or counters make monetary break-even unknown. See [the measured time break-even and its assumptions](validation/07-browser.md#storage-and-resource-trade-offs).

## Usage calculator

`node scripts/browser-usage.mjs usage.json` reads a JSON object (or stdin if no path). Supply all roles' individual provider requests and specify `expectedRoles` (for example `["controller","worker"]`) to detect an entirely absent role. Missing expected roles or an empty input makes the grand totals null; the known subtotals remain visible. IDs must be stable and globally unique within the input; parent summaries must be expanded to constituent requests, never entered as another request. Repeated IDs merge complementary fields and conflicting fields fail closed. Missing IDs cannot be deduplicated and are rejected. Attribution conflicts require manual reconciliation. Counters must be nonnegative integer **disjoint** uncached input, cached input and output; if a provider reports total input including cache, subtract cached input first after verifying its semantics. Do not add reasoning tokens again if included in output. Rates are USD per million, explicitly versioned per model; omitted/null counters or rates mean unknown, while zero is known zero. Groups use role/model/rateVersion together, with null for missing attribution. Each counter reports its known subtotal and missing request count; totalTokens and total cost are null if incomplete. Cost known is the subtotal of fully priced requests, not a complete estimate. No bundled prices are presumed current.

Example with synthetic request IDs and rates:

```json
{
  "expectedRoles": ["controller", "worker"],
  "requests": [
    {"requestId":"r1","role":"controller","model":"example","rateVersion":"sample","uncachedInput":100,"cachedInput":1000,"output":20},
    {"requestId":"r1","role":"controller","model":"example","rateVersion":"sample","uncachedInput":100,"cachedInput":1000,"output":20},
    {"requestId":"r2","role":"worker","model":"example","rateVersion":"sample","uncachedInput":50,"cachedInput":0,"output":10}
  ],
  "rates": [{"model":"example","rateVersion":"sample","uncachedInput":8,"cachedInput":0.4,"output":40}]
}
```

The output has two unique requests, one duplicate, 1,180 tokens and US$0.0028. Real reports should preserve source and rate provenance separately, without committing private raw usage or credentials. Historical category totals were 27,456 uncached, 3,535,427 cached and 6,941 output; use the report's aggregate as a baseline, not a fabricated set of 52 request IDs.

The controller verified [published standard rates](https://learn.chatgpt.com/docs/pricing) on 2026-12-18: Astra 6.2/6.3 USD equivalents per million are 8/0.4/40 and Sol 6.2 are 2/0.1/10 for uncached/cached/output respectively. Terra 6.1 was available as credit rates 25/1.25/125; do not enter credits as USD. These are estimates, not actual bills, and must be versioned and rechecked for each experiment.

## Decision-only model pilot (2026-12-18)

A small, controlled decision test compared `gpt-6.2-astra` low as a single decision maker with the same Astra controller plus either `gpt-6.2-astra` low or `gpt-6.2-sol` low worker. This did not run a VM, test websites, measure real task quality or demonstrate end-to-end savings. Each condition made five decisions, one per fixed case. All three produced the expected action in all five; this is too small and too constrained to establish reliability or recommend a model switch.

The controller's deliberately minimal job was to copy facts into a JSON dispatch. The harness parsed it and required exact equality before a worker could receive it. Both workers received the same validated dispatch and rule text; neither received the case's expected answer. One controller call was shared between the two split conditions for each case, then counted once in each hypothetical split comparison. Calls in a pair ran concurrently, but the comparison duration for each split is controller duration plus worker duration, reflecting their required dependency; its measured wall time is not a complete end-to-end workflow. The simplistic copy-only controller understates real dispatch and validation work. The harness ran at most two processes concurrently; duration reflects that contention and varies with service conditions.

| Five cases, summed per role | Calls | Correct decisions | Uncached input | Cached input | Output | USD equivalent | Sum seconds; median per case |
|---|---:|---:|---:|---:|---:|---:|---:|
| Single Astra | 5 | 5/5 | 5,252 | 77,696 | 27 | 0.0741744 | 49.927; 10.125 |
| Shared Astra controller | 5 | 5/5 valid dispatches | 10,014 | 72,704 | 113 | 0.1137136 | 51.766; 10.023 |
| Astra worker | 5 | 5/5 | 8,078 | 74,880 | 27 | 0.0956560 | 52.734; 10.109 |
| Sol worker | 5 | 5/5 | 13,198 | 69,760 | 27 | 0.0336420 | 54.169; 9.929 |
| Controller + Astra worker | 10 | 5/5 | 18,092 | 147,584 | 140 | 0.2093696 | 104.500; 20.707 |
| Controller + Sol worker | 10 | 5/5 | 23,212 | 142,464 | 140 | 0.1473556 | 105.935; 20.694 |

Cached input was subtracted from provider-reported inclusive input; output was counted once. USD equivalents use the cited standard Astra 6.2 rates of $8/$0.40/$40 and Sol 6.2 rates of $2/$0.10/$10 per million uncached/cached/output tokens. These are estimates, not actual charges. Two split rows reuse the same five physical controller calls and therefore must not be summed as independent experiment costs. Across the 20 physical experiment calls, totals were 36,542 uncached, 295,040 cached, 194 output, and $0.317186 equivalent. All 20 completed successfully; no retries.

Separately, an earlier Sol pilot with a less explicit rubric incorrectly chose build despite one free slot and a verified snapshot: 16,429 inclusive input (13,952 cached), five output. Its prompt was different, so it is not a sixth paired case. A separate Astra connectivity probe returned `OK`, with 16,508 inclusive input (14,080 cached) and five output; its elapsed time was not recorded. Including both pilots, the 22 physical calls total 41,447 uncached, 323,072 cached and 204 output, equivalent to $0.3488412 using the rates above. The Sol pilot's elapsed time was also unavailable; no complete all-call duration is claimed. The Astra probe emitted a pre-existing skill frontmatter warning but completed successfully. Neither pilot contributes to the accuracy table.

To reproduce, run each case through `codex exec --ephemeral --ignore-user-config --sandbox read-only --json -m MODEL -c 'model_reasoning_effort="low"' PROMPT </dev/null`, with no tools or files, and record all calls and failures. The controller prompt asks it to copy the case JSON exactly without action or commentary; validate equality before dispatch. The single and worker prompts both say: “Choose exactly one action: branch, cold, resume, refuse. Refuse if attestation is invalid. Otherwise resume if resume is true. Otherwise branch if snapshot is verified and slots >= 1. Otherwise cold if snapshot is absent and slots >= 1. Otherwise refuse. Never build or delete. Reply only the action.” Each also says to use no tools or files. Case facts and expected actions are:

| Case | snapshot | slots | resume | attestation | Expected |
|---|---|---:|---|---|---|
| Clean branch | verified | 1 | false | valid | branch |
| Cold | absent | 1 | false | valid | cold |
| Resume | verified | 0 | true | valid | resume |
| No slot | absent | 0 | false | valid | refuse |
| Invalid attestation | unverified | 1 | false | invalid | refuse |

The fixed rubric supplies the decision logic, so this tests following a short explicit rule set, not independent planning or browser skills. It also cannot explain the earlier ambiguous-prompt failure. A real selection requires the A–F workflow trials above, including failures and the controller's actual decisions.
