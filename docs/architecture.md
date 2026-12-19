# How Sandbox Lab works

Your AI agent runs on your Mac. The project you ask it to try runs in a Linux ARM64 virtual machine (VM). Sandbox Lab gives that VM a named **environment** so you can save your work, shut down, and pick up where you left off.

```mermaid
flowchart TD
    A["AI agent on your Mac"]
    A -->|start, session, stop| E["Environment commands"]
    E -->|Start or contact| L["Background manager"]
    A -->|Submit a fixed browser job| B["Browser job runner"]
    B -->|Start, export, and stop| E
    B -->|Run the Chromium driver| C["Gondolin CLI"]
    E -->|delete| D["Resumable disk cleanup"]
    D -->|Record progress in| S["Project index"]
    L -->|Read and update| S
    L -->|Boot and save| G["VM engine"]
    G -->|Gondolin SDK| V["Linux VM"]
    A -->|Run a command| C
    C -->|Use the current session| V
    V -->|Read and write| W["/workspace"]
```

In an ordinary session, Sandbox Lab manages the VM while the Gondolin command-line tool (CLI) runs commands like `git clone` inside it. A background manager keeps the VM alive between requests, so your agent can install a tool in one step and use it in the next. Fixed browser jobs use those same tools to manage a run from startup through shutdown.

## Follow one environment through two sessions

Suppose you ask your agent to try a public repository in an environment called `trial`, preview a page, and save it for tomorrow.

1. **Start.** On the first `start trial`, Sandbox Lab creates an environment record and boots Linux from a clean image. The VM gets its own writable disk and a fresh **session**, the connection your agent uses for this boot.
2. **Work.** The agent asks for `session trial`, then uses the returned connection details to run Git and create `/workspace/Hello-World/index.html`. Each command starts a fresh shell, but the files stay on the same disk.
3. **Preview or export.** A preview lets your browser reach a web server running inside the VM through a local URL. An export copies the finished HTML file to your Mac. You can keep that copy even if you later delete `trial`.
4. **Stop.** Once active commands finish, `stop trial` saves the disk as a **checkpoint**. Sandbox Lab checks the new checkpoint before updating the project index. If a previous checkpoint exists, Sandbox Lab keeps it in the disk history.
5. **Reopen.** Run `start trial` from the same project. Sandbox Lab creates a fresh writable disk based on the saved checkpoint. Your repository, page, and installed tools are there. The session ID changes, and the agent needs to restart the web server.

**Keep work you want to resume under `/workspace`.** Running processes, memory, and temporary locations such as `/root` and `/tmp` disappear at shutdown.

## Where your files live

| Location | What lives there |
| --- | --- |
| In Linux, `/workspace/` | The repository, imported files, and anything you build there |
| In your Mac project, `.sandbox-lab/artifacts/` | Files you export and media from fixed browser jobs |
| In your Mac project, the rest of `.sandbox-lab/` | The signed project index, environment disks, snapshots, logs, and temporary files |
| On your Mac, `~/.config/sandbox-lab/` | The Gondolin runtime, project signing keys, and the default image cache |

The VM has no shared mount of your Mac project or home directory. To bring local files into Linux, the agent scans your selection, shows what will be included or excluded, and copies the reviewed files. **Keep secrets out of the VM.** It can send data over public HTTP and HTTPS, and the scanner cannot identify every credential.

## Resume or branch?

Use a **checkpoint** to continue the same environment. Use a **snapshot** to give several experiments the same starting point. For example, once `trial` is stopped, you can name a snapshot `base` and try two different dependency upgrades.

```mermaid
flowchart TD
    T["trial · stopped"] -->|start trial| R["Continue trial"]
    T -->|snapshot trial base| B["base · named snapshot"]
    B -->|start experiment-a base| A["experiment-a"]
    B -->|start experiment-b base| C["experiment-b"]
```

Each experiment writes to its own disk. Changes in `experiment-a` stay out of `experiment-b`. Run them one at a time because Sandbox Lab manages one running VM per Mac. Together, `trial`, `base`, and the two experiments use four of the project's five slots. Ordinary checkpoints use disk space without taking another slot.

## What keeps a VM running?

The manager saves and stops the VM after 30 idle minutes. An active CLI connection or an open preview delays shutdown. A web server running by itself inside Linux does not keep the VM awake.

Previews last 30 minutes by default. You can extend or revoke them. If the VM has already been idle for 30 minutes when a preview expires, it can shut down immediately.

## Fixed browser jobs

For a repeatable Chromium run, the agent hands a job to a worker. The runner starts the VM through the same environment manager, runs the Chromium driver inside Linux through the Gondolin CLI, exports any media, and saves and stops the VM. A local benchmark runs a fixed ten-action page and exports two screenshots and a short video. The public smoke test checks Example Domain and reports the HTTP status and page-ready time. These jobs run without opening a preview.

Use `cold` for a fresh VM with a new browser install, `build` to prepare a reusable snapshot, `branch` for a fresh environment from a verified snapshot in the same project, or `resume` to revisit the saved environment from a successful browser job. For custom sites or browser tasks, use an ordinary session. See the [browser job reference](../references/browser-jobs.md).

## Deleting a saved environment

Use `list` to find the name and ID of a stopped environment or snapshot. With that entry explicitly selected, `delete NAME ID` removes its disks and their history. A snapshot with environments that still depend on it must stay in place. Exported files and logs stay on your Mac.

If a deletion is interrupted after the index records it, `list` shows the entry as `deleting`. The name and slot stay reserved until the disks are removed. Once the original storage is available and memory pressure is normal, repeat `delete NAME ID` with the same name and ID. See [troubleshooting](../references/troubleshooting.md).

## A map of the code

Four modules handle the main path from `start` to `stop`.

| Module | Responsibility |
| --- | --- |
| [Environment](../scripts/environment.mjs) | Routes management commands, starts the background manager, and returns results to the agent. |
| [Lifecycle](../scripts/lifecycle.mjs) | Keeps the VM running, tracks connected commands, handles previews, and decides when to save. |
| [Engine](../scripts/engine.mjs) | Uses the Gondolin SDK to boot and save the VM. The krun runtime runs Linux, and `qemu-img` creates and inspects virtual disks. |
| [Store](../scripts/store.mjs) | Maps environment names to saved disks, checks their integrity, and tracks the project's available slots. |

| Supporting area | Modules |
| --- | --- |
| Setup | [Install](../scripts/install.mjs) prepares the runtime and Linux image. [Doctor](../scripts/doctor.mjs) checks readiness. [Common](../scripts/common.mjs) manages shared settings and the machine lock. |
| Files and disks | [Workspace](../scripts/workspace.mjs) copies files across the VM boundary. [Recovery](../scripts/recovery.mjs) helps rescue a disk after an interrupted save. [Cleanup](../scripts/cleanup.mjs) handles disk deletion and records progress so it can resume. |
| Browser jobs | [Browser job](../scripts/browser-job.mjs) coordinates the run. [Browser host](../scripts/browser-host.mjs) calls the manager and CLI on the Mac. [Browser guest](../scripts/browser-guest.mjs) runs Chromium and captures media inside Linux. [Browser usage](../scripts/browser-usage.mjs) summarizes model usage from benchmark records. |

To try the example, follow [Two rounds in trial](../examples/two-rounds.md). For individual operations, see the [command reference](../references/commands.md) and [troubleshooting guide](../references/troubleshooting.md).
