import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { failure, mkdir } from './common.mjs'
export const clis = ['agy', 'opencode', 'codex', 'claude']
const defaultModels = { agy: 'gemini-4-hydrogen-low', claude: 'sonnet' }
const codexSubcommands = ['resume', 'fork', 'review', 'help']
const baseEnv = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'LOGNAME']
const claudeEnv = ['HOME', 'CLAUDE_CONFIG_DIR']
const vmGuide = (name) =>
  `You work inside the Linux VM "${name}". Run every command only through the helper "sandbox-vm", for example: sandbox-vm uname -m . ` +
  'Never run commands on this Mac. Keep files under /workspace in the VM. Task: '
const shimPath = path.join(import.meta.dirname, 'vm-shim.mjs')
const quote = (v) => "'" + String(v).replaceAll("'", "'\\''") + "'"
const xdg = (run) => ({
  XDG_CONFIG_HOME: run + '/cfg',
  XDG_DATA_HOME: run + '/data',
  XDG_STATE_HOME: run + '/state',
  XDG_CACHE_HOME: run + '/cache',
})
function checkTask(task, cli) {
  assert(typeof task === 'string' && task.trim(), 'WORKER_TASK: task is required')
  assert(!task.startsWith('-'), 'WORKER_TASK: task must not start with a dash')
  assert(!task.includes('\0'), 'WORKER_TASK: task contains a null byte')
  // codex exec would parse a prompt equal to one of its subcommand names as that subcommand.
  assert(
    !(cli === 'codex' && codexSubcommands.includes(task.trim().toLowerCase())),
    'WORKER_TASK: task must not equal a codex exec subcommand name',
  )
}
function checkModel(model) {
  if (model === undefined) return
  assert(
    typeof model === 'string' && model.length <= 200 && /^[A-Za-z0-9][\w./:@-]*$/.test(model),
    'WORKER_MODEL: unsupported model name',
  )
}
const inside = (parent, child) => {
  const r = path.relative(parent, child)
  return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r))
}
// Pure: describes the isolated launch without touching the filesystem.
// run is a fresh per-run directory and cwd a fresh empty working directory.
export function plan({ cli, task, model, authHome = os.homedir(), run, cwd, env = process.env, vm, node = process.execPath }) {
  assert(clis.includes(cli), 'WORKER_CLI: choose one of ' + clis.join(', '))
  checkTask(task, cli)
  model ??= defaultModels[cli]
  assert(cli !== 'opencode' || model, 'WORKER_MODEL: opencode needs --model PROVIDER/MODEL')
  checkModel(model)
  assert(path.isAbsolute(run) && path.isAbsolute(cwd), 'WORKER_DIRS: absolute run and cwd required')
  run = path.resolve(run)
  cwd = path.resolve(cwd)
  assert(!inside(run, cwd) && !inside(cwd, run), 'WORKER_DIRS: run and cwd must be separate')
  const keep = cli === 'claude' ? [...baseEnv, ...claudeEnv] : baseEnv
  const clean = Object.fromEntries(keep.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]))
  const out = { cli, cwd, dirs: [], links: [], files: [] }
  if (vm) {
    assert(vm.name && vm.id && vm.project && vm.home, 'WORKER_VM: name, id, project and home are required')
    // The bound values live in the wrapper, not in the worker's environment.
    const bound = {
      SANDBOX_LAB_VM_NAME: vm.name,
      SANDBOX_LAB_VM_ID: vm.id,
      SANDBOX_LAB_PROJECT: vm.project,
      SANDBOX_LAB_VM_HOME: vm.home,
      ...(vm.config ? { SANDBOX_LAB_CONFIG: vm.config } : {}),
    }
    const vars = Object.entries(bound).map(([k, v]) => `${k}=${quote(v)}`).join(' ')
    out.dirs.push(run + '/bin')
    out.files.push({
      to: run + '/bin/sandbox-vm',
      mode: 0o755,
      content: `#!/bin/sh\nexec /usr/bin/env ${vars} ${quote(node)} ${quote(shimPath)} "$@"\n`,
    })
    clean.PATH = run + '/bin' + (clean.PATH ? ':' + clean.PATH : '')
  }
  const prompt = vm ? vmGuide(vm.name) + task : task
  if (cli === 'agy') {
    // AGY only reads a file token when it believes it runs in an SSH session; otherwise it uses the Keychain.
    const token = authHome + '/.gemini/antigravity-cli/antigravity-oauth-token'
    out.dirs.push(run + '/home/.gemini/antigravity-cli')
    out.links.push({ from: token, to: run + '/home/.gemini/antigravity-cli/antigravity-oauth-token' })
    return {
      ...out,
      command: 'agy',
      args: [
        '--no-server',
        '--settings',
        '{"toolPermission":"request-review"}',
        '--model',
        model,
        '-p',
        prompt,
      ],
      env: {
        ...clean,
        HOME: run + '/home',
        SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22',
        SSH_CLIENT: '127.0.0.1 1 22',
      },
    }
  }
  if (cli === 'claude')
    return {
      ...out,
      command: 'claude',
      args: [
        '-p',
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--model',
        model,
        ...(vm ? ['--allowedTools=Bash(sandbox-vm:*)'] : []),
        prompt,
      ],
      env: clean,
    }
  if (cli === 'codex') {
    const auth = authHome + '/.codex/auth.json'
    out.dirs.push(run + '/home', run + '/codex', ...Object.values(xdg(run)))
    out.links.push({ from: auth, to: run + '/codex/auth.json' })
    return {
      ...out,
      command: 'codex',
      args: ['exec', '--ephemeral', '--skip-git-repo-check', ...(vm ? ['-s', 'danger-full-access'] : []), ...(model ? ['-m', model] : []), prompt],
      env: { ...clean, HOME: run + '/home', CODEX_HOME: run + '/codex', ...xdg(run) },
    }
  }
  const auth = authHome + '/.local/share/opencode/auth.json'
  out.dirs.push(run + '/home', run + '/data/opencode', run + '/cfg', run + '/state', run + '/cache')
  out.links.push({ from: auth, to: run + '/data/opencode/auth.json' })
  return {
    ...out,
    command: 'opencode',
    args: ['run', '--pure', '-m', model, prompt],
    env: { ...clean, HOME: run + '/home', ...xdg(run) },
  }
}
// Read-only prerequisite checks. Nothing is created here.
function verify(p) {
  for (const { from } of p.links) {
    const s = fs.statSync(from, { throwIfNoEntry: false })
    assert(s?.isFile(), 'WORKER_AUTH: missing credential file for ' + p.cli)
  }
}
function prepare(p) {
  for (const dir of p.dirs) mkdir(dir)
  for (const { from, to } of p.links) fs.symlinkSync(from, to)
  for (const { to, mode, content } of p.files) fs.writeFileSync(to, content, { mode })
}
const removeAll = (dirs) => {
  for (const d of dirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 })
    } catch (e) {
      console.error(JSON.stringify({ warning: 'WORKER_CLEANUP: could not remove ' + d, detail: e.code }))
    }
  }
}
export async function launch(
  options,
  { timeoutSeconds = 600, keep = false, stdio, tmpDir, signals = ['SIGINT', 'SIGTERM'] } = {},
) {
  assert(
    Number.isInteger(timeoutSeconds) && timeoutSeconds > 0 && timeoutSeconds <= 86400,
    'WORKER_TIMEOUT: whole seconds from 1 to 86400',
  )
  // Validate everything before any directory exists.
  const dry = plan({ ...options, run: '/worker-run', cwd: '/worker-cwd' })
  verify(dry)
  const tmp = tmpDir ?? fs.realpathSync(os.tmpdir())
  const made = []
  let p, run
  try {
    // Only workers with a per-run home need a run directory.
    if (dry.dirs.length) made.push((run = fs.mkdtempSync(`${tmp}/worker-${options.cli}-`)))
    else run = `${tmp}/worker-${options.cli}-unused`
    const cwd = fs.mkdtempSync(`${tmp}/worker-cwd-`)
    made.push(cwd)
    p = plan({ ...options, run, cwd })
    verify(p)
    prepare(p)
  } catch (e) {
    removeAll(made)
    throw e
  }
  const child = spawn(p.command, p.args, {
    cwd: p.cwd,
    env: p.env,
    stdio: stdio ?? ['ignore', 'inherit', 'inherit'],
    detached: true,
  })
  // The worker leads its own process group so a kill also reaches its descendants.
  const killGroup = () => {
    if (!child.pid) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {}
    }
  }
  let timedOut = false,
    interrupted
  const timer = setTimeout(() => {
    timedOut = true
    killGroup()
  }, timeoutSeconds * 1000)
  const handlers = signals.map((s) => [
    s,
    () => {
      interrupted ??= s
      killGroup()
    },
  ])
  for (const [s, h] of handlers) process.on(s, h)
  const finish = () => {
    clearTimeout(timer)
    for (const [s, h] of handlers) process.off(s, h)
    killGroup()
    if (!keep) removeAll(made)
  }
  return new Promise((resolve, reject) => {
    child.once('error', (e) => {
      finish()
      reject(e)
    })
    child.once('close', (code, signal) => {
      finish()
      if (timedOut) return reject(new Error('WORKER_TIMEOUT: worker was killed'))
      resolve({ code, signal, interrupted, kept: keep ? { run: p.dirs.length ? run : undefined, cwd: p.cwd } : undefined })
    })
  })
}
export function parse(argv) {
  const [op, cli, ...rest] = argv
  const o = { op, cli, flags: {} }
  const known = new Set(['task', 'model', 'timeout', 'vm'])
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--keep' || a === '--dry-run') o.flags[a.slice(2)] = true
    else if (a.startsWith('--') && known.has(a.slice(2))) {
      assert(i + 1 < rest.length, 'WORKER_ARGS: missing value for ' + a)
      o.flags[a.slice(2)] = rest[++i]
    } else assert.fail('WORKER_ARGS: unknown argument ' + a)
  }
  return o
}
async function main() {
  const { op, cli, flags } = parse(process.argv.slice(2))
  assert(op === 'run', 'WORKER_ARGS: usage: run <agy|opencode|codex|claude> --task TEXT')
  const options = { cli, task: flags.task, model: flags.model }
  if (flags.vm !== undefined) {
    assert(flags.vm.trim(), 'WORKER_VM: VM name is required')
    const project = process.env.SANDBOX_LAB_PROJECT
    assert(project, 'WORKER_VM: set SANDBOX_LAB_PROJECT to the project that owns the VM')
    const lab = path.join(import.meta.dirname, 'environment.mjs')
    const list = JSON.parse(execFileSync(process.execPath, [lab, 'list'], { env: process.env, encoding: 'utf8' }))
    const entry = list.items.find((i) => i.name === flags.vm)
    assert(entry?.state === 'running', 'WORKER_VM: VM ' + flags.vm + ' is not running')
    options.vm = { name: entry.name, id: entry.id, project: list.project, home: os.homedir(), config: process.env.SANDBOX_LAB_CONFIG }
  }
  const timeoutSeconds = flags.timeout === undefined ? undefined : Number(flags.timeout)
  assert(
    timeoutSeconds === undefined ||
      (Number.isInteger(timeoutSeconds) && timeoutSeconds > 0 && timeoutSeconds <= 86400),
    'WORKER_TIMEOUT: whole seconds from 1 to 86400',
  )
  if (flags['dry-run']) {
    const p = plan({ ...options, run: '/tmp/worker-RUN', cwd: '/tmp/worker-CWD' })
    console.log(JSON.stringify(p, null, 2))
    return
  }
  const r = await launch(options, { timeoutSeconds, keep: flags.keep })
  if (r.kept) console.error(JSON.stringify({ kept: r.kept }))
  process.exitCode = r.interrupted ? (r.interrupted === 'SIGINT' ? 130 : 143) : (r.code ?? 1)
}
if (import.meta.main) main().catch(failure)
