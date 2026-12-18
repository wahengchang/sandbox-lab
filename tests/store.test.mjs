import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
const p = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/store-')
process.env.SANDBOX_LAB_CONFIG = p + '/settings'
const { store, add } = await import('../scripts/store.mjs')
test('project is excluded, signed, limited to five and rejects redirected directories', () => {
  execFileSync('git', ['init', '-q', p])
  assert.equal(store(p), null)
  const db = store(p, true)
  execFileSync('git', ['-C', p, 'check-ignore', '.sandbox-lab/state.json'])
  db.change((s) => {
    for (let i = 0; i < 5; i++) add(s, 'e' + i)
  })
  assert.throws(() => db.change((s) => add(s, 'extra')), /Quota/)
  assert.equal(db.load().items.length, 5)
  fs.rmdirSync(db.dir + '/tmp')
  fs.symlinkSync(p, db.dir + '/tmp')
  assert.throws(db.load)
  fs.unlinkSync(db.dir + '/tmp')
  fs.mkdirSync(db.dir + '/tmp')
  const f = db.dir + '/state.json'
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('e0', 'x0'))
  assert.throws(db.load)
  fs.rmSync(p, { recursive: true })
})
test('budget fails before boot on resource pressure', async (t) => {
  const { budget } = await import('../scripts/engine.mjs')
  const cpu = t.mock.method(os, 'cpus', () => [])
  assert.throws(() => budget(), /pressure/)
  cpu.mock.restore()
  const ram = t.mock.method(os, 'totalmem', () => 1)
  assert.throws(() => budget(), /pressure/)
  ram.mock.restore()
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 1 }))
  assert.throws(() => budget('/'), /free/)
})
test('read-only and foreign directories are not adopted', () => {
  const dir = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/readonly-')
  try {
    fs.chmodSync(dir, 0o500)
    assert.throws(() => store(dir, true))
    fs.chmodSync(dir, 0o700)
    fs.mkdirSync(dir + '/.sandbox-lab')
    assert.throws(() => store(dir, true))
    assert.deepEqual(fs.readdirSync(dir + '/.sandbox-lab'), [])
  } finally {
    fs.chmodSync(dir, 0o700)
    fs.rmSync(dir, { recursive: true })
  }
})
test('guard against macOS truncating the CLI session socket', async () => {
  const { sessionDirectory } = await import('../scripts/common.mjs')
  const previous = process.env.GONDOLIN_SESSIONS_DIR
  try {
    process.env.GONDOLIN_SESSIONS_DIR = '/private/tmp/' + 'a'.repeat(66)
    assert.throws(sessionDirectory, /too long/)
    process.env.GONDOLIN_SESSIONS_DIR = '/private/tmp/short-session-registry'
    assert.equal(sessionDirectory(), process.env.GONDOLIN_SESSIONS_DIR)
  } finally {
    if (previous === undefined) delete process.env.GONDOLIN_SESSIONS_DIR
    else process.env.GONDOLIN_SESSIONS_DIR = previous
  }
})
