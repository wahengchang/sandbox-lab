import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { commandFailure, runGuest } from '../scripts/browser-host.mjs'
import { cancel, journal, parseJob, runJob, status } from '../scripts/browser-job.mjs'

test('unavailable package pins are distinct from installed version drift and generic failures', () => {
  for (const stderr of [
    'browser-guest: Command failed: apk add --no-cache ERROR: unable to select packages:',
    'ERROR: unsatisfiable constraints:',
    'chromium (no such package)',
  ]) {
    assert.equal(commandFailure({ stderr }), 'recipe_unavailable')
  }
  assert.equal(
    commandFailure({ stderr: 'Pinned browser packages do not match' }),
    'recipe_mismatch',
  )
  assert.equal(commandFailure({ stderr: 'apk: temporary error' }), 'command_failed')
})

const project = '/approved-project'
const hash = 'a'.repeat(64)
const spec = (options = {}) =>
  parseJob(
    {
      jobId: 'first',
      projectRef: project,
      environment: 'trial',
      mode: 'cold',
      controller: { id: 'controller', model: 'one' },
      worker: { id: 'worker', model: 'two' },
      ...options,
    },
    project,
  )
function fixture(t) {
  const config = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-job-'))
  t.after(() => fs.rmSync(config, { recursive: true, force: true }))
  const dir = journal(project, config)
  const items = []
  const calls = []
  const host = {
    doctor() {
      calls.push('doctor')
    },
    sample() {
      return { runnerRssBytes: null, hostPressureLevel: 1 }
    },
    recipe: () => ({ sha256: hash, image: 'fixed-image' }),
    list: () => ({ remaining: 5 - items.length, items: structuredClone(items) }),
    start(job, expected, token) {
      calls.push('start')
      let item = items.find((it) => it.name === job.environment)
      if (!item) {
        item = { name: job.environment, id: randomUUID(), kind: 'environment', bytes: 0 }
        items.push(item)
      }
      Object.assign(item, { browserJobToken: token, session: randomUUID(), state: 'running' })
      return structuredClone(item)
    },
    prepare() {
      calls.push('import')
      return '/workspace/import-fresh/browser-guest.mjs'
    },
    guest(name, file, op, target, signal) {
      assert.equal(name, items.find((it) => it.state === 'running').name)
      assert.equal(file, '/workspace/import-fresh/browser-guest.mjs')
      assert.equal(signal.aborted, false)
      calls.push(op)
      return {
        ok: true,
        recipe: 'recipe-v1',
        operation: op,
        target,
        versions: {
          alpine: '3.23.3',
          node: '22.22.0',
          packages: {
            chromium: '149.0-r0',
            ffmpeg: '8.0-r1',
            'font-opensans': '0_git-r1',
            'nss-tools': '3.123.1-r0',
          },
        },
        isolation: {
          namespaceSandbox: true,
          suidSandbox: false,
          pidNamespaces: true,
          networkNamespaces: true,
          seccompBpf: true,
          seccompTsync: true,
          uid: 1000,
          rendererSeccomp: 2,
          rendererAdditionalFilters: 1,
          renderersChecked: 2,
        },
        packagesAlreadyInstalled: false,
        artifacts: ['start.png', 'finish.png', 'clip.mp4'],
        browserReadyMs: 0,
        firstActionMs: target === 'public' ? null : 0,
        actions: target === 'public' ? 0 : 10,
        elapsedMs: 0,
        status: 200,
        guestResources: {
          samples: 0,
          intervalMs: 50,
          minMemoryAvailableBytes: null,
          minDiskAvailableBytes: null,
          cpuBusyTicks: null,
          cpuTotalTicks: null,
          ignored: 'secret',
        },
        pageReadyMs: 0,
      }
    },
    export(name, file) {
      calls.push('export:' + file)
      return { path: '.sandbox-lab/artifacts/test-' + file, sha256: hash, bytes: 10 }
    },
    stop(name, current) {
      calls.push('stop')
      const it = items.find((i) => i.name === name)
      assert.equal(it.session, current.session)
      Object.assign(it, { state: 'stopped', hash, bytes: it.bytes + 100, session: null })
      return structuredClone(it)
    },
    snapshot(name, target, saved) {
      calls.push('snapshot')
      assert.equal(saved.name, name)
      assert.equal(saved.state, 'stopped')
      const it = {
        name: target,
        id: randomUUID(),
        kind: 'snapshot',
        state: 'stopped',
        hash,
        bytes: 100,
      }
      items.push(it)
      return structuredClone(it)
    },
  }
  const run = (options) => runJob(spec(options), dir, host)
  return { host, run, dir, items, calls }
}

