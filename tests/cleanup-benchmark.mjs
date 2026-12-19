import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const [parent, variant, ...sources] = process.argv.slice(2)
assert(parent && ['small', 'dense', 'sparse'].includes(variant) && sources.length,
  'Usage: node tests/cleanup-benchmark.mjs PARENT small|dense|sparse SOURCE [SOURCE ...]')
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(parent), 'lab-cleanup-benchmark-'))
process.env.SANDBOX_LAB_CONFIG = path.join(scratch, 'config')
const { add, store } = await import('../scripts/store.mjs')
const pressure = () => execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
  encoding: 'utf8',
}).trim()
const memory = () => execFileSync('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], {
  encoding: 'utf8',
}).trim()
const mib = 1024 * 1024
const data = Buffer.alloc(mib, 0x93)
const zero = Buffer.alloc(mib)
const trace = path.join(import.meta.dirname, 'cleanup-trace.mjs')
const fault = path.join(import.meta.dirname, 'cleanup-faults.mjs')
const retry = process.env.SANDBOX_BENCH_RETRY === '1'
assert(!retry || sources.length === 1, 'Retry benchmark requires one revision with resumable deletion')
const policy = process.env.SANDBOX_BENCH_POLICY || 'default'
const prefix = {
  default: [],
  nice: ['/usr/bin/nice', '-n', '10'],
  io: ['/usr/sbin/taskpolicy', '-d', 'throttle'],
}[policy]
assert(prefix, 'Invalid benchmark scheduling policy')
function makeDisk(db, disk, size, sparse) {
  const target = path.join(db.dir, disk)
  const hash = createHash('sha256')
  const fd = fs.openSync(target, 'wx', 0o600)
  try {
    fs.ftruncateSync(fd, size * mib)
    for (let index = 0; index < size; index++) {
      const block = !sparse || index % 4 === 0 ? data : zero
      if (block === data) assert.equal(fs.writeSync(fd, block, 0, block.length, index * mib), mib)
      hash.update(block)
    }
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  return { disk, hash: hash.digest('hex') }
}

try {
  for (let trial = 1; trial <= 3; trial++) {
    for (const source of trial % 2 ? sources : [...sources].reverse()) {
      assert.equal(pressure(), '1', 'Memory pressure before fixture')
      const project = fs.mkdtempSync(path.join(scratch, 'project-'))
      const db = store(project, true)
      const files = [
        makeDisk(db, 'environments/current.qcow2', variant === 'small' ? 1 : 750, variant === 'sparse'),
        makeDisk(db, 'environments/history.qcow2', 1, false),
        makeDisk(db, 'environments/rescued.qcow2', 1, false),
      ]
      const entry = db.change((state) => Object.assign(add(state, 'synthetic'), files[0], {
        history: [files[1]],
        rescued: [files[2]],
      }))
      const logicalBytes = files.reduce((sum, { disk }) => sum + fs.statSync(path.join(db.dir, disk)).size, 0)
      const beforePressure = pressure()
      const beforeSwap = memory()
      assert.equal(beforePressure, '1', 'Memory pressure before command')
      const command = [path.resolve(source, 'scripts/environment.mjs'), 'delete', entry.name, entry.id]
      const env = { ...process.env, SANDBOX_LAB_PROJECT: project }
      if (retry) {
        const interrupted = spawnSync(process.execPath, ['--import', fault, ...command], {
          env: { ...env, LAB_TEST_CLEANUP_FAULT: 'after-unlink' }, encoding: 'utf8', timeout: 60000,
        })
        assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr)
        const lock = path.join(db.dir, 'index.lock')
        const receipt = path.join(lock, 'owner.json')
        assert.equal(JSON.parse(fs.readFileSync(receipt, 'utf8')).pid, interrupted.pid)
        assert.throws(() => process.kill(interrupted.pid, 0), { code: 'ESRCH' })
        fs.unlinkSync(receipt)
        fs.rmdirSync(lock)
      }
      const start = performance.now()
      const result = spawnSync('/usr/bin/time', [
        '-lp', ...prefix, process.execPath, '--import', trace, ...command,
      ], { env, encoding: 'utf8', timeout: 60000 })
      const wallMs = performance.now() - start
      const afterPressure = pressure()
      const afterSwap = memory()
      assert.equal(result.status, 0, result.stderr)
      const response = JSON.parse(result.stdout)
      assert.equal(response.removed, entry.id)
      assert.equal(db.load().items.length, 0)
      assert(files.every(({ disk }) => !fs.existsSync(path.join(db.dir, disk))))
      const phases = result.stderr.match(/^cleanup-phases (.+)$/m)
      assert(phases, 'Missing phase timing')
      const number = (pattern) => Number(result.stderr.match(pattern)?.[1])
      console.log(JSON.stringify({
        trial, variant, policy, retry, revision: sources.indexOf(source) + 1, wallMs,
        logicalBytes: retry ? 2 * mib : logicalBytes,
        allocatedBytes: response.removedBytes, physicalReadBytes: null,
        userSeconds: number(/^user (\S+)/m), systemSeconds: number(/^sys (\S+)/m),
        peakFootprint: number(/^\s*(\d+)\s+peak memory footprint/m),
        blockInputOperations: number(/^\s*(\d+)\s+block input operations/m),
        beforePressure, afterPressure, beforeSwap, afterSwap, phases: JSON.parse(phases[1]),
      }))
      assert.equal(afterPressure, '1', 'Memory pressure after command')
    }
  }
} finally {
  fs.rmSync(scratch, { recursive: true })
}
