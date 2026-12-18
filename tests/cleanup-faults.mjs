import fs from 'node:fs'
import child from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const fault = process.env.LAB_TEST_CLEANUP_FAULT
const rename = fs.renameSync
const unlink = fs.unlinkSync
const exec = child.execFileSync
const spawn = child.spawnSync
let staged = false
fs.renameSync = function (from, to) {
  if (to.endsWith('/state.json')) {
    const saved = JSON.parse(fs.readFileSync(from, 'utf8'))
    if (saved.items.some((it) => it.state === 'deleting' && it.deletion.phase === 'staging')) {
      if (fault === 'before-intent') process.kill(process.pid, 'SIGKILL')
      rename.call(this, from, to)
      if (fault === 'after-intent') process.kill(process.pid, 'SIGKILL')
      return
    }
  }
  if (to.includes('/tmp/delete-')) {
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
}
child.execFileSync = function (command, args, ...other) {
  if (command === '/usr/sbin/sysctl' && args.includes('kern.memorystatus_vm_pressure_level')) {
    if (fault === 'pressure-unreadable') throw Error('Injected pressure read failure')
    if (fault === 'pressure' || (fault === 'pressure-after-stage' && staged)) return '4'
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
    if (fault === 'lsof-timeout') return { error: { code: 'ETIMEDOUT' } }
    if (fault === 'lsof-failure') return { status: 1, stdout: '', stderr: 'Injected warning' }
  }
  return spawn.call(this, command, args, ...other)
}
syncBuiltinESMExports()