test('fixed commands, project scope and explicit identity modes', () => {
  assert.equal(spec().singleAgent, false)
  assert.throws(() => spec({ worker: undefined }), /worker_unavailable/)
  assert.throws(() => spec({ worker: { id: 'controller', model: 'one' } }), /invalid_role/)
  assert.equal(spec({ singleAgent: true, worker: undefined }).worker.id, 'controller')
  for (const extra of [
    { projectRef: '/other' },
    { command: 'id' },
    { target: 'https://example.org/' },
    { preview: true },
    { jobId: '../write' },
    { snapshot: 'old' },
    { mode: 'branch' },
    { timeoutSeconds: 0 },
    { mode: 'build', target: 'public', snapshot: 'snap' },
  ]) {
    assert.throws(() => spec(extra))
  }
})
test('verified cold, same environment resume, clean build, fresh branch and separate public smoke', async (t) => {
  const { run, calls, dir, items } = fixture(t)
  const cold = await run()
  assert.equal(cold.state, 'completed')
  assert.equal(cold.allocatedBytesDelta, 100)
  assert.equal(cold.remainingSlots, 4)
  assert.equal(cold.artifacts.length, 3)
  assert.equal(cold.resources.run.runnerRssBytes, null)
  assert.deepEqual(status(dir, 'first'), cold)
  assert.equal(cold.guest.run.guestResources.minDiskAvailableBytes, null)
  assert.equal(cold.guest.run.guestResources.ignored, undefined)
  assert(cold.timelineMs.firstActionBounds.latest >= cold.timelineMs.firstActionBounds.earliest)
  assert.equal((await run()).duplicate, true)
  assert.equal(calls.filter((op) => op === 'start').length, 1)
  await assert.rejects(run({ environment: 'other' }), /job_id_conflict/)
  const resume = await run({ mode: 'resume', jobId: 'resume' })
  assert.equal(resume.state, 'completed')
  assert.equal(calls.filter((op) => op === 'install').length, 1)
  const build = await run({
    mode: 'build',
    environment: 'build',
    jobId: 'template',
    snapshot: 'v1',
  })
  assert.equal(build.state, 'completed')
  assert.equal(build.snapshot.sha256, hash)
  assert.equal(calls.filter((op) => op === 'check').length, 1)
  const branch = await run({
    mode: 'branch',
    environment: 'fresh',
    jobId: 'branched',
    snapshot: 'v1',
    target: 'public',
  })
  assert.equal(branch.state, 'completed')
  assert.equal(branch.artifacts.length, 0)
  assert.equal(calls.filter((op) => op === 'install').length, 2)
  const snap = items.find((i) => i.name === 'v1')
  snap.hash = 'b'.repeat(64)
  const stale = await run({ mode: 'branch', environment: 'another', jobId: 'bad', snapshot: 'v1' })
  assert.equal(stale.failures[0].code, 'recipe_mismatch')
  assert.equal(calls.filter((op) => op === 'start').length, 4)
})
test('duplicate and competing claims while one guest is busy, cancel during guest', async (t) => {
  const { host, run, dir, calls } = fixture(t)
  const entered = Promise.withResolvers()
  host.guest = (_, __, ___, ____, signal) =>
    new Promise((resolve, reject) => {
      entered.resolve()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  const first = run()
  await entered.promise
  assert.equal((await run()).state, 'running')
  assert.equal((await run({ jobId: 'second', environment: 'other' })).state, 'busy')
  assert.equal(cancel(dir, 'first').state, 'cancellation_requested')
  const final = await first
  assert.equal(final.failures[0].code, 'cancelled')
  assert.equal(final.stopState, 'stopped')
  assert.deepEqual(
    calls.filter((s) => ['start', 'stop'].includes(s)),
    ['start', 'stop'],
  )
})
test('cancel during a noninterruptible prepare waits for it then saves without new work', async (t) => {
  const { host, run, dir, calls } = fixture(t)
  const finish = Promise.withResolvers()
  const entered = Promise.withResolvers()
  host.prepare = () => {
    entered.resolve()
    return finish.promise
  }
  const pending = run()
  await entered.promise
  cancel(dir, 'first')
  finish.resolve('/workspace/import-fresh/browser-guest.mjs')
  const s = await pending
  assert.equal(s.stopState, 'stopped')
  assert.equal(s.failures[0].code, 'cancelled')
  assert.equal(calls.includes('install'), false)
})
test('job timeout checkpoints an owned environment', async (t) => {
  const { host, run } = fixture(t)
  host.guest = (_, __, ___, ____, signal) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  const s = await run({ timeoutSeconds: 1 })
  assert.equal(s.stopState, 'stopped')
  assert.equal(s.failures[0].code, 'timed_out')
})
test('resource, guest, transfer and save failures retain evidence, never publish a failed build', async (t) => {
  const cases = [
    ['doctor', 'storage_unavailable', 'not_started'],
    ['start', 'disk_space', 'not_started'],
    ['start', 'memory_pressure', 'not_started'],
    ['guest', 'browser_launch_failed', 'stopped'],
    ['guest', 'redirect_blocked', 'stopped'],
    ['export', 'integrity_failure', 'stopped'],
    ['stop', 'command_failed', 'running'],
  ]
  for (const [method, failure, stopState] of cases) {
    const { host, run, calls } = fixture(t)
    host[method] = () => {
      throw Error(failure)
    }
    const job = method === 'stop' ? { mode: 'build', snapshot: 'snap' } : {}
    const s = await run(job)
    assert.equal(s.failures[0].code, failure)
    assert.equal(s.stopState, stopState)
    assert.equal(s.state, stopState === 'running' ? 'recovery_required' : 'failed')
    assert.equal(calls.includes('snapshot'), false)
  }
})
test('full slots, unmanaged and modified environments cannot be adopted', async (t) => {
  const { run, items, calls } = fixture(t)
  items.push({
    name: 'existing',
    id: 'old',
    kind: 'environment',
    bytes: 10,
    state: 'stopped',
    hash,
  })
  assert.equal(
    (await run({ mode: 'resume', environment: 'existing' })).failures[0].code,
    'unapproved_source',
  )
  assert.equal(
    (await run({ jobId: 'again', environment: 'existing' })).failures[0].code,
    'name_in_use',
  )
  for (let i = 0; i < 4; i++) items.push({ name: 'entry' + i, state: 'stopped', bytes: 1 })
  assert.equal((await run({ jobId: 'full' })).failures[0].code, 'quota_full')
  assert.equal(calls.includes('start'), false)
})
test('ambiguous launch, exchange of session, worker process loss', async (t) => {
  const { host, run, calls, dir } = fixture(t)
  host.start = () => {
    throw Error('command_failed')
  }
  const s = await run()
  assert.equal(s.state, 'recovery_required')
  assert.equal(s.stopState, 'unconfirmed')
  assert.equal(calls.includes('stop'), false)
  const { host: h, run: run2, items, calls: calls2 } = fixture(t)
  h.prepare = () => {
    items[0].session = 'different'
    throw Error('identity_changed')
  }
  assert.equal((await run2()).state, 'recovery_required')
  assert.equal(calls2.includes('stop'), false)
  const loc = path.dirname(s.evidence)
  fs.writeFileSync(loc + '/status.json', JSON.stringify({ state: 'running' }))
  fs.writeFileSync(
    loc + '/owner.json',
    JSON.stringify({ pid: process.pid, started: 'other-process' }),
  )
  assert.equal(status(dir, 'first').failure, 'worker_interrupted')
})

test('a cancelled guest invocation receives SIGTERM and the client drains after cleanup', async (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-cancel-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'stub.mjs')
  fs.writeFileSync(
    file,
    `
    const stay = setInterval(() => {}, 1000)
    process.on('SIGTERM', () => setTimeout(() => {
      console.log('finished cleanup')
      clearInterval(stay)
    }, 60))
    console.log('ready')
  `,
  )
  const signal = new AbortController()
  const entered = Promise.withResolvers()
  const observed = []
  const execute = (args, deadline) =>
    new Promise((resolve, reject) => {
      let nodeArgs
      if (args[0] === 'timeout') {
        assert.deepEqual(args.slice(0, 6), ['timeout', '-k', '8', '3', 'node', '--import'])
        nodeArgs = args.slice(5)
      } else {
        assert.equal(path.dirname(args.at(-1)), dir)
        assert.match(path.basename(args.at(-1)), /^cancel-[0-9a-f-]{36}$/)
        nodeArgs = args.slice(1)
      }
      const child = execFile(process.execPath, nodeArgs, { timeout: deadline }, (err, stdout) => {
        if (err) reject(err)
        else {
          observed.push(stdout.trim())
          resolve(stdout)
        }
      })
      if (args[0] === 'timeout') child.stdout.once('data', () => entered.resolve())
    })
  const operation = runGuest(file, 'run', 'local', signal.signal, 2500, execute)
  await entered.promise
  signal.abort()
  const output = await operation
  assert.match(output, /finished cleanup/)
  assert.equal(observed.length, 2)
})
