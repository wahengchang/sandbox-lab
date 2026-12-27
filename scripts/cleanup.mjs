import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { cmd, guard } from './common.mjs'
import { unused } from './recovery.mjs'
import { item } from './store.mjs'

function pressure() {
  let level
  try {
    level = cmd('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level')
  } catch (error) {
    throw Error('Memory pressure could not be read from sysctl. Retry deletion when it is available.', { cause: error })
  }
  // XNU exports NOTE_MEMORYSTATUS_PRESSURE_* flags through this sysctl.
  if (level === '1' || level === '2') return
  if (level === '4') throw Error('Memory pressure is critical (red). Retry deletion when it is green or yellow.')
  throw Error(`Memory pressure returned an unknown level (${JSON.stringify(level)}). Retry deletion when it is green or yellow.`)
}

function directory(file) {
  const stat = fs.lstatSync(file, { bigint: true })
  assert(stat.isDirectory() && fs.realpathSync(file) === file, 'Cleanup directory changed')
  return stat
}

function pinDirectory(file) {
  const original = directory(file)
  return () => {
    const current = directory(file)
    assert(current.dev === original.dev && current.ino === original.ino &&
      current.birthtimeNs === original.birthtimeNs, 'Cleanup volume or directory changed')
  }
}

function bindStorage(root) {
  const cache = guard()
  const cacheCheck = cache && pinDirectory(cache)
  const marker = cache && path.join(cache, '.lab-root')
  const markerData = marker && fs.readFileSync(marker, 'utf8')
  const projectCheck = pinDirectory(root)
  const device = cmd('/bin/df', '-P', root).split('\n').at(-1).split(/\s+/, 1)[0]
  assert(/^\/dev\/disk[0-9]+(?:s[0-9]+)*$/.test(device), 'Cannot identify cleanup volume')
  const info = execFileSync('/usr/sbin/diskutil', ['info', '-plist', device])
  const volume = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: info }))
  assert(volume.DeviceNode === device && volume.VolumeUUID && volume.WritableVolume &&
    volume.MountPoint && path.isAbsolute(volume.MountPoint), 'Cannot verify cleanup volume')
  const mountCheck = pinDirectory(volume.MountPoint)
  assert.equal(directory(root).dev, directory(volume.MountPoint).dev, 'Unexpected cleanup mount')
  const check = () => {
    projectCheck()
    mountCheck()
    cacheCheck?.()
    if (marker)
      assert(fs.lstatSync(marker).isFile() && fs.readFileSync(marker, 'utf8') === markerData,
        'Cleanup cache binding marker changed')
  }
  check()
  return { uuid: volume.VolumeUUID, check }
}

function identity(stat) {
  assert(stat.isFile() && stat.nlink === 1n, 'Expected a regular disk with exactly one link')
  const { ino, birthtimeNs, mtimeNs, ctimeNs, size } = stat
  return Object.fromEntries(Object.entries({ ino, birthtimeNs, mtimeNs, ctimeNs, size })
    .map(([key, value]) => [key, value.toString()]))
}

function at(file, dev) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat) return null
  assert(stat.dev === dev && fs.realpathSync(file) === file, 'Unexpected cleanup disk path')
  return identity(stat)
}

function afterRename({ ctimeNs, ...stamp }) {
  return stamp
}

function readHash(file, expected, dev, buffer) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    assert.equal(stat.dev, dev, 'Unexpected disk volume')
    assert.deepEqual(identity(stat), expected, 'Disk changed before hashing')
    const hash = createHash('sha256')
    for (let offset = 0; offset < Number(stat.size);) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, Number(stat.size) - offset), offset)
      assert(count, 'Disk truncated while hashing')
      hash.update(buffer.subarray(0, count))
      offset += count
    }
    assert.deepEqual(identity(fs.fstatSync(fd, { bigint: true })), expected, 'Disk changed while hashing')
    assert.deepEqual(at(file, dev), expected, 'Disk path changed while hashing')
    return hash.digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}

function syncDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function target(s, name, id) {
  const it = item(s, name)
  assert.equal(it.id, id, 'Explicit deletion requires ID from list')
  assert(it.state === 'stopped' || it.state === 'deleting', 'Must be stopped')
  const refs = s.items.filter((x) => x.base === it.id)
  assert(!refs.length, 'Referenced by ' + refs.map((x) => x.name))
  assert(!it.working && !it.pending, 'Recover unsaved disks before deleting')
  return it
}

function diskRecords(it) {
  return [it, ...(it.history || []), ...(it.rescued || [])].filter((record) => record.disk)
}

