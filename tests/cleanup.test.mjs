import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const failureFixture = path.join(import.meta.dirname, 'cleanup-faults.mjs')
const cli = path.resolve(import.meta.dirname, '../scripts/environment.mjs')
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'lab-cleanup-tests-'))
const config = path.join(root, 'settings')
process.env.SANDBOX_LAB_CONFIG = config
const { store, add, launchSource } = await import('../scripts/store.mjs')
const run = promisify(execFile)
const digest = (data) => createHash('sha256').update(data).digest('hex')
test.after(() => fs.rmSync(root, { recursive: true }))

function fixture() {
  const project = fs.mkdtempSync(path.join(root, 'project-'))
  const db = store(project, true)
  const entry = db.change((s) => {
    const it = add(s, 'fixture')
    const records = ['current', 'old', 'rescued', 'unrelated'].map((name) => {
      const disk = 'environments/' + name + '.qcow2'
      fs.writeFileSync(path.join(db.dir, disk), name)
      return { disk, hash: digest(name) }
    })
    Object.assign(add(s, 'other'), records[3])
    fs.writeFileSync(path.join(db.dir, 'artifacts/export.txt'), 'keep')
    return Object.assign(it, records[0], { history: [records[1]], rescued: [records[2]] })
  })
  const env = { ...process.env, SANDBOX_LAB_PROJECT: project }
  function call(args, fault) {
    return spawnSync(process.execPath, ['--import', failureFixture, cli, ...args], {
      env: { ...env, LAB_TEST_CLEANUP_FAULT: fault }, encoding: 'utf8', timeout: 15000,
    })
  }
  function remove(fault, id = entry.id) {
    return call(['delete', entry.name, id], fault)
  }
  function assertKept() {
    assert.deepEqual(db.load().items.map((it) => it.name), ['other'])
    assert.equal(fs.readFileSync(path.join(db.dir, 'environments/unrelated.qcow2'), 'utf8'), 'unrelated')
    assert.equal(fs.readFileSync(path.join(db.dir, 'artifacts/export.txt'), 'utf8'), 'keep')
    assert.deepEqual(fs.readdirSync(path.join(db.dir, 'tmp')), [])
  }
  return { db, entry, env, call, remove, assertKept }
}

test('delete at normal pressure flushes intent before staging and preserves unrelated disks and exports', () => {
  const f = fixture()
  const result = f.remove('verify-write-order')
  assert.equal(result.status, 0, result.stderr)
  const reply = JSON.parse(result.stdout)
  assert.equal(reply.removed, f.entry.id)
  assert.equal(reply.files.length, 3)
  assert(reply.files.every((file) => !fs.existsSync(file)))
  assert(reply.removedBytes > 0)
  f.assertKept()
})

test('delete at warning pressure removes all target disks', () => {
  const f = fixture()
  const result = f.remove('pressure-warning')
  assert.equal(result.status, 0, result.stderr)
  const reply = JSON.parse(result.stdout)
  assert.equal(reply.removed, f.entry.id)
  assert.equal(reply.files.length, 3)
  assert(reply.files.every((file) => !fs.existsSync(file)))
  f.assertKept()
})

test('wrong ID, live and referenced entries fail without deleting a disk', () => {
  const { db, entry, remove } = fixture()
  assert.match(remove(undefined, 'wrong').stderr, /requires ID/)
  db.change((s) => { s.items[0].state = 'running' })
  assert.match(remove().stderr, /Must be stopped/)
  db.change((s) => {
    s.items[0].state = 'stopped'
    s.items[1].base = entry.id
  })
  assert.match(remove().stderr, /Referenced/)
  assert.equal(fs.readFileSync(db.disk(entry.disk), 'utf8'), 'current')
})

