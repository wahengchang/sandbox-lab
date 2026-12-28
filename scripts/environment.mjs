import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { fork } from 'node:child_process'
import assert from 'node:assert/strict'
import { deletionProgress, removeEnvironment } from './cleanup.mjs'
import { recover } from './recovery.mjs'
import { project, store, item, add, verified } from './store.mjs'
import { failure, doctor } from './common.mjs'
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
      items: items.map(({ deletion, ...i }) => ({
        ...i,
        ...(deletion ? { deletion: deletionProgress(db, deletion) } : {}),
        bytes: [
          i.disk,
          i.working,
          ...[...(i.history || []), ...(i.rescued || [])].map((v) => v.disk),
          ...(deletion?.files.map((_, index) => 'tmp/delete-' + deletion.token + '/' + index + '.qcow2') || []),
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
  if (op === 'recover') {
    assert(args.length === 1 || (args.length === 2 && args[1] === '--repair-refcounts'),
      'Use recover NAME ID [--repair-refcounts]')
    return recover(db, name, args[0], args[1] === '--repair-refcounts')
  }
  if (op === 'delete') return removeEnvironment(db, name, args[0])
  if (op === 'snapshot')
    return db.change((s) => {
      const it = item(s, name)
      assert(it.state === 'stopped', 'Must be stopped')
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
  .then((result) => console.log(JSON.stringify({ project: p, op, ok: true, ...result })))
  .catch(failure)
