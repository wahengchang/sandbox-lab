import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { cmd, hash, imageID, sdk } from '../scripts/common.mjs'
import { recoverOffline } from '../scripts/recovery.mjs'
import { add, store } from '../scripts/store.mjs'

const qemu = process.env.LAB_RECOVERY_QEMU
const runtime = process.env.LAB_RECOVERY_RUNTIME
const integration = { skip: !qemu || !runtime }
const cluster = 65536

async function fixture(t, { locked = true, pending = false } = {}) {
  const dir = fs.mkdtempSync('/private/tmp/sl-recover-test-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = store(dir, true)
  const file = (rel) => path.join(db.dir, rel)
  const base = path.join(dir, 'base.raw')
  const expected = path.join(dir, 'expected.raw')
  const source = file('environments/source.qcow2')
  const lower = file('checkpoints/lower.qcow2')
  const middle = file('environments/middle.qcow2')
  const lock = path.join(dir, 'machine.lock')
  const bytes = Buffer.alloc(32 * cluster)
  bytes.fill(0x11, 0, cluster)
  fs.writeFileSync(base, bytes)
  bytes.fill(0x5a, cluster, 2 * cluster)
  fs.writeFileSync(expected, bytes)
  const originals = new Map([[base, hash(base)]])
  const checkpoint = (await sdk(runtime)).VmCheckpoint
  cmd(qemu, 'convert', '-f', 'raw', '-O', 'qcow2', '-B', base, '-F', 'raw', expected, lower)
  cmd(qemu, 'create', '-f', 'qcow2', '-b', lower, '-F', 'qcow2', middle)
  if (pending) fs.copyFileSync(lower, source)
  else cmd(qemu, 'create', '-f', 'qcow2', '-b', middle, '-F', 'qcow2', source)
  const it = db.change((state) => {
    const entry = add(state, 'interrupted')
    Object.assign(entry, {
      state: pending ? 'saving' : 'recovery',
      manager: 99999999,
      runner: 99999998,
      owner: 'synthetic-owner',
      [pending ? 'pending' : 'working']: 'environments/source.qcow2',
      disk: 'environments/middle.qcow2',
      hash: hash(middle),
      history: [{ disk: 'checkpoints/lower.qcow2', hash: hash(lower) }],
    })
    return entry
  })
  if (locked) {
    fs.mkdirSync(lock, { mode: 0o700 })
    fs.writeFileSync(lock + '/owner', JSON.stringify({ pid: it.manager, token: it.owner }))
  }
  const tools = {
    qemu, checkpoint, lock, base,
    verifyImage: () => assert.equal(hash(base), originals.get(base)),
  }
  return { db, it, tools, file, source, lower, middle, expected, originals, dir }
}

function run(f, extra = {}) {
  return recoverOffline(f.db, f.it.name, f.it.id, { ...f.tools, ...extra })
}

function unchanged(f) {
  const files = [f.source, f.lower, f.middle, f.tools.base].map((file) =>
    ({ file, hash: hash(file), ino: fs.statSync(file).ino }))
  const index = fs.readFileSync(f.file('state.json'))
  const lock = fs.readFileSync(f.tools.lock + '/owner')
  const registeredFiles = fs.readdirSync(f.file('environments'))
  return (published = false, scratch = []) => {
    for (const { file, hash: digest, ino } of files) {
      assert.equal(hash(file), digest)
      assert.equal(fs.statSync(file).ino, ino)
    }
    if (!published) {
      assert.deepEqual(fs.readFileSync(f.file('state.json')), index)
      assert.deepEqual(fs.readFileSync(f.tools.lock + '/owner'), lock)
      assert.deepEqual(fs.readdirSync(f.file('environments')), registeredFiles)
    }
    assert.deepEqual(fs.readdirSync(f.file('tmp')), scratch)
  }
}

function verifyResult(f, saved) {
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.recoveryLock, undefined)
  assert.equal(fs.existsSync(f.tools.lock), false)
  assert.deepEqual(f.db.load().items[0].rescued, [
    { disk: 'environments/source.qcow2', hash: hash(f.source) },
  ])
  assert.deepEqual(saved.history.at(-1), { disk: f.it.disk, hash: f.it.hash })
  const dest = f.db.disk(saved.disk)
  assert.equal(hash(dest), saved.hash)
  assert.equal(f.tools.checkpoint.load(dest).guestAssetBuildId, imageID)
  const info = JSON.parse(cmd(qemu, 'info', '-f', 'qcow2', '--output=json', dest))
  assert.equal(info['backing-filename'], undefined)
  cmd(qemu, 'check', '-f', 'qcow2', dest)
  cmd(qemu, 'compare', '-f', 'qcow2', '-F', 'qcow2', f.source, dest)
  cmd(qemu, 'compare', '-f', 'qcow2', '-F', 'raw', dest, f.expected)
}

