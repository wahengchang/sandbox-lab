import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'

const failureFixture = path.join(import.meta.dirname, 'cleanup-faults.mjs')
const cli = path.resolve(import.meta.dirname, '../scripts/environment.mjs')
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'lab-cleanup-tests-'))
const config = path.join(root, 'settings')
process.env.SANDBOX_LAB_CONFIG = config
const { store, add } = await import('../scripts/store.mjs')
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
    return spawnSync(process.execPath, [...(fault ? ['--import', failureFixture] : []), cli, ...args], {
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

test('delete preserves the success contract and leaves unrelated disks and exports', () => {
  const f = fixture()
  const result = f.remove()
  assert.equal(result.status, 0, result.stderr)
  const reply = JSON.parse(result.stdout)
  assert.equal(reply.removed, f.entry.id)
  assert.equal(reply.files.length, 3)
  assert(reply.files.every((file) => !fs.existsSync(file)))
  assert(reply.removedBytes > 0)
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

test('open files, tool errors and high or unreadable pressure fail closed', () => {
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
  assert.match(remove('pressure').stderr, /Memory pressure/)
  assert.match(remove('pressure-unreadable').stderr, /pressure read failure/)
  assert.deepEqual(db.load(), before)
})

test('a new UUID cannot resume on a different volume and pressure exits without a lock', () => {
  const f = fixture()
  assert.match(f.remove('pressure-after-stage').stderr, /Deletion pending.*Memory pressure/)
  assert(!fs.existsSync(path.join(f.db.dir, 'index.lock')))
  const before = f.db.load()
  assert.match(f.remove('wrong-volume').stderr, /Reconnect the original cleanup volume/)
  assert.deepEqual(f.db.load(), before)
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

for (const fault of ['before-intent', 'after-intent', 'after-stage', 'after-unlink']) {
  test('SIGKILL ' + fault + ' preserves enough state to resume safely', () => {
    const f = fixture()
    const interrupted = f.remove(fault)
    assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr)
    const { db, entry } = f
    const lock = path.join(db.dir, 'index.lock')
    const receipt = path.join(lock, 'owner.json')
    const owner = JSON.parse(fs.readFileSync(receipt, 'utf8'))
    assert.equal(owner.pid, interrupted.pid)
    assert(owner.started)
    assert.throws(() => process.kill(owner.pid, 0), { code: 'ESRCH' })
    assert.equal(f.remove().status, 1, 'A dead owner is not unlocked automatically')
    fs.unlinkSync(receipt)
    fs.rmdirSync(lock)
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

test('concurrent requests with the same ID cannot remove a replacement environment', async () => {
  const f = fixture()
  const args = [cli, 'delete', f.entry.name, f.entry.id]
  const results = await Promise.allSettled([
    run(process.execPath, args, { env: f.env, timeout: 15000 }),
    run(process.execPath, args, { env: f.env, timeout: 15000 }),
  ])
  if (f.db.load().items.some((it) => it.id === f.entry.id)) {
    const resumed = f.remove()
    assert.equal(resumed.status, 0, resumed.stderr)
  } else {
    assert(results.some((result) => result.status === 'fulfilled'))
  }
  f.assertKept()
  const replacement = f.db.change((s) => add(s, f.entry.name))
  assert.notEqual(replacement.id, f.entry.id)
  assert.match(f.remove().stderr, /requires ID/)
})
