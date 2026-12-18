// Source the Sandbox Lab runtime environment before running against a disposable parent.
// Set BROWSER_BENCH_CONTROLLER_ID and BROWSER_BENCH_CONTROLLER_MODEL.
// Also set BROWSER_BENCH_WORKER_ID and BROWSER_BENCH_WORKER_MODEL, or BROWSER_BENCH_SINGLE_AGENT=1.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { parseJob } from '../scripts/browser-job.mjs'
import { hash } from '../scripts/common.mjs'

const exec = promisify(execFile)
const manager = path.resolve(import.meta.dirname, '../scripts/environment.mjs')
const runner = path.resolve(import.meta.dirname, '../scripts/browser-job.mjs')
const localFiles = ['start.png', 'finish.png', 'clip.mp4']
const marker = '/workspace/.browser-benchmark-marker'
const markerContents = 'sandbox-lab-branch-a-marker'

async function command(file, args, project, extra) {
  const env = { ...process.env, SANDBOX_LAB_PROJECT: project, ...extra }
  delete env.SANDBOX_LAB_EXPECT_SESSION
  try {
    return { code: 0, ...(await exec(file, args, { cwd: project, env, maxBuffer: 512 * 1024 })) }
  } catch (error) {
    return { code: error.code, stdout: error.stdout || '', stderr: error.stderr || '' }
  }
}

function projectCommand(script, args, project) {
  return command(process.execPath, [script, ...args], project)
}

function jsonResult(result, expected = [0]) {
  assert(expected.includes(result.code), result.stderr || result.stdout)
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .at(-1)
}

const inventory = async (project) => jsonResult(await projectCommand(manager, ['list'], project))

function verifyArtifacts(project, s) {
  const expect = s.mode === 'build' || s.target === 'public' ? [] : localFiles
  assert.deepEqual(
    s.artifacts.map((a) => expect.find((file) => a.path.endsWith('-' + file))),
    expect,
  )
  for (const artifact of s.artifacts) {
    const file = path.resolve(project, artifact.path)
    assert.equal(path.dirname(file), path.join(project, '.sandbox-lab/artifacts'))
    assert.equal(fs.realpathSync(file), file)
    assert.equal(fs.statSync(file).size, artifact.bytes)
    assert.equal(hash(file), artifact.sha256)
  }
}

async function markerRound(project, environment, mode) {
  const args = ['sh', '-ec', 'test ! -e "$1"', 'sh', marker]
  if (mode === 'create') args[2] += '; umask 077; set -C; printf "%s\\n" "$2" > "$1"'
  if (mode === 'verify') args[2] = 'test "$(cat "$1")" = "$2"'
  if (mode !== 'absent') args.push(markerContents)
  const started = jsonResult(await projectCommand(manager, ['start', environment], project))
  try {
    const session = jsonResult(await projectCommand(manager, ['session', environment], project))
    assert.equal(session.session, started.session)
    const result = await command(
      session.cli,
      ['exec', '--sock', session.session, '--', ...args],
      project,
      {
        GONDOLIN_SESSIONS_DIR: session.sessionsDir,
      },
    )
    assert.equal(result.code, 0, result.stderr || result.stdout)
    return { environment, mode, verified: true }
  } finally {
    const stopped = jsonResult(await projectCommand(manager, ['stop', environment], project))
    assert.equal(stopped.state, 'stopped')
  }
}

