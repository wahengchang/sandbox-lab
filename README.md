# Sandbox Lab

Run a public project in a disposable Linux ARM64 VM, keep the packages you installed and reopen the project tomorrow. Sandbox Lab is an AI agent skill for [Gondolin](https://github.com/earendil-works/gondolin) on Apple Silicon Macs.

**Experimental.** The [validation record](docs/validation/README.md) separates real VM runs from simulations and outstanding release checks. Do not use this preview for sensitive workloads.

## Install

Use macOS 14 or later, Node.js 22.19 or later with npm, and qemu-img from QEMU. If you have Homebrew, install missing prerequisites with the corresponding command.

```sh
brew install node
brew install qemu
node --version
qemu-img --version
```

Without Homebrew, use the [Node.js LTS installer](https://nodejs.org/en/download) and the [QEMU macOS installation guide](https://www.qemu.org/download/#macos). Make sure both commands work in the agent's shell. The VM runs on krun. The disk utility creates and verifies project-local overlays.

Check for a previous skill of the same name before installing. Do not overwrite an unrelated installation.

```sh
npx skills list -g
npx skills add wahengchang/sandbox-lab -g
```

Select your agent in the installer. For Codex alone append `-a codex`. The skill has no API key requirement. Your existing agent stays on the Mac. On first use it runs a local bootstrap and a two-boot check. To do that manually with the standard shared installation:

```sh
SKILL="$HOME/.agents/skills/sandbox-lab"
node "$SKILL/scripts/install.mjs"
node "$SKILL/scripts/doctor.mjs"
```

## Try it

From a writable project directory, ask your agent:

> Use Sandbox Lab to clone octocat/Hello-World in an environment called trial. Record the commit, create a small index.html and preview it for me on localhost.

> Export index.html and save trial. Keep it for tomorrow.

> Reopen trial, edit the heading and start the preview again.

See the [walkthrough](examples/two-rounds.md), [command reference](references/commands.md), and [glossary](docs/glossary.md).

## Speed up fixed browser benchmarks

An optional browser recipe installs pinned Chromium, Open Sans, FFmpeg and NSS tools in the VM. A clean, project-local snapshot can start a fresh browser environment for each benchmark run. On an 8 GiB M2 Mac, the median time from runner receipt to the first verified click was **8.80–9.14 s** across five fresh branches and **92.24–92.66 s** across three on-demand installs. The two template builds took 117–124 s each. Each local job exported two screenshots and a short clip and then saved and stopped its VM.

The browser runner supports a fixed ten-click local page and a separate Example Domain smoke test. Give one worker ownership of the VM and let its process wait for completion. See the [browser job instructions](references/browser-jobs.md), [measured results and limits](docs/validation/07-browser.md) and [agent and snapshot comparison](docs/browser-strategy.md).

## Update

```sh
npx skills check -g
npx skills update sandbox-lab -g
```

Close active work before updating. Run install.mjs again if doctor requests verification. Dependencies and local state live outside the installed skill. Never commit .sandbox-lab or share its contents as a trusted image.

## What persists

- One managed VM per Mac and up to five environments and snapshots per project. Each VM uses 2 vCPUs, 1 GiB RAM and a 2 GiB virtual disk. Budget at least 12 GiB free for startup.
- Work under /workspace persists. Restart services after boot. Temporary paths including /root do not survive shutdown.
- Project disks, logs and exports stay under .sandbox-lab. The SDK runtime and project signing keys are under ~/.config/sandbox-lab. The image cache defaults there unless an existing external LAB is bound. A missing bound drive blocks work.
- Only selected copies cross the boundary. The guest runs as root with outbound public HTTP(S). Anything imported may be uploaded. Do not send secrets. There is no host home mount, SSH agent forwarding or automatic credential sharing.
- Local previews last 30 minutes and can be extended or revoked. Unattended environments save after 30 idle minutes. A disconnected agent cannot answer a cleanup question, so the default is retention.

## Development

Run `npm test` on macOS with Node available. See [validation](docs/validation/README.md) for integration fixtures. The product delegates ordinary commands to the pinned official CLI and uses SDK hooks for disk, HTTP and preview control. It has no separate global CLI or login service.

[MIT](LICENSE). The skill downloads dependencies separately. Gondolin and its krun runner declare Apache-2.0. QEMU and the Linux image have separate upstream licenses and are not distributed here.

## Managed skill updates

On Macs enrolled in sync-helper, M2 checks GitHub main every five minutes. Each Mac installs the pinned Codex skill locally and stages locked npm dependencies. Local edits pause that target for review. Machine-specific configuration, VM images, disks and saved sessions stay on their original Mac. Run the first-use checks on each new host before starting a VM.