function setClusterRefcount(file, count, index = 0) {
  const fd = fs.openSync(file, 'r+')
  try {
    const header = Buffer.alloc(104)
    assert.equal(fs.readSync(fd, header, 0, header.length, 0), header.length)
    assert.equal(header.readUInt32BE(96), 4, 'Expected 16-bit refcounts')
    const tableEntry = Buffer.alloc(8)
    assert.equal(fs.readSync(fd, tableEntry, 0, 8, Number(header.readBigUInt64BE(48))), 8)
    const refcountOffset = Number(tableEntry.readBigUInt64BE()) + 2 * index
    const refcount = Buffer.alloc(2)
    assert.equal(fs.readSync(fd, refcount, 0, 2, refcountOffset), 2)
    assert.equal(refcount.readUInt16BE(), 1)
    refcount.writeUInt16BE(count)
    assert.equal(fs.writeSync(fd, refcount, 0, 2, refcountOffset), 2)
  } finally {
    fs.closeSync(fd)
  }
}

function firstL1Entry(fd) {
  const word = Buffer.alloc(8)
  assert.equal(fs.readSync(fd, word, 0, 8, 40), 8)
  const offset = Number(word.readBigUInt64BE())
  assert.equal(fs.readSync(fd, word, 0, 8, offset), 8)
  const value = word.readBigUInt64BE()
  assert(value & (1n << 63n), 'Expected the L1 copied flag')
  return { offset, value }
}

function writeAllocatedSource(f) {
  fs.unlinkSync(f.source)
  cmd(qemu, 'convert', '-f', 'raw', '-O', 'qcow2', '-B', f.tools.base, '-F', 'raw', f.expected, f.source)
}

test('recover a normal unpublished checkpoint without a machine lock', integration, async (t) => {
  const f = await fixture(t, { locked: false, pending: true })
  const digest = hash(f.source)
  verifyResult(f, run(f))
  assert.equal(hash(f.source), digest)
})

test('preserve guest data only present in the middle of a backing chain', integration, async (t) => {
  const f = await fixture(t)
  const before = unchanged(f)
  const regions = JSON.parse(cmd(qemu, 'map', '-f', 'qcow2', '--output=json', f.source))
  assert(regions.some(({ start, length, depth, data }) =>
    start <= cluster && start + length >= 2 * cluster && depth === 2 && data))
  const legacy = path.join(f.dir, 'legacy.qcow2')
  cmd(qemu, 'convert', '-f', 'qcow2', '-O', 'qcow2', '-B', f.tools.base, '-F', 'raw', f.source, legacy)
  assert.throws(() => cmd(qemu, 'compare', f.source, legacy),
    (error) => error.status === 1 && error.stdout.includes('offset 65536'))
  verifyResult(f, run(f))
  before(true)
})

for (const [name, count, checkStatus] of [['undercount', 0, 2], ['leak', 2, 3]]) {
  test('require opt-in to repair a real refcount ' + name, integration, async (t) => {
    const f = await fixture(t)
    setClusterRefcount(f.source, count)
    const checkOriginal = () => assert.throws(() => cmd(qemu, 'check', '-f', 'qcow2', f.source),
      (error) => error.status === checkStatus)
    checkOriginal()
    cmd(qemu, 'compare', '-f', 'qcow2', '-F', 'raw', f.source, f.expected)
    const before = unchanged(f)
    assert.throws(() => run(f), /Explicit refcount repair/)
    before()
    verifyResult(f, run(f, { repairRefcounts: true }))
    checkOriginal()
    before(true)
  })
}

