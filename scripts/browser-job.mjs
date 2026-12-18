import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { atomic, cmd, home, read, sha } from './common.mjs'
import { project } from './store.mjs'
import { localHost } from './browser-host.mjs'

const namePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/
const name = (v) => typeof v === 'string' && namePattern.test(v)
const fields = (v, keys) =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k))
const safeNumber = (v) => Number.isFinite(v) && v >= 0
const files = ['start.png', 'finish.png', 'clip.mp4']

export function parseJob(v, projectRoot) {
  assert(
    fields(v, [
      'jobId',
      'projectRef',
      'mode',
      'environment',
      'target',
      'snapshot',
      'controller',
      'worker',
      'timeoutSeconds',
      'singleAgent',
      'requestedAt',
    ]),
    'invalid_job',
  )
  assert(v.projectRef === projectRoot && name(v.jobId) && name(v.environment), 'invalid_job')
  assert(['build', 'cold', 'branch', 'resume'].includes(v.mode), 'invalid_job')
  const target = v.target === undefined ? 'local' : v.target
  assert(
    ['local', 'public'].includes(target) && (v.mode !== 'build' || target === 'local'),
    'invalid_target',
  )
  if (['build', 'branch'].includes(v.mode))
    assert(name(v.snapshot) && v.snapshot !== v.environment, 'invalid_snapshot')
  else assert(v.snapshot === undefined, 'invalid_snapshot')
  const singleAgent = v.singleAgent === undefined ? false : v.singleAgent
  assert(typeof singleAgent === 'boolean', 'invalid_job')
  const role = (r) => {
    assert(
      fields(r, ['id', 'model']) &&
        typeof r.id === 'string' &&
        /^[\w./:-]{1,128}$/.test(r.id) &&
        typeof r.model === 'string' &&
        /^[\w./: +()-]{1,120}$/.test(r.model),
      'invalid_role',
    )
    return { id: r.id, model: r.model }
  }
  const controller = role(v.controller)
  if (!v.worker && !singleAgent) throw Error('worker_unavailable')
  const worker = role(v.worker ?? controller)
  assert(
    singleAgent
      ? controller.id === worker.id && controller.model === worker.model
      : controller.id !== worker.id,
    'invalid_role',
  )
  const timeoutSeconds = v.timeoutSeconds === undefined ? 600 : v.timeoutSeconds
  assert(
    Number.isInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= 3600,
    'invalid_timeout',
  )
  const requestedAt = v.requestedAt ?? null
  if (requestedAt !== null)
    assert(
      typeof requestedAt === 'string' &&
        requestedAt.length <= 40 &&
        safeNumber(Date.parse(requestedAt)) &&
        Date.parse(requestedAt) <= Date.now(),
      'invalid_requested_time',
    )
  return {
    jobId: v.jobId,
    projectRef: projectRoot,
    mode: v.mode,
    environment: v.environment,
    target,
    snapshot: v.snapshot ?? null,
    controller,
    worker,
    timeoutSeconds,
    singleAgent,
    requestedAt,
  }
}