test('file content, symbolic links, hard links, path escapes and bad index signatures are rejected', () => {
  const { db, entry, remove } = fixture()
  const file = db.disk(entry.disk)
  fs.writeFileSync(file, 'modified')
  assert.match(remove().stderr, /integrity mismatch/)
  fs.writeFileSync(file, 'current')
  const linked = file + '.linked'
  fs.linkSync(file, linked)
  assert.equal(remove().status, 1)
  fs.unlinkSync(file)
  fs.symlinkSync(linked, file)
  assert.equal(remove().status, 1)
  fs.unlinkSync(file)
  fs.renameSync(linked, file)
  db.change((s) => { s.items[0].disk = '../escape.qcow2' })
  assert.match(remove().stderr, /Unexpected or duplicate disk/)
  const index = path.join(db.dir, 'state.json')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('fixture', 'tampered'))
  assert.match(remove().stderr, /Untrusted project index/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'current')
})

test('open files and tool errors fail closed', () => {
  const { db, entry, remove } = fixture()
  const before = db.load()
  const fd = fs.openSync(db.disk(entry.disk), 'r')
  try {
    assert.match(remove().stderr, /Disk is open/)
  } finally {
    fs.closeSync(fd)
  }
  assert.match(remove('lsof-timeout').stderr, /timed out/)
  assert.match(remove('lsof-failure').stderr, /check failed/)
  assert.deepEqual(db.load(), before)
})

test('critical, unknown and unreadable pressure refuse deletion before writing', () => {
  const { db, entry, remove } = fixture()
  const index = path.join(db.dir, 'state.json')
  const before = fs.readFileSync(index)
  const indexIdentity = fs.statSync(index, { bigint: true })
  for (const [fault, message] of [
    ['pressure-critical', /critical \(red\)/],
    ['pressure-unknown', /unknown level/],
    ['pressure-unreadable', /could not be read from sysctl/],
  ]) {
    const result = remove(fault)
    assert.equal(result.status, 1, result.stderr)
    assert.match(JSON.parse(result.stderr).error, message)
    assert.deepEqual(fs.readFileSync(index), before)
    const stat = fs.statSync(index, { bigint: true })
    assert.equal(stat.ino, indexIdentity.ino)
    assert.equal(stat.mtimeNs, indexIdentity.mtimeNs)
    assert(!fs.existsSync(path.join(db.dir, 'index.lock')))
    assert.deepEqual(fs.readdirSync(path.join(db.dir, 'tmp')), [])
    for (const file of [entry, ...entry.history, ...entry.rescued])
      assert.equal(digest(fs.readFileSync(db.disk(file.disk))), file.hash)
  }
})

test('red pressure during staging pauses safely and deletion resumes at yellow on the original volume', () => {
  const f = fixture()
  const interrupted = f.remove('pressure-after-stage')
  assert.equal(interrupted.status, 1, interrupted.stderr)
  assert.match(JSON.parse(interrupted.stderr).error, /Deletion pending.*critical \(red\)/)
  assert(!fs.existsSync(path.join(f.db.dir, 'index.lock')))
  const before = f.db.load()
  assert.equal(before.items[0].state, 'deleting')
  const progress = JSON.parse(f.call(['list']).stdout).items[0].deletion
  assert.equal(progress.phase, 'staging')
  assert.deepEqual(progress.completed, [])
  assert.deepEqual(progress.staged, [f.entry.disk])
  assert.deepEqual(progress.unverified, [...f.entry.history, ...f.entry.rescued].map((record) => record.disk))
  const stage = path.join(f.db.dir, 'tmp', 'delete-' + before.items[0].deletion.token)
  assert.equal(digest(fs.readFileSync(path.join(stage, '0.qcow2'))), f.entry.hash)
  for (const file of [...f.entry.history, ...f.entry.rescued])
    assert.equal(digest(fs.readFileSync(f.db.disk(file.disk))), file.hash)
  assert.match(f.remove('wrong-volume').stderr, /Reconnect the original cleanup volume/)
  assert.deepEqual(f.db.load(), before)
  const resumed = f.remove('pressure-warning')
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.equal(JSON.parse(resumed.stdout).removed, f.entry.id)
  f.assertKept()
})

