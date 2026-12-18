import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { store, add } from '../scripts/store.mjs'
import { doctor, hash, acquire, cmd, guard } from '../scripts/common.mjs'
import { recover, unused } from '../scripts/recovery.mjs'
test(
  'refuse live and unrelated owners, restore a post-checkpoint interruption',
  { skip: !process.env.LAB_RECOVERY_PROJECT },
  async () => {
    const project = fs.realpathSync(process.env.LAB_RECOVERY_PROJECT)
    guard()
    const r = doctor(),
      src = process.env.LAB_RECOVERY_CHECKPOINT
    const dir = fs.mkdtempSync(project + '/recover-')
    const db = store(dir, true)
    const it = db.change((s) => {
      const a = add(s, 'interrupted')
      a.state = 'saving'
      a.manager = process.pid
      a.runner = process.pid
      a.pending = 'environments/' + randomUUID() + '.qcow2'
      fs.copyFileSync(src, db.dir + '/' + a.pending)
      return a
    })
    await assert.rejects(recover(db, it.name, it.id), /runner/)
    const f = db.disk(it.pending)
    const fd = fs.openSync(f, 'r')
    try {
      assert.throws(() => unused(f))
    } finally {
      fs.closeSync(fd)
    }
    db.change((s) => Object.assign(s.items[0], { manager: 99999999, runner: 99999998 }))
    const release = acquire()
    try {
      await assert.rejects(recover(db, it.name, it.id), /Unrelated/)
    } finally {
      release()
    }
    const saved = await recover(db, it.name, it.id)
    assert.equal(saved.state, 'stopped')
    assert.equal(hash(db.disk(saved.disk)), saved.hash)
    assert.equal(hash(f), hash(src))
    cmd(r.config.qemu, 'compare', src, db.disk(saved.disk))
  },
)