// Job claims and recipe receipts live in the operator's private configuration, outside project input.
function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = fs.lstatSync(dir)
  assert(
    st.isDirectory() &&
      fs.realpathSync(dir) === dir &&
      st.uid === process.getuid() &&
      (st.mode & 0o077) === 0,
    'unsafe_job_directory',
  )
  return dir
}
export function journal(root, config = home) {
  const base = privateDir(path.join(config, 'browser-jobs'))
  return privateDir(path.join(base, sha(root)))
}
function jobPath(dir, id) {
  assert(name(id), 'invalid_job')
  return path.join(dir, 'job-' + id + '-' + sha(id).slice(0, 16))
}
function processStart(pid) {
  try {
    return cmd('/bin/ps', '-p', String(pid), '-o', 'lstart=')
  } catch {
    return null
  }
}
export function status(dir, id) {
  const loc = jobPath(dir, id)
  assert(fs.existsSync(loc), 'unknown_job')
  const f = loc + '/status.json'
  if (!fs.existsSync(f)) return { jobId: id, state: 'claim_unconfirmed' }
  const summary = read(f)
  if (summary.state === 'running') {
    const owner = read(loc + '/owner.json')
    if (!owner.started || processStart(owner.pid) !== owner.started) {
      return {
        ...summary,
        state: 'recovery_required',
        failure: 'worker_interrupted',
        stopState: 'unconfirmed',
      }
    }
  }
  return summary
}
export function cancel(dir, id) {
  const current = status(dir, id)
  if (['running', 'claim_unconfirmed'].includes(current.state)) {
    fs.writeFileSync(jobPath(dir, id) + '/cancel', '', { mode: 0o600 })
    return { jobId: id, state: 'cancellation_requested' }
  }
  return current
}
function approvedSource(dir, job, inventory, recipe) {
  const source = job.mode === 'branch' ? job.snapshot : job.environment
  const found = inventory.items.find((it) => it.name === source)
  const file = path.join(dir, 'receipt-' + sha(source) + '.json')
  assert(found && found.state === 'stopped' && fs.existsSync(file), 'unapproved_source')
  const r = read(file)
  assert(
    r.id === found.id &&
      r.hash === found.hash &&
      r.kind === found.kind &&
      r.kind === (job.mode === 'branch' ? 'snapshot' : 'environment') &&
      r.recipe.sha256 === recipe.sha256 &&
      r.recipe.image === recipe.image,
    'recipe_mismatch',
  )
  return { id: found.id, hash: found.hash }
}
function receipt(dir, it, recipe) {
  assert(
    it?.state === 'stopped' &&
      typeof it.id === 'string' &&
      name(it.name) &&
      /^[a-f0-9]{64}$/.test(it.hash),
    'save_unconfirmed',
  )
  atomic(path.join(dir, 'receipt-' + sha(it.name) + '.json'), {
    id: it.id,
    kind: it.kind,
    hash: it.hash,
    recipe,
  })
}
function code(e) {
  const reason = String(e?.message)
  return /^[a-z][a-z_]{0,55}$/.test(reason) ? reason : 'operation_failed'
}
const allocated = (inv) => inv.items.reduce((n, it) => n + it.bytes, 0)
function sample(summary, host, phase) {
  const entry = (summary.resources[phase] ??= {})
  const values = host.sample()
  for (const [key, v] of Object.entries(values)) {
    entry[key] ??= null
    if (safeNumber(v)) {
      const before = entry[key]
      entry[key] = { min: Math.min(before?.min ?? v, v), max: Math.max(before?.max ?? v, v) }
    }
  }
}

// Copy only the fixed driver's evidence fields. Site text and guest stderr stay out of job records.
function guestEvidence(result, operation, target) {
  const verify = (condition) => assert(condition, 'invalid_guest_result')
  const version = (value) => {
    verify(typeof value === 'string' && /^[0-9][0-9a-zA-Z._+~-]{0,79}$/.test(value))
    return value
  }
  verify(
    result?.ok === true &&
      result.operation === operation &&
      result.target === target &&
      typeof result.recipe === 'string' &&
      /^[a-zA-Z0-9._-]{1,80}$/.test(result.recipe) &&
      Number.isSafeInteger(result.elapsedMs) &&
      result.elapsedMs >= 0,
  )
  const versions = {
    alpine: version(result.versions?.alpine),
    node: version(result.versions?.node),
    packages: {},
  }
  for (const pkg of ['chromium', 'ffmpeg', 'font-opensans', 'nss-tools']) {
    versions.packages[pkg] = version(result.versions.packages?.[pkg])
  }
  const resources = result.guestResources
  verify(
    resources &&
      Number.isSafeInteger(resources.samples) &&
      resources.samples >= 0 &&
      Number.isSafeInteger(resources.intervalMs) &&
      resources.intervalMs > 0,
  )
  const guestResources = { samples: resources.samples, intervalMs: resources.intervalMs }
  for (const key of [
    'minMemoryAvailableBytes',
    'minDiskAvailableBytes',
    'cpuBusyTicks',
    'cpuTotalTicks',
  ]) {
    const n = resources[key]
    verify(n === null || (Number.isSafeInteger(n) && n >= 0))
    guestResources[key] = n
  }
  const out = { recipe: result.recipe, versions, elapsedMs: result.elapsedMs, guestResources }
  if (operation === 'install') {
    verify(typeof result.packagesAlreadyInstalled === 'boolean')
    out.packagesAlreadyInstalled = result.packagesAlreadyInstalled
    return out
  }
  const iso = result.isolation
  verify(
    iso &&
      (iso.namespaceSandbox === true || iso.suidSandbox === true) &&
      iso.rendererSeccomp === 2 &&
      [iso.uid, iso.rendererAdditionalFilters, iso.renderersChecked].every(
        (n) => Number.isSafeInteger(n) && n > 0,
      ),
  )
  out.isolation = {}
  for (const key of ['pidNamespaces', 'networkNamespaces', 'seccompBpf', 'seccompTsync']) {
    verify(iso[key] === true)
    out.isolation[key] = true
  }
  for (const key of ['namespaceSandbox', 'suidSandbox']) {
    verify(typeof iso[key] === 'boolean')
    out.isolation[key] = iso[key]
  }
  for (const key of ['uid', 'rendererSeccomp', 'rendererAdditionalFilters', 'renderersChecked'])
    out.isolation[key] = iso[key]
  const offset = (v) => {
    verify(Number.isSafeInteger(v) && v >= 0 && v <= out.elapsedMs)
    return v
  }
  out.browserReadyMs = offset(result.browserReadyMs)
  if (operation === 'run' && target === 'local') {
    verify(result.actions === 10 && JSON.stringify(result.artifacts) === JSON.stringify(files))
    out.actions = result.actions
    out.firstActionMs = offset(result.firstActionMs)
    verify(out.browserReadyMs <= out.firstActionMs)
  } else if (operation === 'run') {
    verify(result.actions === 0 && result.firstActionMs === null)
    out.actions = 0
    out.firstActionMs = null
    out.pageReadyMs = offset(result.pageReadyMs)
    verify(out.browserReadyMs <= out.pageReadyMs)
    verify(Number.isInteger(result.status) && result.status >= 200 && result.status < 300)
    out.status = result.status
    if (typeof result.blockedRequests === 'boolean') out.blockedRequests = result.blockedRequests
  }
  return out
}

