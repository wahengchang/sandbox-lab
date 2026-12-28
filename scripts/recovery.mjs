import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cmd, doctor, guard, hash, imageID, read, sdk, sessionDirectory, verify } from './common.mjs'
import { item } from './store.mjs'
import { stopped } from './engine.mjs'

export function unused(file) {
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-t', file], {
    encoding: 'utf8',
    timeout: 5000,
  })
  if (result.error?.code === 'ETIMEDOUT') throw Error('Disk open-file check timed out')
  if (result.error || result.signal || result.stderr) throw Error('Disk open-file check failed')
  if (result.stdout && /^[0-9]+(?:\n[0-9]+)*\n?$/.test(result.stdout))
    throw Error('Disk is open')
  assert(result.status === 1 && !result.stdout && !result.stderr, 'Cannot prove disk is closed')
}
function recoverable(it, id) {
  assert(it.state !== 'deleting', 'Deletion pending. Retry delete with the original ID.')
  assert(it.id === id && it.kind === 'environment' &&
    ['starting', 'running', 'saving', 'recovery'].includes(it.state), 'Check environment and ID')
}

export async function recover(db, name, id, repairRefcounts = false) {
  recoverable(item(db.load(), name), id)
  guard()
  const r = doctor()
  return recoverOffline(db, name, id, {
    qemu: r.config.qemu,
    cli: r.cli,
    base: r.config.image + '/rootfs.ext4',
    verifyImage: () => verify(r.config.image),
    checkpoint: (await sdk(r.runtime)).VmCheckpoint,
    lock: '/private/tmp/sandbox-lab-machine-v1',
    repairRefcounts,
  })
}

function lockOwner(lock, it) {
  const dir = fs.lstatSync(lock, { throwIfNoEntry: false })
  if (!dir) return null
  const receipt = lock + '/owner'
  assert(dir.isDirectory() && fs.realpathSync(lock) === lock && dir.uid === process.getuid(),
    'Untrusted machine lock')
  assert(fs.lstatSync(receipt).isFile() && fs.statSync(receipt).nlink === 1 &&
    fs.readdirSync(lock).length === 1, 'Untrusted machine lock owner')
  const owner = read(receipt)
  assert(owner.pid === it.manager && owner.token === it.owner && it.owner, 'Unrelated machine lock')
  return { owner, dev: dir.dev, ino: dir.ino, birthtimeMs: dir.birthtimeMs }
}

function releaseLock(lock) {
  // Rename the whole lock so an interruption cannot leave a lock without its owner.
  const retired = fs.mkdtempSync(lock + '.released-')
  fs.renameSync(lock, retired + '/lock')
  fs.unlinkSync(retired + '/lock/owner')
  fs.rmdirSync(retired + '/lock')
  fs.rmdirSync(retired)
}

function assertStopped(it, cli) {
  assert(Number.isSafeInteger(it.manager) && it.manager > 0, 'Unknown manager')
  assert(it.runner == null || (Number.isSafeInteger(it.runner) && it.runner > 0), 'Unknown runner')
  stopped(it.manager)
  stopped(it.runner)
  if (it.session) {
    assert(!it.sessionsDir || it.sessionsDir === sessionDirectory(), 'Session directory changed')
    assert(!cmd(cli, 'list').includes(it.session), 'Session still live')
  }
}

function diskPath(db, rel) {
  assert(/^(environments|checkpoints)\/[^/]+\.qcow2$/.test(rel), 'Untrusted disk path')
  return path.join(db.dir, rel)
}

function diskStamp(file) {
  const stat = fs.lstatSync(file, { bigint: true })
  assert(stat.isFile() && fs.realpathSync(file) === file, 'Untrusted disk file')
  const { dev, ino, size, mtimeNs, ctimeNs, birthtimeNs } = stat
  return { dev, ino, size, mtimeNs, ctimeNs, birthtimeNs }
}

