import fs from 'node:fs'
import child from 'node:child_process'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'

const phases = {}
function trace(object, method, phaseFor) {
  const original = object[method]
  object[method] = function (...args) {
    const phase = phaseFor(...args)
    if (!phase) return original.apply(this, args)
    const start = performance.now()
    try {
      return original.apply(this, args)
    } finally {
      const result = (phases[phase] ??= { calls: 0, ms: 0 })
      result.calls++
      result.ms += performance.now() - start
    }
  }
}

trace(child, 'execFileSync', (command) => ({
  '/usr/bin/shasum': 'hash',
  '/usr/sbin/diskutil': 'volume',
  '/usr/bin/plutil': 'volume',
  '/bin/df': 'volume',
  '/usr/sbin/sysctl': 'pressure',
})[command])
trace(child, 'spawnSync', (command) => command === '/usr/sbin/lsof' && 'openFiles')
trace(fs, 'readSync', (fd, buffer, offset, length, position) =>
  typeof position === 'number' && buffer.length === 1024 * 1024 && 'hash')
trace(fs, 'fsyncSync', () => 'sync')
trace(fs, 'writeFileSync', (file) => typeof file === 'string' && file.includes('/state.json.') && 'index')
trace(fs, 'renameSync', (from, to) => to.endsWith('/state.json') ? 'index' : to.includes('/delete-') && 'stage')
trace(fs, 'unlinkSync', (file) => !file.endsWith('/owner.json') && 'unlink')
const createHash = crypto.createHash
crypto.createHash = function (algorithm, ...args) {
  const hash = createHash.call(this, algorithm, ...args)
  if (algorithm === 'sha256') {
    trace(hash, 'update', (data) => Buffer.isBuffer(data) && 'hash')
    trace(hash, 'digest', () => 'hash')
  }
  return hash
}
syncBuiltinESMExports()
process.on('exit', () => console.error('cleanup-phases ' + JSON.stringify(phases)))
