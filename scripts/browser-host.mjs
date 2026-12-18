import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { cmd, hash, imageID, root } from './common.mjs'
import { scan } from './workspace.mjs'

const exec = promisify(execFile)
const driver = root + '/scripts/browser-guest.mjs'
const manager = root + '/scripts/environment.mjs'
const digest = /^[0-9a-f]{64}$/
const failures = [
  [/Machine busy|Busy or saving/, 'busy'],
  [/Browser transfer timed out/, 'transfer_timed_out'],
  [/Quota full/, 'quota_full'],
  [/Need 2 GiB|Insufficient space/, 'disk_space'],
  [/CPU or memory pressure/, 'memory_pressure'],
  [/LAB_UNAVAILABLE|diskutil/, 'storage_unavailable'],
  [/Truncated or changed file|Output changed|Disk integrity mismatch/, 'integrity_failure'],
  [
    /Browser start precondition|Browser session changed|Snapshot source changed/,
    'identity_changed',
  ],
  [/net::ERR_CERT|CERT_AUTHORITY_INVALID/, 'browser_tls_failure'],
  [/did not confirm|namespaced, seccomp|browser account is missing/, 'browser_isolation_failed'],
  [
    /Chromium DevTools pipe closed|Failed to move to new namespace|No usable sandbox/,
    'browser_launch_failed',
  ],
  [/Pinned browser packages|version does not match/, 'recipe_mismatch'],
  [/unable to select packages|unsatisfiable constraints|no such package/i, 'recipe_unavailable'],
  [/blocked by client|BlockedByClient|ERR_BLOCKED_BY_CLIENT/i, 'navigation_blocked'],
]

export function commandFailure(error) {
  const diagnostic = String(error.stderr || '') + String(error.stdout || '')
  const code = failures.find(([pattern]) => pattern.test(diagnostic))?.[1]
  return code || (error.killed ? 'command_timed_out' : 'command_failed')
}

async function json(file, args, env, timeout = 180000) {
  const running = exec(file, args, {
    env,
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 256 * 1024,
    encoding: 'utf8',
  })
  let stdout
  try {
    stdout = (await running).stdout
  } catch (e) {
    throw Error(commandFailure(e))
  }
  try {
    return JSON.parse(stdout.trim())
  } catch {
    throw Error('invalid_command_output')
  }
}

// The socket client has no guest cancel message. The trusted preload asks the fixed
// driver to clean up on SIGTERM, and the guest watchdog covers a lost client.
export async function runGuest(file, command, target, signal, timeout, execute) {
  signal.throwIfAborted()
  const marker = path.join(path.dirname(file), 'cancel-' + randomUUID())
  const watch = `
    import { existsSync } from 'node:fs'
    const timer = setInterval(() => {
      if (!existsSync(${JSON.stringify(marker)})) return
      clearInterval(timer)
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 8000).unref()
      process.kill(process.pid, 'SIGTERM')
    }, 100).unref()
  `
  const seconds = String(Math.max(1, Math.ceil(timeout / 1000)))
  const deadline = Number(seconds) * 1000 + 12000
  const argv = [
    'timeout',
    '-k',
    '8',
    seconds,
    'node',
    '--import',
    'data:text/javascript,' + encodeURIComponent(watch),
    file,
    command,
    target,
  ]
  let cancellation
  const cancel = () => {
    // This file belongs to the random import directory and one command invocation.
    // Exclusive creation also refuses existing symlinks.
    const write =
      "require('node:fs').writeFileSync(process.argv[1], '', { flag: 'wx', mode: 0o600 }); console.log('{}')"
    cancellation = execute(['node', '-e', write, marker], 5000).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await execute(argv, deadline)
  } finally {
    signal.removeEventListener('abort', cancel)
    // Draining both socket clients leaves the manager free to verify and save.
    await cancellation
  }
}

export function localHost(project) {
  const env = { ...process.env, SANDBOX_LAB_PROJECT: project }
  delete env.SANDBOX_LAB_EXPECT_SESSION
  let cache = null
  let runner = null
  let session = null
  const lab = (args, timeout) =>
    json(
      process.execPath,
      [manager, ...args],
      {
        ...env,
        ...(session && { SANDBOX_LAB_EXPECT_SESSION: session }),
      },
      timeout,
    )
  return {
    recipe: () => ({ sha256: hash(driver), image: imageID }),
    async doctor() {
      const r = await json(process.execPath, [root + '/scripts/doctor.mjs'], env)
      cache = r.config.cache
    },
    list: () => lab(['list']),
    async start(job, expected, token) {
      const base = job.mode === 'branch' ? job.snapshot : ''
      const it = await lab([
        'browser-start',
        job.environment,
        base,
        JSON.stringify({ mode: job.mode, expected, token }),
      ])
      session = it.session
      runner = it.runner
      return it
    },
    async prepare(name, recipe) {
      const manifest = scan(driver)
      assert(
        manifest.files.length === 1 &&
          !manifest.excluded.length &&
          manifest.files[0].hash === recipe.sha256,
        'recipe_changed',
      )
      const info = await lab(['import', name, driver, manifest.token])
      assert(
        /^\/workspace\/import-[0-9a-f-]{36}$/.test(info.dest) && info.count === 1,
        'import_failed',
      )
      return info.dest + '/browser-guest.mjs'
    },
    async guest(name, file, command, target, signal, timeout) {
      const execute = async (argv, deadline) => {
        const now = await lab(['session', name], 5000)
        assert(now.session === session && session, 'identity_changed')
        return json(
          now.cli,
          ['exec', '--sock', session, '--', ...argv],
          { ...env, GONDOLIN_SESSIONS_DIR: now.sessionsDir },
          deadline,
        )
      }
      const result = await runGuest(file, command, target, signal, timeout, execute)
      assert(result.ok === true, 'guest_failure')
      return result
    },
    async export(name, file) {
      const result = await lab(['export', name, '/workspace/' + file])
      const relative = path.relative(project, result.dest)
      assert(
        relative.startsWith('.sandbox-lab/artifacts/') &&
          path.dirname(relative) === '.sandbox-lab/artifacts' &&
          path.basename(relative).endsWith('-' + file) &&
          fs.realpathSync(result.dest) === result.dest,
        'invalid_export',
      )
      const st = fs.statSync(result.dest)
      assert(
        st.isFile() &&
          st.nlink === 1 &&
          st.size > 0 &&
          st.size === result.bytes &&
          digest.test(result.sha256) &&
          hash(result.dest) === result.sha256,
        'integrity_failure',
      )
      return { path: relative, bytes: st.size, sha256: result.sha256 }
    },
    async stop(name, current) {
      session = current.session
      const saved = await lab(['stop', name])
      runner = null
      return saved
    },
    snapshot(name, target, it) {
      return lab(['snapshot', name, target, it.id, it.hash])
    },
    sample() {
      const read = (fn) => {
        try {
          return fn()
        } catch {
          return null
        }
      }
      const free = (p) =>
        read(() => {
          const st = fs.statfsSync(p)
          return st.bavail * st.bsize
        })
      const usage = runner
        ? read(() =>
            cmd('/bin/ps', '-p', String(runner), '-o', 'rss=,%cpu=')
              .trim()
              .split(/\s+/)
              .map(Number),
          )
        : null
      return {
        projectFreeBytes: free(project),
        cacheFreeBytes: cache ? free(cache) : null,
        hostPressureLevel: read(() =>
          Number(cmd('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level')),
        ),
        runnerRssBytes: usage?.length === 2 ? usage[0] * 1024 : null,
        runnerCpuPercent: usage?.length === 2 ? usage[1] : null,
      }
    },
  }
}
