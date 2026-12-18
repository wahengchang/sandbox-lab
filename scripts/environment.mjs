import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { fork } from 'node:child_process'
import assert from 'node:assert/strict'
import { recover, unused } from './recovery.mjs'
import { project, store, item, add, verified } from './store.mjs'
import { failure, doctor, guard } from './common.mjs'
import { scan } from './workspace.mjs'
const [op, name, ...args] = process.argv.slice(2),
  p = project()
async function main() {
  if (op === 'scan') return scan(name)
  const starting = op === 'start' || op === 'browser-start'
  if (op === 'browser-start') assert(args.length === 2 && args[1], 'Browser start precondition')
  if (starting) doctor()
  if (op === 'import') args[0] = path.resolve(args[0])
  const db = starting ? null : store(p)
  if (op === 'list') {
    const items = db?.load().items || []
    return {
      remaining: 5 - items.length,
      items: items.map((i) => ({
        ...i,
        bytes: [
          i.disk,
          i.working,
          ...[...(i.history || []), ...(i.rescued || [])].map((v) => v.disk),
        ]
          .filter(Boolean)
          .reduce(
            (a, f) =>
              a + (fs.statSync(db.dir + '/' + f, { throwIfNoEntry: false })?.blocks || 0) * 512,
            0,
          ),
      })),
    }
  }
  if (starting) {
    const options = op === 'browser-start' ? args : args.slice(0, 1)
    return new Promise((resolve, reject) => {
      const child = fork(import.meta.dirname + '/lifecycle.mjs', [p, name || '', ...options], {
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      child.once('error', reject)
      child.once('exit', (code) => reject(Error('Manager exited ' + code)))
      child.once('message', (msg) => {
        child.disconnect()
        child.unref()
        if (msg.error) reject(Error(msg.error))
        else resolve(msg)
      })
    })
  }
  assert(db, 'No managed workspace')
  if (op === 'recover') return recover(db, name, args[0])
  if (op === 'snapshot' || op === 'delete')
    return db.change((s) => {
      const it = item(s, name)
      assert(it.state === 'stopped', 'Must be stopped')
      if (op === 'snapshot') {
        assert(it.kind === 'environment')
        if (args.length > 1)
          assert(it.id === args[1] && it.hash === args[2], 'Snapshot source changed')
        const snap = add(s, args[0], 'snapshot')
        snap.disk = 'checkpoints/' + snap.id + '.qcow2'
        fs.copyFileSync(
          verified(db, it),
          db.dir + '/' + snap.disk,
          fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE,
        )
        snap.hash = it.hash
        verified(db, snap)
        return snap
      }
      assert(args[0] === it.id, 'Explicit deletion requires ID from list')
      const refs = s.items.filter((x) => x.base === it.id)
      assert(!refs.length, 'Referenced by ' + refs.map((x) => x.name))
      const files = [it, ...(it.history || []), ...(it.rescued || [])]
        .filter((x) => x.disk)
        .map((x) => verified(db, x))
      for (const f of files) unused(f)
      s.items.splice(s.items.indexOf(it), 1)
      return { removed: it.id, files }
    })
  const it = item(db.load(), name)
  assert(it.state === 'running', 'Session unavailable. Check list and recover if needed.')
  const expected = process.env.SANDBOX_LAB_EXPECT_SESSION
  if (expected) assert.equal(it.session, expected, 'Browser session changed')
  const request = JSON.stringify({ op, args, id: it.session })
  return new Promise((resolve, reject) => {
    let data = ''
    const socket = net.createConnection(it.socket, () => socket.write(request + '\n'))
    socket
      .on('error', reject)
      .on('data', (b) => (data += b))
      .on('end', () => {
        try {
          const result = JSON.parse(data)
          if (result.error) throw Error(result.error)
          resolve(result)
        } catch (e) {
          reject(e)
        }
      })
  })
}
main()
  .then((result) => {
    if (op === 'delete') {
      const before = result.files.reduce((n, f) => n + fs.statSync(f).blocks * 512, 0)
      for (const f of result.files) {
        guard()
        fs.unlinkSync(f)
      }
      result.removedBytes = before
      store(p).log({ op, ...result })
    }
    console.log(JSON.stringify({ project: p, op, ok: true, ...result }))
  })
  .catch(failure)