function sync(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function inspect(qemu, file) {
  // Without --backing-chain, info reads QCOW2 metadata without opening dependencies.
  const info = JSON.parse(cmd(qemu, 'info', '-f', 'qcow2', '--output=json', file))
  const details = info['format-specific'].data
  assert(!('data-file' in details) && !('data-file-raw' in details) &&
    !info.encrypted && !info.snapshots?.length, 'Unsupported QCOW2 dependencies or features')
  const backing = info['backing-filename']
  assert(!backing || (path.isAbsolute(backing) && info['full-backing-filename'] === backing),
    'Untrusted backing file')
  return info
}

function check(qemu, file, repair) {
  const args = ['check', '-f', 'qcow2', '--output=json']
  if (repair) args.push('-r', repair)
  const result = spawnSync(qemu, [...args, file], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
  })
  if (result.error) throw result.error
  assert(!result.signal && [0, 2, 3].includes(result.status), 'QCOW2 check could not complete')
  return { status: result.status, diagnostics: result.stderr.trim(), counts: JSON.parse(result.stdout) }
}

function clean({ status, diagnostics, counts }) {
  return status === 0 && !diagnostics && counts['check-errors'] === 0 &&
    !counts.corruptions && !counts.leaks
}

function repairMode({ status, diagnostics, counts }, clusterSize) {
  const { corruptions = 0, leaks = 0 } = counts
  const lines = diagnostics.split('\n')
  const mismatches = lines.filter((line) => /^ERROR cluster \d+ refcount=\d+ reference=\d+$/.test(line))
  const leaked = lines.filter((line) => /^Leaked cluster \d+ refcount=\d+ reference=\d+$/.test(line))
  const singleReferences = new Set(mismatches
    .map((line) => /^ERROR cluster (\d+) refcount=0 reference=1$/.exec(line)?.[1])
    .filter(Boolean))
  const paired = lines.filter((line) => {
    const hint = /^ERROR OFLAG_COPIED L2 cluster: l1_index=\d+ l1_entry=([0-9a-f]{16}) refcount=0$/.exec(line)
    if (!hint || !Number.isSafeInteger(clusterSize) || clusterSize <= 0) return false
    // QCOW2 L1 entries store the L2 file offset in bits 9–55 and the copied flag in bit 63.
    const entry = BigInt('0x' + hint[1])
    const offsetMask = 0x00fffffffffffe00n
    const offset = entry & offsetMask
    const bytesPerCluster = BigInt(clusterSize)
    return (entry & ~offsetMask) === (1n << 63n) && offset > 0n && offset % bytesPerCluster === 0n &&
      singleReferences.delete((offset / bytesPerCluster).toString())
  }).length
  assert(status === (corruptions ? 2 : 3) && counts['check-errors'] === 0 &&
    corruptions + leaks === lines.length && mismatches.length + paired === corruptions && leaked.length === leaks,
    'QCOW2 check did not report exclusively recognized refcount mismatches')
  return corruptions ? 'all' : 'leaks'
}

function compare(qemu, first, second) {
  try {
    cmd(qemu, 'compare', '-f', 'qcow2', '-F', 'qcow2', first, second)
  } catch (error) {
    throw Error('Cannot verify guest disk equality', { cause: error })
  }
}