test('a mounted shadow after unlink cannot be treated as a completed deletion', () => {
  const f = fixture()
  const interrupted = f.remove('offline-after-unlink')
  assert.equal(interrupted.status, 1)
  fs.rmdirSync(f.db.dir)
  fs.renameSync(f.db.dir + '-offline', f.db.dir)
  assert.equal(f.db.load().items[0].deletion.phase, 'unlinking')
  const progress = JSON.parse(f.call(['list']).stdout).items[0].deletion
  assert.deepEqual(progress.completed, [f.entry.disk])
  assert.equal(progress.staged.length, 2)
  releaseFixtureLock(f.db, interrupted.pid)
  assert.equal(f.remove().status, 0)
  f.assertKept()
})

test('an open-file check timeout after staging preserves all staged files', () => {
  const f = fixture()
  assert.match(f.remove('lsof-timeout-after-stage').stderr, /Deletion pending.*timed out/)
  const progress = JSON.parse(f.call(['list']).stdout).items[0].deletion
  assert.equal(progress.completed.length, 0)
  assert.equal(progress.staged.length, 3)
  assert.equal(f.remove().status, 0)
  f.assertKept()
})

test('regular and browser starts reject deleting sources and a snapshot disk can be deleted', () => {
  const f = fixture()
  const state = f.db.load()
  const entry = state.items[0]
  entry.state = 'deleting'
  const token = '00000000-0000-0000-0000-000000000000'
  const expected = { id: entry.id, hash: entry.hash }
  assert.throws(() => launchSource(state, entry.name, undefined, null), /Cannot start/)
  assert.throws(() => launchSource(state, entry.name, undefined, { token, expected, mode: 'resume' }), /Browser start/)
  entry.kind = 'snapshot'
  assert.throws(() => launchSource(state, 'child', entry.name, null), /Snapshot is unavailable/)
  assert.throws(() => launchSource(state, 'child', entry.name, { token, expected, mode: 'branch' }), /Browser start/)
  entry.state = 'stopped'
  assert.equal(launchSource(state, 'child', entry.name, { token, expected, mode: 'branch' }).snapshot, entry)
  assert.equal(f.call(['snapshot', entry.name, 'saved']).status, 0)
  const saved = f.db.load().items.find((record) => record.name === 'saved')
  assert(saved.disk.startsWith('checkpoints/'))
  assert.equal(f.call(['delete', saved.name, saved.id]).status, 0)
  assert(!fs.existsSync(path.join(f.db.dir, saved.disk)))
  assert.equal(f.remove().status, 0)
  f.assertKept()
})

test('replacement during rename is preserved and leaves the deletion visible', () => {
  const { db, entry, remove, call } = fixture()
  assert.match(remove('swap-before-rename').stderr, /Unexpected disk moved/)
  const current = db.load().items[0]
  assert.equal(current.state, 'deleting')
  const staging = path.join(db.dir, 'tmp', 'delete-' + current.deletion.token, '0.qcow2')
  assert.equal(fs.readFileSync(staging, 'utf8'), 'replacement')
  assert.equal(fs.readFileSync(path.join(db.dir, entry.disk) + '.original', 'utf8'), 'current')
  assert.match(remove().stderr, /Staged disk changed/)
  assert.match(call(['snapshot', 'fixture', 'failed']).stderr, /Must be stopped/)
  assert.match(call(['recover', 'fixture', entry.id]).stderr, /Deletion pending/)
  assert.throws(() => db.change((s) => add(s, entry.name)), /already used/)
})

test('an empty replacement staging directory cannot erase a pending deletion', () => {
  const f = fixture()
  assert.match(f.remove('replace-quarantine').stderr, /Staging directory identity changed/)
  const it = f.db.load().items[0]
  assert.equal(it.state, 'deleting')
  const stage = path.join(f.db.dir, 'tmp', 'delete-' + it.deletion.token)
  assert.equal(fs.readdirSync(stage + '-moved').length, 3)
  assert.match(f.remove().stderr, /Staging directory identity changed/)
  fs.rmdirSync(stage)
  fs.renameSync(stage + '-moved', stage)
  assert.equal(f.remove().status, 0)
  f.assertKept()
})