function stagingStamp(dir, dev) {
  const stat = directory(dir)
  assert(stat.dev === dev && stat.uid === BigInt(process.getuid()) &&
    (stat.mode & 0o777n) === 0o700n, 'Untrusted cleanup staging directory')
  return { ino: stat.ino.toString(), birthtimeNs: stat.birthtimeNs.toString() }
}

export function deletionProgress(db, deletion) {
  const progress = { phase: deletion.phase, completed: [], staged: [], unverified: [] }
  try {
    const dev = directory(db.dir).dev
    const stage = path.join(db.dir, 'tmp', 'delete-' + deletion.token)
    if (!deletion.quarantine || !isDeepStrictEqual(stagingStamp(stage, dev), deletion.quarantine))
      throw Error('Staging directory identity changed')
    for (const [index, file] of deletion.files.entries()) {
      const observed = at(path.join(stage, String(index) + '.qcow2'), dev)
      if (deletion.phase === 'unlinking') {
        const original = at(path.join(db.dir, file.disk), dev)
        if (!observed && !original) progress.completed.push(file.disk)
        else if (!original && isDeepStrictEqual(observed, file.staged)) progress.staged.push(file.disk)
        else progress.unverified.push(file.disk)
      } else if (observed && isDeepStrictEqual(afterRename(observed), afterRename(file.original))) {
        progress.staged.push(file.disk)
      } else progress.unverified.push(file.disk)
    }
    return progress
  } catch {
    return { phase: deletion.phase, completed: [], staged: [], unverified: deletion.files.map((file) => file.disk) }
  }
}