function prepareDisk(db, state, it, dir, { base, qemu, checkpoint, verifyImage, repairRefcounts }) {
  const registered = [it.pending, it.working].filter(Boolean)
  const existing = () => registered.filter((disk) =>
    fs.lstatSync(diskPath(db, disk), { throwIfNoEntry: false }))
  const candidates = existing()
  const beforeBoot = ['starting', 'recovery'].includes(it.state) && !it.pending && !it.runner && !it.session
  assert(candidates.length || beforeBoot, 'Registered recovery disk is missing')
  const records = new Map()
  for (const entry of state.items) {
    for (const record of [entry, ...(entry.history || [])]) {
      if (!record.disk) continue
      const file = diskPath(db, record.disk)
      assert(!records.has(file) || records.get(file) === record.hash, 'Conflicting signed disk hashes')
      records.set(file, record.hash)
    }
  }
  const originals = new Map()
  const qcow2 = new Map()
  function track(file, expectedHash) {
    if (originals.has(file)) return
    unused(file)
    const stamp = diskStamp(file)
    const digest = hash(file)
    if (expectedHash !== undefined) assert.equal(digest, expectedHash, 'Disk integrity mismatch')
    assert.deepEqual(diskStamp(file), stamp, 'Disk changed while hashing')
    originals.set(file, { stamp, digest })
  }
  function chain(file, direct) {
    if (file === base) return track(base)
    assert(!qcow2.has(file) || qcow2.get(file), 'Cyclic backing chain')
    if (qcow2.has(file)) return
    if (!direct) assert(/^[a-f0-9]{64}$/.test(records.get(file)), 'Unregistered backing file')
    db.disk(path.relative(db.dir, file))
    track(file, records.get(file))
    const info = inspect(qemu, file)
    const backing = info['backing-filename']
    if (direct) assert(direct.includes(backing), 'Untrusted backing file')
    qcow2.set(file, null)
    if (backing) {
      assert.equal(info['backing-filename-format'], backing === base ? 'raw' : 'qcow2',
        'Untrusted backing format')
      chain(backing)
    }
    qcow2.set(file, info)
  }
  const current = it.disk && diskPath(db, it.disk)
  const ancestor = !current && it.base && state.items.find((entry) => entry.id === it.base)
  if (!current && it.base) assert(ancestor?.disk, 'Unregistered base checkpoint')
  const expected = current || (ancestor && diskPath(db, ancestor.disk)) || base
  if (expected !== base) chain(expected)
  assert.equal(new Set(candidates).size, candidates.length, 'Duplicate recovery disk')
  for (const disk of candidates) {
    const file = diskPath(db, disk)
    assert(!records.has(file), 'Recovery disk overlaps a signed checkpoint')
    chain(file, [base, expected])
  }
  const recheck = () => {
    assert.deepEqual(existing(), candidates, 'Recovery disk inventory changed')
    for (const [file, { stamp }] of originals) {
      unused(file)
      assert.deepEqual(diskStamp(file), stamp, 'Original disk changed during recovery')
    }
  }
  if (expected !== base || candidates.length) {
    verifyImage()
    recheck()
  }
  const verifyOriginals = () => {
    for (const [file, { digest }] of originals)
      assert.equal(hash(file), digest, 'Original disk hash changed during recovery')
    recheck()
  }
  const src = candidates.length && diskPath(db, candidates[0])
  for (const file of qcow2.keys()) {
    if (file !== src) assert(clean(check(qemu, file)), 'QCOW2 backing or residual disk check failed')
  }
  if (!src) return { recheck }
  const originalCheck = check(qemu, src)
  const size = qcow2.get(src)['virtual-size']
  let input = src
  if (!clean(originalCheck)) {
    assert(repairRefcounts, 'QCOW2 check failed. Explicit refcount repair is required for eligible errors.')
    const mode = repairMode(originalCheck, qcow2.get(src)['cluster-size'])
    input = path.join(dir, 'repair.qcow2')
    fs.copyFileSync(src, input, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
    assert.equal(hash(input), originals.get(src).digest, 'Repair copy differs from original')
    const repair = check(qemu, input, mode)
    assert(repair.status === 0 && repair.counts['check-errors'] === 0 &&
      repair.diagnostics.split('\n').every((line) =>
        line === 'Rebuilding refcount structure' ||
        /^(ERROR|Leaked|Repairing) cluster \d+ refcount=\d+ reference=\d+$/.test(line)) &&
      clean(check(qemu, input)), 'QCOW2 refcount repair failed')
    const repaired = inspect(qemu, input)
    for (const key of ['virtual-size', 'backing-filename', 'backing-filename-format'])
      assert.equal(repaired[key], qcow2.get(src)[key], 'Repair changed disk size or backing')
    compare(qemu, src, input)
  }
  const filename = randomUUID() + '.qcow2'
  const converted = path.join(dir, filename)
  // Flatten the whole chain. A new -B can omit clusters inherited from a different backing file.
  cmd(qemu, 'convert', '-f', 'qcow2', '-O', 'qcow2', input, converted)
  checkpoint.writeTrailer(converted, {
    version: 1,
    name: it.name,
    createdAt: new Date().toISOString(),
    diskFile: filename,
    guestAssetBuildId: imageID,
    snapshotKind: 'disk',
    createdWithVmm: 'krun',
    compatibleVmm: ['krun'],
  })
  const stamp = diskStamp(converted)
  assert.equal(checkpoint.load(converted).guestAssetBuildId, imageID)
  const output = inspect(qemu, converted)
  assert(output['virtual-size'] === size && !output['backing-filename'], 'Unexpected recovered disk layout')
  assert(clean(check(qemu, converted)), 'Converted QCOW2 check failed')
  compare(qemu, src, converted)
  verifyOriginals()
  sync(converted)
  const digest = hash(converted)
  assert.deepEqual(diskStamp(converted), stamp, 'Converted disk changed during verification')
  return {
    recheck,
    converted,
    stamp,
    disk: 'environments/' + filename,
    hash: digest,
    rescued: candidates.map((disk) => ({ disk, hash: originals.get(diskPath(db, disk)).digest })),
  }
}

export function recoverOffline(db, name, id, tools) {
  const { lock, cli } = tools
  const initial = db.load()
  const entry = item(initial, name)
  recoverable(entry, id)
  assertStopped(entry, cli)
  const owner = lockOwner(lock, entry)
  const pendingRelease = entry.recoveryLock
  if (owner && pendingRelease) assert.deepEqual(owner, pendingRelease, 'Machine lock changed')
  const dir = pendingRelease ? null : fs.mkdtempSync(path.join(db.dir, 'tmp', 'recover-'))
  let result
  try {
    const disk = pendingRelease ? null : prepareDisk(db, initial, entry, dir, tools)
    result = db.withIndex((state, commit) => {
      assert.deepEqual(state, initial, 'Project index changed during recovery')
      const it = item(state, name)
      assertStopped(it, cli)
      assert.deepEqual(lockOwner(lock, it), owner, 'Machine lock changed')
      if (pendingRelease) {
        if (it.disk) {
          const file = db.disk(it.disk)
          unused(file)
          assert.equal(hash(file), it.hash, 'Disk integrity mismatch')
        }
      } else {
        disk.recheck()
        if (disk.converted) {
          const dest = diskPath(db, disk.disk)
          assert(!fs.lstatSync(dest, { throwIfNoEntry: false }), 'Recovered disk already exists')
          assert.deepEqual(diskStamp(disk.converted), disk.stamp, 'Converted disk changed before publication')
          fs.renameSync(disk.converted, dest)
          sync(path.dirname(dest))
          it.history ??= []
          if (it.disk) it.history.push({ disk: it.disk, hash: it.hash })
          it.disk = disk.disk
          it.hash = disk.hash
          it.rescued = [...(it.rescued || []), ...disk.rescued]
        }
        Object.assign(it, {
          state: owner ? 'recovery' : 'stopped',
          reason: owner ? 'releasing recovery lock' : 'recovered',
          working: null,
          pending: null,
          session: null,
          runner: null,
          socket: null,
          updated: new Date(),
        })
        if (owner) it.recoveryLock = owner
        commit()
      }
      if (owner) {
        sync(db.dir)
        assert.deepEqual(lockOwner(lock, it), owner, 'Machine lock changed')
        releaseLock(lock)
      }
      if (it.recoveryLock) {
        delete it.recoveryLock
        it.state = 'stopped'
        it.reason = 'recovered'
        commit()
      }
      return it
    })
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
  db.log(result)
  return result
}
