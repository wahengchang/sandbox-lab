# Sandbox Lab glossary

A **base image** or a **snapshot** can serve as the starting disk for a new **environment**. An environment keeps the same name and ID across boots. While it is on, it is a **running VM**, and each boot has its own **session**.

## Images and disks

| Term | Meaning |
| --- | --- |
| **Base image** | The initial disk contents for a fresh environment. Sandbox Lab uses an Alpine ARM64 image with Node.js and Python. |
| **Checkpoint** | The saved disk state of an environment. `stop NAME` saves a checkpoint and shuts down the VM. The next `start NAME` uses that checkpoint. |
| **Snapshot** | A named copy of a stopped environment's disk that can serve as a starting point for new environments in the same project. Create one with `snapshot STOPPED_NAME SNAPSHOT_NAME`. |
| **Preconfigured snapshot** | A snapshot of an environment with tools already installed and configured. A browser snapshot with Chromium and FFmpeg is one example. Create it with the same `snapshot` command. |
| **Overlay** | A writable disk that records changes made during a boot. Reads can use the underlying image or saved disk. Writes go to the overlay. |

Checkpoints and snapshots preserve disk contents. Each boot starts Linux with fresh memory, and guest services need to be restarted.

## VM lifecycle

| Term | Meaning |
| --- | --- |
| **Environment** | A named Linux workspace in a project, such as `browser`. Its name and ID persist across shutdowns and restarts. |
| **Running VM** | An environment whose Linux virtual machine is currently on. The project inventory shows it as `running`. |
| **Session** | The connection for one boot. `session NAME` returns the connection details needed to run commands in the guest. A new boot creates a new session. |
| **Cold start** | Starting a new environment from the base image. The fixed browser runner's `cold` mode installs the browser packages after boot. |
| **Resume** | Continue the same stopped environment from its checkpoint with `start NAME`. |
| **Branch from a snapshot** | Create a separate environment with `start NEW_NAME SNAPSHOT_NAME`. The new environment gets its own name, ID, and writable disk. Its changes stay on that disk. |

## Operations and storage

| Term | Meaning |
| --- | --- |
| **Host / guest** | The host is the Mac running Sandbox Lab. The guest is the Linux system inside the VM. |
| **Workspace** | The guest's `/workspace/` directory for files you want to keep across boots. Temporary locations such as `/tmp/` and `/root/` are cleared at shutdown. |
| **Project index** | The host project's `.sandbox-lab/state.json`, which records environments, snapshots, and their disk paths. Use `list` to see the current entries, states, and free slots. |
| **Preview** | A local URL on the Mac that opens a web service running in the guest. Create one with `preview NAME PORT`. |
| **Import / export** | Import copies reviewed host files into guest `/workspace/`. Export copies a guest file to the host project's `.sandbox-lab/artifacts/` directory. |
| **Artifact** | An exported file kept on the host, such as a report, screenshot, or video. Artifacts remain available after the environment is deleted. |

## Example: create a browser snapshot

Run these commands from the project root. Set `LAB` to the absolute path of `scripts/environment.mjs`. See the [command reference](../references/commands.md).

| Step | Command or action |
| --- | --- |
| 1. Start a new `browser` environment from the Alpine base image. | `node "$LAB" start browser` |
| 2. Install Chromium and FFmpeg in the guest. | Get the connection details with `node "$LAB" session browser`, then use the Gondolin CLI to install the packages. |
| 3. Save the checkpoint and shut down `browser`. | `node "$LAB" stop browser` |
| 4. Create a named snapshot from the stopped environment. | `node "$LAB" snapshot browser browser-ready` |

| Next action | Command |
| --- | --- |
| Resume the original `browser` environment. | `node "$LAB" start browser` |
| Start a separate `browser-test` environment from `browser-ready`. | `node "$LAB" start browser-test browser-ready` |

When a new environment boots from `browser-ready`, Chromium and FFmpeg are already installed. For the pinned package versions and automated `build` workflow, see the [browser job guide](../references/browser-jobs.md).
