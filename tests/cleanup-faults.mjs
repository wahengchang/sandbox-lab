import fs from 'node:fs'
import child from 'node:child_process'
import assert from 'node:assert/strict'
import { syncBuiltinESMExports } from 'node:module'

const fault = process.env.LAB_TEST_CLEANUP_FAULT
const rename = fs.renameSync
const unlink = fs.unlinkSync
const rmdir = fs.rmdirSync
const write = fs.writeFileSync
const exec = child.execFileSync
const spawn = child.spawnSync
let staged = false
let unlinkingPublished = false
let flushedIntent = false
let paused = false
const flushed = new Set()
fs.writeFileSync = function (file, contents, options) {
  const result = write.call(this, file, contents, options)
  if (fault === 'verify-write-order' && file.includes('/state.json.') && options?.flush)
    flushed.add(file)
  return result
}
fs.rmdirSync = function (dir, ...args) {
  const result = rmdir.call(this, dir, ...args)
  if (!paused && dir.endsWith('/index.lock') &&
    ((fault === 'pause-staging' && staged) || (fault === 'pause-unlinking' && unlinkingPublished))) {
    paused = true
    const gate = process.env.LAB_TEST_CLEANUP_GATE
    write.call(fs, gate + '.ready', 'ready')
    const end = Date.now() + 10000
    const sleeper = new Int32Array(new SharedArrayBuffer(4))
    while (!fs.existsSync(gate) && Date.now() < end) Atomics.wait(sleeper, 0, 0, 25)
    assert(fs.existsSync(gate), 'Timed out waiting for concurrent deletion')
  }
  return result
}
fs.renameSync = function (from, to) {
  if (to.endsWith('/state.json')) {
    const saved = JSON.parse(fs.readFileSync(from, 'utf8'))
    const unlinking = saved.items.find((it) => it.deletion?.phase === 'unlinking')
    if (unlinking && fault === 'replace-quarantine') {
      rename.call(this, from, to)
      const stage = to.replace(/\/state\.json$/, '/tmp/delete-' + unlinking.deletion.token)
      rename.call(this, stage, stage + '-moved')
      fs.mkdirSync(stage, { mode: 0o700 })
      return
    }
    if (unlinking) {
      rename.call(this, from, to)
      unlinkingPublished = true
      if (fault === 'after-unlinking-intent') process.kill(process.pid, 'SIGKILL')
      return
    }
    if (saved.items.some((it) => it.state === 'deleting' && it.deletion.phase === 'staging')) {
      if (fault === 'before-intent') process.kill(process.pid, 'SIGKILL')
      if (fault === 'verify-write-order') flushedIntent = flushed.has(from)
      rename.call(this, from, to)
      if (fault === 'after-intent') process.kill(process.pid, 'SIGKILL')
      return
    }
    if (unlinkingPublished && fault === 'after-final-commit') {
      rename.call(this, from, to)
      process.kill(process.pid, 'SIGKILL')
    }
  }
  if (to.includes('/tmp/delete-')) {
    if (fault === 'verify-write-order') assert(flushedIntent, 'Stage must follow a flushed signed intent')
    if (fault === 'swap-before-rename') {
      rename.call(this, from, from + '.original')
      fs.writeFileSync(from, 'replacement')
    }
    rename.call(this, from, to)
    if (fault === 'after-stage') process.kill(process.pid, 'SIGKILL')
    staged = true
    return
  }
  return rename.call(this, from, to)
}
fs.unlinkSync = function (file) {
  unlink.call(this, file)
  if (fault === 'after-unlink' && file.includes('/tmp/delete-')) process.kill(process.pid, 'SIGKILL')
  if (fault === 'offline-after-unlink' && file.includes('/tmp/delete-')) {
    const db = file.split('/tmp/delete-')[0]
    rename.call(fs, db, db + '-offline')
    fs.mkdirSync(db, { mode: 0o700 })
  }
}
child.execFileSync = function (command, args, ...other) {
  if (command === '/usr/sbin/sysctl' && args.includes('kern.memorystatus_vm_pressure_level')) {
    if (fault === 'pressure-unreadable') throw Error('Injected pressure read failure')
    if (fault === 'pressure-critical' || (fault === 'pressure-after-stage' && staged)) return '4'
    if (fault === 'pressure-unknown') return '3'
    if (fault === 'pressure-warning' || fault === 'pressure-after-stage') return '2'
    return '1'
  }
  const result = exec.call(this, command, args, ...other)
  if (fault === 'wrong-volume' && command === '/usr/bin/plutil' && typeof result !== 'string') {
    const volume = JSON.parse(result)
    if (!volume.Internal) return result
    volume.VolumeUUID = '00000000-0000-0000-0000-000000000000'
    return Buffer.from(JSON.stringify(volume))
  }
  return result
}
child.spawnSync = function (command, args, ...other) {
  if (command === '/usr/sbin/lsof') {
    if (fault === 'lsof-timeout' || (fault === 'lsof-timeout-after-stage' && args.at(-1).includes('/tmp/delete-')))
      return { error: { code: 'ETIMEDOUT' } }
    if (fault === 'lsof-failure') return { status: 1, stdout: '', stderr: 'Injected warning' }
  }
  return spawn.call(this, command, args, ...other)
}
syncBuiltinESMExports()