test('repair an L2 refcount undercount and its paired copied-flag diagnostic', integration, async (t) => {
  const f = await fixture(t)
  writeAllocatedSource(f)
  const fd = fs.openSync(f.source, 'r')
  let entry
  try {
    entry = firstL1Entry(fd).value
  } finally {
    fs.closeSync(fd)
  }
  const index = Number(entry & ((1n << 63n) - 1n)) / cluster
  assert(Number.isInteger(index) && index > 0)
  setClusterRefcount(f.source, 0, index)
  const checkOriginal = () => assert.throws(
    () => cmd(qemu, 'check', '-f', 'qcow2', '--output=json', f.source), (error) => {
      const counts = JSON.parse(error.stdout)
      assert.equal(error.status, 2)
      assert.equal(counts.corruptions, 2)
      assert.equal(counts['check-errors'], 0)
      assert.deepEqual(error.stderr.trim().split('\n'), [
        'ERROR cluster ' + index + ' refcount=0 reference=1',
        'ERROR OFLAG_COPIED L2 cluster: l1_index=0 l1_entry=' + entry.toString(16) + ' refcount=0',
      ])
      return true
    },
  )
  checkOriginal()
  cmd(qemu, 'compare', '-f', 'qcow2', '-F', 'raw', f.source, f.expected)
  const before = unchanged(f)
  assert.throws(() => run(f), /Explicit refcount repair/)
  before()
  const wrapper = path.join(f.dir, 'qemu-with-unmatched-hint')
  const otherEntry = (entry + BigInt(cluster)).toString(16)
  fs.writeFileSync(wrapper, `#!${process.execPath}
    const { spawnSync } = require('node:child_process')
    const args = process.argv.slice(2)
    const result = spawnSync(${JSON.stringify(qemu)}, args, { encoding: 'utf8' })
    if (result.error) throw result.error
    process.stdout.write(result.stdout)
    process.stderr.write(result.stderr.replace('l1_entry=${entry.toString(16)}', 'l1_entry=${otherEntry}'))
    process.exitCode = result.status
  `, { mode: 0o700 })
  assert.throws(() => run(f, { qemu: wrapper, repairRefcounts: true }), /recognized refcount mismatches/)
  before()
  verifyResult(f, run(f, { repairRefcounts: true }))
  checkOriginal()
  before(true)
})

test('a real compare mismatch retains the original disks, lock and signed index', integration, async (t) => {
  const f = await fixture(t)
  const before = unchanged(f)
  const { checkpoint } = f.tools
  const wrongCheckpoint = {
    load: checkpoint.load,
    writeTrailer(dest, trailer) {
      fs.unlinkSync(dest)
      cmd(qemu, 'convert', '-f', 'raw', '-O', 'qcow2', f.tools.base, dest)
      checkpoint.writeTrailer(dest, trailer)
    },
  }
  assert.throws(() => run(f, { checkpoint: wrongCheckpoint }),
    (error) => /guest disk equality/.test(error.message) && error.cause?.status === 1)
  before()
  verifyResult(f, run(f))
  before(true)
})

test('refuse a wrong ID, living process, unrelated lock, open ancestor and tampered index', integration, async (t) => {
  const f = await fixture(t)
  assert.throws(() => recoverOffline(f.db, f.it.name, 'other-id', f.tools), /environment and ID/)
  f.db.change((s) => { s.items[0].runner = process.pid })
  assert.throws(() => run(f), /Check runner/)
  f.db.change((s) => { s.items[0].runner = f.it.runner })
  const lockFile = f.tools.lock + '/owner'
  const lock = fs.readFileSync(lockFile)
  fs.writeFileSync(lockFile, JSON.stringify({ pid: f.it.manager, token: 'other-owner' }))
  assert.throws(() => run(f), /Unrelated machine lock/)
  fs.writeFileSync(lockFile, lock)
  const before = unchanged(f)
  const fd = fs.openSync(f.lower, 'r')
  try {
    assert.throws(() => run(f), /Disk is open/)
  } finally {
    fs.closeSync(fd)
  }
  before()
  const index = f.file('state.json')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('interrupted', 'changed'))
  assert.throws(() => run(f), /Untrusted project index/)
  assert.deepEqual(fs.readFileSync(lockFile), lock)
})

test('refuse a transitive backing path without a signed digest', integration, async (t) => {
  const f = await fixture(t)
  f.db.change((s) => { s.items[0].history = [] })
  const before = unchanged(f)
  assert.throws(() => run(f, { repairRefcounts: true }), /Unregistered backing file/)
  before()
})