async function main([input, ...extra]) {
  assert(
    input && path.isAbsolute(input) && !extra.length,
    'Provide an absolute disposable test parent',
  )
  const parent = fs.realpathSync(input)
  const singleAgent = process.env.BROWSER_BENCH_SINGLE_AGENT === '1'
  assert(
    ['0', '1', undefined].includes(process.env.BROWSER_BENCH_SINGLE_AGENT),
    'Invalid single-agent mode',
  )
  const controller = {
    id: process.env.BROWSER_BENCH_CONTROLLER_ID,
    model: process.env.BROWSER_BENCH_CONTROLLER_MODEL,
  }
  const worker = singleAgent
    ? controller
    : {
        id: process.env.BROWSER_BENCH_WORKER_ID,
        model: process.env.BROWSER_BENCH_WORKER_MODEL,
      }
  try {
    parseJob(
      {
        jobId: 'role-check',
        projectRef: parent,
        mode: 'cold',
        environment: 'role-check',
        controller,
        worker,
        singleAgent,
      },
      parent,
    )
  } catch {
    throw new Error(
      'Provide actual controller and worker IDs and models, or controller details with BROWSER_BENCH_SINGLE_AGENT=1',
    )
  }
  const runRoot = fs.mkdtempSync(path.join(parent, 'browser-bench-'))
  const reportPath = path.join(runRoot, 'report.json')
  const report = { controller, worker, singleAgent, results: [], probe: {}, inventories: [] }
  const save = () =>
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  const newProject = async (name) => {
    const location = fs.mkdtempSync(path.join(runRoot, name + '-'))
    const result = await command('git', ['init', '-q'], location)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual((await inventory(location)).items, [])
    return location
  }
  const cold = await newProject('cold')
  const a = await newProject('template-a')
  const b = await newProject('template-b')
  const projects = { cold, a, b }
  console.log(JSON.stringify({ reportPath, projects }))
  const observe = async (key, id, expected = [0]) => {
    const project = projects[key]
    const s = jsonResult(await projectCommand(runner, ['status', id], project), expected)
    report.results.push({ project: key, ...s })
    save()
    console.log(
      JSON.stringify({
        jobId: id,
        state: s.state,
        stopState: s.stopState,
        timeline: s.timelineMs,
        failures: s.failures,
      }),
    )
    return s
  }
  const run = async (key, mode, jobId, environment = jobId, target = 'local', expected = [0]) => {
    const projectRef = projects[key]
    const file = path.join(projectRef, jobId + '.json')
    const snapshot = ['build', 'branch'].includes(mode) ? 'browser-v1' : undefined
    fs.writeFileSync(
      file,
      JSON.stringify({
        jobId,
        projectRef,
        mode,
        environment,
        target,
        snapshot,
        controller,
        worker,
        singleAgent,
        timeoutSeconds: 600,
        requestedAt: new Date().toISOString(),
      }) + '\n',
      { flag: 'wx', mode: 0o600 },
    )
    const invoke = await projectCommand(runner, ['run', file], projectRef)
    if (!expected.includes(invoke.code)) {
      const seen = await projectCommand(runner, ['status', jobId], projectRef)
      report.probe.unexpectedFailure = {
        jobId,
        code: invoke.code,
        result: invoke.stdout,
        journal: seen.stdout,
      }
      save()
    }
    return jsonResult(invoke, expected)
  }
  const check = async (key, id) => {
    const s = await observe(key, id)
    assert.equal(s.state, 'completed')
    assert.equal(s.stopState, 'stopped')
    verifyArtifacts(projects[key], s)
    return s
  }
  const runAndCheck = async (key, mode, id, environment, target) => {
    await run(key, mode, id, environment, target)
    return check(key, id)
  }
  const snapshot = async (key) => {
    const s = (await inventory(projects[key])).items.find((entry) => entry.name === 'browser-v1')
    assert.equal(s.kind, 'snapshot')
    assert.equal(s.state, 'stopped')
    assert.equal(hash(path.join(projects[key], '.sandbox-lab', s.disk)), s.hash)
    return { id: s.id, hash: s.hash }
  }

  try {
    await runAndCheck('cold', 'cold', 'cold-01')
    report.probe.duplicate = jsonResult(
      await projectCommand(runner, ['run', path.join(cold, 'cold-01.json')], cold),
    )
    assert.equal(report.probe.duplicate.duplicate, true)
    assert.equal(report.probe.duplicate.state, 'completed')
    save()

    await runAndCheck('a', 'build', 'build-a')
    const aTemplate = await snapshot('a')
    await runAndCheck('a', 'branch', 'branch-a1')
    await runAndCheck('cold', 'resume', 'resume-01', 'cold-01')
    await runAndCheck('cold', 'cold', 'cold-02')
    await runAndCheck('b', 'build', 'build-b')
    const bTemplate = await snapshot('b')
    await runAndCheck('b', 'branch', 'branch-b1')
    await runAndCheck('cold', 'resume', 'resume-02', 'cold-01')
    await runAndCheck('a', 'branch', 'branch-a2')
    await runAndCheck('cold', 'cold', 'cold-03')
    await runAndCheck('cold', 'resume', 'resume-03', 'cold-01')
    await runAndCheck('b', 'branch', 'branch-b2')
    await runAndCheck('cold', 'resume', 'resume-04', 'cold-01')
    await runAndCheck('a', 'branch', 'branch-a3')
    await runAndCheck('cold', 'resume', 'resume-05', 'cold-01')
    await run('b', 'branch', 'public-01', 'public-01', 'public', [0, 1])
    const smoke = await observe('b', 'public-01', [0, 1])
    assert(['stopped', 'not_started'].includes(smoke.stopState), 'Public smoke VM needs recovery')
    verifyArtifacts(b, smoke)
    report.probe.publicSmoke = {
      state: smoke.state,
      stopState: smoke.stopState,
      failures: smoke.failures,
    }
    if (smoke.state !== 'completed') process.exitCode = 1

    await run('a', 'branch', 'quota-case', 'quota-case', 'local', [1])
    const quota = await observe('a', 'quota-case', [1])
    assert.deepEqual(quota.failures, [{ phase: 'preflight', code: 'quota_full' }])
    assert.equal(quota.stopState, 'not_started')
    assert.equal(quota.remainingSlots, 0)
    report.probe.quota = { reason: 'quota_full', stopState: quota.stopState }
    report.probe.branchMarker = []
    for (const [environment, mode] of [
      ['branch-a1', 'create'],
      ['branch-a2', 'absent'],
      ['branch-a1', 'verify'],
    ]) {
      report.probe.branchMarker.push(await markerRound(a, environment, mode))
      save()
    }
    assert.deepEqual(await snapshot('a'), aTemplate)
    assert.deepEqual(await snapshot('b'), bTemplate)
    report.probe.snapshotHashes = { a: aTemplate, b: bTemplate }
  } finally {
    for (const [key, project] of Object.entries(projects)) {
      report.inventories.push({ projectKey: key, ...(await inventory(project)) })
    }
    save()
    assert(
      report.inventories.every((it) => it.items.every((item) => item.state === 'stopped')),
      'A benchmark environment is not stopped; inspect the retained report',
    )
  }
}

try {
  process.umask(0o077)
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