function releaseFixtureLock(db, pid) {
  const lock = path.join(db.dir, 'index.lock')
  const receipt = path.join(lock, 'owner.json')
  const owner = JSON.parse(fs.readFileSync(receipt, 'utf8'))
  assert.equal(owner.pid, pid)
  assert(owner.started)
  assert.throws(() => process.kill(owner.pid, 0), { code: 'ESRCH' })
  fs.unlinkSync(receipt)
  fs.rmdirSync(lock)
}

for (const fault of ['before-intent', 'after-intent', 'after-stage', 'after-unlinking-intent', 'after-unlink']) {
  test('SIGKILL ' + fault + ' preserves enough state to resume safely', () => {
    const f = fixture()
    const interrupted = f.remove(fault)
    assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr)
    const { db, entry } = f
    assert.equal(f.remove().status, 1, 'A dead owner is not unlocked automatically')
    releaseFixtureLock(db, interrupted.pid)
    if (fault === 'before-intent') {
      assert.equal(db.load().items[0].state, 'stopped')
      assert.equal(fs.readFileSync(db.disk(entry.disk), 'utf8'), 'current')
    } else {
      assert.equal(db.load().items[0].state, 'deleting')
    }
    const resumed = f.remove()
    assert.equal(resumed.status, 0, resumed.stderr)
    f.assertKept()
    db.change((s) => add(s, entry.name))
    assert.match(f.remove().stderr, /requires ID/)
  })
}

test('a crash after the final commit leaves only an empty staging directory', () => {
  const f = fixture()
  const stopped = f.remove('after-final-commit')
  assert.equal(stopped.signal, 'SIGKILL')
  releaseFixtureLock(f.db, stopped.pid)
  const dir = path.join(f.db.dir, 'tmp')
  const stage = path.join(dir, fs.readdirSync(dir)[0])
  assert.deepEqual(fs.readdirSync(stage), [])
  fs.rmdirSync(stage)
  f.assertKept()
})

for (const fault of ['pause-staging', 'pause-unlinking']) {
  test('concurrent resume at ' + fault + ' finishes once and preserves name reuse', async () => {
    const f = fixture()
    const gate = path.join(f.db.dir, 'test-gate')
    const args = [cli, 'delete', f.entry.name, f.entry.id]
    const paused = run(process.execPath, ['--import', failureFixture, ...args], {
      env: { ...f.env, LAB_TEST_CLEANUP_FAULT: fault, LAB_TEST_CLEANUP_GATE: gate }, timeout: 15000,
    }).then(() => ({ status: 0 }), (error) => ({ status: error.code, stderr: error.stderr }))
    try {
      const until = Date.now() + 5000
      while (!fs.existsSync(gate + '.ready') && Date.now() < until) await delay(25)
      assert(fs.existsSync(gate + '.ready'), 'First process reached the deliberate overlap')
      assert.equal(f.db.load().items[0].state, 'deleting')
      assert(!fs.existsSync(path.join(f.db.dir, 'index.lock')))
      const resumed = f.remove()
      assert.equal(resumed.status, 0, resumed.stderr)
      f.assertKept()
      const replacement = f.db.change((s) => add(s, f.entry.name))
      assert.notEqual(replacement.id, f.entry.id)
    } finally {
      fs.writeFileSync(gate, 'resume')
      const loser = await paused
      assert.equal(loser.status, 1)
      assert.match(loser.stderr, /[Dd]irectory|ENOENT|requires ID|progress changed/)
      assert(!fs.existsSync(path.join(f.db.dir, 'index.lock')))
    }
    assert.match(f.remove().stderr, /requires ID/)
  })
}