export function removeEnvironment(db, name, id) {
  pressure()
  const volume = bindStorage(db.dir)
  const dev = directory(db.dir).dev
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const owner = { pid: process.pid, started: cmd('/bin/ps', '-p', String(process.pid), '-o', 'lstart='), token: randomUUID() }
  const locked = (fn) => db.withIndex(fn, volume.check, owner)
  const initial = target(db.load(), name, id)
  const fresh = initial.state === 'stopped'
  let deletion = initial.deletion
  const resumeUnlink = deletion?.phase === 'unlinking'
  if (fresh) {
    const seen = new Set()
    const files = diskRecords(initial).map(({ disk, hash }) => {
      pressure()
      volume.check()
      assert(/^(environments|checkpoints)\/[^/]+\.qcow2$/.test(disk) && !seen.has(disk), 'Unexpected or duplicate disk')
      seen.add(disk)
      const file = db.disk(disk)
      const original = at(file, dev)
      assert(original && readHash(file, original, dev, buffer) === hash, 'Disk integrity mismatch')
      unused(file)
      return { disk, hash, original, bytes: fs.statSync(file).blocks * 512 }
    })
    deletion = { token: randomUUID(), volume: volume.uuid, phase: 'staging', files }
    pressure()
    locked((s, commit) => {
      const current = target(s, name, id)
      assert.deepEqual(current, initial, 'Deletion target changed. Retry with the original ID.')
      assert(s.items.every((other) => other === current ||
        ![other.working, other.pending, ...diskRecords(other).map((record) => record.disk)]
          .some((disk) => seen.has(disk))), 'Disk is shared with another entry')
      for (const file of files)
        assert.deepEqual(at(db.disk(file.disk), dev), file.original, 'Disk changed before deletion intent')
      current.state = 'deleting'
      current.deletion = deletion
      commit()
      syncDirectory(db.dir)
    })
  }

  assert.equal(deletion.volume, volume.uuid, 'Reconnect the original cleanup volume')
  assert(/^[0-9a-f-]{36}$/.test(deletion.token), 'Invalid deletion intent')
  const quarantine = path.join(db.dir, 'tmp', 'delete-' + deletion.token)
  const quarantineIdentity = () => stagingStamp(quarantine, dev)
  function checkQuarantine() {
    assert.deepEqual(quarantineIdentity(), deletion.quarantine, 'Staging directory identity changed')
  }
  function pending(state, phase) {
    const current = target(state, name, id)
    assert(current.state === 'deleting' && current.deletion.token === deletion.token &&
      current.deletion.phase === phase, 'Deletion progress changed. Retry with the original ID.')
    return current
  }
  function sourceOf(file) {
    const source = path.join(db.dir, file.disk)
    assert(/^(environments|checkpoints)\/[^/]+\.qcow2$/.test(file.disk), 'Unexpected cleanup disk')
    assert.equal(directory(path.dirname(source)).dev, dev, 'Disk directory changed')
    return source
  }
  const stagedOf = (index) => path.join(quarantine, String(index) + '.qcow2')
  try {
    if (deletion.phase === 'staging') {
      pressure()
      locked((s, commit) => {
        const current = pending(s, 'staging')
        deletion = current.deletion
        assert.equal(directory(path.dirname(quarantine)).dev, dev, 'Staging directory changed')
        if (deletion.quarantine) return checkQuarantine()
        if (!fs.lstatSync(quarantine, { throwIfNoEntry: false }))
          fs.mkdirSync(quarantine, { mode: 0o700 })
        const stamp = quarantineIdentity()
        assert.equal(fs.readdirSync(quarantine).length, 0, 'Unexpected files before staging')
        syncDirectory(path.dirname(quarantine))
        deletion.quarantine = stamp
        commit()
        syncDirectory(db.dir)
      })
      const staged = deletion.files.map((file, index) => {
        pressure()
        volume.check()
        checkQuarantine()
        const source = sourceOf(file)
        const dest = stagedOf(index)
        const sourceIdentity = at(source, dev)
        const destIdentity = at(dest, dev)
        if (destIdentity) {
          assert(!sourceIdentity, 'Both original and staged disk exist')
          assert.deepEqual(afterRename(destIdentity), afterRename(file.original), 'Staged disk changed')
          assert.equal(readHash(dest, destIdentity, dev, buffer), file.hash, 'Staged disk integrity mismatch')
          return destIdentity
        }
        assert.deepEqual(sourceIdentity, file.original, 'Disk changed before staging')
        if (!fresh) {
          assert.equal(readHash(source, sourceIdentity, dev, buffer), file.hash, 'Disk integrity mismatch')
          unused(source)
        }
        return locked((s) => {
          pending(s, 'staging')
          checkQuarantine()
          assert.deepEqual(at(sourceOf(file), dev), file.original, 'Disk changed before staging')
          assert(!at(dest, dev), 'Staging destination already exists')
          fs.renameSync(source, dest)
          const moved = at(dest, dev)
          assert(moved, 'Staged disk is missing')
          assert.deepEqual(afterRename(moved), afterRename(file.original), 'Unexpected disk moved. Preserve staging directory.')
          syncDirectory(path.dirname(source))
          syncDirectory(quarantine)
          return moved
        })
      })
      pressure()
      locked((s, commit) => {
        const current = pending(s, 'staging')
        checkQuarantine()
        deletion = {
          ...deletion,
          phase: 'unlinking',
          files: deletion.files.map((file, index) => {
            assert(!at(sourceOf(file), dev), 'Original path was replaced')
            assert.deepEqual(at(stagedOf(index), dev), staged[index], 'Staged disk changed')
            return { ...file, staged: staged[index] }
          }),
        }
        current.deletion = deletion
        commit()
        syncDirectory(db.dir)
      })
    }
    assert.equal(deletion.phase, 'unlinking', 'Invalid deletion phase')
    for (const [index, file] of deletion.files.entries()) {
      pressure()
      volume.check()
      checkQuarantine()
      const dest = stagedOf(index)
      const current = at(dest, dev)
      assert(!at(sourceOf(file), dev), 'Original path was replaced')
      if (!current) continue
      assert.deepEqual(current, file.staged, 'Staged disk changed')
      if (resumeUnlink)
        assert.equal(readHash(dest, current, dev, buffer), file.hash, 'Staged disk integrity mismatch')
      unused(dest)
      locked((s) => {
        pending(s, 'unlinking')
        checkQuarantine()
        assert(!at(sourceOf(file), dev), 'Original path was replaced')
        assert.deepEqual(at(dest, dev), file.staged, 'Staged disk changed before unlink')
        fs.unlinkSync(dest)
        syncDirectory(quarantine)
      })
    }
    pressure()
    const result = locked((s, commit) => {
      const current = pending(s, 'unlinking')
      checkQuarantine()
      assert.equal(fs.readdirSync(quarantine).length, 0, 'Unexpected files in cleanup staging directory')
      for (const file of deletion.files) assert(!at(sourceOf(file), dev), 'Original path was replaced')
      s.items.splice(s.items.indexOf(current), 1)
      commit()
      syncDirectory(db.dir)
      return {
        removed: id,
        files: deletion.files.map(({ disk }) => path.join(db.dir, disk)),
        removedBytes: deletion.files.reduce((total, file) => total + file.bytes, 0),
      }
    })
    try {
      volume.check()
      checkQuarantine()
      fs.rmdirSync(quarantine)
      db.log({ op: 'delete', ...result }, volume.check)
    } catch (error) {
      return { ...result, warning: 'Deletion completed, but staging cleanup or log write failed: ' + error.message }
    }
    return result
  } catch (error) {
    if (error.message === 'Project index lock is held') throw error
    let current
    try {
      current = db.load().items.find((entry) => entry.id === id)
    } catch {
      throw Error(`Deletion status could not be read for ${name} ${id}: ${error.message}`, { cause: error })
    }
    if (current?.state !== 'deleting') throw error
    throw Error(`Deletion pending for ${name} ${id}: ${error.message}`, { cause: error })
  }
}