test('refuse independent copied-flag errors even with repair enabled', integration, async (t) => {
  const f = await fixture(t)
  writeAllocatedSource(f)
  const fd = fs.openSync(f.source, 'r+')
  try {
    const { offset, value } = firstL1Entry(fd)
    const word = Buffer.alloc(8)
    word.writeBigUInt64BE(value & ~(1n << 63n))
    assert.equal(fs.writeSync(fd, word, 0, 8, offset), 8)
  } finally {
    fs.closeSync(fd)
  }
  assert.throws(() => cmd(qemu, 'check', '-f', 'qcow2', f.source),
    (error) => error.status === 2 && error.stderr.includes('OFLAG_COPIED'))
  let before = unchanged(f)
  assert.throws(() => run(f, { repairRefcounts: true }), /recognized refcount mismatches/)
  before()
  setClusterRefcount(f.source, 0)
  assert.throws(() => cmd(qemu, 'check', '-f', 'qcow2', f.source),
    (error) => error.status === 2 && error.stderr.includes('ERROR cluster 0 refcount=0 reference=1') &&
      /ERROR OFLAG_COPIED L2 cluster: .* refcount=1/.test(error.stderr))
  before = unchanged(f)
  assert.throws(() => run(f, { repairRefcounts: true }), /recognized refcount mismatches/)
  before()
})

test('refuse to clear a missing disk from an interrupted save', integration, async (t) => {
  const f = await fixture(t, { pending: true })
  fs.unlinkSync(f.source)
  const before = fs.readFileSync(f.file('state.json'))
  const lock = fs.readFileSync(f.tools.lock + '/owner')
  assert.throws(() => run(f, { repairRefcounts: true }), /Registered recovery disk is missing/)
  assert.deepEqual(fs.readFileSync(f.file('state.json')), before)
  assert.deepEqual(fs.readFileSync(f.tools.lock + '/owner'), lock)
  assert.deepEqual(fs.readdirSync(f.file('tmp')), [])
})

test('retry after the recovery process is killed during conversion staging', integration, async (t) => {
  const f = await fixture(t)
  const before = unchanged(f)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { recoverOffline } from './scripts/recovery.mjs'
    import { store } from './scripts/store.mjs'
    const [dir, name, id, lock, base, qemu] = process.argv.slice(1)
    recoverOffline(store(dir), name, id, {
      lock, base, qemu,
      verifyImage() {},
      checkpoint: { writeTrailer() { process.kill(process.pid, 'SIGKILL') } },
    })
  `, f.dir, f.it.name, f.it.id, f.tools.lock, f.tools.base, qemu], {
    cwd: path.dirname(import.meta.dirname), encoding: 'utf8', timeout: 15000,
  })
  assert.equal(child.signal, 'SIGKILL', child.stderr)
  assert.equal(fs.existsSync(f.file('index.lock')), false)
  const scratch = fs.readdirSync(f.file('tmp'))
  assert.equal(scratch.length, 1)
  assert.match(scratch[0], /^recover-/)
  before(false, scratch)
  verifyResult(f, run(f))
  before(true, scratch)
})

test('retry a published recovery after an interruption before or after lock removal', integration, async (t) => {
  for (const released of [false, true]) {
    await t.test(released ? 'after lock removal' : 'before lock removal', async (t) => {
      const f = await fixture(t)
      const before = unchanged(f)
      const withIndex = f.db.withIndex
      let commits = 0
      f.db.withIndex = (fn) => withIndex((s, commit) => fn(s, () => {
        commits++
        if (released && commits === 2) throw Error('Simulated interruption')
        commit()
        if (!released && commits === 1) throw Error('Simulated interruption')
      }))
      assert.throws(() => run(f), /Simulated interruption/)
      assert.equal(fs.existsSync(f.tools.lock), !released)
      const [saved] = f.db.load().items
      assert.equal(saved.state, 'recovery')
      assert(saved.recoveryLock)
      assert.equal(saved.history.length, 2)
      assert.equal(hash(f.db.disk(saved.disk)), saved.hash)
      before(true)
      f.db.withIndex = withIndex
      const retried = run(f)
      assert.equal(retried.disk, saved.disk)
      assert.deepEqual(retried.history, saved.history)
      verifyResult(f, retried)
      before(true)
    })
  }
})