function bounds(request, finish, total, offset) {
  // Round outwards by one millisecond because the guest and host round separately.
  return {
    earliest: Math.max(request, request + offset - 1),
    latest: Math.min(finish, finish - total + offset + 1),
  }
}

export async function runJob(job, dir, host, emit = () => {}, interruption) {
  const received = Date.now()
  const begin = performance.now()
  const loc = jobPath(dir, job.jobId)
  try {
    fs.mkdirSync(loc, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    const spec = loc + '/request.json'
    if (fs.existsSync(spec)) assert.deepEqual(read(spec), job, 'job_id_conflict')
    return { ...status(dir, job.jobId), duplicate: true }
  }
  atomic(loc + '/request.json', job)
  const token = randomUUID()
  atomic(loc + '/owner.json', { pid: process.pid, started: processStart(process.pid), token })
  const elapsed = () => Math.round(performance.now() - begin)
  const s = {
    jobId: job.jobId,
    environment: job.environment,
    mode: job.mode,
    target: job.target,
    controller: job.controller,
    worker: job.worker,
    singleAgent: job.singleAgent,
    state: 'running',
    phase: 'preflight',
    receivedAt: new Date(received).toISOString(),
    dispatchDelayMs: job.requestedAt ? received - Date.parse(job.requestedAt) : null,
    evidence: loc + '/status.json',
    timelineMs: { received: 0 },
    resources: {},
    artifacts: [],
    failures: [],
    stopState: 'not_started',
    allocatedBytesDelta: null,
    remainingSlots: null,
    recipe: null,
  }
  const persist = () => atomic(loc + '/status.json', s)
  const stage = (v) => {
    sample(s, host, s.phase)
    s.phase = v
    sample(s, host, v)
    try {
      persist()
    } catch {
      // Losing telemetry must never prevent the one owned VM from being saved.
      if (v !== 'save') throw Error('journal_unavailable')
      s.failures.push({ phase: 'save', code: 'journal_unavailable' })
    }
  }
  persist()
  const abort = new AbortController()
  const cancelIfRequested = () => {
    if (fs.existsSync(loc + '/cancel')) abort.abort(Error('cancelled'))
  }
  const interrupted = () => abort.abort(Error('cancelled'))
  const timeout = setTimeout(() => abort.abort(Error('timed_out')), job.timeoutSeconds * 1000)
  const watcher = fs.watch(loc, (_, file) => {
    if (!file || file === 'cancel') cancelIfRequested()
  })
  watcher.on('error', () => abort.abort(Error('journal_unavailable')))
  interruption?.addEventListener('abort', interrupted, { once: true })
  if (interruption?.aborted) interrupted()
  const check = () => {
    cancelIfRequested()
    if (elapsed() >= job.timeoutSeconds * 1000) abort.abort(Error('timed_out'))
    abort.signal.throwIfAborted()
  }
  const timer = setInterval(() => sample(s, host, s.phase), 2000)
  let before,
    attempted = false,
    owner,
    after,
    saved
  let workOK = false
  let startUnconfirmed = false
  try {
    check()
    await host.doctor()
    before = await host.list()
    s.recipe = host.recipe()
    assert(!before.items.some((it) => ['running', 'starting', 'saving'].includes(it.state)), 'busy')
    const needs = { build: 2, branch: 1, cold: 1, resume: 0 }
    assert(before.remaining >= needs[job.mode], 'quota_full')
    if (job.mode !== 'resume')
      assert(!before.items.some((it) => it.name === job.environment), 'name_in_use')
    if (job.mode === 'build')
      assert(!before.items.some((it) => it.name === job.snapshot), 'name_in_use')
    const expected = ['branch', 'resume'].includes(job.mode)
      ? approvedSource(dir, job, before, s.recipe)
      : null
    check()
    stage('start')
    attempted = true
    try {
      owner = await host.start(job, expected, token)
    } catch (e) {
      startUnconfirmed = ![
        'busy',
        'quota_full',
        'disk_space',
        'memory_pressure',
        'identity_changed',
        'storage_unavailable',
        'integrity_failure',
      ].includes(code(e))
      throw e
    }
    assert(owner.browserJobToken === token && owner.session, 'identity_changed')
    s.stopState = 'running'
    s.timelineMs.vmReady = elapsed()
    stage('prepare')
    emit({ event: 'vm_ready', jobId: job.jobId, elapsedMs: s.timelineMs.vmReady })
    check()
    const driver = await host.prepare(job.environment, s.recipe)
    const guest = async (op) => {
      check()
      stage(op)
      const start = elapsed()
      const result = await host.guest(
        job.environment,
        driver,
        op,
        job.target,
        abort.signal,
        Math.max(1, job.timeoutSeconds * 1000 - elapsed()),
      )
      const finish = elapsed()
      const evidence = guestEvidence(result, op, job.target)
      assert(evidence.elapsedMs <= finish - start + 1, 'invalid_guest_result')
      s.guest ??= {}
      s.guest[op] = evidence
      if (evidence.browserReadyMs !== undefined) {
        s.timelineMs.browserReadyBounds = bounds(
          start,
          finish,
          evidence.elapsedMs,
          evidence.browserReadyMs,
        )
      }
      if (op === 'run') {
        s.timelineMs.runRequested = start
        s.timelineMs.guestFinished = finish
        if (evidence.firstActionMs !== null) {
          s.timelineMs.firstActionBounds = bounds(
            start,
            finish,
            evidence.elapsedMs,
            evidence.firstActionMs,
          )
        } else {
          s.timelineMs.pageReadyBounds = bounds(
            start,
            finish,
            evidence.elapsedMs,
            evidence.pageReadyMs,
          )
        }
      }
    }
    if (['cold', 'build'].includes(job.mode)) {
      await guest('install')
      s.timelineMs.installed = elapsed()
    }
    if (job.mode === 'build') {
      await guest('check')
      s.timelineMs.checked = elapsed()
    } else {
      await guest('run')
      if (job.target === 'local') {
        stage('export')
        for (const file of files) {
          check()
          s.artifacts.push(await host.export(job.environment, file))
        }
        s.timelineMs.artifactsVerified = elapsed()
      } else s.timelineMs.publicFinished = elapsed()
    }
    check()
    workOK = true
  } catch (e) {
    s.failures.push({ phase: s.phase, code: code(abort.signal.reason ?? e) })
    if (abort.signal.aborted && code(e) === 'command_timed_out')
      s.failures.push({ phase: s.phase, code: 'guest_exit_unconfirmed' })
  }

  try {
    if (attempted) {
      stage('save')
      const current = (await host.list()).items.find(
        (it) => it.name === job.environment && it.browserJobToken === token,
      )
      if (current?.state === 'running') {
        if (owner)
          assert(current.id === owner.id && current.session === owner.session, 'identity_changed')
        owner = current
        await host.stop(job.environment, current)
      }
      after = await host.list()
      saved = after.items.find((it) => it.name === job.environment && it.browserJobToken === token)
      if (saved) {
        s.stopState = saved.state
        assert(
          saved.state === 'stopped' && (!owner || owner.id === saved.id) && saved.hash,
          'save_unconfirmed',
        )
        s.timelineMs.saveConfirmed = elapsed()
      } else if (owner || workOK || startUnconfirmed) {
        throw Error('save_unconfirmed')
      }
      if (workOK && !s.failures.length && !abort.signal.aborted) {
        check()
        if (job.mode === 'build') {
          stage('snapshot')
          const snap = await host.snapshot(job.environment, job.snapshot, saved)
          assert(
            snap.name === job.snapshot && snap.kind === 'snapshot' && snap.hash === saved.hash,
            'snapshot_unconfirmed',
          )
          receipt(dir, snap, s.recipe)
          s.snapshot = { name: snap.name, id: snap.id, sha256: snap.hash }
          s.timelineMs.snapshotVerified = elapsed()
          after = await host.list()
        } else receipt(dir, saved, s.recipe)
      }
    }
  } catch (e) {
    s.failures.push({ phase: s.phase, code: code(e) })
    try {
      after = await host.list()
      s.stopState =
        after.items.find((it) => it.name === job.environment && it.browserJobToken === token)
          ?.state ?? 'unconfirmed'
    } catch {
      s.stopState = 'unconfirmed'
    }
  } finally {
    clearTimeout(timeout)
    clearInterval(timer)
    watcher.close()
    interruption?.removeEventListener('abort', interrupted)
  }
  if (abort.signal.aborted && !s.failures.some((f) => f.code === code(abort.signal.reason))) {
    s.failures.push({ phase: s.phase, code: code(abort.signal.reason) })
  }
  if (after && before) s.allocatedBytesDelta = allocated(after) - allocated(before)
  s.remainingSlots = (after ?? before)?.remaining ?? null
  if (saved) s.environmentBytes = saved.bytes
  s.state = !['stopped', 'not_started'].includes(s.stopState)
    ? 'recovery_required'
    : s.failures[0]?.code === 'busy'
      ? 'busy'
      : s.failures.length
        ? 'failed'
        : 'completed'
  if (before && s.failures.some((f) => ['quota_full', 'busy'].includes(f.code))) {
    s.entries = (after ?? before).items.map(({ id, name, kind, state, bytes, base }) => ({
      id,
      name,
      kind,
      state,
      bytes,
      base: base ?? null,
    }))
  }
  s.timelineMs.finished = elapsed()
  try {
    persist()
  } catch {
    s.failures.push({ phase: 'record', code: 'journal_unavailable' })
    if (s.state === 'completed') s.state = 'failed'
  }
  return s
}

async function main() {
  const [op, arg, ...rest] = process.argv.slice(2)
  assert(!rest.length && typeof arg === 'string', 'invalid_command')
  const root = project()
  const dir = journal(root)
  if (op === 'status') {
    const current = status(dir, arg)
    if (current.failure === 'worker_interrupted') {
      const owner = read(jobPath(dir, arg) + '/owner.json')
      try {
        const found = (await localHost(root).list()).items.find(
          (it) => it.browserJobToken === owner.token,
        )
        current.stopState = found?.state ?? 'unconfirmed'
      } catch {
        /* Storage or manager state may still require recovery. */
      }
    }
    return current
  }
  if (op === 'cancel') return cancel(dir, arg)
  assert(op === 'run', 'invalid_command')
  assert(fs.statSync(arg).isFile() && fs.statSync(arg).size <= 16384, 'invalid_job')
  const job = parseJob(read(arg), root)
  const interrupt = new AbortController()
  const stop = () => interrupt.abort()
  process.on('SIGTERM', stop).on('SIGINT', stop)
  try {
    return await runJob(
      job,
      dir,
      localHost(root),
      (e) => console.log(JSON.stringify(e)),
      interrupt.signal,
    )
  } finally {
    process.off('SIGTERM', stop).off('SIGINT', stop)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main()
    .then((summary) => {
      const { resources, guest, ...compact } = summary
      console.log(JSON.stringify(process.argv[2] === 'status' ? summary : compact))
      if (['failed', 'busy', 'recovery_required', 'claim_unconfirmed'].includes(summary.state))
        process.exitCode = 1
    })
    .catch((e) => {
      console.error(JSON.stringify({ state: 'failed', failure: code(e) }))
      process.exitCode = 1
    })
}
